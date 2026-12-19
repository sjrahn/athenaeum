import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Instance, recordPath, writeRecord } from "@ath/engine/instance/instance.ts";
import { passOf } from "@ath/engine/pass/coverage.ts";
import { applyStaged, changedReadings } from "@ath/engine/pass/sign.ts";
import type { StagedPass } from "@ath/engine/pass/staging.ts";
import { emitRecord, loadRecord, type RecordDoc } from "@ath/engine/record/document.ts";
import { stageOf } from "@ath/engine/record/stage.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { parse } from "yaml";
import { ath, scratch, TESTDATA } from "./harness.ts";

const id = "a".repeat(64);
const pin = "b3:1234567890abcdef";
const pass = { by: "a", verify: "b", vocab: pin, date: "2026-01-01" };
const stage: StagedPass = { id: "p2", kind: "record", by: "a", subject: id, opened: pass.date, against: null, vocab: pin };

test("duplicate keys, nested mappings, aliased addresses, empty judgments and malformed pass headers fail closed", () => {
  for (const input of [
    'shape: a\n"shape": b\n',
    String.raw`{shape: a, "sh\u0061pe": b}`,
    `intrinsics:\n  note: ${"a".repeat(8192)}\n  note: other`,
    "origins: [{x: {a: one, a: two}}]",
    "receipts: [{actor: a, received: now, name: n, bad: true}]",
    "readings: {whole: {text: a, text: b}}",
    'readings: {"t=0,1": {text: a}, "t=0.0,1.00": {text: b}}',
    "readings: {}",
    "readings: {whole: {}}",
    "scopes: []",
    "scopes: [{form: [], at: whole}]",
    "scopes: [{form: line, at: whole, text: 123}]",
    "scopes: [{form: line, at: whole, scopes: []}]",
    ...[{ date: "2026-02-30" }, { by: "b" }, { note: 999 }, { vocab: "b3:1" }].map((bad) =>
      JSON.stringify({ passes: { p1: { ...pass, ...bad } } }),
    ),
  ])
    expect(() => loadRecord(input), input.slice(0, 100)).toThrow();
  expect(loadRecord("origins: [{open: {shape: free}}]").origins).toEqual([{ open: { shape: "free" } }]);
});

test("Unicode and embedded controls survive both parsers, including on very large canonical projections", () => {
  const text = "a\u0000b\nc\u0085\nz \r\n👤  \ne\u0301\u2028x\u2029";
  const r = { intrinsics: { note: "z".repeat(32768) }, readings: { whole: { text, cells: ["", "off", "0123", ":", text], tex: "a\nb" } } };
  const raw = emitRecord(r);
  expect(loadRecord(raw)).toEqual(r);
  expect(parse(raw)).toEqual(r);
  expect(emitRecord(loadRecord(raw))).toBe(raw);
});

test("writer checks the emitted candidate before replacement and cleans up a failed rename", () => {
  const i: Instance = {
    root: scratch(),
    config: { name: "one", id: "fixture", shard: { records: 0, entities: 0 } },
    base: null,
    readonly: false,
  };
  const p = recordPath(i, id);
  const original = { intrinsics: { mime: "text/plain" } };
  writeRecord(i, id, original);
  const before = readFileSync(p);
  for (const invalid of [
    { readings: { whole: {} } },
    { scopes: [] },
    { passes: {} },
    { readings: { whole: { text: "ok", extra: 1 } } },
  ] as RecordDoc[]) {
    expect(() => writeRecord(i, id, invalid)).toThrow();
    expect(readFileSync(p)).toEqual(before);
  }
  const blocked = "b".repeat(64);
  mkdirSync(recordPath(i, blocked));
  expect(() => writeRecord(i, blocked, original)).toThrow();
  expect(readdirSync(join(i.root, "corpus/records")).filter((p) => p.endsWith(".tmp"))).toEqual([]);
});

