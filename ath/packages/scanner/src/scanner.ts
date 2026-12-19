// The scan orchestration. Two phases: (1) walk + stat-classify every file, updating path
// rows and reconciling deletions, deciding which files need a (re)hash; (2) a bounded pool
// hashes just those, appending an identity row in batched transactions (durable within
// `batchSize` files / `batchIntervalMs`, whichever first — a crash loses at most the last
// batch). Then an optional scrub sampler, the publish step, and the run summary.
//
// A targeted run (`targets`) classifies only the listed paths — a directory among them as a
// subtree — and deletes only at and under them. A dry run walks and classifies, reports what the
// run would do, and abandons everything it wrote. Before the walk commits, the deletion breaker
// refuses a generation that would delete more than a set share of the paths the previous one
// held: a disk dropping out under a union mount reads as its files vanishing, and nothing of
// such a walk is kept.

import { open, stat } from "node:fs/promises";
import { sep } from "node:path";
import { type BytePathResolver, type HashPathPlan, type HashPathTarget, planHashPath } from "./bytepath.ts";
import { compileExcludes, type PathExcludes } from "./excludes.ts";
import { discoverNativeHasher, type Hasher, type HasherFactory, type NativeHasher } from "./hasher.ts";
import { humanBytes, humanCount, humanDuration, humanRate, type Logger } from "./log.ts";
import { Manifest } from "./manifest.ts";
import { type ElementKey, groupByElement, runElementAwarePool } from "./scheduler.ts";
import { DEFAULT_IGNORE_PATTERNS, identityKey, type ScanMode, type ScanSummary } from "./schema.ts";
import { readHead, SNIFF_HEAD_BYTES, sniffMime } from "./sniff.ts";
import type { StatusFile } from "./status.ts";
import { type FileEntry, targetEntries, walkTree } from "./walk.ts";

/** Raw stat birth time of `0n` means the filesystem doesn't report one (see walk.ts's
 * FileEntry.birthtimeNs) — the catalog column stores that as SQL NULL, not 0. Exported (like
 * cli.ts's resolve.../assert... helpers) so this mapping is directly unit-testable without
 * depending on a real filesystem's birthtime support, which is host/fs-dependent. */
export const toBtimeNs = (raw: bigint): bigint | null => (raw === 0n ? null : raw);

export const DEFAULT_CHUNK = 4 * 1024 * 1024;
export const DEFAULT_CONCURRENCY = 4;
/** Files at or above this size are routed to the native b3sum path instead of in-process
 * WASM (when a b3sum binary is available) — see hasher.ts's discoverNativeHasher. */
export const DEFAULT_NATIVE_THRESHOLD = 1024 * 1024; // 1 MiB
/** b3sum is internally multithreaded (rayon, all cores) — spawning several at once doesn't
 * help and just contends for the same cores, so this is NOT multiplied by --concurrency. */
export const DEFAULT_NATIVE_CONCURRENCY = 2;
/** non-TTY progress heartbeat: one line per this many hashed files... */
export const HASH_PROGRESS_EVERY = 16;
/** ...but never silent longer than this during a stretch of huge files (hashed count stuck
 * mid-file for a long time) — see log.ts's Logger.progress() for the 1s-min-spacing clamp
 * that sits on top of both triggers. */
export const HASH_PROGRESS_FLOOR_MS = 30_000;
/** non-TTY walk heartbeat: a line at least this often while the stat-walk runs, however few
 * files it has reached — a walk over cold directories is slow, and must not look hung. */
export const WALK_HEARTBEAT_MS = 30_000;
/** The deletion breaker: a generation may delete at most this share of the paths the previous
 * one held, once it deletes more than DELETE_FLOOR of them. */
export const DEFAULT_MAX_DELETE = 0.05;
export const DELETE_FLOOR = 100;

