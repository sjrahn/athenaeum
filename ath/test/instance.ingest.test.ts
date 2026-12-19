// instance.ingest.test.ts — an instance from init, ingest end to end (§19.5): admission before placement (§9.5), the
// local store and the index (§18.2.3, §18.4), the receipt (§9.3), the record's projection written once and extended
// at every later delivery (§8.1), an extension over a base read from git at its pin (§4), holdings, record,
// provenance through a container (§9.6), check (§19.2.2), reshard (§5.2) and sweep.
import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { intrinsicsOf } from "@ath/engine/formats/index.ts";
import { isEntityName } from "@ath/engine/graph/entity.ts";
import { resolvePrefix, shortest } from "@ath/engine/instance/instance.ts";
import { emitRecord, loadRecord } from "@ath/engine/record/document.ts";
import { oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { hostPaths } from "@ath/kit/xdg.ts";
import { ath, scratch, TESTDATA } from "./harness.ts";

const SYN = join(TESTDATA, "synthetic");
const EXPECTED = join(import.meta.dir, "fixtures", "expected");
const ZIP = "da7b858a7acc71ea1953f162369503c564bce9e6ec59ad1b717c6864ccaf34f0";
const env = { ATH_ACTOR: "reader-a" };
type Env<D> = { ok: boolean; data: D; error?: { code: string; message: string; data?: unknown } };
const json = <D>(r: { json: () => unknown }) => r.json() as Env<D>;
const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

async function init(dir: string, ...flags: string[]) {
  const r = await ath(["--json", "instance", "init", dir, ...flags], { env });
  expect(r.code, r.stdout + r.stderr).toBe(0);
  return dir;
}

/** A working directory holding copies of fixtures, so testimony beside them is the test's own. */
function stage(...names: string[]): string {
  const d = scratch();
  for (const n of names) copyFileSync(join(SYN, n), join(d, n));
  return d;
}

describe("instance init", () => {
  test("a standalone instance: athenaeum.yaml, the empty directories, the one property the tooling relies on", async () => {
    const root = await init(join(scratch(), "reference"));
    const cfg = readFileSync(join(root, "athenaeum.yaml"), "utf8");
    expect(cfg).toMatch(/^id: [0-9a-f-]{36}\nname: reference\nshard: \{records: 2, entities: 2\}\n$/);
    for (const d of [
      "corpus/forms",
      "corpus/shapes",
      "corpus/records",
      "graph/kinds",
      "graph/properties",
      "graph/entities",
      "stores",
      "policies",
    ])
      expect(existsSync(join(root, d))).toBe(true);
    expect(readFileSync(join(root, "graph/properties/source.jsonl"), "utf8")).toBe(
      '{"pred":"authority","val":true}\n{"pred":"definition","val":"an artifact that is an authoritative source for the entity that carries it"}\n{"pred":"range","val":"artifact"}\n',
    );
    expect((await ath(["instance", "init", root], { env })).code).toBe(73);
  });
});

describe("ingest", () => {
  test("a container with its testimony: admitted, placed, receipted, and its record written with the projection", async () => {
    const root = await init(join(scratch(), "household"));
    const work = stage("drive-folder.zip", "drive-folder.zip.testimony.yaml");
    const r = await ath(["--json", "--root", root, "ingest", "drive-folder.zip", "--testimony", "drive-folder.zip.testimony.yaml"], {
      env,
      cwd: work,
    });
    expect(r.code, r.stdout).toBe(0);
    const out = json<{ results: { status: string; hash: string; record: string; receipt: string; testimony: { hash: string }[] }[] }>(r)
      .data.results;
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: "new", hash: ZIP, record: `corpus/records/da/${ZIP}.yaml` });
    // the record, as the tool writes it: the projection and nothing judged
    const text = readFileSync(join(root, out[0]!.record), "utf8");
    expect(text).toBe(readFileSync(join(EXPECTED, "drive-folder.yaml"), "utf8"));
    // the artifact, its testimony and the receipt are in the local store, by hash
    const host = hostPaths(process.env);
    expect(existsSync(join(host.data, "artifacts", "da", ZIP))).toBe(true);
    const t = out[0]!.testimony[0]!.hash;
    expect(readFileSync(join(host.data, "testimony", t.slice(0, 2), t), "utf8")).toBe(
      readFileSync(join(SYN, "drive-folder.zip.testimony.yaml"), "utf8"),
    );
    const receipt = JSON.parse(readFileSync(join(host.data, "testimony", out[0]!.receipt.slice(0, 2), out[0]!.receipt), "utf8"));
    expect(Object.keys(receipt)).toEqual(["actor", "artifact", "instance", "name", "received", "testimony"]);
    expect(receipt).toMatchObject({
      actor: "reader-a",
      artifact: ZIP,
      name: "drive-folder.zip",
      received: "2026-03-20T09:00:00Z",
      testimony: [{ hash: t, name: "drive-folder.zip.testimony.yaml" }],
    });

    // met again, with the same testimony: a second receipt, no second origin
    const again = json<{ results: { status: string }[] }>(
      await ath(["--json", "--root", root, "ingest", "drive-folder.zip", "--testimony", "drive-folder.zip.testimony.yaml"], {
        env,
        cwd: work,
        wall: () => new Date("2026-03-21T10:00:00Z"),
      }),
    );
    expect(again.data.results[0]!.status).toBe("met again");
    const rec = loadRecord(readFileSync(join(root, out[0]!.record), "utf8"));
    expect(rec.receipts!.map((x) => x.received)).toEqual(["2026-03-20T09:00:00Z", "2026-03-21T10:00:00Z"]);
    expect(rec.origins).toHaveLength(1);

    // holdings, record, provenance of a constituent through its container, by prefix
    const h = json<{ records: { short: string; stage: string | null }[]; assets: number; testimony: number }>(
      await ath(["--json", "holdings"], { env, cwd: root }),
    );
    expect(h.data.records).toEqual([expect.objectContaining({ short: "da7b858a", stage: null })]);
    expect(h.data.assets).toBe(4);
    const csv = "7ce98d2c";
    const rc = json<{ record: string | null; within: { container: string; path: string }[] }>(
      await ath(["--json", "record", csv], { env, cwd: root }),
    );
    expect(rc.data).toMatchObject({ record: null, within: [{ container: ZIP, path: "Harbour plans/Berth list.csv", kind: "asset" }] });
    const pv = json<{ artifact: string; within: { path: string; provenance: { origins: { producer: { tool: string } }[] } }[] }>(
      await ath(["--json", "provenance", csv], { env, cwd: root }),
    );
    expect(pv.data.within![0]!.provenance.origins[0]!.producer.tool).toBe("google-drive-export");
    expect((await ath(["record", "7c"], { env, cwd: root })).code).toBe(64);
    expect((await ath(["record", "ffffffff"], { env, cwd: root })).code).toBe(66);
  });

  test("testimony beside the file is delivered with it; the asset met alone gets a record of its own", async () => {
    const root = await init(join(scratch(), "solo"));
    const work = stage("sign.jpg");
    const sign = (await Bun.file(join(work, "sign.jpg")).bytes()) as Uint8Array;
    const { blake3Hex } = await import("@ath/kit/hash.ts");
    const hash = await blake3Hex(sign);
    writeFileSync(
      join(work, "sign.jpg.testimony.yaml"),
      `subject: b3:${hash}\nproducer: {tool: phone-camera, version: "1", at: "2026-03-19T08:00:00Z"}\nsource: {device: phone}\n`,
    );
    const r = json<{ results: { status: string; testimony: { name: string }[] }[] }>(
      await ath(["--json", "--root", root, "ingest", "sign.jpg"], { env, cwd: work }),
    );
    expect(r.data.results[0]).toMatchObject({ status: "new", testimony: [{ name: "sign.jpg.testimony.yaml" }] });
    const rec = readFileSync(join(root, "corpus/records", hash.slice(0, 2), `${hash}.yaml`), "utf8");
    expect(rec).toBe(
      [
        "intrinsics:",
        "  op: image.intrinsics@1",
        "  mime: image/jpeg",
        "  bytes: 47268",
        "  width: 900",
        "  height: 420",
        "receipts:",
        '  - {actor: reader-a, received: "2026-03-20T09:00:00Z", name: sign.jpg}',
        "origins:",
        '  - {producer: {tool: phone-camera, version: "1", at: "2026-03-19T08:00:00Z"}, source: {device: phone}}',
        "",
      ].join("\n"),
    );
  });

  test("a testimony that does not follow the contract, or is about another artifact, refuses its file and places nothing", async () => {
    const root = await init(join(scratch(), "strict"));
    // a host of its own, so nothing another test placed is mistaken for something placed here
    const h = scratch();
    const own = { ...env, XDG_DATA_HOME: join(h, "data"), XDG_STATE_HOME: join(h, "state"), XDG_CONFIG_HOME: join(h, "config") };
    const work = stage("account-confirmation.pdf", "drive-folder.zip.testimony.yaml", "procedure.pdf");
    // a sidecar in a shape before the contract: an origin and its fields, no subject and no producer
    writeFileSync(join(work, "old-sidecar.yaml"), "origin: banking-document\nvia: export\norigin_fields:\n  account_kind: current\n");
    const old = await ath(["--json", "--root", root, "ingest", "account-confirmation.pdf", "--testimony", "old-sidecar.yaml"], {
      env: own,
      cwd: work,
    });
    expect(old.code).toBe(73);
    const e = json<never>(old).error!;
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toContain("`producer` is required");
    const other = await ath(["--json", "--root", root, "ingest", "procedure.pdf", "--testimony", "drive-folder.zip.testimony.yaml"], {
      env: own,
      cwd: work,
    });
    expect(other.code).toBe(73);
    expect(json<never>(other).error!.message).toContain("not the artifact it was delivered with");
    expect(existsSync(join(root, "corpus/records/5e"))).toBe(false);
    const host = hostPaths(own);
    expect(existsSync(join(host.data, "artifacts", "5e", "5e6e497d934498fc49229ba8c594684114a1213426bc1ad0113718ae72794269"))).toBe(false);
  });

  test("an ingest needs an actor and an instance", async () => {
    const work = stage("sign.jpg");
    expect((await ath(["ingest", "sign.jpg"], { env: { USER: undefined }, cwd: work })).code).toBe(77);
    expect((await ath(["ingest", "sign.jpg"], { env, cwd: work })).code).toBe(78);
  });

  test("an artifact past what one buffer holds is streamed: held where its format reads nothing, a zip read from its file, refused where a reader needs it whole", async () => {
    const root = await init(join(scratch(), "large"));
    const h = scratch();
    const own = { ...env, XDG_DATA_HOME: join(h, "data"), XDG_STATE_HOME: join(h, "state"), XDG_CONFIG_HOME: join(h, "config") };
    const work = stage("drive-folder.zip", "procedure.pdf");
    const zipWhole = await intrinsicsOf(new Uint8Array(readFileSync(join(work, "drive-folder.zip"))), "application/zip");
    // binary with no reader: control bytes throughout, no signature, no extension that names a format
    const blob = new Uint8Array(6000).map((_, i) => (i * 7) % 9);
    writeFileSync(join(work, "dump.bin"), blob);
    const whole = await intrinsicsOf(blob, "application/octet-stream");
    const hash = await blake3Hex(blob);
    const was = oneBuffer.most;
    oneBuffer.most = 1000;
    try {
      const r = await ath(["--json", "--root", root, "ingest", "dump.bin"], { env: own, cwd: work });
      expect(r.code, r.stdout).toBe(0);
      expect(json<{ results: { status: string; hash: string }[] }>(r).data.results[0]).toMatchObject({ status: "new", hash });
      // the projection a whole read would have written, and the bytes placed by hash, read-only
      const rec = loadRecord(readFileSync(join(root, "corpus/records", hash.slice(0, 2), `${hash}.yaml`), "utf8"));
      expect(rec.intrinsics).toEqual(whole.value);
      const placed = join(hostPaths(own).data, "artifacts", hash.slice(0, 2), hash);
      expect(new Uint8Array(readFileSync(placed))).toEqual(blob);
      expect(statSync(placed).mode & 0o777).toBe(0o444);

      // a zip is read by offset from its file: the projection a whole read gives, constituents and all
      const z = await ath(["--json", "--root", root, "ingest", "drive-folder.zip"], { env: own, cwd: work });
      expect(z.code, z.stdout).toBe(0);
      const zrec = loadRecord(readFileSync(join(root, "corpus/records/da", `${ZIP}.yaml`), "utf8"));
      expect(zrec.intrinsics).toEqual(zipWhole.value);
      expect(existsSync(join(hostPaths(own).data, "artifacts", "da", ZIP))).toBe(true);

      // a PDF's reader takes it whole: refused before anything of it is placed
      const p = await ath(["--json", "--root", root, "ingest", "procedure.pdf"], { env: own, cwd: work });
      expect(p.code).toBe(73);
      expect(json<never>(p).error!.message).toContain("the pdf reader takes an artifact whole");
      expect(existsSync(join(root, "corpus/records/5e"))).toBe(false);
    } finally {
      oneBuffer.most = was;
    }
  });
});

