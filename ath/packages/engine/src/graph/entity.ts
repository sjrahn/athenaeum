// entity.ts — an entity's file (spec §14.1, §6): `graph/entities/<shard>/<name>.jsonl`, its passes as `pass` lines (the
// one line with no authorship), its kinds as `is` lines, and one line per claim per pass that evidenced it. A line's
// identity: a claim (pred, val, qual, pass); `is` (pred, val); a `pass` line (pred, id). A file is sorted by identity,
// each line canonical. Across a chain an entity is the union of its files; a pass id names a pass in the file of the
// instance that holds it, so an extension's p2 and its base's p2 are two passes.
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { byCodePoint, canonicalJson, canonicalLine, type JsonObject, parseLines } from "@ath/kit/canonical.ts";
import { AthError } from "@ath/kit/errors.ts";
import { writeAtomic } from "@ath/kit/fs.ts";
import { chain, entityPath, type Instance } from "../instance/instance.ts";
import { evidenceProblem } from "./binding.ts";

export interface EvidenceEntry {
  anchor: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  mode: "stated" | "inferred" | "reported";
  reason?: string;
  binding: string | null;
}

export interface Line extends JsonObject {
  pred: string;
  val: unknown;
  qual?: JsonObject;
  ev?: EvidenceEntry[];
  pass?: string;
  by?: string;
}

/** A line as the chain holds it: with the instance whose file holds it. */
export interface Held {
  line: Line;
  instance: string;
}

export const NAME = /^[a-z0-9][a-z0-9-]*$/;
export const isEntityName = (n: string) => NAME.test(n) && !/^[0-9a-f]+$/.test(n);

/** A line's identity (§6.3.1). */
export function lineIdentity(l: Line): string {
  if (l.pred === "pass") return `pass\u0000${(l.val as JsonObject).id}`;
  if (l.pred === "is") return `is\u0000${canonicalJson(l.val)}`;
  return `claim\u0000${l.pred}\u0000${canonicalJson(l.val)}\u0000${canonicalJson(l.qual ?? null)}\u0000${l.pass ?? ""}`;
}

/** The claim a line is a line of: (pred, val, qual), its pass aside. */
export const claimKey = (l: Line): string => `${l.pred}\u0000${canonicalJson(l.val)}\u0000${canonicalJson(l.qual ?? null)}`;

export function sortLines(lines: readonly Line[]): Line[] {
  const by = new Map<string, Line>();
  for (const l of lines) by.set(lineIdentity(l), l);
  return [...by.entries()].sort(([a], [b]) => byCodePoint(a, b)).map(([, l]) => l);
}

export const serializeEntity = (lines: readonly Line[]): string =>
  sortLines(lines)
    .map((l) => `${canonicalLine(l)}\n`)
    .join("");

export function ownEntity(i: Instance, name: string): Line[] | null {
  const p = entityPath(i, name);
  if (!existsSync(p)) return null;
  try {
    const lines = parseLines(readFileSync(p, "utf8"), relative(i.root, p)) as Line[];
    for (const [j, l] of lines.entries()) {
      const problem = lineShapeProblem(l);
      if (problem) throw new AthError("CONFLICT", `${name}, line ${j + 1}: ${problem}`);
    }
    return lines;
  } catch (e) {
    throw new AthError("CONFLICT", (e as Error).message);
  }
}

/** An entity across the chain: every instance's lines, the deepest first. */
export function entityView(i: Instance, name: string): Held[] | null {
  const out: Held[] = [];
  for (const x of chain(i).reverse()) for (const line of ownEntity(x, name) ?? []) out.push({ line, instance: x.config.name });
  return out.length ? out : null;
}

export function writeEntity(i: Instance, name: string, lines: readonly Line[]): string {
  if (i.readonly) throw new AthError("CONFLICT", `${i.config.name} is a base and is read-only here`);
  const p = entityPath(i, name);
  writeAtomic(p, checkedEntity(lines));
  return relative(i.root, p);
}

const object = (x: unknown): x is JsonObject => !!x && typeof x === "object" && !Array.isArray(x);
function lineShapeProblem(l: Line): string | null {
  if (!object(l) || typeof l.pred !== "string" || !l.pred || !("val" in l)) return "a line needs a predicate and a value";
  if (l.pred === "pass" && (!object(l.val) || typeof l.val.id !== "string")) return "a pass needs an id";
  if (l.qual !== undefined && !object(l.qual)) return "qual is a mapping";
  if (l.ev !== undefined && (!Array.isArray(l.ev) || l.ev.some((e) => !object(e) || typeof e.anchor !== "string")))
    return "ev is an array of entries with anchors";
  return null;
}

export function passIds(lines: readonly Line[]): Set<string> {
  return new Set(lines.filter((l) => l.pred === "pass").map((l) => String((l.val as JsonObject).id)));
}

/** Validate before signing, sorting or preparing a multi-file journal. The checker can still compare
 * a file with its canonical representation and name the faulty line without rewriting it. */
export function checkedEntity(lines: readonly Line[]): string {
  for (const l of lines) {
    const problem = lineShapeProblem(l);
    if (problem) throw new AthError("CONFLICT", problem);
  }
  const ids = passIds(lines);
  for (const l of lines) {
    const problem = authorshipProblem(l, ids);
    if (problem) throw new AthError("CONFLICT", `${l.pred}: ${problem}`);
    for (const e of l.ev ?? []) {
      const issue = evidenceProblem(e);
      if (issue) throw new AthError("CONFLICT", issue);
    }
  }
  return serializeEntity(lines);
}

/** Only authored fields survive. In particular standing, status, demand, revision, and derived
 * lookup information belong to no line of an entity file (§§6.2, 12, 14.1, 17.2). */
export function authorshipProblem(l: Line, passes: ReadonlySet<string>): string | null {
  const allowed = l.pred === "pass" ? ["pred", "val"] : l.pred === "is" ? ["pred", "val", "pass"] : ["pred", "val", "qual", "ev", "pass"];
  const extra = Object.keys(l).find((k) => !allowed.includes(k));
  if (extra) return `undeclared entity key ${extra}`;
  if (l.pred === "pass") {
    const p = l.val as JsonObject;
    const field = Object.keys(p).find((k) => !["id", "by", "verify", "vocab", "date", "note"].includes(k));
    if (field) return `undeclared pass key ${field}`;
    if (typeof p.id !== "string" || !/^p[1-9]\d*$/.test(p.id)) return "invalid pass id";
    if (typeof p.by !== "string" || !p.by.trim() || typeof p.verify !== "string" || !p.verify.trim() || p.by === p.verify)
      return "a pass requires distinct author and verifier";
    if (typeof p.vocab !== "string" || !/^b3:[a-f0-9]{16}$/.test(p.vocab)) return "malformed vocabulary pin";
    if (
      typeof p.date !== "string" ||
      !/^\d{4}-\d\d-\d\d$/.test(p.date) ||
      !Number.isFinite(Date.parse(p.date)) ||
      new Date(p.date).toISOString().slice(0, 10) !== p.date
    )
      return "expected calendar date";
    if (p.note !== undefined && typeof p.note !== "string") return "a pass note is text";
    return null;
  }
  if (typeof l.pass !== "string" || !passes.has(l.pass)) return `its pass ${l.pass} is no pass of this file`;
  if (l.pred !== "is" && !Array.isArray(l.ev)) return "each claim needs its evidence array";
  return null;
}
