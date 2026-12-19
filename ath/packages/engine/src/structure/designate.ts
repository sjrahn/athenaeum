// Derived addresses (§7.6). Each lookup works on one artifact's tree. The returned
// intrinsic address travels with the result. None of the numbering is written back.
import { AthError } from "@ath/kit/errors.ts";
import { canonicalAt, contains } from "../address/address.ts";
import { refinesChain } from "../vocab/load.ts";
import { effectiveRules } from "../vocab/rules.ts";
import type { Vocabulary } from "../vocab/terms.ts";

type J = Record<string, unknown>;
export interface TreeScope {
  form: string | string[];
  at: string;
  scopes?: TreeScope[];
  [k: string]: unknown;
}

export function byPosition(scopes: readonly TreeScope[], path: string): TreeScope | null {
  let level: readonly TreeScope[] | undefined = scopes;
  let s: TreeScope | null = null;
  for (const p of path.split("/")) {
    if (!/^[1-9]\d*$/.test(p)) return null;
    const i = Number(p) - 1;
    if (!level?.[i]) return null;
    s = level[i]!;
    level = s.scopes;
  }
  return s;
}

const value = (s: TreeScope, name: string) => s[name] ?? (s.fields as J | undefined)?.[name];
interface Entry {
  scope: TreeScope;
  start: number;
  // Half-open depth-first ranges for explicit children and the section a heading opens.
  end: number;
  sectionEnd?: number;
  paragraph?: number;
  grid?: Entry[];
  designators: J[];
}

function labels(e: Entry, key: string) {
  const out: string[] = [];
  for (const d of e.designators) {
    if (d.address !== key) continue;
    const raw = value(e.scope, String(d.name));
    if (typeof raw !== "string") continue;
    out.push(raw);
    if (typeof d.pattern === "string") {
      const m = new RegExp(d.pattern).exec(raw);
      if (m?.[1] !== undefined) out.push(m[1]);
    }
  }
  return out;
}

export interface ScopeMatch {
  scope: TreeScope;
  at: string;
  cell?: string;
}

function index(s: string): number {
  if (!/^(?:0|[1-9]\d*)$/.test(s) || !Number.isSafeInteger(Number(s))) throw new AthError("USAGE", `invalid row or column ${s}`);
  return Number(s);
}

export function navigation(v: Vocabulary, scopes: readonly TreeScope[]) {
  const entries: Entry[] = [];
  const lookup = new Map<TreeScope, Entry>();
  const tables: Entry[] = [],
    detached: Entry[] = [];
  const headings: { e: Entry; level: number; count: number }[] = [];
  let preamble = 0;
  function close(level: number) {
    while (headings.length && headings.at(-1)!.level >= level) headings.pop()!.e.sectionEnd = entries.length;
  }
  function visit(scope: TreeScope, grid?: Entry[]) {
    const rules = effectiveRules(v, scope.form);
    const designators = rules.fields.filter((f) => f.type === "designator");
    const has = (key: string) => designators.some((d) => d.address === key);
    const forms = [scope.form].flat().flatMap((f) => refinesChain(v, "forms", f));
    const e: Entry = { scope, start: entries.length, end: entries.length + 1, designators };
    const depth = value(scope, "level");
    if (
      typeof depth === "number" &&
      (has("sec") || forms.includes("heading") || rules.fields.some((d) => d.name === "level" && d.type === "int"))
    ) {
      close(depth);
      headings.push({ e, level: depth, count: 0 });
    }
    if (has("para") || forms.includes("paragraph")) {
      const h = headings.at(-1);
      e.paragraph = h ? ++h.count : ++preamble;
    }
    if (
      has("table") ||
      forms.includes("table") ||
      (rules.reads === "none" && rules.expects.some((f) => effectiveRules(v, f).reads === "cells"))
    ) {
      e.grid = [];
      tables.push(e);
      grid = e.grid;
    } else if (rules.reads === "cells" && Array.isArray(scope.cells)) {
      if (grid) grid.push(e);
      else detached.push(e);
    }
    lookup.set(scope, e);
    entries.push(e);
    for (const child of scope.scopes ?? []) visit(child, grid);
    e.end = entries.length;
  }
  for (const s of scopes) visit(s);
  close(-Infinity);
  // Some page trees place the rows under their own pages, beside a table
  // spanning a union of boxes. Never guess between two overlapping tables.
  for (const row of detached) {
    const containers = tables.filter((e) => contains(e.scope.at, row.scope.at));
    if (containers.length === 1) containers[0]!.grid!.push(row);
  }
  for (const e of tables) e.grid!.sort((a, b) => a.start - b.start);
  function info(s: TreeScope) {
    const e = lookup.get(s)!;
    return {
      ...(e.paragraph !== undefined ? { paragraph: e.paragraph } : {}),
      ...(e.sectionEnd !== undefined ? { sectionThrough: entries[e.sectionEnd - 1]!.scope.at } : {}),
      ...(e.grid ? { grid: e.grid.map(({ scope }) => ({ at: scope.at, cells: scope.cells as string[] })) } : {}),
    };
  }
  function select(query: string): ScopeMatch[] {
    const addr = query.replace(/^\?/, "");
    if (/^\d+(\/\d+)*$/.test(addr)) {
      const s = byPosition(scopes, addr);
      return s ? [{ scope: s, at: s.at }] : [];
    }
    const pairs = addr.split("&").map((part) => {
      const sep = part.indexOf("=");
      if (sep < 1 || sep === part.length - 1) throw new AthError("USAGE", `'${part}' is not key=value`);
      return [part.slice(0, sep), part.slice(sep + 1)] as const;
    });
    let hit: Entry[] = [];
    let column: number | undefined;
    for (const [i, [key, val]] of pairs.entries()) {
      if (i && key === "col") {
        if (i !== pairs.length - 1) throw new AthError("USAGE", "col must be last");
        column = index(val);
      } else if (i && key === "row" && hit.some((h) => h.grid)) {
        const n = index(val);
        hit = hit.flatMap((h) => (h.grid?.[n] ? [h.grid[n]!] : []));
      } else {
        hit = entries.filter(
          (e) =>
            labels(e, key).includes(val) &&
            (!i ||
              hit.some((h) => h !== e && ((h.start < e.start && e.start < (h.sectionEnd ?? h.end)) || contains(h.scope.at, e.scope.at)))),
        );
      }
      if (!hit.length) return [];
    }
    const results: ScopeMatch[] = [];
    for (const { scope } of new Set(hit)) {
      if (column === undefined) results.push({ scope, at: scope.at });
      else if (Array.isArray(scope.cells) && typeof scope.cells[column] === "string") {
        results.push({ scope, at: canonicalAt(`${scope.at}&col=${column}`), cell: scope.cells[column] });
      }
    }
    return results;
  }
  return { info, select };
}

export function byDesignators(v: Vocabulary, scopes: readonly TreeScope[], query: string): TreeScope[] {
  return navigation(v, scopes)
    .select(query)
    .map(({ scope, at }) => (scope.at === at ? scope : { ...scope, at }));
}