describe("an extension over a base at its pin", () => {
  test("the base read from git at the pinned commit; the extension's record of a base's artifact holds only its own receipts and origins", async () => {
    const top = scratch();
    const ref = await init(join(top, "reference"));
    const work = stage("drive-folder.zip", "drive-folder.zip.testimony.yaml");
    const into = await ath(["--root", ref, "ingest", "drive-folder.zip", "--testimony", "drive-folder.zip.testimony.yaml"], {
      env,
      cwd: work,
    });
    expect(into.code, into.stderr).toBe(0);
    git(ref, "init", "-q");
    git(ref, "add", "-A");
    git(ref, "commit", "-q", "-m", "reference");
    const commit = git(ref, "rev-parse", "HEAD");
    const home = await init(join(top, "household"), "--extends", ref);
    expect(readFileSync(join(home, "athenaeum.yaml"), "utf8")).toContain(`extends:\n  path: "../reference"\n  commit: ${commit}\n`);
    const shown = json<{ chain: { name: string; commit: string | null; records: number }[] }>(
      await ath(["--json", "instance", "show"], { env, cwd: home }),
    );
    expect(shown.data.chain.map((c) => [c.name, c.commit, c.records])).toEqual([
      ["household", null, 0],
      ["reference", commit, 1],
    ]);
    // the base moves on after the pin; the extension still reads the pin
    writeFileSync(join(ref, "later.txt"), "after the pin\n");
    git(ref, "add", "-A");
    git(ref, "commit", "-q", "-m", "later");
    const again = json<{ results: { status: string; record: string }[] }>(
      await ath(["--json", "ingest", "drive-folder.zip"], { env: { ...env, ATHENAEUM_ROOT: home }, cwd: stage("drive-folder.zip") }),
    );
    expect(again.data.results[0]).toMatchObject({ status: "met again", record: `corpus/records/da/${ZIP}.yaml` });
    const own = readFileSync(join(home, again.data.results[0]!.record), "utf8");
    expect(own).toBe('receipts:\n  - {actor: reader-a, received: "2026-03-20T09:00:00Z", name: drive-folder.zip}\n');
    const view = json<{ document: string }>(await ath(["--json", "show", ZIP], { env, cwd: home }));
    expect(loadRecord(view.data.document).receipts).toHaveLength(2);
    expect(loadRecord(view.data.document).intrinsics?.op).toBe("zip.intrinsics@5");
    const held = json<{ records: { instance: string }[] }>(await ath(["--json", "holdings"], { env, cwd: home }));
    expect(held.data.records[0]!.instance).toBe("reference");
    // repin is the owner's: it moves the pin to the base's HEAD
    const rp = json<{ from: string; to: string }>(await ath(["--json", "instance", "repin"], { env, cwd: home }));
    expect(rp.ok).toBe(false); // admin verbs are refused under --json
    const repin = await ath(["instance", "repin"], { env, cwd: home, tty: true, confirm: async () => "instance repin" });
    expect(repin.code, repin.stderr).toBe(0);
    expect(readFileSync(join(home, "athenaeum.yaml"), "utf8")).toContain(`commit: ${git(ref, "rev-parse", "HEAD")}`);
    // a base that is missing, or a cycle, is a configuration error
    writeFileSync(join(home, "athenaeum.yaml"), readFileSync(join(home, "athenaeum.yaml"), "utf8").replace("../reference", "../nowhere"));
    expect((await ath(["instance", "show"], { env, cwd: home })).code).toBe(78);
  });
});

