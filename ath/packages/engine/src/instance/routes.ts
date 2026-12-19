// Derived reverse lookup (§12). Cache the original constituent trees by shard. An entry never supplies
// artifact bytes, statements or testimony. A missing, damaged, or stale shard is rebuilt on demand.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "@ath/kit/fs.ts";
import { sha256Hex } from "@ath/kit/hash.ts";
import type { Instance } from "./instance.ts";

type Item = [string, unknown[]];
const tracked = new WeakMap<Instance, { dir: string; stamps: Record<string, { stamp: string }> }>();
const max = 128 * 1024 * 1024;

export function cacheRoutes(i: Instance, dir: string, stamps: Record<string, { stamp: string }>) {
  tracked.set(i, { dir, stamps });
}
export function invalidateRoutes(i: Instance) {
  tracked.delete(i);
}

function load(file: string, id: string): Item[] | undefined {
  try {
    const n = statSync(file, { throwIfNoEntry: false })?.size;
    if (!n || n > max || n < 132) return;
    const buf = readFileSync(file);
    if (buf.subarray(0, 64).toString() !== id) return;
    const body = buf.subarray(130);
    if (sha256Hex(body) !== buf.subarray(65, 129).toString()) return;
    const items: unknown = JSON.parse(body.toString());
    if (Array.isArray(items) && items.every((x) => Array.isArray(x) && typeof x[0] === "string" && Array.isArray(x[1])))
      return items as Item[];
  } catch {
    /* read from records */
  }
}

export function visitConstituents(
  i: Instance,
  held: Iterable<string>,
  members: (hash: string) => unknown,
  accept: (hash: string, items: unknown[]) => void,
) {
  const cache = tracked.get(i);
  if (!cache) {
    for (const h of held) {
      const cs = members(h);
      if (Array.isArray(cs)) accept(h, cs);
    }
    return;
  }
  const groups = new Map<string, string[]>();
  for (const h of held) {
    const key = h.slice(0, 2);
    let g = groups.get(key);
    if (!g) {
      g = [];
      groups.set(key, g);
    }
    g.push(h);
  }
  for (const [key, hashes] of groups) {
    const file = join(cache.dir, `${key}.json`);
    const id = sha256Hex(Buffer.from(hashes.map((h) => h + cache.stamps[h]?.stamp).join("\n")));
    let group = load(file, id);
    if (!group) {
      group = [];
      for (const h of hashes) {
        const cs = members(h);
        if (Array.isArray(cs) && cs.length) group.push([h, cs]);
      }
      try {
        const body = Buffer.from(JSON.stringify(group));
        if (body.length + 130 <= max) writeAtomic(file, Buffer.concat([Buffer.from(`${id}\n${sha256Hex(body)}\n`), body]), 0o600);
      } catch {
        /* this operation also works on a host without a writable cache */
      }
    }
    for (const [h, cs] of group) accept(h, cs);
  }
}
