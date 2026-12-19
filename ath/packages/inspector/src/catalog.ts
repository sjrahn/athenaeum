// In-memory discovery only. All authoritative records, store bindings and bytes stay in Athenaeum.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { loadAccess, loadStores } from "@ath/custody/stores.ts";
import { chain, type Instance, openInstance, ownRecords, recordPath, recordView } from "@ath/engine/instance/instance.ts";
import { emitRecord, loadRecord, type Reading, type Scope } from "@ath/engine/record/document.ts";
import { stageOf } from "@ath/engine/record/stage.ts";
import { CONFIG_FILE, UUID } from "@ath/kit/root.ts";
import type { HostPaths } from "@ath/kit/xdg.ts";
import { createBLAKE3 } from "hash-wasm";
import { describe, inferMime, itemKey, lower, movie, raster, walk } from "../web/catalog.js";

export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const full = /^[0-9a-f]{64}$/;
export const tick = () => new Promise<void>((done) => setImmediate(done));
export type Location = { root: string; host: HostPaths };

export type Store = { name: string; id: string; home: string; cost: number; base: boolean };
function marker(home: string) {
  try {
    const file = join(home, "store.yaml");
    if (!lstatSync(file).isFile()) return null;
    const doc = Bun.YAML.parse(readFileSync(file, "utf8")) as { id: string; role?: string };
    return doc && UUID.test(doc.id) && (!doc.role || doc.role === "managed") ? doc.id : null;
  } catch {
    return null;
  }
}
function bindings(inst: Instance, host: HostPaths) {
  const access = loadAccess(host.config).stores;
  const stores: Store[] = [];
  const badges: Record<string, { online: boolean; reason?: string }> = Object.create(null);
  const localId = marker(host.data);
  if (localId) {
    stores.push({ name: "local", id: localId, home: realpathSync(host.data), cost: -1, base: false });
    badges.local = { online: true };
  }
  const decls = loadStores(chain(inst).map((x) => ({ root: x.root, name: x.config.name })));
  for (const d of decls) {
    if (stores.some((s) => s.id === d.id)) continue;
    let name = d.name;
    if (Object.hasOwn(badges, name)) name = `${d.instance}/${name}`;
    const home = access.get(d.id)?.path;
    let reason = "";
    if (d.driver !== "local" || d.role !== "managed" || d.encryption === "client") reason = "Not locally managed";
    else if (!home || !isAbsolute(home)) reason = "Not configured on this host";
    else if (marker(home) !== d.id) reason = existsSync(join(home, "store.yaml")) ? "Identity mismatch" : "Not mounted";
    if (reason) {
      badges[name] = { online: false, reason };
      continue;
    }
    stores.push({ name, id: d.id, home: realpathSync(home!), cost: d.cost, base: d.instance !== inst.config.name });
    badges[name] = { online: true };
  }
  stores.sort((a, b) => Number(a.base) - Number(b.base) || a.cost - b.cost || a.name.localeCompare(b.name));
  return { stores, badges };
}
// The browser only supplies digests. Refuse links in both shard and leaf, including substitutions after discovery.
export function localPath(s: Store, h: string, checkIdentity = true) {
  if (!full.test(h) || (checkIdentity && marker(s.home) !== s.id)) return;
  const path = join(s.home, "artifacts", h.slice(0, 2), h);
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && realpathSync(path) === path) return { path, bytes: stat.size };
  } catch {}
}
export type ListedMember = {
  path: string;
  blake3: string;
  filename?: string;
  mime?: string;
  mediatype?: string;
  message_id?: string;
  intrinsics?: { type?: string; width?: number; height?: number; mime?: string };
  constituents?: ListedMember[];
};
type Stamp = { file: string; key: string; multiple: boolean };
function stamp(inst: Instance, h: string): Stamp {
  if (!full.test(h)) throw new Problem(404, "Unknown record.");
  let file = "",
    key = "",
    n = 0;
  for (const layer of chain(inst)) {
    const p = recordPath(layer, h);
    const st = lstatSync(p, { throwIfNoEntry: false, bigint: true });
    if (!st) continue;
    if (!st.isFile() || realpathSync(p) !== p) throw new Problem(409, "Unsafe record path.");
    file = p;
    key += `${p}|${st.ino}|${st.ctimeNs}|${st.mtimeNs}|${st.size};`;
    n++;
  }
  if (!n) throw new Problem(404, "This record is no longer available. Refresh the instance.");
  return { file, key, multiple: n > 1 };
}
function read(inst: Instance, h: string, st: Stamp) {
  if (st.multiple) {
    const merged = recordView(inst, h);
    if (!merged) throw new Problem(404, "Record removed.");
    return { doc: merged.record, raw: emitRecord(merged.record), combined: true };
  }
  const raw = readFileSync(st.file, "utf8");
  return { doc: loadRecord(raw), raw, combined: false };
}