describe("check, reshard, sweep", () => {
  test("check refuses a chain this tool cannot serve; reshard moves files; sweep rewrites what an older op wrote", async () => {
    const root = await init(join(scratch(), "keep"));
    const work = stage("drive-folder.zip");
    await ath(["--root", root, "ingest", "drive-folder.zip"], { env, cwd: work });
    expect((await ath(["instance", "check"], { env, cwd: root })).code).toBe(0);
    const p = join(root, "corpus/records/da", `${ZIP}.yaml`);
    const good = readFileSync(p, "utf8");
    writeFileSync(p, good.replace("zip.intrinsics@5", "zip.intrinsics@9"));
    const bad = await ath(["--json", "instance", "check"], { env, cwd: root });
    expect(bad.code).toBe(78);
    expect(json<never>(bad).error!.message).toContain("newer than this tool's zip.intrinsics@5");
    // a projection an op of another format wrote is stale: sweep lists it, then rewrites it from the local store
    const doc = loadRecord(good);
    writeFileSync(p, emitRecord({ ...doc, intrinsics: { op: "bytes.intrinsics@1", mime: "application/zip", bytes: 13759 } }));
    const listed = json<{ stale: { done: boolean }[] }>(await ath(["--json", "sweep", "--stale"], { env, cwd: root }));
    expect(listed.data.stale).toEqual([expect.objectContaining({ from: "bytes.intrinsics@1", to: "zip.intrinsics@5", done: false })]);
    const swept = json<{ stale: { done: boolean }[] }>(await ath(["--json", "sweep"], { env, cwd: root }));
    expect(swept.data.stale[0]!.done).toBe(true);
    expect(readFileSync(p, "utf8")).toBe(good);
    // a record an earlier version of the op wrote, before assets' own constituents were listed, is stale and swept
    writeFileSync(p, good.replace("zip.intrinsics@5", "zip.intrinsics@1"));
    const older = json<{ stale: { from: string; to: string; done: boolean }[] }>(await ath(["--json", "sweep"], { env, cwd: root }));
    expect(older.data.stale).toEqual([expect.objectContaining({ from: "zip.intrinsics@1", to: "zip.intrinsics@5", done: true })]);
    expect(readFileSync(p, "utf8")).toBe(good);
    // reshard to one hex digit, then to none
    writeFileSync(join(root, "athenaeum.yaml"), readFileSync(join(root, "athenaeum.yaml"), "utf8").replace("records: 2", "records: 1"));
    const rs = await ath(["instance", "reshard"], { env, cwd: root, tty: true, confirm: async () => "instance reshard" });
    expect(rs.code, rs.stderr).toBe(0);
    expect(existsSync(join(root, "corpus/records/d", `${ZIP}.yaml`))).toBe(true);
    expect(existsSync(p)).toBe(false);
    mkdirSync(join(root, "corpus/records/da"), { recursive: true });
    expect((await ath(["--json", "holdings"], { env, cwd: root })).code).toBe(0);
  });
});

