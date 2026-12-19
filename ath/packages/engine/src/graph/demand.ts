// demand.ts — the work the instance owes, derived and never stored (spec §14.6): a held entry is a reading owed over its
// region, or a re-bind owed where its quote still lies there; a confirmed `same-as` is a merge owed; an unmet `owes`
// of an entity's kind is a search; an unsupported claim is an acquisition; a stale pass is a re-run; a `seek` ruling
// demands what it names. The owner orders demand with `defer` and removes it with `decline` (§13.5).
import { canonicalJson } from "@ath/kit/canonical.ts";
import { all, refinesChain } from "../vocab/load.ts";
import type { Vocabulary } from "../vocab/terms.ts";
import type { Held } from "./entity.ts";
import { type Selections, selectionOf } from "./relevance.ts";
import type { Ruling } from "./rulings.ts";
import type { Statuses } from "./status.ts";

export interface DemandItem {
  kind: "reading" | "re-bind" | "merge" | "search" | "acquisition" | "re-run" | "seek";
  subject: string;
  detail: string;
  /** The ruling that created it (seek), or that defers it. */
  ruling?: string;
  deferred?: string;
  reason?: string;
  instance?: string;
}

export const demandKey = (d: DemandItem) => `${d.instance ? `${d.instance}/` : ""}${d.kind}:${d.subject}:${d.detail}`;

export interface DemandInput {
  statuses: Statuses;
  entities: Map<string, Held[]>;
  vocab: Vocabulary;
  reviews: DemandItem[];
  selections: Selections;
  declined: Map<string, string[]>;
  owners?: Map<string, string>;
  rulings: readonly Ruling[];
}

/** The kinds an entity is, with every kind they refine. */
const kindsOf = (lines: readonly Held[], v: Vocabulary): string[] => [
  ...new Set(
    lines
      .filter((h) => h.line.pred === "is" && typeof h.line.val === "string")
      .flatMap((h) => refinesChain(v, "kinds", h.line.val as string)),
  ),
];

const owesOf = (kinds: readonly string[], v: Vocabulary): string[] => [
  ...new Set(kinds.flatMap((k) => all(v.kinds.get(k), "owes").flat() as string[])),
];

export function demand(d: DemandInput): DemandItem[] {
  const out: DemandItem[] = [];
  const s = d.statuses;
  for (const c of s.claims) {
    for (const e of c.entries) {
      if (e.state.state !== "held") continue;
      const destinations = [e.entry.anchor, ...(e.state.suggestions ?? []).map((s) => s.anchor)];
      if (
        c.entries.some(
          (other) => other.state.state === "bound" && destinations.includes(other.entry.anchor) && other.entry.quote === e.entry.quote,
        )
      )
        continue;
      if (e.state.rebind || e.state.suggestions?.length)
        out.push({ kind: "re-bind", subject: c.entity, detail: `${c.pred} ← ${e.entry.anchor}` });
      else out.push({ kind: "reading", subject: e.entry.anchor.replace(/^ath:\/\//, "").split("?")[0]!, detail: e.entry.anchor });
    }
    const st = s.status.get(c.key);
    if (c.pred === "same-as" && st === "confirmed") out.push({ kind: "merge", subject: c.entity, detail: String(c.val) });
    if (st === "unsupported")
      out.push({
        kind: "acquisition",
        subject: c.entity,
        detail: `${c.pred} ${canonicalJson(c.val)}${c.qual ? ` ${canonicalJson(c.qual)}` : ""}`,
      });
  }
  const has = (entity: string, pred: string) =>
    s.claims.some(
      (c) => c.entity === entity && c.pred === pred && s.status.get(c.key) !== "unsupported" && s.status.get(c.key) !== "refuted",
    );
  for (const [entity, lines] of d.entities)
    for (const p of owesOf(kindsOf(lines, d.vocab), d.vocab)) if (!has(entity, p)) out.push({ kind: "search", subject: entity, detail: p });
  out.push(...d.reviews);
  for (const r of d.rulings) {
    if (r.pred !== "seek") continue;
    const sel = selectionOf(r.val.select);
    if (!sel || !Array.isArray(r.val.owes)) continue;
    const owes = r.val.owes.filter((p): p is string => typeof p === "string");
    if (sel.origin || sel.form) {
      for (const hash of d.selections.records.keys())
        for (const aspect of owes)
          for (const detail of d.selections.missing(hash, sel, aspect)) out.push({ kind: "seek", subject: hash, detail, ruling: r.id });
    } else {
      const subjects = sel.entity ? [sel.entity.slice(6)] : d.entities.keys();
      for (const entity of subjects)
        if (d.selections.match(entity, sel))
          for (const p of owes) if (!has(entity, p)) out.push({ kind: "seek", subject: entity, detail: p, ruling: r.id });
    }
  }
  for (const item of out) {
    const owner = d.owners?.get(item.subject);
    if (owner && item.kind !== "re-run") item.instance = owner;
  }
  // decline removes, defer orders after everything not deferred
  const matches = (r: Ruling, x: DemandItem): boolean => {
    const on = typeof r.val.on === "string" ? r.val.on.replace(/^ath:\/\//, "") : null;
    if (on !== null && !(x.subject === on || demandKey(x) === on || x.detail === r.val.on)) return false;
    if (typeof r.val.demand === "string" && r.val.demand !== x.kind) return false;
    if (r.val.select === undefined) return on !== null;
    const sel = selectionOf(r.val.select);
    // Entity choices are local to that entity's work. A shared source may also
    // be needed by other entities, so suppressing it requires an artifact choice.
    const hit = sel && d.selections.match(x.subject, sel, !!(sel.form || sel.origin));
    if (!hit) return false;
    // A work item naming a particular region is narrower than its artifact.
    if (hit.scopes) {
      const at =
        x.kind === "seek" ? /^(?:text|cells|tex) at (.+)$/.exec(x.detail)?.[1] : x.kind === "reading" ? x.detail.split("?")[1] : undefined;
      if (at && !hit.scopes.includes(at)) return false;
    }
    return true;
  };
  out.sort((a, b) => (demandKey(a) < demandKey(b) ? -1 : demandKey(a) > demandKey(b) ? 1 : 0));
  const kept = out.filter((x) => {
    const removes = d.rulings.filter((r) => r.pred === "decline" && matches(r, x));
    for (const r of removes) {
      const keys = d.declined.get(r.id) ?? [];
      keys.push(demandKey(x));
      d.declined.set(r.id, keys);
    }
    return removes.length === 0;
  });
  for (const x of kept) {
    const r = d.rulings.find((y) => y.pred === "defer" && matches(y, x));
    if (r) x.deferred = r.id;
  }
  const seen = new Set<string>();
  const ordered: DemandItem[] = [];
  for (const x of [...kept.filter((y) => !y.deferred), ...kept.filter((y) => y.deferred)]) {
    if (seen.has(demandKey(x))) continue;
    seen.add(demandKey(x));
    ordered.push(x);
  }
  return ordered;
}