test("a bare scope adopts the full body, a partial reread replaces it and reports each lost aspect", () => {
  const before: RecordDoc = { intrinsics: { mime: "image/png" }, passes: { p1: pass }, readings: { whole: { text: "word", tex: "x" } } };
  const old = structuredClone(before);
  const apply = (prev: RecordDoc, patch: Partial<StagedPass>) => applyStaged(prev, {}, { ...stage, ...patch }, "b", pass.date);
  const sc = { at: "whole", form: "line" };
  const formed = apply(before, { scopes: [sc], attests: ["structure"] });
  expect(formed.problems).toEqual([]);
  expect(formed.record.scopes).toEqual([{ ...sc, text: "word", tex: "x" }]);
  expect(stageOf(formed.record)).toBe("formed");
  expect(changedReadings(before, formed.record)).toEqual([]);
  const edit = apply(formed.record, { id: "p3", readings: { whole: { text: "WORD" } } });
  expect(changedReadings(formed.record, edit.record)).toEqual([{ at: "whole", removed: ["tex"], changed: ["text"] }]);
  expect(passOf(edit.record, "tree")).toBe("p2");
  expect(passOf(edit.record, "whole")).toBe("p3");
  expect(stageOf(edit.record)).toBe("read");
  expect(apply(before, { ...stage, readings: { whole: { text: "bad" } }, retire: ["whole"] }).problems.length).toBeGreaterThan(0);
  expect(
    apply(before, { scopes: [{ ...sc, text: "a" }], readings: { whole: { text: "b" } }, attests: ["structure"] }).problems.length,
  ).toBeGreaterThan(0);
  expect(before).toEqual(old);
});

test("colliding entries in a request cannot clobber previous staging, and a later explicit edit can replace it", async () => {
  const dir = scratch(),
    root = join(dir, "library"),
    file = join(dir, "stage.yaml"),
    source = join(dir, "test.mp4");
  const bytes = readFileSync(join(TESTDATA, "synthetic/countdown.mp4"));
  const h = await blake3Hex(bytes);
  writeFileSync(source, bytes);
  const env = { ATH_ACTOR: "fixture" };
  expect((await ath(["instance", "init", root], { env, cwd: dir })).code).toBe(0);
  const run = (...args: string[]) => ath(["--json", ...args], { env, cwd: root });
  expect((await run("ingest", source)).code).toBe(0);
  expect((await run("pass", "open", h)).code).toBe(0);
  const path = join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`);
  const before = readFileSync(path);
  const put = (...args: string[]) => run("pass", "stage", h, "p1", ...args);
  expect((await put("--at", "t=0,1", "--text", "keep")).code).toBe(0);
  for (const content of [
    'readings: {"t=0,1": {text: a}, "t=0.0,1.00": {text: b}}',
    'readings: {"t=0,1": {text: a, "text": bad}}',
    'readings: {"t=0,1": {}}',
    "scopes: []",
  ]) {
    writeFileSync(file, content);
    expect([64, 73]).toContain((await put("--file", file)).code);
  }
  writeFileSync(file, 'readings: {"t=0,1": {text: a}}');
  expect([64, 73]).toContain((await put("--at", "t=0.0,1.0", "--text", "b", "--file", file)).code);
  const show = async () => ((await run("pass", "show", h)).json() as { data: { open: StagedPass[] } }).data.open[0];
  expect((await show())?.readings).toEqual({ "t=0,1": { text: "keep" } });
  expect((await put("--at", "t=0.0,1", "--text", "abc\u0000\ndef")).code).toBe(0);
  expect((await run("pass", "sign", h, "p1")).code).toBe(77);
  expect(readFileSync(path)).toEqual(before);
  const result = await ath(["--json", "pass", "sign", h, "p1"], { cwd: root, env: { ATH_ACTOR: "other" } });
  expect(result.code, result.stdout).toBe(0);
  expect(loadRecord(readFileSync(path, "utf8")).readings).toEqual({ "t=0,1": { text: "abc\u0000\ndef" } });
  expect((await run("pass", "open", h)).code).toBe(0);
  expect((await run("pass", "stage", h, "p2", "--at", "t=0,1", "--text", "new")).code).toBe(0);
  const entity = join(root, "graph/entities/te");
  mkdirSync(entity, { recursive: true });
  writeFileSync(
    join(entity, "test-person.jsonl"),
    `${JSON.stringify({ pred: "title", val: "x", pass: "p1", ev: [{ anchor: `ath://${h}?t=0,1&text` }] })}\n`,
  );
  expect(await show()).toMatchObject({
    preview: { references: [{ entity: "test-person", pred: "title" }], changes: [{ at: "t=0,1", changed: ["text"] }] },
  });
});