test("reshard moves both trees unchanged, supports zero width and refuses conflicting destinations before any move", async () => {
  const root = await init(join(scratch(), "layout"));
  const config = join(root, "athenaeum.yaml");
  const run = () => ath(["instance", "reshard"], { env, cwd: root, tty: true, confirm: async () => "instance reshard" });
  const records = join(root, "corpus/records");
  const entities = join(root, "graph/entities");
  mkdirSync(join(records, "da"), { recursive: true });
  mkdirSync(join(entities, "zo"), { recursive: true });
  const old = join(entities, "zo", "zone.jsonl");
  const next = join(entities, "zone.jsonl");
  const record = join(records, "da", `${ZIP}.yaml`);
  writeFileSync(record, "receipts: []\n");
  writeFileSync(old, '{"pred":"is","val":"place","by":"owner"}\n');
  const content = readFileSync(old);
  writeFileSync(config, readFileSync(config, "utf8").replace("records: 2, entities: 2", "records: 0, entities: 0"));
  writeFileSync(next, "different");
  expect((await run()).stderr).toContain("duplicate subject zone");
  expect(readFileSync(next, "utf8")).toBe("different");
  expect(existsSync(record)).toBe(true);
  expect(readFileSync(old)).toEqual(content);
  unlinkSync(next);
  expect((await run()).stdout).toContain("moved 2 files");
  expect(readFileSync(next)).toEqual(content);
  expect(readFileSync(join(records, `${ZIP}.yaml`), "utf8")).toBe("receipts: []\n");
  expect(existsSync(old)).toBe(false);
  expect((await run()).stdout).toContain("moved 0 files");
  writeFileSync(config, readFileSync(config, "utf8").replace("entities: 0", "entities: 8"));
  expect((await run()).stdout).toContain("moved 1 files");
  expect(readFileSync(join(entities, "zone", "zone.jsonl"))).toEqual(content);
});

