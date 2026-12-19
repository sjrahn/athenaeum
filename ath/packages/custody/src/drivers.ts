// drivers.ts — how a store is reached (spec §18.3): `capabilities`; `inventory()` — what is present, with sizes; `has`;
// `get`; `put`; `remove`; `stat` — used and free space where it can tell. A managed store's driver puts under a
// temporary name and renames once the hash is verified. `local` is a directory on this host; `rclone` is any backend
// rclone reaches. An observed tree is read by path and inventoried through the scanner's published manifest (§18.5).
// A transfer keeps within the bandwidth the access file grants the store on this host.
import { Database } from "bun:sqlite";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { AthError } from "@ath/kit/errors.ts";
import { fsyncDir, tempBeside, writeTemp } from "@ath/kit/fs.ts";
import { blake3File, blake3Hex, blake3Stream } from "@ath/kit/hash.ts";
import { openVerifiedFile, type Sink, type Source, writeRange } from "@ath/kit/source.ts";
import { existingCopy, type Tree } from "./local.ts";
import type { Access, StoreDecl } from "./stores.ts";

export interface Present {
  tree: Tree;
  hash: string;
  size: number;
}

export interface ObservedFile {
  path: string;
  hash: string;
  size: number;
  mtime: string;
  birth: string | null;
  generation: number;
}

/** What an observed tree's published manifest says of itself: the scanner and host that wrote it, and when each
 * generation finished. */
export interface ManifestInfo {
  scanner: string;
  host: string | null;
  root: string;
  generation: number;
  finished: Map<number, string>;
}

export interface Driver {
  decl: StoreDecl;
  capabilities: string[];
  inventory(): Promise<Present[]>;
  has(tree: Tree, hash: string): Promise<boolean>;
  get(tree: Tree, hash: string): Promise<Uint8Array | null>;
  stream?(tree: Tree, hash: string, sink: Sink, signal?: AbortSignal): Promise<boolean>;
  /** Hash a copy where it lies, as it is read — an artifact may be larger than one buffer holds: its size and whether
   * it is still its hash, or null when the store holds no copy. A driver without it is verified through `get`. */
  verify?(tree: Tree, hash: string): Promise<{ ok: boolean; size: number } | null>;
  put(tree: Tree, hash: string, bytes: Uint8Array): Promise<void>;
  /** Place a copy from a file on this host, never holding it whole: a clone where the filesystem makes one, else a
   * streamed copy; verified as it is read before it takes its name. Returns how it was made. */
  putFile?(tree: Tree, hash: string, src: string): Promise<"reflink" | "copy">;
  /** Where on this host the store keeps its copy, when it keeps one as a file here. */
  pathOf?(tree: Tree, hash: string): string | null;
  /** Only the evictable local cache may replace a corrupt copy after full verification. */
  restoreLocal?(tree: Tree, hash: string, source: Source): Promise<void>;
  remove(tree: Tree, hash: string): Promise<void>;
  stat(): Promise<{ used?: number; free?: number }>;
  /** Whether the store answers now: its mark is where the access file says (a disk plugged in, a remote reached). */
  available(): Promise<boolean>;
  /** An observed tree's files, from the scanner's manifest, read a row at a time. */
  observed?(): Iterable<ObservedFile>;
  /** A new publication, even with a reused generation number, has a new stamp. */
  observedStamp?(): string | null;
  observedPaths?(hash: string): string[];
  /** An observed tree's root on this host, for links. */
  root?: string;
  manifest?(): ManifestInfo | null;
}

const TREES: Tree[] = ["artifacts", "testimony"];

/** Hold a transfer of `bytes` that began at `t0` (ms) until it has taken no more than `limit` bytes per second. */
export async function pace(
  bytes: number,
  t0: number,
  limit: number | undefined,
  sleep: (ms: number) => Promise<unknown> = (ms) => Bun.sleep(ms),
): Promise<void> {
  if (!limit) return;
  const owed = (bytes / limit) * 1000 - (performance.now() - t0);
  if (owed > 0) await sleep(owed);
}