export interface ScanOptions {
  root: string; // absolute
  manifestDir: string; // absolute
  factory: HasherFactory;
  log: Logger;
  concurrency?: number;
  /** Native (b3sum) pool size — see `--native-concurrency` (default DEFAULT_NATIVE_CONCURRENCY).
   * `_nativeConcurrency` (test/tuning hook) wins if both are set. */
  nativeConcurrency?: number;
  full?: boolean; // force re-hash of every file (also disables the inode-migration heuristic and all seeding)
  scrub?: number; // re-hash N random files as a bit-rot check
  chunkBytes?: number;
  /** Explicit manifest.sqlite paths to seed identities/paths from before the walk starts
   * (repeatable). Ignored (not even validated) when `full` is set — full means trust nothing. */
  seedFrom?: string[];
  /** Extra basename patterns (repeatable `--ignore`) appended to the ignore deny-list — see
   * schema.ts's DEFAULT_IGNORE_PATTERNS for the matching rules. */
  ignorePatterns?: string[];
  /** Drop the built-in DEFAULT_IGNORE_PATTERNS; `ignorePatterns` above still applies on top. */
  noDefaultIgnores?: boolean;
  /** Explicit b3sum binary path (--b3sum). Unset falls through to auto-discovery (a binary
   * beside the running executable, then PATH). */
  b3sumPath?: string;
  /** Direct byte path (--byte-path unraid): when set, hashing (WASM, native, and scrub
   * re-reads) prefers a resolved backing path over the share path, verified by lstat pin
   * before every use — see bytepath.ts. Also switches the native queue's scheduling from the
   * plain shuffle to disk-aware least-active-element pulling — see scheduler.ts. */
  bytePathResolver?: BytePathResolver;
  /** Files at/above this size use native b3sum instead of WASM, when a b3sum is available
   * (default DEFAULT_NATIVE_THRESHOLD, 1 MiB). */
  nativeThresholdBytes?: number;
  /** A targeted run: only these paths (POSIX, relative to the root), a directory as its subtree. */
  targets?: string[];
  /** Publish the generation when it closes (default true); without, it waits in the state for `publish`. */
  publish?: boolean;
  /** Globs over the path relative to the root (`--exclude`), see excludes.ts. */
  excludes?: string[];
  /** The deletion breaker's share (default DEFAULT_MAX_DELETE); `allowDeletions` lets one run past it. */
  maxDelete?: number;
  allowDeletions?: boolean;
  /** Where the run's progress is kept for a poller (`--status-file`). */
  status?: StatusFile;
  /** test hook: the breaker's floor (default DELETE_FLOOR). */
  _deleteFloor?: number;
  /** test hook: the walk heartbeat's interval (default WALK_HEARTBEAT_MS). */
  _walkHeartbeatMs?: number;
  /** test hook: throw after N successful hashes (each already applied to the open batch) to simulate a kill. */
  _faultAfterHashes?: number;
  /** test/tuning hook: identity batch commit thresholds (default 64 files / 5000ms). */
  _identityBatchSize?: number;
  _identityBatchIntervalMs?: number;
  /** test hook: skip native-hasher discovery entirely — deterministic "nothing found" runs
   * regardless of what's actually on the test host's PATH. */
  _noNativeHasher?: boolean;
  /** test/tuning hook: override the native-hash concurrency cap (default DEFAULT_NATIVE_CONCURRENCY). */
  _nativeConcurrency?: number;
  /** test/tuning hook: override the non-TTY hash-progress cadence (default HASH_PROGRESS_EVERY). */
  _hashProgressEvery?: number;
  /** test/tuning hook: override the non-TTY hash-progress stall floor in ms (default HASH_PROGRESS_FLOOR_MS). */
  _hashProgressFloorMs?: number;
  /** test hook: override the hash-phase ticker's own interval (default 1000ms) — lets a test
   * observe the stall floor without waiting a full tick. */
  _hashProgressTickMs?: number;
}

class SimulatedInterrupt extends Error {}

/** The breaker refused the generation: nothing the walk wrote was kept. */
export class DeletionRefused extends Error {
  constructor(
    readonly deleted: number,
    readonly prior: number,
    readonly maxDelete: number,
  ) {
    super(
      `refused: this walk would delete ${deleted} of the ${prior} paths the manifest held (more than ${Math.round(maxDelete * 1000) / 10}%) — ` +
        "a disk missing from the mount reads this way; nothing was written (--allow-deletions accepts it)",
    );
  }
}

/** What a dry run found: the run it stands for, without hashing, writing or publishing anything. */
export interface DryRunReport {
  dryRun: true;
  mode: ScanMode;
  generation: number;
  filesSeen: number;
  /** Files the run would hash, and their bytes (a decimal string, as in ScanSummary). */
  toHash: number;
  bytesToHash: string;
  moved: number;
  migrated: number;
  seeded: number;
  /** Paths the run would delete, and of them those a previous generation held, of `prior` in all. */
  deleted: number;
  deletedPrior: number;
  prior: number;
  skipped: number;
  ignored: number;
  /** Whether the deletion breaker would refuse the run. */
  refused: boolean;
}

/** Streams the file through `hasher`, AND captures its leading bytes (bounded to
 * SNIFF_HEAD_BYTES) for the mime sniffer — free on this path since the first chunk read
 * already has them; `head` is a copy (the read buffer is reused/overwritten by later reads,
 * an empty file yields a zero-length head). */
async function hashFile(abspath: string, hasher: Hasher, chunkBytes: number): Promise<{ digest: string; bytes: bigint; head: Buffer }> {
  const fh = await open(abspath, "r");
  const buf = Buffer.allocUnsafe(chunkBytes);
  let bytes = 0n;
  let head: Buffer | null = null;
  try {
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, chunkBytes, null);
      if (bytesRead === 0) break;
      if (head === null) head = Buffer.from(buf.subarray(0, Math.min(bytesRead, SNIFF_HEAD_BYTES)));
      hasher.update(buf.subarray(0, bytesRead));
      bytes += BigInt(bytesRead);
    }
  } finally {
    await fh.close();
  }
  return { digest: hasher.digest(), bytes, head: head ?? Buffer.alloc(0) };
}