test("subject names and ambiguous hash prefixes follow sections 5 and 7", () => {
  for (const name of ["0x", "a-b", "z", "91-x"]) expect(isEntityName(name)).toBe(true);
  for (const name of ["", "aB", "deadbeef", "-x", "name.jsonl", "other/item", "test_one"]) expect(isEntityName(name)).toBe(false);
  const hashes = [ZIP, `${ZIP.slice(0, -1)}1`];
  expect(() => resolvePrefix(ZIP.slice(0, 8), hashes)).toThrow("ambiguous");
  expect(shortest(ZIP, hashes)).toBe(ZIP);
  expect(resolvePrefix(ZIP, hashes)).toBe(ZIP);
});

test("incompatible surface rules name the base and never replace a usable pin or leave an unusable extension", async () => {
  const repo = await init(join(scratch(), "law"));
  const shape = join(repo, "corpus/shapes/rows.jsonl");
  const rule = (op: string) => writeFileSync(shape, `${JSON.stringify({ pred: "surface", val: { form: "row", op } })}\n`);
  rule("json.text@1");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "valid");
  const ext = await init(join(scratch(), "extended"), "--extends", repo);
  const pin = join(ext, "athenaeum.yaml");
  const before = readFileSync(pin, "utf8");
  for (const [op, problem] of [
    ["new.reader@2", "not an op"],
    ["json.text@1 invalid", "takes"],
    ["pdf.words@1", "is a hint"],
  ] as const) {
    rule(op);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "incompatible");
    const at = git(repo, "rev-parse", "HEAD");
    const repin = await ath(["instance", "repin"], { env, cwd: ext, tty: true, confirm: async () => "instance repin" });
    expect(repin.code, repin.stderr).toBe(78);
    for (const token of [at, "shapes/rows", problem]) expect(repin.stderr).toContain(token);
    expect(readFileSync(pin, "utf8")).toBe(before);
    expect((await ath(["instance", "show"], { env, cwd: ext })).code).toBe(0);
    expect((await ath(["vocab", "check"], { env, cwd: repo })).code).toBe(1);
    const other = join(scratch(), "other");
    expect((await ath(["instance", "init", other, "--extends", repo], { env })).code).toBe(78);
    expect(existsSync(join(other, "athenaeum.yaml"))).toBe(false);
  }
});