function isStore(decl: StoreDecl, text: string): boolean {
  try {
    const mark = Bun.YAML.parse(text) as { id?: string; role?: string };
    return mark?.id === decl.id && (mark.role === undefined || mark.role === decl.role);
  } catch {
    return false;
  }
}

export function localDriver(decl: StoreDecl, root: string, bwlimit?: number): Driver {
  if (decl.role === "observed") return observedDriver(decl, root);
  const mounted = () => {
    try {
      return isStore(decl, readFileSync(join(root, "store.yaml"), "utf8"));
    } catch {
      return false;
    }
  };
  const requireMounted = () => {
    if (!mounted())
      throw new AthError("EXTERNAL", `${decl.name}: no store with the declared identity at ${root} (unplugged, unmounted or moved)`);
  };
  const path = (t: Tree, h: string) => {
    requireMounted();
    return join(root, t, h.slice(0, 2), h);
  };
  return {
    decl,
    capabilities: ["inventory", "get", "put", "remove", "stat"],
    available: async () => mounted(),
    async inventory() {
      // an unmounted disk leaves an empty mountpoint: without the store's mark nothing is read, so nothing reads as lost
      requireMounted();
      const out: Present[] = [];
      for (const t of TREES) {
        const dir = join(root, t);
        if (!existsSync(dir)) continue;
        for (const shard of readdirSync(dir, { withFileTypes: true })) {
          if (!shard.isDirectory() || !/^[0-9a-f]{2}$/.test(shard.name)) continue;
          for (const entry of readdirSync(join(dir, shard.name), { withFileTypes: true })) {
            const h = entry.name;
            if (!/^[0-9a-f]{64}$/.test(h)) continue;
            if (!entry.isFile() || !h.startsWith(shard.name))
              throw new AthError("CONFLICT", `${decl.name}: invalid managed placement for ${h}`);
            out.push({ tree: t, hash: h, size: statSync(join(dir, shard.name, h)).size });
          }
        }
      }
      requireMounted();
      return out;
    },
    has: async (t, h) => existsSync(path(t, h)),
    async get(t, h) {
      const p = path(t, h);
      if (!existsSync(p)) return null;
      const t0 = performance.now();
      const b = new Uint8Array(readFileSync(p));
      await pace(b.length, t0, bwlimit);
      return b;
    },
    async verify(t, h) {
      const p = path(t, h);
      if (!existsSync(p)) return null;
      const t0 = performance.now();
      const r = await blake3File(p);
      await pace(r.bytes, t0, bwlimit);
      return { ok: r.blake3 === h, size: r.bytes };
    },
    async put(t, h, bytes) {
      const p = path(t, h);
      if ((await blake3Hex(bytes)) !== h) throw new AthError("CONFLICT", `bytes hash otherwise than ${h}`);
      if (await existingCopy(p, h)) return;
      requireMounted();
      const t0 = performance.now();
      const tmp = writeTemp(p, bytes, 0o444);
      try {
        await pace(bytes.length, t0, bwlimit);
        requireMounted();
        if ((await blake3File(tmp)).blake3 !== h)
          throw new AthError("EXTERNAL", `the copy of ${h} in ${decl.name} did not verify as written`);
        if (await existingCopy(p, h)) return;
        requireMounted();
        renameSync(tmp, p);
        fsyncDir(dirname(p));
      } finally {
        if (mounted()) rmSync(tmp, { force: true });
      }
    },
    pathOf: (t, h) => {
      if (!mounted()) return null;
      const p = path(t, h);
      return existsSync(p) ? p : null;
    },
    async putFile(t, h, src) {
      const p = path(t, h);
      if (await existingCopy(p, h)) return "copy";
      requireMounted();
      mkdirSync(dirname(p), { recursive: true });
      const tmp = tempBeside(p);
      try {
        const t0 = performance.now();
        let how: "reflink" | "copy" = "reflink";
        try {
          copyFileSync(src, tmp, constants.COPYFILE_FICLONE_FORCE);
        } catch {
          rmSync(tmp, { force: true });
          copyFileSync(src, tmp);
          how = "copy";
        }
        chmodSync(tmp, 0o444);
        const r = await blake3File(tmp);
        if (how === "copy") await pace(r.bytes, t0, bwlimit);
        if (r.blake3 !== h) {
          throw new AthError("EXTERNAL", `the copy of ${h} in ${decl.name} did not verify as written`);
        }
        if (await existingCopy(p, h)) return "copy";
        requireMounted();
        renameSync(tmp, p);
        fsyncDir(dirname(p));
        return how;
      } finally {
        if (mounted()) rmSync(tmp, { force: true });
      }
    },
    ...(decl.name === "local" && decl.tags.includes("local")
      ? {
          async restoreLocal(t: Tree, h: string, source: Source) {
            const p = path(t, h);
            const tmp = tempBeside(p);
            try {
              writeRange(tmp, source);
              chmodSync(tmp, 0o444);
              const verified = await openVerifiedFile(tmp, h);
              verified.close();
              requireMounted();
              renameSync(tmp, p);
              fsyncDir(dirname(p));
            } finally {
              if (mounted()) rmSync(tmp, { force: true });
            }
          },
        }
      : {}),
    remove: async (t, h) => rmSync(path(t, h), { force: true }),
    async stat() {
      try {
        const s = statfsSync(root);
        return { free: s.bavail * s.bsize, used: (s.blocks - s.bfree) * s.bsize };
      } catch {
        return {};
      }
    },
  };
}

