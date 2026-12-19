// reconcile.ts — keeping the holdings (spec §18.7): status lists every finding, plan the actions that would resolve
// them, reconcile performs them. A copy is made from the cheapest verified route to stores chosen by requirement,
// confinement, free space and declared cost; what is overdue is re-verified; the local store, above its fill level,
// sheds only copies whose policies hold without them, the remaining copies re-hashed at that moment. No other store
// loses a copy here: that is `custody remove`, one copy at a time (§9.7). Each transfer lands whole or not at all, so
// an interrupted run is resumed by planning again. A store this host cannot reach is skipped (§18.7.2).
import { statSync } from "node:fs";
import { AthError } from "@ath/kit/errors.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { type Source, withTransferFile } from "@ath/kit/source.ts";
import type { Driver, Present } from "./drivers.ts";
import type { CustodyIndex, ReceiptRow } from "./index-db.ts";
import type { Tree } from "./local.ts";
import {
  applies,
  type CopyView,
  confinedAway,
  counting,
  distinctValue,
  evaluate,
  type Finding,
  holdsRequirement,
  holdsWithout,
  type Labels,
  type Policy,
} from "./policy.ts";
import { type StoreDecl, tagsMatch } from "./stores.ts";

/** A declared store as this host sees it: its driver, or null when the host cannot reach it. */
export interface Site {
  decl: StoreDecl;
  driver: Driver | null;
}

/** One artifact or testimony an instance holds, with its labels and every copy the index believes in. */
export interface Holding {
  hash: string;
  tree: Tree;
  size: number;
  labels: Labels;
  copies: CopyView[];
}

export type Action =
  | { op: "copy"; hash: string; tree: Tree; store: string; id: string; size: number; why: string }
  | { op: "verify"; hash: string; tree: Tree; store: string; id: string; held: string; why: string }
  | { op: "evict"; hash: string; tree: Tree; store: string; id: string; size: number; why: string };

export interface PlanCtx {
  sites: readonly Site[];
  policies: readonly Policy[];
  now: Date;
  /** The local store: its id, the fill level it sheds above, and its fill now (used of capacity). */
  local: { id: string; evict?: number; used: number; capacity: number | null };
  /** Free bytes per store id, where known. */
  free: ReadonlyMap<string, number>;
}

const overdue = (c: CopyView, p: Policy, now: Date) =>
  p.verify !== undefined && (!c.verified_at || now.getTime() - Date.parse(c.verified_at) > p.verify * 1000);

/** Every finding: each holding's under its policies, and each store over its capacity. */
export function status(
  holdings: readonly Holding[],
  ctx: Pick<PlanCtx, "sites" | "policies" | "now">,
  used: ReadonlyMap<string, number>,
): Finding[] {
  const out: Finding[] = [];
  for (const h of holdings) out.push(...evaluate(h.hash, h.labels, h.copies, ctx.policies, ctx.now));
  for (const s of ctx.sites) {
    const u = used.get(s.decl.id) ?? 0;
    if (s.decl.capacity !== undefined && u > s.decl.capacity)
      out.push({ kind: "capacity", store: s.decl.name, detail: `${s.decl.name} holds ${u} bytes of its ${s.decl.capacity}` });
  }
  return out;
}