/**
 * Run `attempt` against a hash-path `plan` (see bytepath.ts's planHashPath), counting
 * directReads/directFallbacks on `summary` as it goes. When `plan.direct` is true and `attempt`
 * throws mid-read (b3sum nonzero exit, a read error — e.g. the unRAID mover relocated the file
 * between the walk's lstat and the hash), retries ONCE against the share path (`target.abspath`)
 * before letting the error propagate to the caller's normal per-file skip handling; that retry
 * reclassifies the file as a fallback rather than a direct read. When `plan` is null (no
 * resolver active) or already non-direct, a thrown error propagates straight through — there's
 * nothing to retry, the caller's existing skip handling is unchanged. Returns the successful
 * value plus the path bytes actually came from (so an unchunked reader — native b3sum — can
 * point its separate head-read at the same path that verified).
 */
async function hashWithDirectFallback<T>(
  plan: HashPathPlan | null,
  target: HashPathTarget,
  summary: ScanSummary,
  attempt: (path: string) => Promise<T>,
): Promise<{ value: T; pathUsed: string }> {
  const readPath = plan?.path ?? target.abspath;
  if (plan) {
    if (plan.direct) summary.directReads++;
    else summary.directFallbacks++;
  }
  try {
    return { value: await attempt(readPath), pathUsed: readPath };
  } catch (e) {
    if (!plan?.direct) throw e;
    // The pin verified but the read itself failed mid-flight — the mover can relocate a file
    // between the walk's lstat and this read. One retry against the share path, uncontested.
    summary.directReads--;
    summary.directFallbacks++;
    return { value: await attempt(target.abspath), pathUsed: target.abspath };
  }
}

/** Fisher-Yates shuffle, in place. */
function shuffle<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
}

/** Run `worker` over `items` with at most `k` in flight. */
async function runPool<T>(items: T[], k: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runner = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await worker(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, k), items.length || 1) }, runner));
}

export async function scan(opts: ScanOptions): Promise<ScanSummary> {
  return (await run(opts, false)) as ScanSummary;
}

/** Walk and classify as `scan` would, report what it found, and keep nothing. */
export async function dryRun(opts: ScanOptions): Promise<DryRunReport> {
  return (await run(opts, true)) as DryRunReport;
}

async function run(opts: ScanOptions, dry: boolean): Promise<ScanSummary | DryRunReport> {
  const { root, log } = opts;
  const k = opts.concurrency ?? DEFAULT_CONCURRENCY;
  const chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK;
  const full = opts.full ?? false;
  const excludes = compileExcludes(opts.excludes ?? []);

  const mf = await Manifest.open(opts.manifestDir, root, log, {
    batchSize: opts._identityBatchSize,
    batchIntervalMs: opts._identityBatchIntervalMs,
  });
  try {
    const isCold = mf.isEmpty();
    if (opts.targets && isCold) throw new Error("a targeted run updates a manifest a full scan began: run one first");
    const mode: ScanMode = opts.targets ? "targeted" : isCold ? "cold" : "incremental";
    const gen = mf.generation + 1;
    const prior = mf.pathCount();

    // The manifest dir sits under root by default; exclude its subtree from the walk.
    const manifestUnderRoot = opts.manifestDir === root || opts.manifestDir.startsWith(root + sep);
    const excludeAbs = manifestUnderRoot ? opts.manifestDir : null;

    const summary: ScanSummary = {
      mode,
      generation: gen,
      filesSeen: 0,
      hashed: 0,
      hashedNative: 0,
      moved: 0,
      migrated: 0,
      seeded: 0,
      deleted: 0,
      skipped: 0,
      ignored: 0,
      scrubbed: 0,
      corrupt: 0,
      sniffed: 0,
      directReads: 0,
      directFallbacks: 0,
      bytesHashed: "0",
      elapsedMs: 0,
    };

    if (!dry) mf.genOpen(mode, gen);
    log.info(
      `${dry ? "dry run: " : ""}scan ${mode} generation ${gen}: ${root}  (concurrency ${k}${full ? ", full re-hash" : ""}` +
        `${opts.targets ? `, ${humanCount(opts.targets.length)} paths` : ""})`,
    );
    opts.status?.phase("walk", { root, mode, generation: gen, dryRun: dry });
    const started = performance.now();

    // the walk is one transaction: the seeds, the paths, the catalog refreshes and the skips it
    // writes commit together, or are abandoned together
    mf.beginWalk();
    // Explicit --seed-from sources import before the walk starts. Ignored entirely under
    // --full: full means "trust nothing, ignore every cache, including seeds."
    if (!full && opts.seedFrom && opts.seedFrom.length > 0) {
      for (const src of opts.seedFrom) {
        const imported = await mf.seedFrom(src, "", gen, /* explicit */ true);
        if (imported !== null) {
          summary.seeded += imported;
          log.info(`seeded ${humanCount(imported)} identities from --seed-from ${src}`);
        }
      }
    }
    const { toHash, bytesToHash } = await walkPhase(mf, opts, summary, gen, full, excludeAbs, excludes, dry);

    const scopes = opts.targets;
    const deletedPrior = mf.unseenPrior(gen, scopes);
    const maxDelete = opts.maxDelete ?? DEFAULT_MAX_DELETE;
    const refused =
      !opts.allowDeletions && prior > 0 && deletedPrior > (opts._deleteFloor ?? DELETE_FLOOR) && deletedPrior > maxDelete * prior;

    if (dry) {
      const report: DryRunReport = {
        dryRun: true,
        mode,
        generation: gen,
        filesSeen: summary.filesSeen,
        toHash: toHash.length,
        bytesToHash: bytesToHash.toString(),
        moved: summary.moved,
        migrated: summary.migrated,
        seeded: summary.seeded,
        deleted: mf.unseenPrior(gen + 1, scopes),
        deletedPrior,
        prior,
        skipped: summary.skipped,
        ignored: summary.ignored,
        refused,
      };
      mf.rollbackWalk();
      opts.status?.phase("done", { summary: report });
      return report;
    }
    if (refused) {
      mf.rollbackWalk();
      mf.genDiscard(gen);
      throw new DeletionRefused(deletedPrior, prior, maxDelete);
    }

    summary.deleted = scopes ? mf.reconcileScopedDeletions(scopes) : mf.reconcileDeletions();
    mf.commitWalk();
    log.info(
      `walk done: ${humanCount(summary.filesSeen)} files seen, ${humanCount(toHash.length)} to hash ` +
        `(${humanBytes(bytesToHash)}), ${humanCount(summary.moved)} moved, ${humanCount(summary.migrated)} migrated, ` +
        `${humanCount(summary.deleted)} deleted, ${humanCount(summary.skipped)} skipped, ` +
        `${humanCount(summary.ignored)} ignored`,
    );
    return await hashPhase(mf, opts, summary, gen, k, chunkBytes, toHash, bytesToHash, started);
  } catch (e) {
    opts.status?.phase(e instanceof DeletionRefused ? "refused" : "failed", { error: (e as Error).message });
    throw e;
  } finally {
    // Always roll back any open batch and close the connection — even on interrupt, so a
    // killed run leaves state.sqlite consistent (crash marker: this generation's finished_at
    // stays NULL) for the next resume.
    await mf.close();
  }
}

