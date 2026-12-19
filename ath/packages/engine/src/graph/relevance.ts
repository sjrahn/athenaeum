// Owner choices are views of the current corpus, never fields on the record or evidence.
import { ASPECTS } from "../address/address.ts";
import type { RecordDoc } from "../record/document.ts";
import { scopesOf } from "../record/tree.ts";
import { refinesChain } from "../vocab/load.ts";
import type { Vocabulary } from "../vocab/terms.ts";
import { type Held, isEntityName, type Line } from "./entity.ts";
import type { Ruling } from "./rulings.ts";

export type Selection = Partial<Record<"origin" | "entity" | "form" | "kind", string>>;
export function selectionOf(val: unknown): Selection | null {
  if (!val || typeof val !== "object" || Array.isArray(val) || !Object.keys(val).length) return null;
  for (const [k, value] of Object.entries(val)) {
    if (!["origin", "entity", "form", "kind"].includes(k) || typeof value !== "string" || !value.trim()) return null;
    if (k === "entity" && (!value.startsWith("ath://") || !isEntityName(value.slice(6)))) return null;
  }
  return val as Selection;
}

export interface Match {
  ruling: string;
  subject: string;
  why: string;
  scopes?: string[];
}
interface Labels {
  origins: Set<string>;
  forms: Map<string, Set<string>>;
  readings: Map<string, Set<string>>;
}

function add<K, V>(table: Map<K, Set<V>>, key: K, value: V) {
  const values = table.get(key) ?? new Set<V>();
  values.add(value);
  table.set(key, values);
}

export class Selections {
  readonly records = new Map<string, Labels>();
  private readonly kinds = new Map<string, Set<string>>();
  private readonly citedBy = new Map<string, Set<string>>();
  constructor(
    private readonly vocab: Vocabulary,
    entities: ReadonlyMap<string, Held[]>,
  ) {
    for (const [name, lines] of entities)
      this.entity(
        name,
        lines.map((h) => h.line),
      );
  }

  entity(name: string, lines: readonly Line[]) {
    for (const l of lines) {
      if (l.pred === "is" && typeof l.val === "string") for (const k of refinesChain(this.vocab, "kinds", l.val)) add(this.kinds, name, k);
      for (const e of l.ev ?? []) {
        const hash = /^ath:\/\/([0-9a-f]{64})(?:[?#]|$)/.exec(e.anchor)?.[1];
        if (hash) add(this.citedBy, hash, name);
      }
    }
  }

  // Multiple layers can deliver the same artifact with different testimony.
  record(hash: string, record: RecordDoc) {
    const labels: Labels = this.records.get(hash) ?? { origins: new Set(), forms: new Map(), readings: new Map() };
    for (const o of record.origins ?? []) {
      const tool = (o.producer as { tool?: string } | undefined)?.tool;
      if (tool) labels.origins.add(tool);
    }
    for (const { scope } of scopesOf(record.scopes)) {
      for (const form of [scope.form].flat()) for (const f of refinesChain(this.vocab, "forms", form)) add(labels.forms, f, scope.at);
      for (const a of ASPECTS) if (scope[a] !== undefined) add(labels.readings, a, scope.at);
    }
    for (const [at, bodies] of Object.entries(record.readings ?? {}))
      for (const a of ASPECTS) if (bodies[a] !== undefined) add(labels.readings, a, at);
    this.records.set(hash, labels);
  }

  private entityFits(name: string, sel: Selection) {
    return (!sel.entity || sel.entity === `ath://${name}`) && (!sel.kind || this.kinds.get(name)?.has(sel.kind));
  }

  match(subject: string, sel: Selection, followCitations = true): Omit<Match, "ruling"> | null {
    if (isEntityName(subject)) {
      if (sel.origin || sel.form || !this.entityFits(subject, sel)) return null;
      return { subject, why: sel.kind ? `is a ${sel.kind}` : "is the entity it seeks" };
    }
    const labels = this.records.get(subject);
    const reasons: string[] = [];
    if (sel.origin) {
      if (!labels?.origins.has(sel.origin)) return null;
      reasons.push(`came from ${sel.origin}`);
    }
    let scopes: string[] | undefined;
    if (sel.form) {
      const matches = labels?.forms.get(sel.form);
      if (!matches?.size) return null;
      scopes = [...matches];
      reasons.push(`has a ${sel.form}`);
    }
    if (sel.entity || sel.kind) {
      if (!followCitations) return null;
      const cited = [...(this.citedBy.get(subject) ?? [])].find((n) => this.entityFits(n, sel));
      if (!cited) return null;
      reasons.push(`evidences ${cited}${sel.kind ? `, a ${sel.kind}` : ""}`);
    }
    return { subject, why: reasons.join(", "), ...(scopes ? { scopes } : {}) };
  }

  relevant(subject: string, rulings: readonly Ruling[]): Match[] {
    const hits: Match[] = [];
    for (const r of rulings) {
      if (r.pred !== "seek") continue;
      const sel = selectionOf(r.val.select);
      const hit = sel && this.match(subject, sel);
      if (hit) hits.push({ ruling: r.id, ...hit });
    }
    return hits;
  }

  // An artifact selection can ask for a reading. Without a form, any reading of
  // the named aspect meets that request. A selected form requires one per scope.
  missing(hash: string, sel: Selection, aspect: string): string[] {
    if (!(ASPECTS as readonly string[]).includes(aspect)) return [];
    const match = this.match(hash, sel);
    if (!match) return [];
    const found = this.records.get(hash)?.readings.get(aspect);
    if (!match.scopes) return found?.size ? [] : [aspect];
    return match.scopes.filter((at) => !found?.has(at)).map((at) => `${aspect} at ${at}`);
  }
}