test("support cache never hides a changed reader version or permits a downgrade on sweep", async () => {
  const root = await init(join(scratch(), "many"));
  const dir = join(root, "corpus/records/aa");
  mkdirSync(dir, { recursive: true });
  const name = (n: number) => join(dir, `aa${n.toString(16).padStart(62, "0")}.yaml`);
  const content = (op: string) => emitRecord({ intrinsics: { op, mime: "application/zip", bytes: 100 } });
  for (let i = 0; i < 257; i++) writeFileSync(name(i), content("zip.intrinsics@1"));
  const run = (...cmd: string[]) => ath(["--json", ...cmd], { cwd: root, env });
  expect((await run("instance", "check")).code).toBe(0);
  expect((await run("instance", "show")).code).toBe(0);
  const result = json<{ findings: { message: string }[] }>(await run("check", "--all"));
  expect(result.data.findings.filter((f) => f.message.includes("stale, sweep"))).toHaveLength(257);
  for (const op of ["zip.intrinsics@9", "bytes.intrinsics@9", "unknown.intrinsics@1", "wrong"]) {
    writeFileSync(name(6), content(op));
    for (const cmd of [["instance", "show"], ["sweep"]]) {
      const r = await run(...cmd);
      expect(r.code, r.stdout).toBe(78);
    }
    expect(readFileSync(name(6), "utf8")).toBe(content(op));
  }
  writeFileSync(name(6), content("zip.intrinsics@1"));
  expect((await run("instance", "show")).code).toBe(0);
});