async function walkPhase(
  mf: Manifest,
  opts: ScanOptions,
  summary: ScanSummary,
  gen: number,
  full: boolean,
  excludeAbs: string | null,
  excludes: PathExcludes,
  dry: boolean,
): Promise<{ toHash: FileEntry[]; bytesToHash: bigint }> {
  const { root, log } = opts;

  const interrupted = mf.interrupted();
  interrupted.delete(gen);

  // Custom --ignore patterns always apply, layered on top of the built-in defaults unless
  // --no-default-ignores dropped them.
  const ignorePatterns = [...(opts.noDefaultIgnores ? [] : DEFAULT_IGNORE_PATTERNS), ...(opts.ignorePatterns ?? [])];

  // ── phase 1: walk + classify ──────────────────────────────────────────────────
  const toHash: FileEntry[] = [];
  let bytesToHash = 0n;
  const queuedKeys = new Set<string>(); // identities already queued this run (dedupe hardlinks)
  let walkCount = 0;

  const walkMsg = () => `walk: ${humanCount(walkCount)} files, ${humanCount(toHash.length)} to hash`;
  let lastWalkLine = performance.now();
  const heartbeatMs = opts._walkHeartbeatMs ?? WALK_HEARTBEAT_MS;
  const heartbeat = setInterval(
    () => {
      opts.status?.update({ filesSeen: walkCount, toHash: toHash.length, bytesToHash: bytesToHash.toString() });
      if (performance.now() - lastWalkLine >= heartbeatMs) {
        log.progress(walkMsg());
        lastWalkLine = performance.now();
      }
    },
    Math.min(1000, heartbeatMs),
  );

  const entries = opts.targets
    ? targetEntries(root, opts.targets, excludeAbs, ignorePatterns, excludes)
    : walkTree(root, excludeAbs, ignorePatterns, { excludes });
  try {
    for await (const entry of entries) {
      if (entry.kind === "skip") {
        summary.skipped++;
        mf.putSkip(entry.relpath, entry.reason, gen);
        log.debug(`skip ${entry.relpath} (${entry.reason})`);
        continue;
      }
      if (entry.kind === "ignored") {
        // Never marked seen: a previously-indexed junk row (predating the deny-list, or newly
        // matched by a --ignore or --exclude addition) reconciles away as a deletion via the
        // normal "not seen this walk" path — no special-case cleanup needed.
        summary.ignored++;
        log.debug(`ignored ${entry.relpath} (${entry.isDir ? "dir pruned" : "file"})`);
        continue;
      }
      if (entry.kind === "nested-manifest") {
        if (full) {
          log.debug(`nested manifest at ${entry.relpath || "."} — auto-seed disabled under --full`);
          continue;
        }
        const imported = await mf.seedFrom(entry.abspath, entry.relpath, gen, /* explicit */ false);
        if (imported !== null) {
          summary.seeded += imported;
          log.info(`seeded ${humanCount(imported)} identities from nested manifest at ${entry.relpath || "."}`);
        }
        continue;
      }
      summary.filesSeen++;
      mf.markSeen(entry.relpath);

      const prevPath = mf.getPathIdentity(entry.relpath);
      const pathChanged = !prevPath || prevPath.dev !== entry.dev || prevPath.ino !== entry.ino;

      // Inode-migration heuristic (FUSE/shfs remounts, e.g. unRAID's /mnt/user): the SAME path
      // now presents a NEW (dev,ino). If the OLD identity that path referenced has an exactly
      // matching (size, mtimeNs), carry its blake3 forward onto the new identity — zero re-hash.
      // Disabled under --full, which means "ignore every cache, including this one."
      let migrated = false;
      if (!full && prevPath && pathChanged) {
        const oldIdentity = mf.getIdentity(prevPath.dev, prevPath.ino);
        if (oldIdentity && oldIdentity.size === entry.size && oldIdentity.mtimeNs === entry.mtimeNs) {
          // Stat facts are the NEW inode's own; mimeClaim is carried forward (content is
          // unchanged by definition here — re-sniffing would be pure waste).
          mf.putMigratedIdentity(
            entry.dev,
            entry.ino,
            entry.size,
            entry.mtimeNs,
            oldIdentity.blake3,
            gen,
            entry.ctimeNs,
            toBtimeNs(entry.birthtimeNs),
            entry.mode,
            oldIdentity.mimeClaim,
          );
          summary.migrated++;
          migrated = true;
        }
      }

      const key = identityKey(entry.dev, entry.ino);
      const existing = migrated ? undefined : mf.getIdentity(entry.dev, entry.ino);
      const contentKnown = migrated || (!!existing && existing.size === entry.size && existing.mtimeNs === entry.mtimeNs);
      // Identities are materialized as they're hashed, so a second hardlink/path to the same
      // inode in this run must dedupe against what's already queued, not just prior state.
      const needHash = !queuedKeys.has(key) && !migrated && (full || !contentKnown);

      if (pathChanged || interrupted.has(prevPath.generation)) {
        // A new path onto an already-known, unchanged identity is a rename or new hardlink to
        // pre-existing content: zero re-hash. (A brand-new file is counted by `hashed`.)
        if (!prevPath && contentKnown) summary.moved++;
        mf.putPath(entry.relpath, entry.dev, entry.ino, gen);
      }

      if (needHash) {
        queuedKeys.add(key);
        toHash.push(entry);
        bytesToHash += entry.size;
      } else if (!migrated && existing) {
        if (contentKnown && interrupted.has(existing.generation)) mf.confirmIdentity(entry.dev, entry.ino, gen);
        // A KNOWN, unchanged identity (no re-hash this walk): refresh drifted/NULL stat facts,
        // and backfill mime_claim for a pre-v3 (or previously-unsniffed) row — both zero-hash,
        // walk-time-only writes inside the open walk transaction. Safe against duplicate work
        // across multiple hardlinked paths to the same identity in one walk: getIdentity() reads
        // back this transaction's own prior writes, so a second path here already sees the
        // refreshed/backfilled row and does nothing further. A dry run reads no file's bytes.
        const btimeNs = toBtimeNs(entry.birthtimeNs);
        if (existing.ctimeNs !== entry.ctimeNs || existing.btimeNs !== btimeNs || existing.mode !== entry.mode) {
          mf.updateIdentityStat(entry.dev, entry.ino, entry.ctimeNs, btimeNs, entry.mode);
        }
        if (existing.mimeClaim === null && !dry) {
          let claim: string | null = null;
          try {
            claim = sniffMime(await readHead(entry.abspath), entry.relpath);
          } catch {
            claim = null; // vanished/unreadable between the walk-stat and this backfill read — best-effort, not fatal
          }
          if (claim !== null) {
            mf.updateIdentityMime(entry.dev, entry.ino, claim);
            summary.sniffed++;
          }
        }
      }

      if (++walkCount % 2000 === 0) {
        log.progress(walkMsg());
        lastWalkLine = performance.now();
      }
    }
  } finally {
    clearInterval(heartbeat);
    log.endProgress();
  }
  opts.status?.update({ filesSeen: walkCount, toHash: toHash.length, bytesToHash: bytesToHash.toString() }, true);
  return { toHash, bytesToHash };
}

