// Named locks (§19.3). A process can legitimately spend hours streaming one file.
// Only release or process death ends ownership. No timeout can identify a dead writer.
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AthError } from "./errors.ts";
import { writeAtomic } from "./fs.ts";
import { LOCK_SCOPES, type LockScope } from "./types.ts";

export interface Held {
  release(): void;
}
export interface IndexWriter extends Held {
  enter(state: string): Held;
}

function busy(scope: LockScope, p: string) {
  return new AthError(
    "BUSY",
    `the ${scope} lock is held (${p}); try again${scope === "index" ? ". While athd runs, omit --now for forwarded writes and stop athd before local maintenance" : ""}`,
  );
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Compatibility with a daemon started by a client that predates the lifetime lock. */
export function pidAlive(file: string): number | null {
  let value: string;
  try {
    value = readFileSync(file, "utf8").trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const n = Number(value);
  return /^\d+$/.test(value) && n > 1 && alive(n) ? n : null;
}

// A dedicated empty SQLite file provides a crash-safe OS lock on every supported host.
// It holds no data and is never unlinked. The adjacent diagnostic marker remains
// visible to earlier clients and can be replaced only while the OS lock is held.
function take(state: string, scope: LockScope, now: Date, pid: number): Held {
  const dir = join(state, "locks");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = join(dir, `${scope}.lock`);
  const guard = new Database(`${p}.sqlite`, { create: true });
  try {
    guard.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE;");
    let prior: { pid?: number; guard?: string } | undefined;
    try {
      prior = JSON.parse(readFileSync(p, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw busy(scope, p);
    }
    if (prior && prior.guard !== "sqlite" && (typeof prior.pid !== "number" || alive(prior.pid))) throw busy(scope, p);
    const marker = JSON.stringify({ guard: "sqlite", pid, since: now.toISOString() });
    writeAtomic(p, marker, 0o600);
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        try {
          if (readFileSync(p, "utf8") === marker) rmSync(p, { force: true });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        } finally {
          guard.close();
        }
      },
    };
  } catch (e) {
    guard.close();
    const code = (e as { code?: string }).code;
    if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") throw busy(scope, p);
    throw e;
  }
}

// Only the daemon's two in-process invocation paths receive this handle. It is
// never an argument, a caller attribute or a request header. A job and a request
// cannot overlap. Stopping hands the lock back after the final borrower finishes.
export function claimIndexWriter(state: string): IndexWriter {
  const held = take(state, "index", new Date(), process.pid);
  let active = true;
  let borrowed = false;
  return {
    enter(dir) {
      if (!active || borrowed || dir !== state) throw busy("index", state);
      borrowed = true;
      let done = false;
      return {
        release() {
          if (done) return;
          done = true;
          borrowed = false;
          if (!active) held.release();
        },
      };
    },
    release() {
      active = false;
      if (!borrowed) held.release();
    },
  };
}

/** Take scopes in the same order on every path, including a daemon request. */
export function acquireLocks(
  dirOf: (s: LockScope) => string,
  scopes: readonly LockScope[],
  now: Date,
  pid = process.pid,
  writer?: IndexWriter,
  runtime?: string,
): Held {
  const taken: Held[] = [];
  const release = () => {
    const errors: unknown[] = [];
    while (taken.length) {
      try {
        taken.pop()!.release();
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length) throw errors[0];
  };
  try {
    for (const scope of LOCK_SCOPES.filter((s) => scopes.includes(s))) {
      const dir = dirOf(scope);
      taken.push(scope === "index" && writer ? writer.enter(dir) : take(dir, scope, now, pid));
      if (scope === "index" && !writer && runtime && pidAlive(join(runtime, "athd.pid")) !== null) throw busy("index", dir);
    }
    return { release };
  } catch (e) {
    release();
    throw e;
  }
}