type Card = ReturnType<typeof describe> & {
  sum: string;
  s?: string;
  sources: string[];
  media?: boolean;
  featured?: boolean;
};
type Row = { key: string; card: Card; members: string; names: string; body: string };
function summarize(inst: Instance, h: string, st: Stamp, digest: Awaited<ReturnType<typeof createBLAKE3>>): Row {
  const { doc, raw } = read(inst, h, st);
  const i = doc.intrinsics;
  if (!i || typeof i.mime !== "string" || !Number.isSafeInteger(i.bytes) || Number(i.bytes) < 0)
    throw new Error("No standalone intrinsics");
  const card: Card = {
    ...describe(h, doc, stageOf(doc) ?? "structured"),
    sum: digest.init().update(raw).digest("hex"),
    sources: [],
  };
  const ids: string[] = [],
    names: string[] = [];
  walk(i.constituents, (c: ListedMember) => {
    if (!full.test(c.blake3)) throw new Error("Unaddressable member");
    ids.push(c.blake3);
    if (c.path && !/^\d+(-\d+)?$/.test(c.path)) names.push(c.path);
    for (const v of [c.filename, c.mime, c.mediatype, c.intrinsics?.type, c.message_id]) if (v) names.push(v);
    if (c.intrinsics?.type === "video" && !card.w) {
      card.w = c.intrinsics.width;
      card.v = c.intrinsics.height;
    }
  });
  // Extended search covers the record's published readings, never crawls original media.
  const texts: string[] = [];
  const index = (v: Reading | Scope) => {
    for (const a of [v.text, v.tex, ...(Array.isArray(v.cells) ? v.cells : [])]) if (typeof a === "string") texts.push(a);
  };
  for (const v of Object.values(doc.readings ?? {})) index(v);
  function scopes(list: Scope[]) {
    for (const s of list) {
      index(s);
      if (s.scopes) scopes(s.scopes);
    }
  }
  scopes(doc.scopes ?? []);
  return { key: st.key, card, members: ids.join("\n"), names: lower(names.join("\n")), body: lower(texts.join("\n")) };
}
// Check the binding files even on a warm video seek. Revoking access or repinning a base must
// invalidate the previous routes and descriptors before the next catalogue refresh in the browser.
function settings(inst: Instance, host: HostPaths): string {
  const files = [join(host.config, "access.yaml"), join(host.data, "store.yaml")];
  for (const layer of chain(inst)) {
    files.push(join(layer.root, CONFIG_FILE));
    const dir = join(layer.root, "stores");
    if (existsSync(dir)) for (const name of readdirSync(dir).sort()) if (name.endsWith(".yaml")) files.push(join(dir, name));
  }
  return files
    .map((file) => {
      const st = statSync(file, { throwIfNoEntry: false, bigint: true });
      return st ? `${file}:${st.dev}:${st.ino}:${st.ctimeNs}:${st.size}` : "";
    })
    .join("\n");
}
export class Catalogue {
  host: HostPaths;
  inst: Instance;
  rows = new Map<string, Row>();
  stores: Store[] = [];
  badges: Record<string, { online: boolean; reason?: string }> = {};
  revision = "";
  skipped = 0;
  placements = 0;
  private bindingKey: string;
  private pending?: Promise<void>;
  private digest = createBLAKE3();
  constructor(public target: Location) {
    this.host = target.host;
    this.inst = openInstance(realpathSync(target.root), this.host);
    this.bindingKey = settings(this.inst, this.host);
  }
  settingsChanged() {
    return this.bindingKey !== settings(this.inst, this.host);
  }
  get name() {
    return this.inst.config.name;
  }
  get id() {
    return this.inst.config.id;
  }
  // All requests during a refresh see one complete revision. No permanent side index to keep in sync.
  async refresh() {
    if (this.pending) return this.pending;
    this.pending = this.scan().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private async scan() {
    const inst = openInstance(this.inst.root, this.host);
    if (inst.config.id !== this.id) throw new Problem(409, "Instance identity changed. Restart the inspector.");
    const bindingKey = settings(inst, this.host);
    const { stores, badges } = bindings(inst, this.host);
    const digest = await this.digest,
      rows = new Map<string, Row>();
    const hashes = [...new Set(chain(inst).flatMap(ownRecords))].sort();
    let skipped = 0,
      placements = 0,
      i = 0,
      t = performance.now();
    const rev = new Bun.CryptoHasher("sha256").update(JSON.stringify([inst.config, badges, bindingKey]));
    for (const h of hashes) {
      if ((i++ & 31) === 0 && performance.now() - t > 14) {
        await tick();
        t = performance.now();
      }
      try {
        const st = stamp(inst, h),
          prev = this.rows.get(h);
        const item = prev?.key === st.key ? prev : summarize(inst, h, st, digest);
        const sources = stores.filter((s) => localPath(s, h, false)?.bytes === item.card.b).map((s) => s.name);
        const card = { ...item.card, sources, s: sources[0], featured: false };
        card.media = !!card.s && (movie(card.m) || raster(card.m) || card.m === "application/pdf");
        placements += card.count;
        rows.set(h, { ...item, card });
        rev.update(h).update(card.sum).update(JSON.stringify(sources));
      } catch {
        skipped++;
      }
    }
    const picks = [...rows.values()].map((r) => r.card).filter((c) => c.s && c.m === "video/mp4" && c.d > 15 && c.d < 100 && c.w > c.v);
    const featured =
      picks.sort((a, b) => a.b - b.b)[0] ??
      [...rows.values()].find((r) => r.card.s && r.card.m === "video/mp4" && r.card.b < 100 * 1024 * 1024)?.card;
    if (featured) featured.featured = true;
    rev.update(String(skipped));
    if (bindingKey !== settings(inst, this.host)) throw new Problem(409, "The instance configuration changed. Refresh the instance.");
    this.bindingKey = bindingKey;
    this.inst = inst;
    this.stores = stores;
    this.badges = badges;
    this.rows = rows;
    this.skipped = skipped;
    this.placements = placements;
    this.revision = rev.digest("hex");
  }
  list() {
    return {
      instance: this.name,
      revision: this.revision,
      stores: this.badges,
      shard: this.inst.config.shard.records,
      placements: this.placements,
      skipped: this.skipped,
      records: Array.from(this.rows.values(), (x) => x.card),
    };
  }
  current(h: string) {
    const row = this.rows.get(h);
    if (!row) throw new Problem(404, "Unknown record. Refresh the instance.");
    const st = stamp(this.inst, h);
    if (st.key !== row.key) throw new Problem(409, "The record changed. Refresh the instance.");
    return { row, st };
  }
  record(h: string) {
    const { row, st } = this.current(h);
    const answer = read(this.inst, h, st);
    this.current(h);
    return { ...answer, sum: row.card.sum };
  }
  yaml(h: string) {
    const { st } = this.current(h);
    const raw = st.multiple ? read(this.inst, h, st).raw : readFileSync(st.file, "utf8");
    this.current(h);
    return raw;
  }
  // Consult only records mentioning a missing hash. Inside each matching tree, the immediate
  // parent can itself be an unrecorded member. Custody follows that chain and verifies each hop.
  *containersOf(hash: string) {
    if (!full.test(hash)) return;
    function* paths(container: string, m: string, list: ListedMember[] = []): Generator<{ container: string; path: string; mime: string }> {
      for (const c of list) {
        if (c.blake3 === hash && typeof c.path === "string") yield { container, path: c.path, mime: m };
        if (c.constituents?.length) yield* paths(c.blake3, inferMime(c, m), c.constituents);
      }
    }
    for (const { members, card } of this.rows.values()) {
      if (!members.includes(hash)) continue;
      let entries: ListedMember[];
      try {
        entries = this.record(card.h).doc.intrinsics?.constituents as ListedMember[];
      } catch {
        continue;
      }
      yield* paths(card.h, card.m, entries);
    }
  }
  owner(prefix: string) {
    if (!/^[a-f0-9]{8,64}$/.test(prefix)) throw new Problem(400, "Invalid digest prefix.");
    let match: { owner: string; hash: string } | undefined;
    for (const { members, card } of this.rows.values()) {
      let start = 0;
      while (start < members.length) {
        const n = members.indexOf(prefix, start);
        if (n < 0) break;
        start = n + 1;
        if (n % 65) continue;
        const hash = members.slice(n, n + 64);
        if (match && match.hash !== hash) throw new Problem(409, "Several members match. Use a longer digest.");
        match ??= { owner: card.h, hash };
        if (prefix.length === 64) return match;
      }
    }
    return match ?? null;
  }
  search(q: string, names: boolean, readings: boolean) {
    const term = lower(q);
    if (!term || term.length > 256) throw new Problem(400, "Use between 1 and 256 search characters.");
    const words = term.split(/\s+/).slice(0, 32);
    const result = [] as [string, string, string][];
    for (const { card, names: paths, body } of this.rows.values()) {
      const key = itemKey(card),
        need = words.filter((w) => !key.includes(w));
      if (!need.length) continue;
      if (names && need.every((w) => paths.includes(w))) result.push([card.h, "children", paths.includes(term) ? term : need[0]!]);
      else if (readings && need.every((w) => body.includes(w))) result.push([card.h, "record", body.includes(term) ? term : need[0]!]);
    }
    return result;
  }
}