async function hashPhase(
  mf: Manifest,
  opts: ScanOptions,
  summary: ScanSummary,
  gen: number,
  k: number,
  chunkBytes: number,
  toHash: FileEntry[],
  bytesToHash: bigint,
  started: number,
): Promise<ScanSummary> {
  const { root, log, factory } = opts;
  opts.status?.phase("hash", { toHash: toHash.length, bytesToHash: bytesToHash.toString() });

  // ── phase 2: hash pool(s) ─────────────────────────────────────────────────────────
  // Route files at/above the native threshold to a discovered b3sum binary (multi-core,
  // reads the file itself) and everything else to the in-process WASM pool, run concurrently.
  const nativeHasher: NativeHasher | null = opts._noNativeHasher ? null : await discoverNativeHasher(opts.b3sumPath, log);
  const nativeThreshold = BigInt(opts.nativeThresholdBytes ?? DEFAULT_NATIVE_THRESHOLD);
  const wasmQueue: FileEntry[] = [];
  const nativeQueue: FileEntry[] = [];
  for (const entry of toHash) {
    if (nativeHasher && entry.size >= nativeThreshold) nativeQueue.push(entry);
    else wasmQueue.push(entry);
  }
  // unRAID's file-based array places every file on exactly one physical disk, and allocation
  // policy tends to put a whole directory's files on the same disk — so the native queue,
  // built in walk (directory) order, has long same-disk runs. A pool of size K>1 draining it
  // in order would mostly contend for the same spindle instead of fanning out across disks.
  // WASM queue is untouched either way — small files, spawn/seek locality doesn't matter there.
  //
  // With a byte-path resolver active, we know the real element (disk/pool) each file lives on
  // — no need to guess via shuffling, group by element instead and let the scheduler (below)
  // pull from whichever element has the fewest active readers. Without a resolver, order was
  // never load-bearing for resume correctness (identities commit independently, keyed by
  // dev/ino), so the plain shuffle (decorrelating queue order from directory/disk locality)
  // remains the fallback.
  const resolver = opts.bytePathResolver;
  let nativeGrouped: Map<ElementKey, FileEntry[]> | null = null;
  if (resolver) {
    nativeGrouped = groupByElement(nativeQueue, (entry) => resolver.resolve(entry.abspath)?.element ?? null);
  } else {
    shuffle(nativeQueue);
  }

  const nativeConcurrency = ((): number => {
    const explicit = opts._nativeConcurrency ?? opts.nativeConcurrency;
    if (explicit !== undefined) return explicit;
    if (resolver && nativeGrouped) {
      // Enqueue-time resolution gives us the real distinct-disk count for this run's native
      // work — auto-scale the pool to it (min 2, max 8) rather than the fixed non-direct
      // default, since a direct read fans out across spindles instead of contending on shfs.
      const distinctElements = Array.from(nativeGrouped.keys()).filter((e) => e !== null).length;
      const auto = Math.min(Math.max(distinctElements, 2), 8);
      log.info(
        `auto native-concurrency: ${auto} (${distinctElements} distinct disk element${distinctElements === 1 ? "" : "s"} with queued native work)`,
      );
      return auto;
    }
    return DEFAULT_NATIVE_CONCURRENCY;
  })();

  let hashedBytes = 0n;
  const hashStart = performance.now();
  const hashProgressEvery = opts._hashProgressEvery ?? HASH_PROGRESS_EVERY;
  const hashProgressFloorMs = opts._hashProgressFloorMs ?? HASH_PROGRESS_FLOOR_MS;
  let lastHashProgressAt = hashStart;

  const hashProgressMsg = (): string => {
    const elapsed = performance.now() - hashStart;
    return (
      `hash: ${humanCount(summary.hashed)}/${humanCount(toHash.length)} files, ` +
      `${humanBytes(hashedBytes)}/${humanBytes(bytesToHash)}, ${humanRate(hashedBytes, elapsed)}`
    );
  };
  const emitHashProgress = (): void => {
    log.progress(hashProgressMsg());
    lastHashProgressAt = performance.now();
    opts.status?.update({ hashed: summary.hashed, bytesHashed: hashedBytes.toString() });
  };

  let ticker: ReturnType<typeof setInterval> | null = null;
  if (toHash.length > 0 && !process.env.ATH_SCAN_NO_TICKER) {
    ticker = setInterval(() => {
      // TTY: redraw every tick, unchanged (Logger always rewrites on a TTY regardless of how
      // often it's called). non-TTY: the every-N-hashed-files trigger below is the primary
      // heartbeat cadence; this tick only forces a line once the stall floor is crossed, so a
      // stretch of huge files (hashed count not advancing) still heartbeats.
      if (process.stderr.isTTY || performance.now() - lastHashProgressAt >= hashProgressFloorMs) {
        emitHashProgress();
      }
    }, opts._hashProgressTickMs ?? 1000);
  }

  // Shared by both pools: bumps summary.hashed, fires the count-driven heartbeat, and is the
  // one place the fault-injection test hook can interrupt (used by exactly one pool in every
  // existing test, since fixtures are always far below the native threshold).
  const recordHashed = (): void => {
    summary.hashed++;
    if (summary.hashed % hashProgressEvery === 0) emitHashProgress();
    if (opts._faultAfterHashes !== undefined && summary.hashed >= opts._faultAfterHashes) {
      throw new SimulatedInterrupt(`fault after ${summary.hashed} hashes`);
    }
  };

  const wasmWorker = async (entry: FileEntry): Promise<void> => {
    const plan = resolver ? await planHashPath(resolver, entry) : null;
    let result: { digest: string; bytes: bigint; head: Buffer };
    try {
      ({ value: result } = await hashWithDirectFallback(plan, entry, summary, async (path) => {
        const hasher: Hasher = await factory.create();
        return hashFile(path, hasher, chunkBytes);
      }));
    } catch (e) {
      // file vanished or turned unreadable between the walk and the hash — log-and-skip
      const code = (e as { code?: string })?.code?.toLowerCase() ?? "eunknown";
      summary.skipped++;
      mf.putSkip(entry.relpath, code, gen);
      log.debug(`skip ${entry.relpath} during hash (${code})`);
      return;
    }
    // Free on this path: the head bytes came along for the ride in hashFile's first chunk —
    // identical regardless of which path (direct or share) was actually read.
    const mimeClaim = sniffMime(result.head, entry.relpath);
    if (mimeClaim !== null) summary.sniffed++;
    mf.putIdentity(
      entry.dev,
      entry.ino,
      entry.size,
      entry.mtimeNs,
      result.digest,
      gen,
      entry.ctimeNs,
      toBtimeNs(entry.birthtimeNs),
      entry.mode,
      mimeClaim,
    );
    hashedBytes += result.bytes;
    recordHashed();
  };

  const nativeWorker = async (entry: FileEntry): Promise<void> => {
    const plan = resolver ? await planHashPath(resolver, entry) : null;
    let digest: string;
    let pathUsed: string;
    try {
      ({ value: digest, pathUsed } = await hashWithDirectFallback(plan, entry, summary, (path) => nativeHasher!.hashFile(path)));
    } catch (e) {
      // b3sum failure (nonzero exit, bad output, vanished file) — log-and-skip, never abort.
      summary.skipped++;
      mf.putSkip(entry.relpath, "b3sum-failed", gen);
      log.debug(`skip ${entry.relpath} during native hash (${(e as Error).message})`);
      return;
    }
    // b3sum reads the file itself, so unlike the WASM path there's no chunk to piggyback a
    // head off of — a separate bounded head-read from whichever path the hash actually came
    // from, best-effort (a failure here must not undo an already-successful hash; the identity
    // is still written with a null claim).
    let mimeClaim: string | null = null;
    try {
      mimeClaim = sniffMime(await readHead(pathUsed), entry.relpath);
    } catch {
      mimeClaim = null;
    }
    if (mimeClaim !== null) summary.sniffed++;
    mf.putIdentity(
      entry.dev,
      entry.ino,
      entry.size,
      entry.mtimeNs,
      digest,
      gen,
      entry.ctimeNs,
      toBtimeNs(entry.birthtimeNs),
      entry.mode,
      mimeClaim,
    );
    // b3sum reads the file itself — no chunked-read loop here to count bytes off of, so
    // this is the walk-time stat size rather than an actually-observed read count.
    hashedBytes += entry.size;
    summary.hashedNative++;
    recordHashed();
  };

  try {
    // allSettled, not all: if one pool's worker throws (e.g. the fault-injection hook), we
    // still want the other pool to reach a clean stopping point before genClose/mf.close() —
    // otherwise an orphaned worker could touch `mf` after the connection is closed.
    const results = await Promise.allSettled([
      runPool(wasmQueue, k, wasmWorker),
      nativeGrouped
        ? runElementAwarePool(nativeGrouped, nativeConcurrency, nativeWorker)
        : runPool(nativeQueue, nativeConcurrency, nativeWorker),
    ]);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (rejected) throw rejected.reason;
  } finally {
    if (ticker) clearInterval(ticker);
    log.endProgress();
  }
  mf.flushBatch(); // commit whatever's left in the final partial batch — only reached on success
  summary.bytesHashed = hashedBytes.toString();

  // ── optional scrub ──────────────────────────────────────────────────────────────
  if (opts.scrub && opts.scrub > 0) {
    opts.status?.phase("scrub", { hashed: summary.hashed, bytesHashed: summary.bytesHashed });
    const res = await scrubSample(mf, root, opts.scrub, gen, factory, chunkBytes, log, resolver, summary);
    summary.scrubbed = res.scrubbed;
    summary.corrupt = res.corrupt;
  }

  summary.elapsedMs = Math.round(performance.now() - started);
  mf.genClose(summary); // only reached on the success path
  if (opts.publish !== false) {
    opts.status?.phase("publish");
    await mf.publish(); // unveil this complete generation to remote readers
  }
  opts.status?.phase("done", { summary, hashed: summary.hashed, bytesHashed: summary.bytesHashed, published: opts.publish !== false });
  return summary;
}

