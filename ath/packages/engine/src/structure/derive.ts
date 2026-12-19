// derive.ts — structure from a shape (spec §11.7). Every `select`, `columns` and `spine` line along the artifact's shape
// chain mints scopes from the parse: a selected node is a scope of `form` at its span (or its route); its parent is
// the nearest enclosing scope of the form `in` names, else it is top-level; siblings in byte order; a line with
// `field` fills that field of the nearest enclosing scope of `form` (with `attr`, from the node's source); a line with
// `reads` makes the node that scope's reading; `level` sets a heading's level. A sheet's declared header row and its
// rows; a container's route scopes. On a structured artifact this is its structure, derived and never stored; on a
// rendered one it is a proposal (§11.7.5). Chrome is what the shape's and the record's declared rules say (§8.4.6).
import { byCodePoint } from "@ath/kit/canonical.ts";
import { AthError } from "@ath/kit/errors.ts";
import { canonicalAt, contains, encodePath, parseAddress } from "../address/address.ts";
import { delimiterFor, parseCsv } from "../formats/csv/parse.ts";
import { formatOf } from "../formats/index.ts";
import type { PageWords } from "../formats/pdf/words.ts";
import { type Selected, type SelectParse, select } from "../select/select.ts";
import { all, refinesChain } from "../vocab/load.ts";
import { effectiveRules } from "../vocab/rules.ts";
import type { Vocabulary } from "../vocab/terms.ts";

type J = Record<string, unknown>;

export type DScope = {
  form: string | string[];
  at: string;
  fields: J;
  cells?: string[];
  sourceRange?: [number, number];
  /** The node the scope reads, where its shape names one, and the aspect (§11.7.1). */
  reads?: { at: string; aspect: string; text: string };
  /** The selected node's text: the scope's surface where it reads no other node. */
  text: string;
  scopes: DScope[];
};

export interface ChromeRun {
  at: string;
  text: string;
  role?: string;
}

const spanOf = (at: string): [number, number] | null => {
  const r = parseAddress(at).regions[0]!;
  return r.bytes ? [r.bytes[0], r.bytes[1]] : null;
};
const enclosing = (outer: string, inner: string) => outer === inner || contains(outer, inner);

/** The shape chain's lines of a predicate, the shape's own first. */
const chainLines = (v: Vocabulary, shape: string, pred: string): J[] =>
  refinesChain(v, "shapes", shape).flatMap((s) => all(v.shapes.get(s), pred) as J[]);

/** A form's field declaration, along its refines chain. */
function fieldDecl(v: Vocabulary, form: string, name: string): J | undefined {
  for (const f of refinesChain(v, "forms", form)) {
    const d = (all(v.forms.get(f), "field") as J[]).find((x) => x.name === name);
    if (d) return d;
  }
  return undefined;
}

/** A value filled from a source (§10.7.4): verbatim; where the field declares a pattern, its first capture. */
function fill(v: Vocabulary, form: string, field: string, raw: string): string {
  const d = fieldDecl(v, form, field);
  if (!d || typeof d.pattern !== "string") return raw;
  const m = new RegExp(d.pattern).exec(raw);
  return m ? (m[1] ?? m[0]) : raw;
}

// Compare values supplied by the format. Do not coerce source strings to dates or
// floating point numbers. Missing order values follow values, ties keep source order.
function compareOrder(a: string | undefined, b: string | undefined) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const number = /^-?\d+$/;
  if (number.test(a) && number.test(b)) {
    const x = BigInt(a),
      y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (number.test(a) !== number.test(b)) return number.test(a) ? -1 : 1;
  return byCodePoint(a, b);
}

