import { expect, test } from "bun:test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { navigation, type TreeScope } from "@ath/engine/structure/designate.ts";
import { emptyVocabulary } from "@ath/engine/vocab/terms.ts";
import { ath, scratch, TESTDATA } from "./harness.ts";

const field = (address: string, pattern = "^(\\d+)\\.$") => ({
  pred: "field",
  val: { name: "num", type: "designator", where: "leading", pattern, address },
});
const reads = (val: string) => ({ pred: "reads", val });
const a = "page=1&bbox=0.1,0.3,0.8,0.1";
const b = "page=2&bbox=0.1,0.1,0.8,0.1";
const across = "page=1&bbox=0.1,0.2,0.8,0.7;page=2&bbox=0.1,0.1,0.8,0.6";
const form = [reads("none"), field("table", "^Table (\\d+)$")];
const rows = [
  { form: "row", at: a, cells: ["A", "one"] },
  { form: "row", at: b, cells: ["B", "two", ""] },
];

test("sections close at the next equal or shallower heading. Paragraph positions are local, printed numbers stay literal", () => {
  const v = emptyVocabulary();
  v.forms.set("heading", [reads("text"), field("sec")]);
  v.forms.set("paragraph", [reads("text"), field("para")]);
  v.forms.set("note", [{ pred: "refines", val: "paragraph" }]);
  const scopes: TreeScope[] = [
    { form: "heading", at: "bytes=0,2", num: "1.", level: 0 },
    { form: "note", at: "bytes=2,6", num: "5." },
    { form: "heading", at: "bytes=6,8", num: "2.", level: 1 },
    { form: "paragraph", at: "bytes=8,12", num: "2." },
    { form: "heading", at: "bytes=12,14", num: "3.", level: 0 },
    { form: "paragraph", at: "bytes=14,18", num: "2." },
    { form: "paragraph", at: "bytes=18,22" },
  ];
  const before = JSON.stringify(scopes);
  const nav = navigation(v, scopes);
  expect(nav.info(scopes[0]!)).toMatchObject({ sectionThrough: "bytes=8,12" });
  expect(nav.info(scopes[4]!)).toMatchObject({ sectionThrough: "bytes=18,22" });
  expect(nav.info(scopes[6]!)).toMatchObject({ paragraph: 2 });
  expect(nav.select("sec=1&para=5")[0]?.at).toBe("bytes=2,6");
  expect(nav.select("sec=1&para=1")).toEqual([]);
  expect(nav.select("sec=1&sec=2&para=2")[0]?.at).toBe("bytes=8,12");
  expect(nav.select("sec=3&para=2")[0]?.at).toBe("bytes=14,18");
  expect(nav.select("para=2")).toHaveLength(2);
  expect(nav.select("sec=2&sec=2")).toHaveLength(0);
  expect(JSON.stringify(scopes)).toBe(before);
});

test("a table union can contain rows on separate pages. Ambiguous containment and a second artifact do not add rows", () => {
  const v = emptyVocabulary();
  v.forms.set("table", form);
  v.forms.set("row", [reads("cells")]);
  const table = { form: "table", at: across, num: "Table 4" };
  const nav = navigation(v, [table, ...rows]);
  expect(nav.info(table).grid?.map((r) => r.at)).toEqual([a, b]);
  expect(nav.select("table=4&row=1&col=2")[0]?.cell).toBe("");
  expect(nav.select("table=4&row=1&col=3")).toEqual([]);
  expect(nav.select("table=4&row=0&col=2")).toEqual([]);
  expect(() => nav.select("table=4&row=-1")).toThrow("row or column");
  const copy = { ...table, at: "page=1;page=2" };
  expect(navigation(v, [table, copy, ...rows]).info(copy).grid).toEqual([]);
  expect(navigation(v, [copy]).info(copy).grid).toEqual([]);
});

test("a signed multi-page table round-trips from position, designator and cell to one PDF address. Aliases stay out of YAML", async () => {
  const dir = scratch(),
    root = join(dir, "archive");
  const env = { ATH_ACTOR: "a" };
  const h = "5e6e497d934498fc49229ba8c594684114a1213426bc1ad0113718ae72794269";
  const run = (args: string[], actor = "a") => ath(["--json", ...args], { cwd: root, env: { ATH_ACTOR: actor } });
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  for (const [name, lines] of [
    ["table", form],
    ["row", [reads("cells")]],
  ] as const) {
    const r = await ath(["vocab", "add", "forms", name, ...lines.map((v) => JSON.stringify(v))], {
      env: { ATH_ACTOR: "owner" },
      tty: true,
      confirm: async () => "vocab add",
      cwd: root,
    });
    expect(r.code, r.stderr).toBe(0);
  }
  copyFileSync(join(TESTDATA, "synthetic", "procedure.pdf"), join(dir, "p.pdf"));
  expect((await run(["ingest", join(dir, "p.pdf")])).code).toBe(0);
  const tree = join(dir, "tree.yaml");
  writeFileSync(
    tree,
    Bun.YAML.stringify({
      attests: ["structure"],
      scopes: [
        { form: "table", at: across, num: "Table 4", scopes: rows },
        { form: "table", at: "page=3", num: "Table 4" },
      ],
    }),
  );
  expect((await run(["pass", "open", h])).code).toBe(0);
  const stage = await run(["pass", "stage", h, "p1", "--file", tree]);
  expect(stage.code, stage.stdout).toBe(0);
  const sign = await run(["pass", "sign", h, "p1"], "b");
  expect(sign.code, sign.stdout).toBe(0);
  const file = join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`);
  const before = readFileSync(file, "utf8");
  const named = "table=4&row=1&col=1";
  for (const query of [named, `${b}&col=1`]) {
    const r = await run(["tree", h, query]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.json()).toMatchObject({ data: { named: [{ at: `${b}&col=1`, text: "two", position: "1/2" }] } });
    const result = await run(["resolve", `ath://${h}?${query}`]);
    expect(result.code, result.stdout).toBe(0);
    expect(result.json()).toMatchObject({ data: { anchor: `ath://${h}?${b}&col=1`, cell: "two" } });
  }
  expect((await run(["resolve", `ath://${h}?1/2`])).json()).toMatchObject({ data: { anchor: `ath://${h}?${b}` } });
  expect((await run(["resolve", `ath://${h}?table=4`])).code).toBe(73);
  expect((await run(["resolve", `ath://${h}?table=4&row=1&col=7`])).code).toBe(66);
  expect(readFileSync(file, "utf8")).toBe(before);
  expect(before).not.toMatch(/grid:|position:|sectionThrough:/);
});
