// The manifest: contract v2. Two SQLite databases under `.athenaeum/`: `state.sqlite` (this
// class's private working state, WAL mode) and `manifest.sqlite` (a checkpointed copy in
// rollback-journal mode, unveiled atomically at the end of every successful generation — the only file remote
// readers open). Replacing v1's JSONL journal/snapshot — which replayed entirely into two
// in-memory Maps on every open — with indexed on-disk lookups is the whole point: O(1) JS
// memory regardless of tree size, so a multi-million-file share root doesn't cost linear
// RAM just to resume a scan.
//
// Two transactions per run: the walk phase (path/skip/migration writes) commits once at the
// end of the walk — cheap to redo from a fresh stat-walk if lost, so it isn't sub-batched.
// The hash phase (identity writes, the expensive-to-redo work) commits in batches of at most
// `batchSize` files or `batchIntervalMs`, whichever comes first — a crash loses at most the
// last batch, never more.

import { Database } from "bun:sqlite";
import { copyFile, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { acquireScanLock } from "./lock.ts";
import type { Logger } from "./log.ts";
import {
  type IdentityState,
  identityKey,
  MANIFEST_FILENAME,
  type PathState,
  SCANNER_VERSION,
  SCHEMA_VERSION,
  type ScanMode,
  type ScanSummary,
  STATE_FILENAME,
} from "./schema.ts";

export const DEFAULT_IDENTITY_BATCH_SIZE = 64;
export const DEFAULT_IDENTITY_BATCH_INTERVAL_MS = 5000;

export interface ManifestOpenOptions {
  /** test/tuning hook: commit an identity batch after this many rows (default 64). */
  batchSize?: number;
  /** test/tuning hook: commit an identity batch after this many ms since the batch opened (default 5000). */
  batchIntervalMs?: number;
}

const DDL = `
PRAGMA user_version = ${SCHEMA_VERSION};
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE identities (
  dev INTEGER NOT NULL, ino INTEGER NOT NULL,
  size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
  blake3 TEXT NOT NULL, generation INTEGER NOT NULL,
  ctime_ns INTEGER, btime_ns INTEGER, mode INTEGER, mime_claim TEXT,
  PRIMARY KEY (dev, ino)
) WITHOUT ROWID;
CREATE INDEX idx_identities_blake3 ON identities(blake3);
CREATE TABLE paths (
  path TEXT PRIMARY KEY, dev INTEGER NOT NULL, ino INTEGER NOT NULL,
  generation INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_paths_identity ON paths(dev, ino);
CREATE TABLE generations (
  generation INTEGER PRIMARY KEY, mode TEXT NOT NULL, scanner TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT, summary_json TEXT
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY, generation INTEGER NOT NULL, type TEXT NOT NULL,
  path TEXT NOT NULL, detail_json TEXT NOT NULL
);
`;

async function fsyncDir(dir: string): Promise<void> {
  // Best-effort: persist the rename in the directory entry. Not fatal if unsupported.
  try {
    const fh = await open(dir, "r");
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    /* directory fsync unsupported on this platform/fs — tolerate */
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** v2 -> v3 in-place migration (catalog metadata, spec/corpus.md §12.1.1 *(25)*): four
 * additive nullable columns on `identities`. Existing rows' new columns stay NULL until the
 * walk's per-identity refresh/backfill catches them up — see scanner.ts. */
function migrateV2ToV3(db: Database): void {
  db.run("ALTER TABLE identities ADD COLUMN ctime_ns INTEGER");
  db.run("ALTER TABLE identities ADD COLUMN btime_ns INTEGER");
  db.run("ALTER TABLE identities ADD COLUMN mode INTEGER");
  db.run("ALTER TABLE identities ADD COLUMN mime_claim TEXT");
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  db.query<never, [string]>("UPDATE meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA_VERSION));
}

interface IdentityRow {
  size: bigint;
  mtimeNs: bigint;
  blake3: string;
  generation: bigint;
  ctimeNs: bigint | null;
  btimeNs: bigint | null;
  mode: bigint | null;
  mimeClaim: string | null;
}
interface PathRow {
  dev: bigint;
  ino: bigint;
  generation: bigint;
}
interface ScrubRow {
  path: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  blake3: string;
}

export class Manifest {
  generation: number;

  private txOpen = false;
  private batchCount = 0;
  private batchStart = 0;
  private readonly batchSize: number;
  private readonly batchIntervalMs: number;

  private readonly statePath: string;
  private readonly manifestPath: string;

  // prepared statements, compiled once and reused for the life of the connection
  private readonly selIdentity;
  private readonly selPath;
  private readonly insIdentity;
  private readonly insPath;
  private readonly updIdentityStat;
  private readonly updIdentityMime;
  // walk_seen is a TEMP TABLE, dropped and recreated by every beginWalk() (it must never leak
  // into the published manifest.sqlite, which is a copy of state.sqlite's main
  // file — temp tables live in SQLite's separate temp database, never in the main file, which
  // is exactly why this is implemented as one). Its statements can't be compiled until the
  // table exists, so they're (re)prepared in beginWalk(), not here.
  private insWalkSeen!: ReturnType<Database["query"]>;
  private delPathsNotSeen!: ReturnType<Database["query"]>;
  private readonly insEvent;
  private readonly insGenOpen;
  private readonly updGenClose;
  private readonly delOrphanIdentities;
  private readonly countIdentities;
  private readonly countPaths;
  private readonly existsIdentities;
  private readonly existsPaths;
  private readonly maxGeneration;
  private readonly selScrubSample;
  private readonly dumpIdentitiesStmt;
  private readonly dumpPathsStmt;

  private constructor(
    private readonly db: Database,
    readonly dir: string,
    readonly root: string,
    private readonly log: Logger,
    opts: ManifestOpenOptions,
    private readonly unlock: () => void,
  ) {
    this.statePath = join(dir, STATE_FILENAME);
    this.manifestPath = join(dir, MANIFEST_FILENAME);
    this.batchSize = opts.batchSize ?? DEFAULT_IDENTITY_BATCH_SIZE;
    this.batchIntervalMs = opts.batchIntervalMs ?? DEFAULT_IDENTITY_BATCH_INTERVAL_MS;

    this.selIdentity = db.query<IdentityRow, [bigint, bigint]>(
      "SELECT size, mtime_ns as mtimeNs, blake3, generation, ctime_ns as ctimeNs, btime_ns as btimeNs, mode, mime_claim as mimeClaim " +
        "FROM identities WHERE dev=? AND ino=?",
    );
    this.selPath = db.query<PathRow, [string]>("SELECT dev, ino, generation FROM paths WHERE path=?");
    this.insIdentity = db.query<
      never,
      [bigint, bigint, bigint, bigint, string, number, bigint | null, bigint | null, bigint | null, string | null]
    >(
      "INSERT OR REPLACE INTO identities (dev,ino,size,mtime_ns,blake3,generation,ctime_ns,btime_ns,mode,mime_claim) VALUES (?,?,?,?,?,?,?,?,?,?)",
    );
    this.insPath = db.query<never, [string, bigint, bigint, number]>(
      "INSERT OR REPLACE INTO paths (path,dev,ino,generation) VALUES (?,?,?,?)",
    );
    // Catalog refresh (walk-time, no re-hash): stat facts for a KNOWN identity that drifted or
    // was NULL, and mime_claim backfill for a pre-v3/pre-sniff identity — two separate prepared
    // UPDATEs since one runs unconditionally-when-different and the other only when NULL, and
    // the mime one needs an async head-read the stat one doesn't.
    this.updIdentityStat = db.query<never, [bigint, bigint | null, bigint, bigint, bigint]>(
      "UPDATE identities SET ctime_ns=?, btime_ns=?, mode=? WHERE dev=? AND ino=?",
    );
    this.updIdentityMime = db.query<never, [string, bigint, bigint]>("UPDATE identities SET mime_claim=? WHERE dev=? AND ino=?");
    this.insEvent = db.query<never, [number, string, string, string]>(
      "INSERT INTO events (generation,type,path,detail_json) VALUES (?,?,?,?)",
    );
    this.insGenOpen = db.query<never, [number, string, string, string]>(
      "INSERT INTO generations (generation,mode,scanner,started_at,finished_at,summary_json) VALUES (?,?,?,?,NULL,NULL)",
    );
    this.updGenClose = db.query<never, [string, string, number]>("UPDATE generations SET finished_at=?, summary_json=? WHERE generation=?");
    this.delOrphanIdentities = db.query<never, []>(
      "DELETE FROM identities WHERE NOT EXISTS (SELECT 1 FROM paths p WHERE p.dev=identities.dev AND p.ino=identities.ino)",
    );
    this.countIdentities = db.query<{ c: bigint }, []>("SELECT COUNT(*) as c FROM identities");
    this.countPaths = db.query<{ c: bigint }, []>("SELECT COUNT(*) as c FROM paths");
    this.existsIdentities = db.query<{ e: bigint }, []>("SELECT EXISTS(SELECT 1 FROM identities) as e");
    this.existsPaths = db.query<{ e: bigint }, []>("SELECT EXISTS(SELECT 1 FROM paths) as e");
    this.maxGeneration = db.query<{ g: bigint }, []>("SELECT COALESCE(MAX(generation),0) as g FROM generations");
    this.selScrubSample = db.query<ScrubRow, [number]>(
      `SELECT p.path as path, i.dev as dev, i.ino as ino, i.size as size, i.mtime_ns as mtimeNs, i.blake3 as blake3
       FROM paths p JOIN identities i ON p.dev=i.dev AND p.ino=i.ino
       GROUP BY i.dev, i.ino
       ORDER BY RANDOM() LIMIT ?`,
    );
    this.dumpIdentitiesStmt = db.query<
      {
        dev: bigint;
        ino: bigint;
        size: bigint;
        mtimeNs: bigint;
        blake3: string;
        generation: bigint;
        ctimeNs: bigint | null;
        btimeNs: bigint | null;
        mode: bigint | null;
        mimeClaim: string | null;
      },
      []
    >(
      "SELECT dev, ino, size, mtime_ns as mtimeNs, blake3, generation, ctime_ns as ctimeNs, btime_ns as btimeNs, mode, mime_claim as mimeClaim FROM identities",
    );
    this.dumpPathsStmt = db.query<{ path: string; dev: bigint; ino: bigint; generation: bigint }, []>(
      "SELECT path, dev, ino, generation FROM paths",
    );

    this.generation = Number(this.maxGeneration.get()!.g);
  }

  /** Open (or initialize) `state.sqlite` at `manifestDir`. Cleans up any stale publish `.tmp`. */
  static async open(manifestDir: string, rootAbs: string, log: Logger, opts: ManifestOpenOptions = {}): Promise<Manifest> {
    await mkdir(manifestDir, { recursive: true });
    // one scan writes a manifest's state at a time (lock.ts); a second finds it held and stops
    const unlock = acquireScanLock(manifestDir);
    try {
      return await Manifest.openLocked(manifestDir, rootAbs, log, opts, unlock);
    } catch (e) {
      unlock();
      throw e;
    }
  }

  private static async openLocked(
    manifestDir: string,
    rootAbs: string,
    log: Logger,
    opts: ManifestOpenOptions,
    unlock: () => void,
  ): Promise<Manifest> {
    const statePath = join(manifestDir, STATE_FILENAME);
    const manifestTmpPath = `${join(manifestDir, MANIFEST_FILENAME)}.tmp`;
    await rm(manifestTmpPath, { force: true }).catch(() => {});

    const isNew = !(await exists(statePath));
    const db = new Database(statePath, { create: true, readwrite: true, safeIntegers: true });
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = NORMAL"); // WAL + NORMAL: safe against process kill (our resumability
    // story), not against OS/power loss since the last checkpoint — the standard, deliberate
    // tradeoff for a bulk-write workload; publish()'s explicit checkpoint+fsync is the durability
    // boundary that matters for readers.

    if (isNew) {
      db.run(DDL);
      const now = new Date().toISOString();
      const insMeta = db.query("INSERT INTO meta (key, value) VALUES (?,?)");
      insMeta.run("schema", String(SCHEMA_VERSION));
      insMeta.run("scanner", SCANNER_VERSION);
      insMeta.run("root", rootAbs);
      insMeta.run("created_at", now);
      insMeta.run("host", hostname());
    } else {
      const uv = db.query<{ user_version: bigint }, []>("PRAGMA user_version").get();
      const found = uv ? Number(uv.user_version) : -1;
      if (found === 2) {
        migrateV2ToV3(db);
      } else if (found !== SCHEMA_VERSION) {
        db.close();
        throw new Error(
          `${statePath}: schema mismatch (found user_version=${found}, expected ${SCHEMA_VERSION}) — ` +
            `no migration path from v1 JSONL manifests; see MANIFEST-SCHEMA.md changelog`,
        );
      }
      // a manifest begun before `host` was recorded gains it here: the scanner runs on the host that owns the tree
      db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('host', ?)").run(hostname());
      const rootRow = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key='root'").get();
      if (rootRow && rootRow.value !== rootAbs) {
        log.warn(`manifest root "${rootRow.value}" != requested "${rootAbs}"; paths are relative, proceeding`);
      }
    }

    return new Manifest(db, manifestDir, rootAbs, log, opts, unlock);
  }

  /** True iff neither an identity nor a path has ever been recorded (first run on this root). */
  isEmpty(): boolean {
    return Number(this.existsIdentities.get()!.e) === 0 && Number(this.existsPaths.get()!.e) === 0;
  }

  getIdentity(dev: bigint, ino: bigint): IdentityState | undefined {
    const row = this.selIdentity.get(dev, ino);
    if (!row) return undefined;
    return {
      dev,
      ino,
      size: row.size,
      mtimeNs: row.mtimeNs,
      blake3: row.blake3,
      generation: Number(row.generation),
      ctimeNs: row.ctimeNs,
      btimeNs: row.btimeNs,
      mode: row.mode,
      mimeClaim: row.mimeClaim,
    };
  }

  getPathIdentity(path: string): PathState | undefined {
    const row = this.selPath.get(path);
    if (!row) return undefined;
    return { dev: row.dev, ino: row.ino, generation: Number(row.generation) };
  }

  // ── walk phase: one transaction, committed once at the end of the walk ────────────────

  /** Open runs are never marked complete retroactively. A future walk can confirm
   * their cached results, but only for the entries it actually sees again. */
  interrupted(): Set<number> {
    return new Set(
      this.db
        .query<{ generation: bigint }, []>("SELECT generation FROM generations WHERE finished_at IS NULL")
        .all()
        .map((r) => Number(r.generation)),
    );
  }

  confirmIdentity(dev: bigint, ino: bigint, generation: number): void {
    this.db.run("UPDATE identities SET generation = ? WHERE dev = ? AND ino = ?", [generation, dev, ino]);
  }

  beginWalk(): void {
    this.db.run("DROP TABLE IF EXISTS temp.walk_seen");
    this.db.run("CREATE TEMP TABLE walk_seen (path TEXT PRIMARY KEY) WITHOUT ROWID");
    // (re)prepared each call: the temp table above didn't exist until just now, and gets
    // dropped and recreated on every beginWalk(), so these can't be compiled once at
    // construction time the way the main-schema statements are.
    this.insWalkSeen = this.db.query<never, [string]>("INSERT OR IGNORE INTO walk_seen (path) VALUES (?)");
    this.delPathsNotSeen = this.db.query<never, []>("DELETE FROM paths WHERE path NOT IN (SELECT path FROM walk_seen)");
    this.db.run("BEGIN");
    this.txOpen = true;
  }

  /** Record that `path` was observed this walk (drives deletion reconciliation). File entries only. */
  markSeen(path: string): void {
    this.insWalkSeen.run(path);
  }

  putPath(path: string, dev: bigint, ino: bigint, generation: number): void {
    this.insPath.run(path, dev, ino, generation);
  }

  putSkip(path: string, reason: string, generation: number): void {
    this.insEvent.run(generation, "skip", path, JSON.stringify({ reason }));
  }

  /** Inode-migration heuristic: carry a known blake3 onto a new (dev,ino) at an unchanged
   * (size,mtimeNs). Stat facts (ctimeNs, btimeNs, mode) are the NEW inode's own — freshly
   * stat'd, not carried — but mimeClaim IS carried forward from the old identity: the content
   * is unchanged by definition here, so re-sniffing would be pure waste. */
  putMigratedIdentity(
    dev: bigint,
    ino: bigint,
    size: bigint,
    mtimeNs: bigint,
    blake3: string,
    generation: number,
    ctimeNs: bigint,
    btimeNs: bigint | null,
    mode: bigint,
    mimeClaim: string | null,
  ): void {
    this.insIdentity.run(dev, ino, size, mtimeNs, blake3, generation, ctimeNs, btimeNs, mode, mimeClaim);
  }

  /** Walk-time catalog refresh for a KNOWN (no-rehash) identity: stat facts drifted or were
   * NULL. Must run inside the open walk transaction. */
  updateIdentityStat(dev: bigint, ino: bigint, ctimeNs: bigint, btimeNs: bigint | null, mode: bigint): void {
    this.updIdentityStat.run(ctimeNs, btimeNs, mode, dev, ino);
  }

  /** Walk-time mime_claim backfill for a KNOWN identity whose claim is still NULL (a pre-v3
   * row, or one whose sniff previously came back unrecognized). Must run inside the open walk
   * transaction. */
  updateIdentityMime(dev: bigint, ino: bigint, mimeClaim: string): void {
    this.updIdentityMime.run(mimeClaim, dev, ino);
  }

  /** Drop path rows not seen this walk. Must run inside the open walk transaction, before commitWalk(). */
  reconcileDeletions(): number {
    return this.delPathsNotSeen.run().changes;
  }

  /** A targeted run's deletions: the rows at each listed path, and under it, that this walk did not see. */
  reconcileScopedDeletions(scopes: readonly string[]): number {
    const del = this.db.query<never, [string, string, string]>(
      "DELETE FROM paths WHERE (path = ? OR (path >= ? AND path < ?)) AND path NOT IN (SELECT path FROM walk_seen)",
    );
    let n = 0;
    for (const s of scopes) n += del.run(s, `${s}/`, `${s}0`).changes;
    return n;
  }

  /** How many rows a previous generation wrote that this walk has not seen, at a scope or anywhere: what
   * reconciling would delete of what was there before the run (rows seeded this run do not count). */
  unseenPrior(generation: number, scopes?: readonly string[]): number {
    const base = "SELECT COUNT(*) AS c FROM paths WHERE generation < ? AND path NOT IN (SELECT path FROM walk_seen)";
    if (!scopes) return Number(this.db.query<{ c: bigint }, [number]>(base).get(generation)!.c);
    const q = this.db.query<{ c: bigint }, [number, string, string, string]>(`${base} AND (path = ? OR (path >= ? AND path < ?))`);
    let n = 0;
    for (const s of scopes) n += Number(q.get(generation, s, `${s}/`, `${s}0`)!.c);
    return n;
  }

  /** Path rows in the state, now. */
  pathCount(): number {
    return Number(this.countPaths.get()!.c);
  }

  /** Abandon the walk: nothing it wrote (paths, seeds, catalog refreshes, skips) stays. */
  rollbackWalk(): void {
    if (this.txOpen) this.db.run("ROLLBACK");
    this.txOpen = false;
    this.db.run("DROP TABLE IF EXISTS temp.walk_seen");
  }

  commitWalk(): void {
    this.db.run("COMMIT");
    this.txOpen = false;
    this.db.run("DROP TABLE IF EXISTS temp.walk_seen");
  }

  // ── hash phase: batched transactions (durability window: batchSize rows or batchIntervalMs) ──

  putIdentity(
    dev: bigint,
    ino: bigint,
    size: bigint,
    mtimeNs: bigint,
    blake3: string,
    generation: number,
    ctimeNs: bigint,
    btimeNs: bigint | null,
    mode: bigint,
    mimeClaim: string | null,
  ): void {
    if (!this.txOpen) {
      this.db.run("BEGIN");
      this.txOpen = true;
      this.batchCount = 0;
      this.batchStart = performance.now();
    }
    this.insIdentity.run(dev, ino, size, mtimeNs, blake3, generation, ctimeNs, btimeNs, mode, mimeClaim);
    this.batchCount++;
    if (this.batchCount >= this.batchSize || performance.now() - this.batchStart >= this.batchIntervalMs) {
      this.flushBatch();
    }
  }

  /** Commit whatever's pending in the current identity batch, if any. */
  flushBatch(): void {
    if (this.txOpen) {
      this.db.run("COMMIT");
      this.txOpen = false;
    }
  }

  // ── generation bookkeeping ──────────────────────────────────────────────────────────

  genOpen(mode: ScanMode, generation: number): void {
    this.insGenOpen.run(generation, mode, SCANNER_VERSION, new Date().toISOString());
    if (generation > this.generation) this.generation = generation;
  }

  genClose(summary: ScanSummary): void {
    this.updGenClose.run(new Date().toISOString(), JSON.stringify(summary), summary.generation);
  }

  /** Forget a generation opened and then refused before it wrote anything. */
  genDiscard(generation: number): void {
    this.db.run("DELETE FROM generations WHERE generation = ? AND finished_at IS NULL", [generation]);
  }

  /** The newest generation the state finished, and the newest the published manifest carries. */
  finishedGenerations(): { state: number; published: number } {
    const q = "SELECT COALESCE(MAX(generation), 0) AS g FROM generations WHERE finished_at IS NOT NULL";
    const state = Number(this.db.query<{ g: bigint }, []>(q).get()!.g);
    let published = 0;
    try {
      const pub = new Database(this.manifestPath, { readonly: true, safeIntegers: true });
      try {
        published = Number(pub.query<{ g: bigint }, []>(q).get()!.g);
      } finally {
        pub.close();
      }
    } catch {
      published = 0;
    }
    return { state, published };
  }

  // ── scrub ────────────────────────────────────────────────────────────────────────────

  /** Up to `n` random (identity, representative live path) pairs, picked in SQL — no full-tree JS load. */
  scrubSample(n: number): ScrubRow[] {
    return this.selScrubSample.all(n);
  }

  putScrubCorrupt(
    id: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; blake3: string },
    path: string,
    actual: string,
    generation: number,
  ): void {
    const detail = {
      expected: id.blake3,
      actual,
      size: id.size.toString(),
      mtime_ns: id.mtimeNs.toString(),
      detected_at: new Date().toISOString(),
    };
    this.insEvent.run(generation, "scrub-corrupt", path, JSON.stringify(detail));
  }

  // ── seeding: import identities/paths from another manifest.sqlite ───────────────────────

  /**
   * Import `identities` and `paths` from another manifest.sqlite — a nested child root's
   * published manifest discovered mid-walk, or an explicit `--seed-from` source — into our
   * own state. `INSERT OR IGNORE` on both tables: existing rows always win (both are claims;
   * the stat-tuple check at classify time is what actually disposes a re-hash), so this is
   * idempotent and safe to re-run. `pathPrefix` (POSIX, no trailing slash, "" for none) is
   * prepended to every imported path — a nested child's paths are relative to ITS root, not
   * ours. Imported identity rows are stamped with `generation` (the CURRENT generation, not
   * whatever generation wrote them in the source). Returns the number of identity rows
   * actually adopted (rows that lost the `OR IGNORE` race because we already had them don't
   * count), or `null` if the source was skipped for a schema mismatch.
   *
   * Version check: opens the source read-only first, `PRAGMA user_version` must equal
   * `SCHEMA_VERSION` — **or 2**: a v2 source predates the `identities` table's four catalog
   * columns (ctime_ns/btime_ns/mode/mime_claim), so it's still accepted, just imported with
   * those four columns NULL (the walk's normal backfill/refresh catches such rows up later,
   * same as any other pre-v3 row). Anything else is a real mismatch. `explicit` controls the
   * failure mode on a real mismatch — hard error for `--seed-from` (an operator named this
   * file), warn-and-skip for auto-seed (a big scan must not die because one nested child's
   * manifest is stale).
   *
   * The rows are written inside the open walk transaction (or one of their own when none is
   * open), so a seed commits or is abandoned with the walk it belongs to.
   */
  async seedFrom(sourceManifestPath: string, pathPrefix: string, generation: number, explicit: boolean): Promise<number | null> {
    const srcDb = new Database(sourceManifestPath, { readonly: true, safeIntegers: true });
    let found: number;
    try {
      const uv = srcDb.query<{ user_version: bigint }, []>("PRAGMA user_version").get();
      found = uv ? Number(uv.user_version) : -1;
    } finally {
      srcDb.close();
    }
    if (found !== SCHEMA_VERSION && found !== 2) {
      const msg = `${sourceManifestPath}: schema mismatch (found user_version=${found}, expected ${SCHEMA_VERSION} or 2)`;
      if (explicit) throw new Error(msg);
      this.log.warn(`seed skipped — ${msg}`);
      return null;
    }
    // A v2 source's `identities` table has no catalog columns to select — seed NULL for all
    // four rather than referencing columns that don't exist in that file.
    const identitySelectCols =
      found === 2 ? "NULL, NULL, NULL, NULL" : "ctime_ns AS ctimeNs, btime_ns AS btimeNs, mode, mime_claim AS mimeClaim";

    // Read through a connection of its own and written inside this run's open walk transaction
    // (no ATTACH, which cannot run inside one): a seed is part of the walk, kept when the walk
    // commits and gone when it is abandoned (a dry run, a refused generation).
    const own = !this.txOpen;
    if (own) {
      this.db.run("BEGIN");
      this.txOpen = true;
    }
    const src = new Database(sourceManifestPath, { readonly: true, safeIntegers: true });
    let imported = 0;
    try {
      const insId = this.db.query<
        never,
        [bigint, bigint, bigint, bigint, string, number, bigint | null, bigint | null, bigint | null, string | null]
      >(
        "INSERT OR IGNORE INTO identities (dev,ino,size,mtime_ns,blake3,generation,ctime_ns,btime_ns,mode,mime_claim) VALUES (?,?,?,?,?,?,?,?,?,?)",
      );
      const ids = src
        .query<
          {
            dev: bigint;
            ino: bigint;
            size: bigint;
            mtime_ns: bigint;
            blake3: string;
            ctimeNs: bigint | null;
            btimeNs: bigint | null;
            mode: bigint | null;
            mimeClaim: string | null;
          },
          []
        >(`SELECT dev, ino, size, mtime_ns, blake3, ${identitySelectCols} FROM identities`)
        .iterate();
      for (const r of ids)
        imported += insId.run(r.dev, r.ino, r.size, r.mtime_ns, r.blake3, generation, r.ctimeNs, r.btimeNs, r.mode, r.mimeClaim).changes;
      const insPath = this.db.query<never, [string, bigint, bigint, number]>(
        "INSERT OR IGNORE INTO paths (path,dev,ino,generation) VALUES (?,?,?,?)",
      );
      for (const r of src.query<{ path: string; dev: bigint; ino: bigint }, []>("SELECT path, dev, ino FROM paths").iterate())
        insPath.run(pathPrefix === "" ? r.path : `${pathPrefix}/${r.path}`, r.dev, r.ino, generation);
      if (own) {
        this.db.run("COMMIT");
        this.txOpen = false;
      }
    } catch (e) {
      if (own) {
        this.db.run("ROLLBACK");
        this.txOpen = false;
      }
      throw e;
    } finally {
      src.close();
    }
    return imported;
  }

  // ── compaction ──────────────────────────────────────────────────────────────────────

  /** Drop orphaned identities (zero referencing paths) and VACUUM. Publish is the caller's job. */
  compact(generation: number): { identities: number; paths: number; orphansDropped: number } {
    this.flushBatch(); // defensive: no-op unless called mid-batch
    if (generation > this.generation) this.generation = generation;
    const orphansDropped = this.delOrphanIdentities.run().changes;
    this.db.run("VACUUM");
    return {
      identities: Number(this.countIdentities.get()!.c),
      paths: Number(this.countPaths.get()!.c),
      orphansDropped,
    };
  }

  // ── publish: checkpoint + copy + leave WAL mode + atomic rename ────────────────────────

  /**
   * Unveil the current state as the published manifest: WAL-checkpoint (TRUNCATE) so
   * `state.sqlite`'s main file is self-contained, copy its bytes to `manifest.sqlite.tmp`,
   * mark the copy a rollback-journal database, fsync, rename over `manifest.sqlite`, fsync the
   * directory (best-effort). Call only after a successful `genClose` — an interrupted run
   * must never publish partial work.
   *
   * The copy leaves WAL mode because a WAL-mode file is not a single-file database to its
   * reader: opening one means creating `-wal`/`-shm` beside it, which a read-only connection
   * may not do (it depends on the SQLite build) and a read-only mount never can. A
   * rollback-journal file with no journal opens read-only anywhere, and its reader writes
   * nothing next to it.
   *
   * The journal mode of a database at rest is its header's two file-format version bytes
   * (offsets 18 and 19: 2 for WAL, 1 for a rollback journal). A checkpointed main file with
   * nothing in its WAL is already the whole database, so setting those two bytes is the whole
   * change — done on the bytes, not through a second SQLite connection, so no SQLite build's
   * sidecar handling is involved in what gets published.
   */
  async publish(): Promise<void> {
    this.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    const tmp = `${this.manifestPath}.tmp`;
    await copyFile(this.statePath, tmp);
    const fh = await open(tmp, "r+");
    try {
      const format = Buffer.alloc(2);
      await fh.read(format, 0, 2, 18);
      if (format[0] !== 2 || format[1] !== 2)
        throw new Error(`${tmp}: expected a WAL-mode database header (file-format bytes 2,2), found ${format[0]},${format[1]}`);
      await fh.write(Buffer.from([1, 1]), 0, 2, 18);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, this.manifestPath);
    await fsyncDir(this.dir);
  }

  // ── test/inspection only — never on the hot path; materializes full state into memory ──

  dumpIdentities(): Map<string, IdentityState> {
    const m = new Map<string, IdentityState>();
    for (const r of this.dumpIdentitiesStmt.all()) {
      m.set(identityKey(r.dev, r.ino), {
        dev: r.dev,
        ino: r.ino,
        size: r.size,
        mtimeNs: r.mtimeNs,
        blake3: r.blake3,
        generation: Number(r.generation),
        ctimeNs: r.ctimeNs,
        btimeNs: r.btimeNs,
        mode: r.mode,
        mimeClaim: r.mimeClaim,
      });
    }
    return m;
  }

  dumpPaths(): Map<string, PathState> {
    const m = new Map<string, PathState>();
    for (const r of this.dumpPathsStmt.all()) {
      m.set(r.path, { dev: r.dev, ino: r.ino, generation: Number(r.generation) });
    }
    return m;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────────────

  /** Roll back any open (uncommitted) transaction — this is what makes a simulated/real
   * process kill lose at most the in-flight batch — then close the connection. */
  async close(): Promise<void> {
    if (this.txOpen) {
      try {
        this.db.run("ROLLBACK");
      } catch {
        /* nothing to roll back / connection already unusable */
      }
      this.txOpen = false;
    }
    this.db.close();
    this.unlock();
  }
}