/** Publish what the state holds when it finished a generation the published manifest lacks (the
 * targeted runs a wrapper ran with `publish: false`). Returns the generation published, or null. */
export async function publishPending(root: string, manifestDir: string, log: Logger): Promise<number | null> {
  const mf = await Manifest.open(manifestDir, root, log);
  try {
    const { state, published } = mf.finishedGenerations();
    if (state === 0 || state <= published) return null;
    await mf.publish();
    log.info(`published generation ${state} (the manifest carried ${published})`);
    return state;
  } finally {
    await mf.close();
  }
}

/** Re-hash N randomly-sampled identities and compare to the stored digest. `resolver` is the
 * same optional byte-path resolver runScanBody carries — when set, a scrub re-read gets the
 * same direct-path-with-pin-verify treatment as a normal hash (see hashWithDirectFallback),
 * counted on `summary`. */
async function scrubSample(
  mf: Manifest,
  root: string,
  n: number,
  gen: number,
  factory: HasherFactory,
  chunkBytes: number,
  log: Logger,
  resolver: BytePathResolver | undefined,
  summary: ScanSummary,
): Promise<{ scrubbed: number; corrupt: number }> {
  const sample = mf.scrubSample(n);

  let scrubbed = 0;
  let corrupt = 0;
  for (const row of sample) {
    // Structural subset only (matches putScrubCorrupt's param type) — not a full IdentityState,
    // scrub doesn't need the v3 catalog columns.
    const id = { dev: row.dev, ino: row.ino, size: row.size, mtimeNs: row.mtimeNs, blake3: row.blake3 };
    const relpath = row.path;
    const abspath = root + sep + (sep === "/" ? relpath : relpath.split("/").join(sep));
    let st: import("node:fs").BigIntStats;
    try {
      st = await stat(abspath, { bigint: true });
    } catch {
      continue; // vanished; the next stat-walk reconciles it
    }
    if (st.size !== id.size || st.mtimeNs !== id.mtimeNs) continue; // legitimately changed; not a scrub verdict
    const target: HashPathTarget = { abspath, size: st.size, mtimeNs: st.mtimeNs };
    const plan = resolver ? await planHashPath(resolver, target) : null;
    let digest: string;
    try {
      ({
        value: { digest },
      } = await hashWithDirectFallback(plan, target, summary, async (path) => {
        const hasher: Hasher = await factory.create();
        return hashFile(path, hasher, chunkBytes);
      }));
    } catch {
      continue;
    }
    scrubbed++;
    if (digest !== id.blake3) {
      corrupt++;
      mf.putScrubCorrupt(id, relpath, digest, gen);
      log.error(
        `SCRUB CORRUPTION: ${relpath} — stored ${id.blake3.slice(0, 16)}… != actual ${digest.slice(0, 16)}… at a stable stat tuple`,
      );
    }
  }
  log.info(`scrub: ${scrubbed} re-hashed, ${corrupt} corrupt`);
  return { scrubbed, corrupt };
}