test("the container lookup survives deletion or damage and invalidates on edits, removals and in-command writes", async () => {
  const { openInstance, containersIndex, writeRecord } = await import("@ath/engine/instance/instance.ts");
  const { requireSupport } = await import("@ath/engine/instance/support.ts");
  const dir = scratch();
  const root = await init(join(dir, "library"));
  const host = hostPaths({ ...process.env, XDG_CACHE_HOME: join(dir, "cache") });
  const name = (n: number) => `ab${n.toString(16).padStart(62, "0")}`;
  const child = "c".repeat(64);
  const part = "0".repeat(64);
  const record = (path: string) => ({
    intrinsics: {
      op: "zip.intrinsics@5",
      mime: "application/zip",
      bytes: 200,
      constituents: [{ path, blake3: child, kind: "asset", constituents: [{ kind: "part", path: "0", blake3: part }] }],
    },
  });
  const i = openInstance(root, host);
  for (let n = 0; n < 258; n++) writeRecord(i, name(n), record("first.mp4"));
  const inspect = () => {
    const inst = openInstance(root, host);
    requireSupport(inst, host);
    return inst;
  };
  const path = join(host.cache, "containers-v1", i.config.id, "ab.json");
  const wanted = containersIndex(inspect());
  expect(wanted.get(child)).toHaveLength(258);
  expect(wanted.get(part)).toHaveLength(1);
  expect(existsSync(path)).toBe(true);
  expect(containersIndex(inspect())).toEqual(wanted);
  const original = readFileSync(path);
  const damaged = Buffer.from(original);
  damaged[damaged.indexOf("first.mp4")] = 98;
  writeFileSync(path, damaged);
  expect(containersIndex(inspect())).toEqual(wanted);
  expect(readFileSync(path).equals(original)).toBe(true);
  unlinkSync(path);
  expect(containersIndex(inspect())).toEqual(wanted);
  expect(readFileSync(path).equals(original)).toBe(true);
  writeRecord(i, name(1), record("other.mp4"));
  unlinkSync(join(root, "corpus/records/ab", `${name(2)}.yaml`));
  const fresh = inspect();
  expect(containersIndex(fresh).get(child)).toHaveLength(257);
  expect(containersIndex(fresh).get(child)?.[1]?.path).toBe("other.mp4");
  writeRecord(fresh, name(1), record("third.mp4"));
  expect(containersIndex(fresh).get(child)?.[1]?.path).toBe("third.mp4");
});

test("holdings matches a literal title, a receipt name or an origin and returns bounded pages of member routes", async () => {
  const root = await init(join(scratch(), "lookup"));
  const work = stage("drive-folder.zip", "drive-folder.zip.testimony.yaml");
  writeFileSync(join(work, "Cafe\u0301 & sea.html"), "<!doctype html><html><title>Early FoG</title><body>Other text</body></html>");
  const ingest = await ath(["--root", root, "ingest", "drive-folder.zip", "Cafe\u0301 & sea.html"], { env, cwd: work });
  expect(ingest.code, ingest.stderr).toBe(0);
  type Matches = {
    records: { hash: string; match: { field: string; value: string; uri: string } }[];
    members: { hash: string; container: string; uri: string }[];
    page: { total: number; offset: number; next: number | null };
  };
  const call = (...flags: string[]) => ath(["--json", "--profile", "reader", "holdings", ...flags], { env, cwd: root });
  const find = async (q: string, ...args: string[]) => {
    const result = await call("--match", q, ...args);
    expect(result.code, result.stdout).toBe(0);
    return json<Matches>(result).data;
  };
  const title = await find("early fog");
  expect(title.records[0]?.match.field).toBe("title");
  const name = await find("CAFÉ");
  expect(name.records[0]?.match.field).toBe("name");
  expect(name.records[0]?.hash).toBe(title.records[0]?.hash);
  expect(name.records[0]?.match.uri).toBe(`ath://${name.records[0]!.hash}`);
  const producer = await find("google-drive-export");
  expect(producer.records[0]?.match.field).toBe("producer");
  expect(producer.records[0]?.hash).toBe(ZIP);
  expect((await find("application/zip")).records[0]?.hash).toBe(ZIP);
  expect((await find(ZIP.slice(0, 9))).records[0]?.hash).toBe(ZIP);
  expect((await find("example.invalid")).page.total).toBe(0);
  expect((await find(".*")).page.total).toBe(0);
  const all = await find("Harbour plans/");
  expect(all.members.length).toBeGreaterThan(1);
  const first = await find("harbour PLANS/", "--limit", "1");
  expect(first.page).toEqual({ offset: 0, total: all.members.length, next: 1 });
  const rest = await find("harbour plans/", "--offset", "1");
  expect(rest.page.next).toBeNull();
  expect(first.members.concat(rest.members)).toEqual(all.members);
  const hit = all.members.find((m) => m.hash.startsWith("7ce98d2c"))!;
  expect(hit.container).toBe(ZIP);
  const res = json<{ artifact: string }>(await ath(["--json", "resolve", hit.uri], { env, cwd: root }));
  expect(res.data.artifact).toBe(hit.hash);
  for (const args of [
    ["--limit", "0"],
    ["--limit", "110"],
    ["--offset", "-1"],
    ["--match", "  "],
  ])
    expect((await call(...args)).code).not.toBe(0);
  const regular = json<Matches>(await call()).data;
  expect(regular.records).toHaveLength(2);
  expect(regular).not.toHaveProperty("page");
  expect(regular).not.toHaveProperty("members");
  const printed = await ath(["holdings", "--match", "café"], { env, cwd: root });
  expect(printed.stdout).toEndWith("1 of 1 results\n");
});