// Patterns apply to the printed label. The source text remains unchanged and is
// still what a citation binds. No unmarked integer is promoted to a designator.
function designators(v: Vocabulary, s: DScope) {
  for (const field of effectiveRules(v, s.form).fields) {
    const { name, where, pattern } = field;
    if (
      field.type !== "designator" ||
      typeof name !== "string" ||
      typeof pattern !== "string" ||
      typeof where !== "string" ||
      s.fields[name] !== undefined
    )
      continue;
    const label = new RegExp(pattern);
    const body = s.reads?.text ?? s.text;
    if (where === "leading" || where === "trailing") {
      const text = body.trim();
      // The field pattern may anchor both ends of the label. Only the edge
      // facing the rest of the reading needs to become a word boundary.
      const re =
        where === "leading"
          ? new RegExp(`^(?:${pattern.replace(/(?<!\\)\$$/, "")})(?=\\s|$)`)
          : new RegExp(`(?<!\\S)(?:${pattern.replace(/^\^/, "")})$`);
      const raw = re.exec(text)?.[0];
      if (raw && label.test(raw)) s.fields[name] = raw;
    } else if (where !== "margin") {
      const candidates = new Set<string>();
      for (const { scope } of positional(s.scopes)) {
        if (![scope.form].flat().some((f) => refinesChain(v, "forms", f).includes(where))) continue;
        const match = label.exec(scope.reads?.text ?? scope.text);
        if (match?.[0]) candidates.add(match[0]);
      }
      if (candidates.size === 1) s.fields[name] = [...candidates][0]!;
    }
  }
}