/** The actions that would resolve the findings, and the findings no action this host can take resolves. */
export function plan(holdings: readonly Holding[], ctx: PlanCtx): { actions: Action[]; unmet: Finding[] } {
  const actions: Action[] = [];
  const unmet: Finding[] = [];
  const reach = new Map(ctx.sites.filter((s) => s.driver).map((s) => [s.decl.id, s.decl]));
  const free = new Map(ctx.free);
  const iso = `${ctx.now.toISOString().slice(0, 19)}Z`;
  for (const h of holdings) {
    const policies = ctx.policies.filter((p) => applies(p, h.labels));
    // re-verify what a policy finds overdue, on stores this host reaches; planning counts it as verified
    const verified = new Set<string>();
    const sim: CopyView[] = h.copies.map((c) => {
      if (c.state === "missing" || c.store.role !== "managed" || !reach.has(c.store.id)) return c;
      const p = policies.find((x) => overdue(c, x, ctx.now));
      if (!p) return c;
      const key = `${c.store.id}:${c.held}`;
      if (!verified.has(key)) {
        verified.add(key);
        actions.push({
          op: "verify",
          hash: h.hash,
          tree: h.tree,
          store: c.store.name,
          id: c.store.id,
          held: c.held,
          why: `${p.name}: verification overdue`,
        });
      }
      return { ...c, state: "verified", verified_at: iso };
    });
    const source = h.copies.some((c) => c.state !== "missing");
    for (const p of policies)
      for (const [i, r] of p.require.entries()) {
        const why = p.name === "default" ? "default: unpersisted" : `${p.name}: require[${i}]`;
        while (!holdsRequirement(r, counting(p, sim, ctx.now))) {
          const have = counting(p, sim, ctx.now).filter((c) => tagsMatch(c.store.tags, r.where));
          const values = new Set(have.map((c) => (r.distinct ? distinctValue(c.store, r.distinct) : undefined)));
          const target = [...reach.values()]
            .filter(
              (s) =>
                s.role === "managed" &&
                s.id !== ctx.local.id &&
                tagsMatch(s.tags, r.where) &&
                !confinedAway(h.labels, s, ctx.policies) &&
                !sim.some((c) => c.store.id === s.id && c.state !== "missing" && c.via !== "container") &&
                (free.get(s.id) === undefined || free.get(s.id)! >= h.size) &&
                (!r.distinct || (distinctValue(s, r.distinct) !== undefined && !values.has(distinctValue(s, r.distinct)))),
            )
            .sort((a, b) => a.cost - b.cost || (a.name < b.name ? -1 : 1))[0];
          if (!source || !target) {
            unmet.push({
              kind: p.name === "default" ? "unpersisted" : "below",
              hash: h.hash,
              policy: p.name,
              detail: !source ? "no copy anywhere to copy from" : `no store this host reaches can take a copy for ${why}`,
            });
            break;
          }
          actions.push({ op: "copy", hash: h.hash, tree: h.tree, store: target.name, id: target.id, size: h.size, why });
          if (free.has(target.id)) free.set(target.id, free.get(target.id)! - h.size);
          sim.push({
            store: target,
            state: "verified",
            verified_at: iso,
            via: "direct",
            physical: `${target.id}:${h.hash}`,
            held: h.hash,
            tree: h.tree,
          });
        }
      }
  }
  // the local store, above its fill level, sheds the largest copies its policies hold without
  const { local } = ctx;
  if (local.evict !== undefined && local.capacity) {
    let used = local.used;
    const isLocal = (h: Holding) => (c: CopyView) => c.store.id === local.id && c.held === h.hash && c.via !== "container";
    const candidates = holdings
      .filter((h) => h.copies.some((c) => isLocal(h)(c) && c.state !== "missing"))
      .filter((h) => holdsWithout(h.labels, h.copies, isLocal(h), ctx.policies, ctx.now))
      .sort((a, b) => b.size - a.size || (a.hash < b.hash ? -1 : 1));
    for (const h of candidates) {
      if (used / local.capacity <= local.evict) break;
      actions.push({
        op: "evict",
        hash: h.hash,
        tree: h.tree,
        store: "local",
        id: local.id,
        size: h.size,
        why: `local above ${Math.round(local.evict * 100)}%`,
      });
      used -= h.size;
    }
  }
  // a hardlinked copy is the first an independent copy is made of (§18.5.3)
  const linked = new Set(holdings.filter((h) => h.copies.some((c) => c.via === "linked")).map((h) => h.hash));
  const first = (a: Action) => (a.op === "copy" && linked.has(a.hash) ? 0 : 1);
  return {
    actions: actions
      .map((a, i) => ({ a, i }))
      .sort((x, y) => first(x.a) - first(y.a) || x.i - y.i)
      .map((x) => x.a),
    unmet,
  };
}