test("holding summaries follow replacements and cache loss, and a displayed prefix also excludes member collisions", async () => {
  const { openInstance, writeRecord } = await import("@ath/engine/instance/instance.ts");
  const dir = scratch();
  const root = await init(join(dir, "catalog"));
  const local = { ...env, XDG_CACHE_HOME: join(dir, "cache") };
  const host = hostPaths({ ...process.env, ...local });
  const inst = openInstance(root, host);
  const first = `01234567a${"0".repeat(55)}`;
  const child = `01234567b${"0".repeat(55)}`;
  const record = (title: string) => ({
    intrinsics: {
      op: "zip.intrinsics@5",
      mime: "application/zip",
      bytes: 25,
      title,
      constituents: [{ path: "nested/file", kind: "asset", blake3: child }],
    },
  });
  writeRecord(inst, first, record("locate first"));
  for (let i = 0; i < 256; i++) writeRecord(inst, `bb${i.toString(16).padStart(62, "0")}`, record("remaining"));
  const read = async () =>
    json<{ records: { short: string }[]; page: { total: number } }>(
      await ath(["--json", "holdings", "--match", "locate"], { env: local, cwd: root }),
    ).data;
  expect((await read()).records.map((x) => x.short)).toEqual(["01234567a"]);
  const file = join(host.cache, "containers-v1", inst.config.id, "holdings-v1", "01.json");
  const body = readFileSync(file);
  writeFileSync(file, body.subarray(0, -4));
  expect((await read()).page.total).toBe(1);
  expect(readFileSync(file).equals(body)).toBe(true);
  unlinkSync(file);
  expect((await read()).page.total).toBe(1);
  writeRecord(inst, first, record("retire first"));
  expect((await read()).page.total).toBe(0);
});

test("check reports which historical testimony falls outside the current contract without amending it", async () => {
  const root = await init(join(scratch(), "origins"));
  const work = stage("drive-folder.zip", "drive-folder.zip.testimony.yaml");
  expect((await ath(["--root", root, "ingest", "drive-folder.zip"], { env, cwd: work })).code).toBe(0);
  const file = join(root, "corpus/records/da", `${ZIP}.yaml`);
  const rec = loadRecord(readFileSync(file, "utf8"));
  rec.origins!.push({ source: { name: "earlier" } });
  const prior = emitRecord(rec);
  writeFileSync(file, prior);
  const check = await ath(["--json", "check", "--all"], { env, cwd: root });
  expect(check.code, check.stdout).toBe(0);
  const rows = json<{ findings: { subject: string; check: string; level: string; message: string }[] }>(check).data.findings;
  expect(rows.filter((f) => f.check === "per testimony")).toEqual([
    expect.objectContaining({ subject: ZIP, level: "soft", message: expect.stringContaining("origins[1]") }),
  ]);
  expect(rows.find((f) => f.check === "per testimony")?.message).toContain("producer");
  expect(readFileSync(file, "utf8")).toBe(prior);
});
