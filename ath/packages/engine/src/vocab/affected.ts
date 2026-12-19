// A vocabulary pin is global. A review depends only on the terms its active judgments can reach (§11.8.2).
import { canonicalAt } from "../address/address.ts";
import type { Line } from "../graph/entity.ts";
import type { RecordDoc, Scope } from "../record/document.ts";
import { scopesOf } from "../record/tree.ts";
import { all } from "./load.ts";
import { serializeTerm, type Vocab, type Vocabulary } from "./terms.ts";

type Term = [Vocab, string];
type J = Record<string, unknown>;

function* dependencies(v: Vocabulary, kind: Vocab, name: string): Generator<Term> {
  for (const { pred, val } of v[kind].get(name) ?? []) {
    if (pred === "refines" && typeof val === "string") yield [kind, val];
    if (kind === "properties" && pred === "range" && typeof val === "string" && v.kinds.has(val)) yield ["kinds", val];
    if (kind === "kinds" && pred === "owes" && Array.isArray(val)) for (const p of val) if (typeof p === "string") yield ["properties", p];
    if (kind === "forms" && pred === "expects" && Array.isArray(val)) for (const f of val) if (typeof f === "string") yield ["forms", f];
    if (kind !== "forms" && kind !== "shapes") continue;
    const visit = function* (x: unknown): Generator<Term> {
      if (Array.isArray(x)) {
        for (const o of x) yield* visit(o);
        return;
      }
      if (!x || typeof x !== "object") return;
      for (const [k, t] of Object.entries(x)) {
        if (typeof t === "string") {
          if (k === "container") yield ["shapes", t];
          if (["form", "in", "names", "rows", "parent", "child"].includes(k)) yield ["forms", t];
        } else yield* visit(t);
      }
    };
    if (["select", "surface", "columns", "spine", "matches", "check", "field", "expects"].includes(String(pred))) yield* visit(val);
  }
}

/** Walk both graphs so removals and old and new refinement paths count. A term may reach itself. */
function changed(before: Vocabulary, now: Vocabulary, roots: Term[]) {
  const seen = new Set<string>();
  const affected: string[] = [];
  for (let n = 0; n < roots.length; n++) {
    const [k, name] = roots[n]!;
    const key = `${k}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const left = before[k].get(name),
      right = now[k].get(name);
    if (!left !== !right || serializeTerm(left ?? []) !== serializeTerm(right ?? [])) affected.push(key);
    roots.push(...dependencies(before, k, name), ...dependencies(now, k, name));
  }
  return affected.sort();
}

export function recordChanges(before: Vocabulary, now: Vocabulary, r: RecordDoc, regions: readonly string[]): string[] {
  if (!regions.length) return [];
  const roots: Term[] = [];
  // Selected shapes, and any previous or new shape eligible for classification by MIME. Conditions such as
  // a selector requiring unavailable source bytes are treated conservatively, never as an established miss.
  if (r.shape) roots.push(["shapes", r.shape]);
  for (const v of [before, now])
    for (const [name, term] of v.shapes) {
      const matches = all(term, "matches");
      if (matches.length && matches.every((m) => !r.intrinsics?.mime || (m as J).mime === r.intrinsics.mime)) roots.push(["shapes", name]);
    }
  const scopeParents = new Map<Scope, Scope | null>();
  const active = new Set(regions);
  for (const { scope, parent } of scopesOf(r.scopes)) {
    scopeParents.set(scope, parent);
    if (!active.has("tree") && !active.has(canonicalAt(scope.at))) continue;
    for (let n: Scope | null = scope; n; n = scopeParents.get(n) ?? null) for (const f of [n.form].flat()) roots.push(["forms", f]);
  }
  return changed(before, now, roots);
}

export function entityChanges(before: Vocabulary, now: Vocabulary, lines: readonly Line[], id: string) {
  const roots: Term[] = [];
  for (const l of lines) {
    if (l.pred === "is") roots.push(["kinds", String(l.val)]);
    else if (l.pred !== "pass" && l.pass === id) roots.push(["properties", l.pred]);
  }
  return changed(before, now, roots);
}