export interface PerformDeps {
  sites: readonly Site[];
  index: CustodyIndex;
  policies: readonly Policy[];
  /** Verified bytes through the cheapest route, never from the store named. */
  fetch(hash: string, tree: Tree, avoid?: string): Promise<Uint8Array>;
  /** Open a verified stream or nested member if there is no usable local file. */
  openSource?(hash: string, tree: Tree, avoid?: string): Promise<Source>;
  restored?(store: string, hash: string): void;
  /** A file on this host holding the bytes, through the cheapest route that keeps one, never in the store named; null
   * when no route keeps it as a file here. A copy made from it is never held whole. */
  locate?(hash: string, tree: Tree, avoid?: string): string | null;
  /** The holding as the index now believes it. */
  holding(hash: string, tree: Tree): Holding;
  now(): Date;
}

const second = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;

/** A copy hashed where it lies: by the driver's streamed `verify`, else through `get`; null when the store holds none. */
async function hashWhereHeld(d: Driver, tree: Tree, held: string): Promise<{ ok: boolean; size: number } | null> {
  if (d.verify) return d.verify(tree, held);
  const b = await d.get(tree, held);
  return b === null ? null : { ok: (await blake3Hex(b)) === held, size: b.length };
}

/** Place a copy on a store: from a file on this host where a route keeps one and the driver takes a file — a clone where
 * the filesystem makes one, else streamed — else, or when that file proves not to be its hash, from bytes resolved and
 * verified through every route. Returns the size placed. */
async function place(driver: Driver, tree: Tree, hash: string, deps: PerformDeps, avoid?: string): Promise<number> {
  // A retry may find a prior copy, including one whose last verification failed.
  // Put is allowed to be a no-op. Existence alone cannot earn verified standing.
  if (await driver.has(tree, hash)) {
    const existing = await hashWhereHeld(driver, tree, hash);
    if (!existing?.ok)
      throw new AthError("CONFLICT", `the existing copy of ${hash} in ${driver.decl.name} failed verification; retained for review`);
    return existing.size;
  }
  const src = driver.putFile ? (deps.locate?.(hash, tree, avoid) ?? null) : null;
  if (src && driver.putFile)
    try {
      await driver.putFile(tree, hash, src);
      return statSync(src).size;
    } catch {
      // the file the cheapest route keeps did not verify: resolution tries every route, verifying each
    }
  const put = driver.putFile;
  if (put && deps.openSource) {
    const source = await deps.openSource(hash, tree, avoid);
    try {
      await withTransferFile(source, (file) => put.call(driver, tree, hash, file));
      return source.size;
    } finally {
      source.close();
    }
  }
  const bytes = await deps.fetch(hash, tree, avoid);
  await driver.put(tree, hash, bytes);
  return bytes.length;
}

/** Keep a failed copy untouched unless a fully verified replacement can be published in the evictable local cache. */
export async function verifyCopy(site: Site, tree: Tree, held: string, deps: PerformDeps): Promise<boolean> {
  if (!site.driver) throw new AthError("EXTERNAL", `${site.decl.name} is not reachable from this host`);
  const v = await hashWhereHeld(site.driver, tree, held);
  const ok = v?.ok === true;
  const prior = deps.index.copies(held).find((c) => c.store === site.decl.id);
  deps.index.putCopy({
    store: site.decl.id,
    tree,
    hash: held,
    state: ok ? "verified" : "missing",
    size: v?.size ?? prior?.size ?? 0,
    verified_at: ok ? second(deps.now()) : null,
    generation: prior?.generation ?? 0,
  });
  if (
    !ok &&
    v !== null &&
    site.decl.role === "managed" &&
    site.decl.name === "local" &&
    site.decl.tags.includes("local") &&
    site.driver.restoreLocal &&
    deps.openSource
  ) {
    let size: number;
    try {
      const source = await deps.openSource(held, tree, site.decl.id);
      try {
        size = source.size;
        await site.driver.restoreLocal(tree, held, source);
      } finally {
        source.close();
      }
    } catch {
      return false;
    }
    deps.index.putCopy({ store: site.decl.id, tree, hash: held, state: "verified", size, verified_at: second(deps.now()), generation: 0 });
    deps.restored?.(site.decl.name, held);
    return true;
  }
  return ok;
}