/** The scopes the chain's select lines mint from a parse. */
export function deriveSelect(v: Vocabulary, shape: string, parse: SelectParse): DScope[] {
  const lines = chainLines(v, shape, "select");
  const minted: (DScope & { _in?: string })[] = [];
  const keys = new Map<DScope, string>();
  const orderBy = (s: DScope, l: J, n: Selected) => {
    if (typeof l.ord !== "string") return;
    const k = l.ord === "path" ? n.path : l.ord === "bytes" ? n.start?.toString() : n.attr(l.ord);
    if (k == null) return;
    if (keys.has(s) && keys.get(s) !== k) throw new AthError("CONFLICT", `conflicting orders at ${s.at}`);
    keys.set(s, k);
  };
  const byAt = new Map<string, DScope & { _in?: string }>();
  for (const l of lines.filter((x) => x.field === undefined && x.reads === undefined)) {
    for (const n of select(parse, l.selector)) {
      const at = canonicalAt(n.at);
      const have = byAt.get(at);
      if (have) {
        orderBy(have, l, n);
        if (typeof l.in === "string") {
          if (have._in && have._in !== l.in) throw new AthError("CONFLICT", `conflicting parents at ${at}`);
          have._in = l.in;
        }
        if (typeof l.level === "number") {
          if (have.fields.level !== undefined && have.fields.level !== l.level)
            throw new AthError("CONFLICT", `conflicting levels at ${at}`);
          have.fields.level = l.level;
        }
        const forms = [have.form].flat();
        if (!forms.includes(String(l.form))) have.form = [...forms, String(l.form)].sort();
        continue;
      }
      const s: DScope & { _in?: string } = {
        form: String(l.form),
        at,
        fields: {},
        text: n.text,
        scopes: [],
        ...(typeof l.in === "string" ? { _in: l.in } : {}),
      };
      if (typeof l.level === "number") s.fields.level = l.level;
      else if (n.level !== undefined && l.form) s.fields.level = n.level;
      orderBy(s, l, n);
      byAt.set(at, s);
      minted.push(s);
    }
  }
  // Index enclosing byte ranges once per form. A message export can have thousands
  // of siblings, each with several selected fields. Scan backwards only as far as
  // some earlier interval could reach the requested node.
  type Span = { scope: DScope; start: number; end: number; through: number };
  const byForm = new Map<string, { spans: Span[]; other: DScope[] }>();
  const starts = new Map<DScope, number>();
  for (const s of minted) {
    const range = s.at.startsWith("bytes=") ? spanOf(s.at) : null;
    if (range) starts.set(s, range[0]);
    for (const f of new Set([s.form].flat().flatMap((name) => refinesChain(v, "forms", name)))) {
      const rows = byForm.get(f) ?? { spans: [] as Span[], other: [] as DScope[] };
      if (range) rows.spans.push({ scope: s, start: range[0], end: range[1], through: 0 });
      else rows.other.push(s);
      byForm.set(f, rows);
    }
  }
  for (const { spans } of byForm.values()) {
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    let through = 0;
    for (const row of spans) {
      through = Math.max(through, row.end);
      row.through = through;
    }
  }
  const nearest = (form: string, at: string, not?: DScope): DScope | null => {
    const rows = byForm.get(form);
    if (!rows) return null;
    const { spans, other } = rows;
    const region = at.startsWith("bytes=") ? spanOf(at) : null;
    let best: Span | undefined;
    if (region) {
      let left = 0,
        right = spans.length;
      while (left < right) {
        const mid = Math.floor((left + right) / 2);
        if (spans[mid]!.start <= region[0]) left = mid + 1;
        else right = mid;
      }
      for (let i = left - 1; i >= 0 && spans[i]!.through >= region[1]; i--) {
        const r = spans[i]!;
        if (r.scope === not || r.end < region[1]) continue;
        if (!best || r.end - r.start < best.end - best.start) best = r;
      }
    }
    return best?.scope ?? other.find((s) => s !== not && enclosing(s.at, at)) ?? null;
  };
  // fields and readings
  for (const l of lines.filter((x) => x.field !== undefined || x.reads !== undefined))
    for (const n of select(parse, l.selector)) {
      const s = nearest(String(l.form), canonicalAt(n.at));
      if (!s) continue;
      if (l.field !== undefined) {
        const raw = typeof l.attr === "string" ? n.attr(l.attr) : n.text;
        if (raw !== null && s.fields[String(l.field)] === undefined)
          s.fields[String(l.field)] = fill(v, String(l.form), String(l.field), raw);
      } else if (!s.reads) s.reads = { at: canonicalAt(n.at), aspect: String(l.reads), text: n.text };
    }
  // the tree: a scope with `in` hangs from the nearest enclosing scope of that form
  const top: DScope[] = [];
  for (const s of minted) {
    const parent = s._in ? nearest(s._in, s.at, s) : null;
    delete s._in;
    (parent ? parent.scopes : top).push(s);
  }
  const order = (xs: DScope[]) => {
    xs.sort((a, b) => compareOrder(keys.get(a), keys.get(b)) || (starts.get(a) ?? 0) - (starts.get(b) ?? 0));
    for (const x of xs) {
      order(x.scopes);
      designators(v, x);
    }
  };
  order(top);
  return top;
}

/** A sheet (§11.7.2): the declared header row of its `columns` form first, then every other row of the `rows` form. */
export function deriveSheet(
  v: Vocabulary,
  shape: string,
  bytes: Uint8Array,
  mime: string,
): { scopes: DScope[]; names: Map<number, string> } {
  const cols = chainLines(v, shape, "columns");
  const header = cols.find((c) => typeof c.header === "number");
  const rows = cols.find((c) => typeof c.rows === "string");
  const p = parseCsv(bytes, delimiterFor(mime));
  const scopes: DScope[] = [];
  const names = new Map<number, string>();
  for (const [i, r] of p.rows.entries()) {
    const cells = r.cells.map((c) => c.value);
    if (header && i === header.header) {
      for (const [k, c] of cells.entries()) names.set(k, c);
      scopes.unshift({
        form: String(header.form),
        at: `row=${i}`,
        fields: {},
        cells,
        sourceRange: [r.start, r.end],
        text: cells.join("\t"),
        scopes: [],
      });
    } else if (rows)
      scopes.push({
        form: String(rows.rows),
        at: `row=${i}`,
        fields: {},
        cells,
        sourceRange: [r.start, r.end],
        text: cells.join("\t"),
        scopes: [],
      });
  }
  return { scopes, names };
}

