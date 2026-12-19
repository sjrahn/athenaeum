// Derived reverse lookup (§12). Cache constituent trees and holding summaries by shard. An entry never supplies
// artifact bytes, statements or testimony. A missing, damaged, or stale shard is rebuilt on demand.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "@ath/kit/fs.ts";
import { sha256Hex } from "@ath/kit/hash.ts";
import type { Instance } from "./instance.ts";

type Item<T> = [string, T];
const tracked = new WeakMap<Instance, { dir: string; stamps: Record<string, { stamp: string }> }>();
const max = 128 * 1024 * 1024;

export function cacheRoutes(i: Instance, dir: string, stamps: Record<string, { stamp: string }>) {
  tracked.set(i, { dir, stamps });
}
export function invalidateRoutes(i: Instance) {
  tracked.delete(i);
}

function load<T>(file: string, id: string, valid: (row: unknown) => boolean): Item<T>[] | undefined {
  try {
    const n = statSync(file, { throwIfNoEntry: false })?.size;
    if (!n || n > max || n < 132) return;
    const buf = readFileSync(file);
    if (buf.subarray(0, 64).toString() !== id) return;
    const body = buf.subarray(130);
    if (sha256Hex(body) !== buf.subarray(65, 129).toString()) return;
    const items: unknown = JSON.parse(body.toString());
    if (Array.isArray(items) && items.every((x) => Array.isArray(x) && typeof x[0] === "string" && valid(x[1]))) return items as Item<T>[];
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
  visitShards(
    i,
    held,
    "",
    Array.isArray,
    (hash) => {
      const items = members(hash);
      return Array.isArray(items) && items.length ? items : null;
    },
    accept,
  );
}

export function visitShards<T>(
  i: Instance,
  held: Iterable<string>,
  folder: string,
  valid: (row: unknown) => boolean,
  read: (hash: string) => T | null,
  accept: (hash: string, row: T) => void,
) {
  const cache = tracked.get(i);
  if (!cache) {
    for (const h of held) {
      const row = read(h);
      if (row !== null) accept(h, row);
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
    const file = join(cache.dir, folder, `${key}.json`);
    const id = sha256Hex(Buffer.from(hashes.map((h) => h + cache.stamps[h]?.stamp).join("\n")));
    let group = load<T>(file, id, valid);
    if (!group) {
      group = [];
      for (const h of hashes) {
        const row = read(h);
        if (row !== null) group.push([h, row]);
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