/** Remove one copy, after re-hashing every other copy that counts, at that moment, and finding the policies hold without
 * it (§9.7, §18.1.4). */
export async function removeCopy(hash: string, tree: Tree, storeId: string, deps: PerformDeps): Promise<void> {
  const site = deps.sites.find((s) => s.decl.id === storeId);
  if (!site?.driver) throw new AthError("EXTERNAL", `${site?.decl.name ?? storeId} is not reachable from this host`);
  const h = deps.holding(hash, tree);
  const target = (c: CopyView) => c.store.id === storeId && c.held === hash && c.via !== "container";
  if (!h.copies.some((c) => target(c) && c.state !== "missing"))
    throw new AthError("NOT_FOUND", `${site.decl.name} holds no copy of ${hash}`);
  const now = deps.now();
  const fresh: CopyView[] = [];
  const checked = new Map<string, boolean>();
  for (const c of h.copies) {
    if (target(c)) {
      fresh.push(c);
      continue;
    }
    const s = deps.sites.find((x) => x.decl.id === c.store.id);
    if (c.state === "missing" || c.store.role !== "managed" || !s?.driver) continue;
    const key = `${c.store.id}:${c.held}`;
    if (!checked.has(key)) checked.set(key, await verifyCopy(s, c.via === "container" ? "artifacts" : c.tree, c.held, deps));
    if (checked.get(key)) fresh.push({ ...c, state: "verified", verified_at: second(now) });
  }
  if (!holdsWithout(h.labels, fresh, target, deps.policies, now))
    throw new AthError(
      "CONFLICT",
      `the policies of ${hash} would not hold without the copy on ${site.decl.name}, counting the copies verified now`,
    );
  await site.driver.remove(tree, hash);
  const prior = deps.index.copies(hash).find((c) => c.store === storeId);
  deps.index.putCopy({
    store: storeId,
    tree,
    hash,
    state: "missing",
    size: prior?.size ?? h.size,
    verified_at: null,
    generation: prior?.generation ?? 0,
  });
}

/** Perform a plan's actions in order; a failure is reported and the rest go on. */
export async function perform(
  actions: readonly Action[],
  deps: PerformDeps,
  /** Told of each action as it ends, with its error when it failed. */
  tick?: (a: Action, error?: string) => void,
): Promise<{ done: Action[]; failed: { action: Action; error: string }[] }> {
  const done: Action[] = [];
  const failed: { action: Action; error: string }[] = [];
  for (const a of actions) {
    const site = deps.sites.find((s) => s.decl.id === a.id);
    try {
      if (!site?.driver) throw new AthError("EXTERNAL", `${a.store} is not reachable from this host`);
      if (a.op === "copy") {
        const size = await place(site.driver, a.tree, a.hash, deps);
        deps.index.putCopy({
          store: a.id,
          tree: a.tree,
          hash: a.hash,
          state: "verified",
          size,
          verified_at: second(deps.now()),
          generation: 0,
        });
      } else if (a.op === "verify") {
        if (!(await verifyCopy(site, a.held === a.hash ? a.tree : "artifacts", a.held, deps)))
          throw new AthError("CONFLICT", `the copy on ${a.store} does not verify`);
      } else await removeCopy(a.hash, a.tree, a.id, deps);
      done.push(a);
      tick?.(a);
    } catch (e) {
      failed.push({ action: a, error: (e as Error).message });
      tick?.(a, (e as Error).message);
    }
  }
  return { done, failed };
}

/** Refresh the index from a store's inventory (§18.4): what is present is claimed (a verified copy stays verified at the
 * same size), what the index believed and is absent is missing. An observed tree's files come from its manifest. A
 * testimony the index does not know is read to find the receipts among them. */
