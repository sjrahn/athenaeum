import { expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openInstance } from "@ath/engine/instance/instance.ts";
import { entityChanges, recordChanges } from "@ath/engine/vocab/affected.ts";
import { rememberVocabulary, vocabularyHistory } from "@ath/engine/vocab/history.ts";
import { loadVocabulary } from "@ath/engine/vocab/load.ts";
import { emptyVocabulary, pin } from "@ath/engine/vocab/terms.ts";
import { hostPaths } from "@ath/kit/xdg.ts";
import { ath, scratch } from "./harness.ts";

const git = (root: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args]);
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return r.stdout.toString().trim();
};
function checkpoint(path: string) {
  git(path, "add", "--", "athenaeum.yaml", "graph", "corpus");
  git(path, "commit", "-qm", "snapshot");
  return git(path, "rev-parse", "HEAD");
}

test("canonical local pin cache, damaged cache, and fallback to committed base rules across a repin", async () => {
  const dir = scratch();
  const host = hostPaths({ ...process.env, XDG_CACHE_HOME: join(dir, "cache") });
  const base = join(dir, "base");
  const ext = join(dir, "ext");
  for (const root of [base, ext]) {
    const r = await ath(["instance", "init", root, ...(root === base ? [] : ["--extends", base])], { env: { ATH_ACTOR: "test-owner" } });
    expect(r.code, r.stderr).toBe(0);
    git(root, "init", "-q");
    if (root === base) writeFileSync(join(root, "graph/kinds/fiction.jsonl"), '{"pred":"definition","val":"one"}\n');
    checkpoint(root);
  }
  const inst = openInstance(ext, host);
  const loaded = loadVocabulary(inst).vocab;
  const old = await rememberVocabulary(host, loaded, "graph");
  const text = join(host.cache, "vocab/graph", old.slice(3));
  expect(readFileSync(text, "utf8")).toContain("one");
  expect(await vocabularyHistory(inst, host, "graph")(old)).toMatchObject({ kinds: loaded.kinds });
  writeFileSync(text, "wrong");
  writeFileSync(join(base, "graph/kinds/fiction.jsonl"), '{"pred":"definition","val":"two"}\n');
  const rev = checkpoint(base);
  const cfg = join(ext, "athenaeum.yaml");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace(inst.base!.commit!, rev));
  checkpoint(ext);
  const after = openInstance(ext, host);
  expect(await pin(loadVocabulary(after).vocab, "graph")).not.toBe(old);
  const recovered = await vocabularyHistory(after, host, "graph")(old);
  expect(recovered?.kinds.get("fiction")).toEqual([{ pred: "definition", val: "one" }]);
  expect(await vocabularyHistory(after, host, "graph")("b3:0000000000000000")).toBeNull();
  expect(git(ext, "status", "--porcelain")).toBe("");
  expect(git(base, "status", "--porcelain")).toBe("");
});

test("reachability follows refinements, ancestor conventions, eligible shapes, and property ranges on both sides of removals", () => {
  const a = emptyVocabulary();
  a.forms.set("notice", [{ pred: "refines", val: "paragraph" }]);
  a.forms.set("paragraph", [{ pred: "refines", val: "block" }]);
  a.forms.set("block", [{ pred: "reads", val: "text" }]);
  a.forms.set("title", [{ pred: "reads", val: "text" }]);
  a.shapes.set("sheet", [
    { pred: "matches", val: { mime: "text/csv" } },
    { pred: "columns", val: { rows: "notice" } },
  ]);
  a.kinds.set("place", [{ pred: "owes", val: ["title"] }]);
  a.properties.set("place-of", [{ pred: "range", val: "place" }]);
  a.properties.set("title", [{ pred: "range", val: "string" }]);
  const b = structuredClone(a);
  b.forms.get("block")!.push({ pred: "convention", val: { bullets: "drop" } });
  b.properties.delete("title");
  const doc = {
    intrinsics: { mime: "application/pdf" },
    scopes: [
      { form: "notice", at: "page=1", scopes: [{ form: "title", at: "page=1&bbox=0,0,0.5,0.5", text: "west" }] },
      { form: "title", at: "page=2" },
    ],
  };
  expect(recordChanges(a, b, doc, ["page=2"])).toEqual([]);
  expect(recordChanges(a, b, doc, ["page=1&bbox=0,0,0.5,0.5"])).toEqual(["forms/block"]);
  expect(recordChanges(a, b, doc, ["tree"])).toEqual(["forms/block"]);
  expect(recordChanges(a, b, doc, [])).toEqual([]);
  expect(recordChanges(a, b, { intrinsics: { mime: "text/csv" } }, ["shape"])).toEqual(["forms/block"]);
  const claims = [
    { pred: "place-of", val: "ath://here", pass: "p1" },
    { pred: "something", val: "other", pass: "p2" },
  ];
  expect(entityChanges(a, b, claims, "p1")).toEqual(["properties/title"]);
  expect(entityChanges(a, b, claims, "p2")).toEqual([]);
});