/** Standalone compaction: drop orphaned identities, VACUUM, publish. */
export async function compact(root: string, manifestDir: string, log: Logger): Promise<void> {
  const started = performance.now();
  const mf = await Manifest.open(manifestDir, root, log);
  const gen = mf.generation + 1;
  mf.genOpen("compact", gen);
  const res = mf.compact(gen);
  const summary: ScanSummary = {
    mode: "compact",
    generation: gen,
    filesSeen: 0,
    hashed: 0,
    hashedNative: 0,
    moved: 0,
    migrated: 0,
    seeded: 0,
    deleted: res.orphansDropped,
    skipped: 0,
    ignored: 0,
    scrubbed: 0,
    corrupt: 0,
    sniffed: 0,
    directReads: 0,
    directFallbacks: 0,
    bytesHashed: "0",
    elapsedMs: Math.round(performance.now() - started),
  };
  mf.genClose(summary);
  await mf.publish();
  await mf.close();
  log.info(
    `compact generation ${gen}: ${humanCount(res.identities)} identities, ${humanCount(res.paths)} paths, ${humanCount(res.orphansDropped)} orphans dropped`,
  );
}

export function formatSummary(s: ScanSummary, root: string, opts: { bytePathActive?: boolean } = {}): string {
  const rate = s.elapsedMs > 0 ? humanRate(BigInt(s.bytesHashed), s.elapsedMs) : "—";
  const lines = [
    `scan summary — generation ${s.generation} (${s.mode})`,
    `  root          ${root}`,
    `  files seen    ${humanCount(s.filesSeen)}`,
    `  hashed        ${humanCount(s.hashed)}  (${humanBytes(BigInt(s.bytesHashed))})`,
    `  hashed native ${humanCount(s.hashedNative)}`,
    ...(opts.bytePathActive
      ? [`  direct reads      ${humanCount(s.directReads)}`, `  direct fallbacks  ${humanCount(s.directFallbacks)}`]
      : []),
    `  moved         ${humanCount(s.moved)}`,
    `  migrated      ${humanCount(s.migrated)}`,
    `  seeded        ${humanCount(s.seeded)}`,
    `  deleted       ${humanCount(s.deleted)}`,
    `  skipped       ${humanCount(s.skipped)}`,
    `  ignored       ${humanCount(s.ignored)}`,
    `  scrubbed      ${humanCount(s.scrubbed)}   corrupt ${humanCount(s.corrupt)}`,
    `  sniffed       ${humanCount(s.sniffed)}`,
    `  bytes hashed  ${humanBytes(BigInt(s.bytesHashed))}`,
    `  elapsed       ${humanDuration(s.elapsedMs)}`,
    `  hash rate     ${rate}`,
  ];
  return lines.join("\n");
}