export async function inventory(
  site: Site,
  index: CustodyIndex,
  receiptOf: (bytes: Uint8Array) => ReceiptRow | null,
  hashOf: (bytes: Uint8Array) => Promise<string> = blake3Hex,
  full = false,
): Promise<{ present: number; missing: number; receipts: number; reused?: boolean }> {
  if (!site.driver) throw new AthError("EXTERNAL", `${site.decl.name} is not reachable from this host`);
  const d = site.driver;
  const id = site.decl.id;
  if (d.observed) {
    // A scanner publishes a complete SQLite snapshot by rename. A generation
    // alone cannot identify a rebuilt manifest, and there is no deletion log.
    const stamp = d.observedStamp?.();
    const key = `manifest:${id}`;
    if (stamp === null || !(await d.available())) throw new AthError("EXTERNAL", `${site.decl.name}: scanner manifest unavailable`);
    const generation = d.manifest?.()?.generation;
    if (!generation) throw new AthError("EXTERNAL", `${site.decl.name}: no completed scanner generation`);
    const token = stamp ? `${stamp}:${generation}` : null;
    const check = () => {
      if (d.observedStamp?.() !== stamp) throw new AthError("EXTERNAL", `${site.decl.name}: scanner publication changed during inventory`);
    };
    if (token && !full) {
      const entry = index.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value;
      const prefix = `${token}:`;
      if (entry?.startsWith(prefix)) {
        const present = Number(entry.slice(prefix.length));
        if (Number.isSafeInteger(present) && present >= 0) {
          check();
          return { present, missing: 0, receipts: 0, reused: true };
        }
      }
    }
    const files = d.observed();
    return index.db.transaction(() => {
      index.putObserved(
        id,
        (function* () {
          for (const f of files) yield { path: f.path, hash: f.hash, size: f.size, mtime: f.mtime, generation: f.generation };
        })(),
      );
      const result = index.claimObserved(id, generation);
      check();
      if (token) index.db.run("INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)", [key, `${token}:${result.present}`]);
      else index.db.run("DELETE FROM meta WHERE key=?", [key]);
      return { ...result, receipts: 0 };
    })();
  }
  // Finish all store I/O before beginning the SQLite transaction. A disappearing
  // testimony or disconnected remote must leave the previous generation intact.
  const present: Present[] = await d.inventory();
  const receipts: ReceiptRow[] = [];
  const knownReceipts = new Set(index.receipts({}).flatMap((r) => [r.receipt, ...r.testimony.map((t) => t.hash)]));
  for (const p of present) {
    if (p.tree !== "testimony" || knownReceipts.has(p.hash)) continue;
    const b = await d.get("testimony", p.hash);
    if (!b) throw new AthError("EXTERNAL", `${site.decl.name}: a listed testimony disappeared during inventory`);
    if ((await hashOf(b)) === p.hash) {
      const r = receiptOf(b);
      if (r) receipts.push({ ...r, receipt: p.hash });
    }
  }
  if (!(await d.available())) throw new AthError("EXTERNAL", `${site.decl.name}: unavailable at the end of inventory`);
  return index.db.transaction(() => {
    const generation = index.nextGeneration(id);
    const known = new Map(index.copiesOn(id).map((c) => [c.hash, c]));
    const seen = new Set<string>();
    for (const p of present) {
      seen.add(p.hash);
      const was = known.get(p.hash);
      const keep = was?.state === "verified" && was.size === p.size && was.tree === p.tree;
      index.putCopy({
        store: id,
        tree: p.tree,
        hash: p.hash,
        state: keep ? "verified" : "claimed",
        size: p.size,
        verified_at: keep ? was.verified_at : null,
        generation,
      });
    }
    for (const r of receipts) index.putReceipt(r);
    let missing = 0;
    for (const c of known.values())
      if (!seen.has(c.hash) && c.state !== "missing") {
        index.putCopy({ ...c, state: "missing", verified_at: null, generation });
        missing++;
      }
    return { present: present.length, missing, receipts: receipts.length };
  })();
}