test("verify omits unrelated terms, explains relevant and unrecoverable pins", async () => {
  const dir = scratch();
  const root = join(dir, "library");
  const env = { HOME: dir, XDG_CACHE_HOME: join(dir, "cache"), ATH_ACTOR: "a" };
  const host = hostPaths({ ...process.env, ...env });
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const run = (args: string[], actor = "a") => ath(["--json", ...args], { env: { ...env, ATH_ACTOR: actor }, cwd: root });
  const property = join(root, "graph/properties/label.jsonl");
  writeFileSync(property, '{"pred":"range","val":"string"}\n');
  writeFileSync(join(root, "graph/kinds/novel.jsonl"), '{"pred":"owes","val":[]}\n');
  for (const args of [
    ["pass", "open", "book-a"],
    ["pass", "stage", "book-a", "p1", "--line", '{"pred":"is","val":"novel"}'],
    ["pass", "stage", "book-a", "p1", "--line", '{"pred":"label","val":"Wind"}'],
  ]) {
    const r = await run(args);
    expect(r.code, r.stdout).toBe(0);
  }
  const s = await run(["pass", "sign", "book-a", "p1"], "b");
  expect(s.code, s.stdout).toBe(0);
  const reviews = async () => {
    const result = await run(["verify"]);
    expect(result.code, result.stdout).toBe(0);
    return (result.json() as { data: { demand: { kind: string; reason: string; detail: string; subject: string }[] } }).data.demand.filter(
      (x) => x.kind === "re-run",
    );
  };
  writeFileSync(join(root, "graph/kinds/boat.jsonl"), '{"pred":"owes","val":[]}\n');
  expect(await reviews()).toEqual([]);
  writeFileSync(property, '{"pred":"range","val":"string"}\n{"pred":"definition","val":"title"}\n');
  expect(await reviews()).toEqual([{ kind: "re-run", subject: "book-a", detail: "p1", reason: "changed properties/label" }]);
  rmSync(join(host.cache, "vocab"), { recursive: true, force: true });
  expect((await reviews())[0]?.reason).toBe("previous vocabulary unavailable");
});

test("an older superseded reading never recurs, and a base owns its active review", async () => {
  const dir = scratch(),
    base = join(dir, "base"),
    top = join(dir, "extension");
  const host = hostPaths({ ...process.env, XDG_CACHE_HOME: join(dir, "cache") });
  const { writeRecord } = await import("@ath/engine/instance/instance.ts");
  const { reviewDemand } = await import("@ath/engine/graph/review.ts");
  const env = { ATH_ACTOR: "fixture" };
  expect((await ath(["instance", "init", base], { env })).code).toBe(0);
  const h = "f".repeat(64);
  const p = { by: "first", verify: "second", date: "2026-01-01", vocab: "b3:0000000000000000" };
  writeRecord(openInstance(base, host), h, {
    intrinsics: { op: "image.intrinsics@1", mime: "image/png", bytes: 10 },
    passes: { p1: p, p2: { ...p, by: p.verify, verify: p.by } },
    readings: { whole: { text: "today" } },
  });
  git(base, "init", "-q");
  checkpoint(base);
  expect((await ath(["instance", "init", top, "--extends", base], { env })).code).toBe(0);
  const i = openInstance(top, host);
  const reviews = await reviewDemand(i, host, loadVocabulary(i).vocab, new Map(), new Set());
  expect(reviews).toEqual([{ kind: "re-run", subject: h, instance: "base", detail: "p2", reason: "previous vocabulary unavailable" }]);
});
