// resolve.ts — resolution (spec §18.8): a BLAKE3 resolves through whichever route holds it, cheapest first — the
// local store, the other managed stores by declared cost, observed trees, the constituent route (the container
// resolved, then the constituent extracted), then the stores of every base — and every read is verified (§18.1). The first route whose bytes verify wins; if none does, resolution
// fails. Resolution reports the route it took, nested through containers, and every other residence the index knows.
// Custody knows no format: the containers of a hash and the extraction of a constituent are handed in.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, bytesSource } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { openVerifiedFile, readAll, type Sink, type Source, spoolVerified } from "@ath/kit/source.ts";
import type { CustodyIndex } from "./index-db.ts";
import type { Tree } from "./local.ts";

export interface Readable {
  id: string;
  name: string;
  tags: string[];
  paths?(tree: Tree, hash: string): string[];
  stream?(tree: Tree, hash: string, sink: Sink, signal?: AbortSignal): Promise<boolean>;
  get(tree: Tree, hash: string): Promise<Uint8Array | null>;
}

export interface ResolveDeps {
  /** The stores to try before the constituent route, cheapest first. */
  stores: Readable[];
  /** The stores to try after it: the bases' (§18.8.1). */
  later?: Readable[];
  /** The held containers that list `hash`, with its path in each. */
  containersOf(hash: string): Iterable<{ container: string; path: string }>;
  /** A constituent's bytes, decoded from its container's bytes; null when the container has no such path. */
  extract(container: Uint8Array, containerHash: string, path: string): Promise<Uint8Array | null>;
  extractTo?(container: ByteSource, containerHash: string, path: string, sink: Sink): Promise<boolean>;
  index?: CustodyIndex;
  /** A bad direct copy does not disqualify a different parent on the same volume. */
  avoid?: { store: string; hash: string };
}

export interface Trace {
  hash: string;
  route: "store" | "constituent";
  store?: { id: string; name: string; tags: string[] };
  within?: { path: string; container: Trace };
  /** Every residence the index knows, besides the route taken. */
  also: { store: string; state: string; verified_at: string | null }[];
}

export interface Resolved {
  bytes: Uint8Array;
  trace: Trace;
}

export interface Opened {
  source: Source;
  trace: Trace;
}

async function memory(bytes: Uint8Array | null, hash: string, signal?: AbortSignal): Promise<Source | null> {
  if (!bytes) return null;
  const copy = new Uint8Array(bytes);
  if ((await blake3Hex(copy)) !== hash) throw new AthError("CONFLICT", "its copy does not verify");
  const src = bytesSource(copy);
  let closed = false;
  return {
    size: src.size,
    read(at, n) {
      signal?.throwIfAborted();
      if (closed || !Number.isSafeInteger(at) || !Number.isSafeInteger(n) || at < 0 || n < 0 || at > src.size - n)
        throw new AthError("CONFLICT", "invalid verified read");
      return src.read(at, n).slice();
    },
    close() {
      closed = true;
    },
  };
}

/** Caller owns the returned source. Verify every direct copy and every constituent before publishing it. */
export async function resolveSource(
  hash: string,
  deps: ResolveDeps,
  tree: Tree = "artifacts",
  signal?: AbortSignal,
  seen = new Set<string>(),
): Promise<Opened> {
  signal?.throwIfAborted();
  if (seen.size >= 32) throw new AthError("CONFLICT", "container nesting exceeds the 32-level read limit");
  seen.add(hash);
  const tried: string[] = [];
  const also = (taken?: string) =>
    (deps.index?.copies(hash) ?? [])
      .filter((c) => c.store !== taken)
      .map((c) => ({ store: c.store, state: c.state, verified_at: c.verified_at }));
  const failure = (route: string, e: unknown) => {
    signal?.throwIfAborted();
    tried.push(`${route}: ${(e as Error).message.split("\n")[0]}`);
  };
  const fromStores = async (stores: readonly Readable[]): Promise<Opened | null> => {
    for (const s of stores) {
      if (deps.avoid?.store === s.id && deps.avoid.hash === hash) continue;
      signal?.throwIfAborted();
      const trace: Trace = { hash, route: "store", store: { id: s.id, name: s.name, tags: s.tags }, also: also(s.id) };
      try {
        if (s.paths) {
          for (const p of s.paths(tree, hash)) {
            try {
              return { source: await openVerifiedFile(p, hash, signal), trace };
            } catch (e) {
              failure(s.name, e);
            }
          }
          continue;
        }
        const source = s.stream
          ? await spoolVerified(hash, (sink) => s.stream!(tree, hash, sink, signal), signal)
          : await memory(await s.get(tree, hash), hash, signal);
        if (source) return { source, trace };
      } catch (e) {
        failure(s.name, e);
      }
    }
    return null;
  };
  const direct = await fromStores(deps.stores);
  if (direct) return direct;
  for (const c of tree === "artifacts" ? deps.containersOf(hash) : []) {
    if (seen.has(c.container)) continue;
    const route = `path=${c.path} in ${c.container}`;
    let outer: Opened | undefined;
    try {
      const parent = await resolveSource(c.container, deps, "artifacts", signal, new Set(seen));
      outer = parent;
      const source = deps.extractTo
        ? await spoolVerified(hash, (sink) => deps.extractTo!(parent.source, c.container, c.path, sink), signal)
        : await memory(await deps.extract(readAll(parent.source), c.container, c.path), hash, signal);
      if (!source) {
        tried.push(`${route}: the constituent does not verify`);
        continue;
      }
      return { source, trace: { hash, route: "constituent", within: { path: c.path, container: parent.trace }, also: also() } };
    } catch (e) {
      failure(route, e);
    } finally {
      outer?.source.close();
    }
  }
  const later = await fromStores(deps.later ?? []);
  if (later) return later;
  throw new AthError("NOT_FOUND", `no route resolves ${hash}${tried.length ? `:\n  ${tried.join("\n  ")}` : ""}`, { tried });
}

/** Small-buffer compatibility. Reading a range never needs this conversion. */
export async function resolveHash(
  hash: string,
  deps: ResolveDeps,
  tree: Tree = "artifacts",
  seen: Set<string> = new Set(),
): Promise<Resolved> {
  const { source, trace } = await resolveSource(hash, deps, tree, undefined, seen);
  try {
    return { bytes: readAll(source), trace };
  } finally {
    source.close();
  }
}

/** The trace in the shape §18.8.2 prints it. */
export function traceLines(t: Trace, ind = ""): string[] {
  const head =
    t.route === "store"
      ? `${ind}${t.hash}  ← store ${t.store!.name} [${t.store!.tags.join(", ")}]`
      : `${ind}${t.hash}  ← path=${t.within!.path} in ${t.within!.container.hash}`;
  const out = [head];
  if (t.within)
    out.push(...traceLines(t.within.container, `${ind}    `).map((l, i) => (i === 0 ? l.replace(`${ind}    `, `${ind}    ← `) : l)));
  if (t.also.length)
    out.push(`${ind}   also: ${t.also.map((a) => `${a.store} ${a.state}${a.verified_at ? ` ${a.verified_at}` : ""}`).join(" · ")}`);
  return out;
}