/** An observed tree: its files keep their own paths; the scanner's `manifest.sqlite` says what each hashes to. */
export function observedDriver(decl: StoreDecl, root: string): Driver {
  const manifest = join(root, ".athenaeum", "manifest.sqlite");
  const stamp = (): string | null => {
    try {
      if (!isStore(decl, readFileSync(join(root, ".athenaeum", "store.yaml"), "utf8"))) return null;
      const f = statSync(manifest, { bigint: true });
      return f.isFile() && f.size > 0n ? [f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join(":") : null;
    } catch {
      return null;
    }
  };
  const safePath = (path: string) => {
    if (path.includes("\0") || path.split("/").some((p) => p === "" || p === "." || p === "..") || path.split("/")[0] === ".athenaeum")
      throw new AthError("EXTERNAL", `${decl.name}: invalid relative path in scanner manifest`);
    return path;
  };
  // the manifest is the scanner's own versioned contract (§18.5.1): a schema this reader does not know fails closed
  const open = () => {
    const db = new Database(manifest, { readonly: true, safeIntegers: true });
    const v = Number(db.query<{ user_version: bigint }, []>("PRAGMA user_version").get()?.user_version ?? 0);
    if (v !== 2 && v !== 3) {
      db.close();
      throw new AthError("CONFIG", `${manifest}: manifest schema ${v}; this reader knows 2 and 3`);
    }
    return { db, v };
  };
  const info = (): ManifestInfo | null => {
    if (!stamp()) return null;
    const { db } = open();
    try {
      const meta = new Map(
        db
          .query<{ key: string; value: string }, []>("SELECT key, value FROM meta")
          .all()
          .map((r) => [r.key, r.value]),
      );
      const gens = db
        .query<{ generation: bigint; finished_at: string | null; scanner: string }, []>(
          "SELECT generation, finished_at, scanner FROM generations ORDER BY generation",
        )
        .all();
      if (!gens.at(-1)?.finished_at) throw new AthError("EXTERNAL", `${decl.name}: scanner has no complete publication`);
      const done = gens.filter((g) => g.finished_at !== null);
      const second = (iso: string) => `${iso.slice(0, 19)}Z`;
      return {
        scanner: done.at(-1)?.scanner ?? meta.get("scanner") ?? "unknown",
        host: meta.get("host") ?? null,
        root: meta.get("root") ?? root,
        generation: Number(done.at(-1)?.generation ?? 0n),
        finished: new Map(done.map((g) => [Number(g.generation), second(g.finished_at!)])),
      };
    } finally {
      db.close();
    }
  };
  // a tree of millions of files is never held whole: rows stream from the manifest, and a hash is looked up by its index
  const iso = (ns: bigint) => `${new Date(Number(ns / 1000000n)).toISOString().slice(0, 19)}Z`;
  const from = `FROM paths p JOIN identities i ON i.dev = p.dev AND i.ino = p.ino
        JOIN generations gp ON gp.generation=p.generation AND gp.finished_at IS NOT NULL
        JOIN generations gi ON gi.generation=i.generation AND gi.finished_at IS NOT NULL`;
  function* files(): Generator<ObservedFile> {
    if (!stamp()) throw new AthError("EXTERNAL", `${decl.name}: unavailable scanner manifest or store identity mismatch`);
    const { db, v } = open();
    try {
      const rows = db
        .query<{ path: string; blake3: string; size: bigint; mtime_ns: bigint; btime_ns: bigint | null; generation: bigint }, []>(
          `SELECT p.path, i.blake3, i.size, i.mtime_ns, ${v === 3 ? "i.btime_ns" : "NULL AS btime_ns"}, i.generation ${from} ORDER BY p.path`,
        )
        .iterate();
      for (const r of rows) {
        if (!/^[a-f0-9]{64}$/.test(r.blake3) || r.size < 0n || !Number.isSafeInteger(Number(r.size)))
          throw new AthError("EXTERNAL", `${decl.name}: invalid identity in scanner manifest`);
        yield {
          path: safePath(r.path),
          hash: r.blake3,
          size: Number(r.size),
          mtime: iso(r.mtime_ns),
          birth: r.btime_ns === null ? null : iso(r.btime_ns),
          generation: Number(r.generation),
        };
      }
    } finally {
      db.close();
    }
  }
  const pathsOf = (hash: string): string[] => {
    if (!stamp()) return [];
    const { db } = open();
    try {
      return db
        .query<{ path: string }, [string]>(`SELECT p.path ${from} WHERE i.blake3 = ? ORDER BY p.path`)
        .all(hash)
        .map((r) => join(root, safePath(r.path)))
        .filter((p) => {
          try {
            // The scanner never follows symlinks. An untrusted replacement can't redirect a read out of the tree.
            return realpathSync(p).startsWith(realpathSync(root) + sep);
          } catch {
            return false;
          }
        });
    } finally {
      db.close();
    }
  };
  return {
    decl,
    root,
    capabilities: ["inventory", "get", "stat"],
    available: async () => stamp() !== null,
    observedStamp: stamp,
    observedPaths: pathsOf,
    async inventory() {
      const seen = new Map<string, Present>();
      for (const f of files()) if (!seen.has(f.hash)) seen.set(f.hash, { tree: "artifacts", hash: f.hash, size: f.size });
      return [...seen.values()];
    },
    has: async (t, h) => t === "artifacts" && pathsOf(h).length > 0,
    async get(t, h) {
      if (t !== "artifacts") return null;
      for (const p of pathsOf(h)) {
        if (!existsSync(p)) continue;
        const b = new Uint8Array(readFileSync(p));
        if ((await blake3Hex(b)) === h) return b;
      }
      return null;
    },
    pathOf(t, h) {
      if (t !== "artifacts") return null;
      for (const p of pathsOf(h)) if (existsSync(p)) return p;
      return null;
    },
    async verify(t, h) {
      if (t !== "artifacts") return null;
      for (const p of pathsOf(h)) {
        if (!existsSync(p)) continue;
        const r = await blake3File(p);
        if (r.blake3 === h) return { ok: true, size: r.bytes };
      }
      return null;
    },
    put: async () => {
      throw new AthError("CONFLICT", `${decl.name} is an observed tree: custody reads it and never writes it`);
    },
    remove: async () => {
      throw new AthError("CONFLICT", `${decl.name} is an observed tree: custody never removes from it`);
    },
    stat: async () => ({}),
    observed: files,
    manifest: info,
  };
}

/** rclone: every backend it reaches. The remote root holds `artifacts/` and `testimony/` as the local store does.
 * rclone runs as a child the event loop waits on, so a long transfer never stalls a daemon serving its socket. */
export function rcloneDriver(decl: StoreDecl, remote: string, bin = "rclone", bwlimit?: number): Driver {
  const run = async (args: string[], stdin?: Uint8Array) => {
    const exe = Bun.which(bin, { PATH: process.env.PATH ?? "" });
    if (!exe) throw new AthError("EXTERNAL", `${bin} is not on PATH; ${decl.name} is reached through it`);
    const limit = bwlimit && ["rcat", "cat", "copyto"].includes(args[0]!) ? [`--bwlimit=${Math.max(1, Math.floor(bwlimit / 1024))}K`] : [];
    const p = Bun.spawn([exe, args[0]!, ...limit, ...args.slice(1)], {
      stdin: stdin ? new Blob([stdin as unknown as ArrayBuffer]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).text(), p.exited]);
    return { ok: code === 0, code, out, err: err.trim() };
  };
  const at = (t: Tree, h: string) => `${remote.replace(/\/$/, "")}/${t}/${h.slice(0, 2)}/${h}`;
  const cat = async (target: string, sink: Sink, signal?: AbortSignal): Promise<boolean> => {
    signal?.throwIfAborted();
    const exe = Bun.which(bin, { PATH: process.env.PATH ?? "" });
    if (!exe) throw new AthError("EXTERNAL", `${bin} is not on PATH; ${decl.name} is reached through it`);
    const limit = bwlimit ? [`--bwlimit=${Math.max(1, Math.floor(bwlimit / 1024))}K`] : [];
    const p = Bun.spawn([exe, "cat", ...limit, target], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env });
    const stop = () => {
      if (p.exitCode === null) p.kill();
    };
    signal?.addEventListener("abort", stop, { once: true });
    const err = (async () => {
      for await (const _chunk of p.stderr) {
        /* drain without retaining remote output */
      }
    })();
    try {
      for await (const chunk of p.stdout) {
        signal?.throwIfAborted();
        sink(chunk);
      }
      const code = await p.exited;
      signal?.throwIfAborted();
      return code === 0;
    } catch (e) {
      stop();
      throw e;
    } finally {
      signal?.removeEventListener("abort", stop);
      await Promise.allSettled([p.exited, err]);
    }
  };
  const catHash = async (target: string) => {
    const h = await blake3Stream();
    let n = 0;
    const ok = await cat(target, (b) => {
      h.update(b);
      n += b.byteLength;
    });
    return ok ? { blake3: h.digest(), bytes: n } : null;
  };
  const base = remote.replace(/\/$/, "");
  const mounted = async () => {
    const marker = await run(["cat", `${base}/store.yaml`]).catch(() => null);
    return !!marker?.ok && isStore(decl, new TextDecoder().decode(marker.out));
  };
  const requireMounted = async () => {
    if (!(await mounted())) throw new AthError("EXTERNAL", `${decl.name}: remote unavailable or store identity mismatch`);
  };
  const listing = async (args: string[]) => {
    const r = await run(["lsjson", ...args]);
    if (r.code === 3 || r.code === 4) {
      await requireMounted();
      return [];
    }
    if (!r.ok) throw new AthError("EXTERNAL", `cannot list ${decl.name}`);
    const items = JSON.parse(new TextDecoder().decode(r.out));
    if (!Array.isArray(items)) throw new AthError("EXTERNAL", `invalid inventory from ${decl.name}`);
    return items as { Name: string; Path: string; Size: number }[];
  };
  const has = async (t: Tree, h: string) => {
    await requireMounted();
    return (await listing([at(t, h)])).some((entry) => entry.Name === h);
  };
  const upload = async (t: Tree, h: string, send: (tmp: string) => ReturnType<typeof run>) => {
    const dest = at(t, h);
    if (await has(t, h)) {
      const prior = await catHash(dest);
      if (prior?.blake3 !== h) throw new AthError("CONFLICT", `existing copy in ${decl.name} failed verification`);
      return;
    }
    const tmp = `${dest}.${crypto.randomUUID()}.tmp`;
    let published = false;
    try {
      if (!(await send(tmp)).ok) throw new AthError("EXTERNAL", `cannot transfer to ${decl.name}`);
      const back = await catHash(tmp);
      if (back?.blake3 !== h) throw new AthError("EXTERNAL", `the copy of ${h} in ${decl.name} did not verify as written`);
      await requireMounted();
      const mv = await run(["moveto", tmp, dest]);
      if (!mv.ok) throw new AthError("EXTERNAL", `cannot publish a verified copy in ${decl.name}`);
      published = true;
    } finally {
      if (!published && (await mounted())) await run(["deletefile", tmp]).catch(() => null);
    }
  };
  return {
    decl,
    async stream(t, h, sink, signal) {
      await requireMounted();
      return cat(at(t, h), sink, signal);
    },
    capabilities: ["inventory", "get", "put", "remove", "stat"],
    available: mounted,
    async inventory() {
      await requireMounted();
      const out: Present[] = [];
      for (const t of TREES) {
        for (const e of await listing(["-R", "--files-only", `${base}/${t}`])) {
          if (!/^[0-9a-f]{64}$/.test(e.Name)) continue;
          if (e.Path !== `${e.Name.slice(0, 2)}/${e.Name}` || !Number.isSafeInteger(e.Size) || e.Size < 0)
            throw new AthError("CONFLICT", `${decl.name}: invalid managed placement for ${e.Name}`);
          out.push({ tree: t, hash: e.Name, size: e.Size });
        }
      }
      await requireMounted();
      return out;
    },
    has,
    async get(t, h) {
      await requireMounted();
      const r = await run(["cat", at(t, h)]);
      if (r.ok) return r.out;
      if (r.code === 3 || r.code === 4) {
        await requireMounted();
        return null;
      }
      throw new AthError("EXTERNAL", `cannot read from ${decl.name}`);
    },
    async put(t, h, bytes) {
      if ((await blake3Hex(bytes)) !== h) throw new AthError("CONFLICT", `bytes hash otherwise than ${h}`);
      await upload(t, h, (tmp) => run(["rcat", tmp], bytes));
    },
    async verify(t, h) {
      if (!(await has(t, h))) return null;
      const r = await catHash(at(t, h));
      if (!r) throw new AthError("EXTERNAL", `cannot verify a listed copy in ${decl.name}`);
      return { ok: r.blake3 === h, size: r.bytes };
    },
    async putFile(t, h, src) {
      await upload(t, h, (tmp) => run(["copyto", src, tmp]));
      return "copy";
    },
    async remove(t, h) {
      await requireMounted();
      const r = await run(["deletefile", at(t, h)]);
      if (!r.ok) throw new AthError("EXTERNAL", `rclone deletefile in ${decl.name}: ${r.err}`);
    },
    async stat() {
      const r = await run(["about", "--json", remote]).catch(() => null);
      if (!r) return {};
      if (!r.ok) return {};
      const j = JSON.parse(new TextDecoder().decode(r.out)) as { used?: number; free?: number };
      return { ...(j.used !== undefined ? { used: j.used } : {}), ...(j.free !== undefined ? { free: j.free } : {}) };
    },
  };
}

/** A store's driver on this host, or null when the access file says nothing of it (the store is unavailable here). A
 * store declaring client encryption is never reached by this tool, which does not encrypt: it writes no plaintext
 * there. */
export function driverFor(decl: StoreDecl, access: Access | undefined): Driver | null {
  if (!access || decl.encryption === "client") return null;
  if (decl.driver === "local") return access.path ? localDriver(decl, access.path, access.bwlimit) : null;
  return access.remote ? rcloneDriver(decl, access.remote, "rclone", access.bwlimit) : null;
}
