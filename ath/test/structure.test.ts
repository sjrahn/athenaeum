import { expect, test } from "bun:test";
import { parseAddress } from "@ath/engine/address/address.ts";
import { proxy } from "@ath/engine/export/markdown.ts";
import { characterRemainder, renderedStructure } from "@ath/engine/export/structured.ts";
import { selectParse } from "@ath/engine/select/select.ts";
import { deriveSelect, deriveSheet } from "@ath/engine/structure/derive.ts";
import { byDesignators } from "@ath/engine/structure/designate.ts";
import { emptyVocabulary } from "@ath/engine/vocab/terms.ts";
import { bytesSource } from "@ath/kit/fs.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const select = (selector: string, form: string, more: Record<string, unknown> = {}) => ({
  pred: "select",
  val: { selector, form, ...more },
});
const field = (name: string, type: string, more: Record<string, unknown> = {}) => ({ pred: "field", val: { name, type, ...more } });

test("a structured source orders by the selected attribute, keeps ties stable and uses inherited form fields", () => {
  const v = emptyVocabulary();
  v.forms.set("note", [
    field("number", "designator", { address: "n", where: "leading", pattern: "^(\\d+)\\.$" }),
    field("label", "string", { pattern: "^id-(.+)$" }),
  ]);
  v.forms.set("message", [{ pred: "refines", val: "note" }]);
  v.forms.set("alias", []);
  v.shapes.set("base", [select("/items/*", "message", { ord: "index" }), select("/items/*/text", "message", { reads: "text" })]);
  v.shapes.set("thread", [
    { pred: "refines", val: "base" },
    select("/items/*", "alias"),
    select("/items/*", "alias"),
    select("/items/*/id", "note", { field: "label" }),
  ]);
  const bytes = enc(
    JSON.stringify({
      items: [
        { index: "10", text: "10. Hello", id: "id-A" },
        { index: "2", text: "2. Märchen", id: "id-B" },
        { text: "missing", id: "literal" },
        { index: "2", text: "3. Last", id: "id-C" },
      ],
    }),
  );
  const parse = selectParse(bytes, "application/json")!;
  const tree = deriveSelect(v, "thread", parse);
  expect(tree.map((x) => x.fields.label)).toEqual(["B", "C", "A", "literal"]);
  expect(tree.map((x) => x.fields.number)).toEqual(["2.", "3.", "10.", undefined]);
  expect(tree[0]!.form).toEqual(["alias", "message"]);
  expect(tree[0]!.reads?.text).toBe("2. Märchen");
  const [a, b] = parseAddress(tree[0]!.reads!.at).regions[0]!.bytes!;
  expect(new TextDecoder().decode(bytes.subarray(a, b))).toContain("2. Märchen");
  expect(byDesignators(v, tree, "n=2")[0]?.at).toBe(tree[0]!.at);
  expect(deriveSelect(v, "thread", parse)).toEqual(tree);
});

test("a projected designator can come from a trailing label or a caption in a descendant form", () => {
  const v = emptyVocabulary();
  v.forms.set("box", [field("id", "designator", { address: "table", where: "caption", pattern: "Table (\\d+)$" })]);
  v.forms.set("caption", []);
  v.forms.set("title", [{ pred: "refines", val: "caption" }]);
  v.forms.set("row", [field("tail", "designator", { where: "trailing", pattern: "^\\([a-z]\\)$" })]);
  v.shapes.set("report", [
    select("/boxes/*", "box"),
    select("/boxes/*/title", "title", { in: "box" }),
    select("/boxes/*/rows/*", "row", { in: "box" }),
  ]);
  const doc = selectParse(
    enc(
      JSON.stringify({
        boxes: [
          { title: "Table 7", rows: ["One (a)", "Two (b)"] },
          { title: "Table 8", rows: ["Three"] },
        ],
      }),
    ),
    "application/json",
  )!;
  const t = deriveSelect(v, "report", doc);
  expect(t.map((s) => s.fields.id)).toEqual(["Table 7", "Table 8"]);
  expect(t[0]!.scopes.map((s) => s.fields.tail)).toEqual([undefined, "(a)", "(b)"]);
  expect(t[1]!.scopes[1]!.fields).toEqual({});
  expect(byDesignators(v, t, "table=8")[0]?.at).toBe(t[1]!.at);
});