/** A structured artifact's structure, or a rendered artifact's proposed tree, from its shape: a sheet's rows, a
 * package's spine, the scopes its select lines name. */
export function deriveTree(
  v: Vocabulary,
  shape: string,
  mime: string,
  bytes: Uint8Array | null,
  parse: SelectParse | null,
  intrinsics: J,
): DScope[] {
  if (formatOf(mime).name === "csv") {
    if (!bytes) throw new AthError("CONFLICT", "a sheet requires source bytes");
    return deriveSheet(v, shape, bytes, mime).scopes;
  }
  return [...deriveSpine(v, shape, intrinsics), ...(parse ? deriveSelect(v, shape, parse) : [])];
}

/** A package's spine as route scopes in spine order (§11.7.3), from its intrinsics. */
export function deriveSpine(v: Vocabulary, shape: string, intrinsics: J): DScope[] {
  const spine = chainLines(v, shape, "spine")[0];
  if (!spine || !Array.isArray(intrinsics.spine)) return [];
  return (intrinsics.spine as string[]).map((p) => ({
    form: String(spine.form),
    at: canonicalAt(`path=${encodePath(p)}`),
    fields: {},
    text: "",
    scopes: [],
  }));
}

// ── chrome ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Chrome by the declared rules (§11.2.3, §8.4.6): selector rules over the parse; repetition rules over a PDF's lines. */
export function chromeOf(rules: readonly J[], parse: SelectParse | null, pages: readonly PageWords[] | null): ChromeRun[] {
  const out: ChromeRun[] = [];
  for (const r of rules) {
    if (r.selector !== undefined && parse)
      for (const n of select(parse, r.selector) as Selected[]) out.push({ at: canonicalAt(n.at), text: n.text });
    const rep = r.repeats as { pages?: number; share?: number } | undefined;
    if (rep && pages) {
      const places = Number(r.box ?? 3);
      const round = (x: number) => Math.round(x * 10 ** places) / 10 ** places;
      const mask = (t: string) => (r.mask === "digits" ? t.replace(/\d+/g, "#") : t);
      const seen = new Map<string, { pages: Set<number>; runs: { page: number; line: PageWords["lines"][number] }[] }>();
      for (const p of pages)
        for (const l of p.lines) {
          const key = `${mask(l.text)}|${round(l.y)}|${round(l.x0)}|${round(l.h)}`;
          const e = seen.get(key) ?? { pages: new Set(), runs: [] };
          e.pages.add(p.page);
          e.runs.push({ page: p.page, line: l });
          seen.set(key, e);
        }
      const roles = (r.roles as Record<string, string> | undefined) ?? {};
      for (const [key, e] of seen) {
        if (e.pages.size < Number(rep.pages ?? 1) || e.pages.size / pages.length < Number(rep.share ?? 0)) continue;
        const masked = key.split("|")[0]!;
        // a role's pattern is a masked run the line holds: a page number banded with other footer text keeps its role
        const role = Object.entries(roles).find(([, pat]) => masked.includes(pat))?.[0];
        for (const { page, line } of e.runs)
          out.push({
            at: canonicalAt(`page=${page}&bbox=${line.x0},${line.y},${Math.max(0, line.x1 - line.x0)},${line.h}`),
            text: line.text,
            role: role ?? (line.y < 0.5 ? "running-header" : "running-footer"),
          });
      }
    }
  }
  return [...new Map(out.map((r) => [r.at, r])).values()];
}

/** Every scope, depth first, with its positional address (§7.6.1): its positions from the root, 1-based. */
export function* positional<S extends { scopes?: S[] }>(
  scopes: readonly S[] | undefined,
  prefix: number[] = [],
): Generator<{ scope: S; path: number[] }> {
  for (const [i, s] of (scopes ?? []).entries()) {
    const path = [...prefix, i + 1];
    yield { scope: s, path };
    yield* positional(s.scopes, path);
  }
}