test("two matching selectors cannot give a single position contradictory parents or orders", () => {
  const v = emptyVocabulary();
  v.forms.set("unit", []);
  const doc = selectParse(enc('{"items":[{"a":2,"b":3}]}'), "application/json")!;
  for (const [a, b, why] of [
    [{ in: "first" }, { in: "second" }, "parents"],
    [{ ord: "a" }, { ord: "b" }, "orders"],
    [{ level: 1 }, { level: 2 }, "levels"],
  ] as const) {
    v.shapes.set("packet", [select("/items/*", "unit", a), select("/items/*", "unit", b)]);
    expect(() => deriveSelect(v, "packet", doc)).toThrow(why);
  }
});

test("a header away from row zero leads the tree without changing physical row offsets or splitting multiline cells", () => {
  const v = emptyVocabulary();
  v.shapes.set("sheet", [
    { pred: "columns", val: { header: 1, form: "header" } },
    { pred: "columns", val: { rows: "row" } },
  ]);
  const sheet = deriveSheet(v, "sheet", enc('note,🪶\r\nname,value\r\nbox,"a\nb"\r\n'), "text/csv");
  expect(sheet.scopes.map((s) => s.at)).toEqual(["row=1", "row=0", "row=2"]);
  expect(sheet.names.get(1)).toBe("value");
  expect(sheet.scopes[2]!.cells).toEqual(["box", "a\nb"]);
});

test("thousands of repeated child selectors attach to the nearest enclosing unit in the same artifact", () => {
  const v = emptyVocabulary();
  v.forms.set("unit", [field("name", "string")]);
  v.shapes.set("messages", [
    select("/*", "unit"),
    select("/*/note", "unit", { in: "unit" }),
    select("/*/note/name", "unit", { field: "name" }),
  ]);
  const doc = selectParse(
    enc(JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ note: { name: String(i) } })))),
    "application/json",
  )!;
  const t = deriveSelect(v, "messages", doc);
  expect(t.length).toBe(3000);
  expect(
    t.every((node, i) => node.fields.name === undefined && node.scopes.length === 1 && node.scopes[0]!.fields.name === String(i)),
  ).toBe(true);
});

test("character coverage counts the union of source ranges, not byte lengths or equal strings elsewhere", () => {
  const text = "é🪶e\u0301\r\né🪶e\u0301\r\n   ";
  const bytes = enc(text);
  const source = bytesSource(bytes);
  const length = enc("é🪶e\u0301\r\n").length;
  const scope = { form: "line", at: `bytes=0,${length}`, fields: {}, text: "é🪶é", scopes: [] };
  expect(characterRemainder(source, "utf-8", [scope, scope], [{ at: "bytes=2,6" }])).toEqual([9, 15]);
  expect(characterRemainder(source, "utf-8", [scope], [{ at: `bytes=${length},${length * 2}` }])).toEqual([3, 15]);
  const bom = bytesSource(enc("\ufeff👩‍🔧"));
  expect(characterRemainder(bom, "utf-8", [], [])).toEqual([3, 3]);
  const unicode = bytesSource(Buffer.from("\ufeffa🪶b", "utf16le"));
  expect(characterRemainder(unicode, "utf-16le", [], [{ at: "bytes=4,8" }])).toEqual([2, 3]);
  const split = bytesSource(enc(`é${"x".repeat(1024 * 1024 - 3)}🪶`));
  expect(characterRemainder(split, "utf-8", [], [])).toEqual([1048575, 1048575]);
});

test("the structured Markdown proxy uses physical sheet extents, without splitting quoted newlines or embedded pipes", () => {
  const v = emptyVocabulary();
  v.forms.set("header", [{ pred: "reads", val: "cells" }]);
  v.shapes.set("sheet", [{ pred: "columns", val: { header: 1, form: "header" } }]);
  const bytes = enc('uncovered,🪶\r\n"a|b","c\nd"\r\n');
  const { scopes } = deriveSheet(v, "sheet", bytes, "text/csv");
  const characters = characterRemainder(bytesSource(bytes), "utf-8", scopes, []);
  expect(characters).toEqual([[..."uncovered,🪶\r\n"].length, [...new TextDecoder().decode(bytes)].length]);
  const markdown = proxy({
    hash: "a".repeat(64),
    record: {},
    derived: renderedStructure(v, scopes, []),
    vocab: v,
    accepted: [],
    chrome: [],
    remainder: { characters },
  });
  expect(markdown).toContain("<!-- at row=1 -->");
  expect(markdown).toContain("| a\\|b | c<br>d |");
  expect(markdown).not.toContain("uncovered");
});
