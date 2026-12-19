// graph.test.ts — the graph end to end (§14, §13.5, §17): entity passes bind their evidence — a reading's revision, a
// sheet's cell through `csv.parse@1`, a scope's field, a testimony's surface — and refuse a quote not in its body;
// status by the table: provisional from one artifact, confirmed from two that are not one source, provisional again
// when `manifests` makes them one, confirmed by grounded authority, disputed and refuted by challenges, conflicting on
// a functional property; a re-read holds the entry and owes a re-bind; a distrusted testimony holds what cites it;
// rulings steer demand; split, merge and rename rewrite every reference; check finds what the citation check does.
import { describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ath, scratch, TESTDATA } from "./harness.ts";

const SYN = join(TESTDATA, "synthetic");
const A = { ATH_ACTOR: "reader-a" };
const B = { ATH_ACTOR: "reader-b" };
const OWNER = { ATH_ACTOR: "owner" };
const LISTING = "7684234e970a2940ac15d0974c20cded566641eefa6c5bcd5dd2ac45b1e396cc";
const ZIP = "da7b858a7acc71ea1953f162369503c564bce9e6ec59ad1b717c6864ccaf34f0";
const CSV = "7ce98d2c8bf71eae6ce2ac944cca99c1a84e8bf5c4d64d2a653aab11f6780964";
const SIGN = "6aa934e58bc0dff94e8cb1281ccb0066ff98c9346baca2c72d8764cce6244471";
const PROC = "5e6e497d934498fc49229ba8c594684114a1213426bc1ad0113718ae72794269";
const ADDR = "bytes=800,967";
const PRICE = "bytes=985,1022";
type R = { code: number; stdout: string; stderr: string; json: () => unknown };
const data = <D>(r: R) => (r.json() as { data: D }).data;

async function world() {
  const root = join(scratch(), "household");
  expect((await ath(["instance", "init", root], { env: A })).code).toBe(0);
  const run = (argv: string[], env: Record<string, string> = A) => ath(["--json", ...argv], { env, cwd: root });
  const owner = (argv: string[]) => ath(argv, { env: OWNER, tty: true, cwd: root, confirm: async () => argv.slice(0, 2).join(" ") });
  const vocab = async (v: string, t: string, ...lines: object[]) =>
    expect((await owner(["vocab", "add", v, t, ...lines.map((l) => JSON.stringify(l))])).code).toBe(0);
  await vocab("properties", "address", { pred: "range", val: "string" }, { pred: "functional", val: true });
  await vocab("properties", "price", { pred: "range", val: "amount" }, { pred: "functional", val: true });
  await vocab("properties", "display-name", { pred: "range", val: "string" });
  await vocab("properties", "fetched-from", { pred: "range", val: "uri" });
  await vocab("properties", "version", { pred: "range", val: "string" });
  await vocab("kinds", "residence", { pred: "owes", val: ["address", "price"] });
  await vocab("kinds", "vessel", { pred: "owes", val: ["display-name"] });
  await vocab("kinds", "standard", { pred: "owes", val: [] });
  const work = scratch();
  for (const f of ["cottage-listing.html", "drive-folder.zip", "drive-folder.zip.testimony.yaml", "sign.jpg", "procedure.pdf"])
    copyFileSync(join(SYN, f), join(work, f));
  writeFileSync(
    join(work, "cottage-listing.html.testimony.yaml"),
    `subject: b3:${LISTING}\nproducer: {tool: page-capture, version: "4.2", at: "2026-03-19T21:40:00Z"}\nsource:\n  uri: https://homes.example.invalid/listing/12-quay-street\n`,
  );
  expect((await ath(["--root", root, "ingest", "cottage-listing.html", "sign.jpg", "procedure.pdf"], { env: A, cwd: work })).code).toBe(0);
  expect(
    (await ath(["--root", root, "ingest", "drive-folder.zip", "--testimony", "drive-folder.zip.testimony.yaml"], { env: A, cwd: work }))
      .code,
  ).toBe(0);
  const read = async (subject: string, readings: [string, string][], by = A, ver = B) => {
    const { id } = data<{ id: string }>(await run(["pass", "open", subject.slice(0, 8)], by));
    for (const [at, text] of readings) await run(["pass", "stage", subject.slice(0, 8), id, "--at", at, "--text", text], by);
    const s = await run(["pass", "sign", subject.slice(0, 8), id], ver);
    expect(s.code, s.stdout).toBe(0);
  };
  const claim = async (entity: string, lines: object[], by = A, ver = B) => {
    const { id } = data<{ id: string }>(await run(["pass", "open", entity], by));
    for (const l of lines) await run(["pass", "stage", entity, id, "--line", JSON.stringify(l)], by);
    return run(["pass", "sign", entity, id], ver);
  };
  return { root, work, run, owner, vocab, read, claim };
}

const ev = (anchor: string, quote: string, extra: object = {}) => ({ anchor, mode: "stated", quote, ...extra });
const status = (claims: { entity: string; pred: string; status: string }[], entity: string, pred: string) =>
  claims.filter((c) => c.entity === entity && c.pred === pred).map((c) => c.status);

describe("binding", () => {
  test("a pass binds a reading's revision, a cell through its surface, a testimony's surface; it refuses a quote not in its body", async () => {
    const w = await world();
    await w.read(LISTING, [
      [ADDR, "12 Quay Street, Port Ellen"],
      [PRICE, "£313,000"],
    ]);
    const s = await w.claim("quay-street-12", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street, Port Ellen", ev: [ev(`ath://${LISTING}?${ADDR}&text`, "12 Quay Street, Port Ellen")] },
      { pred: "price", val: "£313,000", ev: [ev(`ath://${LISTING}?${PRICE}`, "£313,000")] },
    ]);
    expect(s.code, s.stdout).toBe(0);
    const file = readFileSync(join(w.root, "graph/entities/qu/quay-street-12.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(file[0]).toEqual({
      pred: "address",
      val: "12 Quay Street, Port Ellen",
      ev: [
        {
          anchor: `ath://${LISTING}?${ADDR}&text`,
          binding: expect.stringMatching(/^b3:[0-9a-f]{16}$/),
          mode: "stated",
          quote: "12 Quay Street, Port Ellen",
        },
      ],
      pass: "p1",
    });
    expect(file.find((l) => l.pred === "pass")).toMatchObject({ val: { id: "p1", by: "reader-a", verify: "reader-b" } });
    expect(Object.keys(file[0])).toEqual(["pred", "val", "ev", "pass"]);
    // a sheet's cell, inside the zip, by its own id; the testimony's surface by its hash, with a prefix
    const t = data<{ results: { testimony: { hash: string }[] }[] }>(
      await w.run(["--root", w.root, "ingest", join(w.work, "cottage-listing.html")]),
    );
    const testimony = t.results[0]!.testimony[0]!.hash;
    const v = await w.claim("lantern", [
      { pred: "is", val: "vessel" },
      { pred: "display-name", val: "Lantern", ev: [ev(`ath://${ZIP}?path=Harbour plans/Berth list.csv&row=1&col=1`, "Lantern")] },
    ]);
    expect(v.code, v.stdout).toBe(0);
    expect(readFileSync(join(w.root, "graph/entities/la/lantern.jsonl"), "utf8")).toContain(
      `"anchor":"ath://${ZIP}?path=Harbour plans/Berth list.csv&row=1&col=1","binding":"derived:csv.parse@1"`,
    );
    const f = await w.claim(
      "quay-street-12",
      [
        {
          pred: "fetched-from",
          val: "https://homes.example.invalid/listing/12-quay-street",
          ev: [ev(`ath://${testimony}?bytes=0,400`, "https://homes.example.invalid/listing/12-quay-street", { prefix: "" })],
        },
      ],
      B,
      A,
    );
    expect(f.code, f.stdout).toBe(0);
    expect(readFileSync(join(w.root, "graph/entities/qu/quay-street-12.jsonl"), "utf8")).toContain('"binding":"derived:yaml.text@1"');
    // refusals: a quote not in the reading, an unread region, a value the quote does not hold, a property the graph lacks
    const bad = async (lines: object[], text: string) => {
      const r = await w.claim("quay-street-12", lines);
      expect(r.code).toBe(73);
      expect((r.json() as { error: { message: string } }).error.message).toContain(text);
      await w.run([
        "pass",
        "abandon",
        "quay-street-12",
        data<{ open: { id: string }[] }>(await w.run(["pass", "show", "quay-street-12"])).open[0]!.id,
      ]);
    };
    await bad(
      [{ pred: "address", val: "12 Quay Street", ev: [ev(`ath://${LISTING}?${ADDR}`, "13 Quay Street")] }],
      "the quote is not in the reading",
    );
    await bad(
      [{ pred: "address", val: "x", ev: [ev(`ath://${LISTING}?bytes=1088,1120`, "2 bedrooms")] }],
      "there is no reading at bytes=1088,1120",
    );
    await bad(
      [{ pred: "address", val: "Port Ellen harbour", ev: [ev(`ath://${LISTING}?${ADDR}`, "Port Ellen")] }],
      "a stated entry's quote holds the value",
    );
    await bad([{ pred: "colour", val: "white" }], "colour is not a property");
    await bad(
      [{ pred: "price", val: "£313,000", ev: [ev(`ath://${LISTING}?${PRICE}`, "£313,000", { mode: "inferred" })] }],
      "carries a reason",
    );
  });
});

describe("status", () => {
  test("one artifact provisional; two artifacts confirmed; one source when they manifest one entity; a challenge disputes; a functional conflict", async () => {
    const w = await world();
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen"]]);
    await w.read(SIGN, [["bbox=0.0667,0.4643,0.4556,0.1024", "12 Quay Street, Port Ellen"]]);
    const one = await w.claim("quay-street-12", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street, Port Ellen", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street, Port Ellen")] },
    ]);
    expect(one.code).toBe(0);
    const v1 = data<{ claims: { entity: string; pred: string; status: string }[] }>(await w.run(["verify"]));
    expect(status(v1.claims, "quay-street-12", "address")).toEqual(["provisional"]);
    await w.claim(
      "quay-street-12",
      [
        {
          pred: "address",
          val: "12 Quay Street, Port Ellen",
          ev: [ev(`ath://${SIGN}?bbox=0.0667,0.4643,0.4556,0.1024`, "12 Quay Street, Port Ellen")],
        },
      ],
      B,
      A,
    );
    expect(
      status(
        data<{ claims: { entity: string; pred: string; status: string }[] }>(await w.run(["verify"])).claims,
        "quay-street-12",
        "address",
      ),
    ).toEqual(["confirmed"]);
    // the two artifacts manifest one listing: one source, so provisional again
    await w.claim("quay-listing", [
      {
        pred: "manifests",
        val: `ath://${LISTING}`,
        ev: [{ anchor: `ath://${LISTING}`, mode: "inferred", reason: "the page itself", binding: "observed" }],
      },
      {
        pred: "manifests",
        val: `ath://${SIGN}`,
        ev: [{ anchor: `ath://${SIGN}`, mode: "inferred", reason: "a photograph of the same notice", binding: "observed" }],
      },
    ]);
    expect(
      status(
        data<{ claims: { entity: string; pred: string; status: string }[] }>(await w.run(["verify"])).claims,
        "quay-street-12",
        "address",
      ),
    ).toEqual(["provisional"]);
    // a functional property with two bound values conflicts
    await w.read(LISTING, [[PRICE, "£313,000"]]);
    await w.claim("quay-street-12", [{ pred: "address", val: "£313,000", ev: [ev(`ath://${LISTING}?${PRICE}`, "£313,000")] }]);
    const v3 = data<{ claims: { entity: string; pred: string; status: string }[] }>(await w.run(["verify"]));
    expect(status(v3.claims, "quay-street-12", "address").sort()).toEqual(["conflicting", "conflicting"]);
    // a challenge with a bound entry disputes the claim it names
    await w.claim(
      "quay-street-12",
      [
        {
          pred: "challenges",
          val: { pred: "address", val: "£313,000" },
          ev: [
            ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street, Port Ellen", {
              mode: "inferred",
              reason: "the address is printed in the heading, not the price",
            }),
          ],
        },
      ],
      B,
      A,
    );
    const v4 = data<{ claims: { entity: string; pred: string; val: unknown; status: string }[] }>(await w.run(["verify"]));
    expect(v4.claims.find((c) => c.pred === "address" && c.val === "£313,000")!.status).toBe("disputed");
  });

  test("authority is grounded: an artifact cannot vouch for itself; confirmed by others, its source claim confers it", async () => {
    const w = await world();
    const head = "page=1&bbox=0.1429,0.6906,0.0901,0.0087";
    const code = "page=1&bbox=0.1433,0.1928,0.0591,0.0103";
    await w.read(PROC, [
      [head, "Version 02.1"],
      [code, "HL-02"],
    ]);
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen"]]);
    await w.claim("hl-02", [
      { pred: "is", val: "standard" },
      { pred: "version", val: "02.1", ev: [ev(`ath://${PROC}?${head}`, "Version 02.1")] },
      {
        pred: "source",
        val: `ath://${PROC}`,
        ev: [ev(`ath://${PROC}?${code}`, "HL-02", { mode: "inferred", reason: "it prints the standard's designation" })],
      },
    ]);
    const v1 = data<{ claims: { entity: string; pred: string; status: string }[]; rounds: number }>(await w.run(["verify"]));
    expect(status(v1.claims, "hl-02", "source")).toEqual(["inferred"]);
    expect(status(v1.claims, "hl-02", "version")).toEqual(["provisional"]);
    // two independent artifacts confirm the source claim; its authority then confirms what the procedure says
    await w.read(SIGN, [["bbox=0.0667,0.1786,0.6022,0.1548", "HL-02"]]);
    await w.claim(
      "hl-02",
      [
        {
          pred: "source",
          val: `ath://${PROC}`,
          ev: [ev(`ath://${SIGN}?bbox=0.0667,0.1786,0.6022,0.1548`, "HL-02", { mode: "inferred", reason: "the notice names it" })],
        },
      ],
      B,
      A,
    );
    const v2 = data<{ claims: { entity: string; pred: string; status: string; entries: { standing?: string }[] }[]; rounds: number }>(
      await w.run(["verify"]),
    );
    expect(status(v2.claims, "hl-02", "source")).toEqual(["confirmed"]);
    expect(status(v2.claims, "hl-02", "version")).toEqual(["confirmed"]);
    expect(v2.claims.find((c) => c.pred === "version")!.entries[0]!.standing).toBe("authoritative");
    expect(v2.rounds).toBeGreaterThan(1);
  });
});

describe("held evidence, rulings and demand", () => {
  test("the exact revision elsewhere and a recapture at the same address are distinct review suggestions", async () => {
    const w = await world();
    const capture = join(w.work, "recapture.html");
    writeFileSync(capture, `${readFileSync(join(w.work, "cottage-listing.html"), "utf8")}\n<!-- another capture -->`);
    const other = data<{ results: { hash: string }[] }>(await w.run(["ingest", capture])).results[0]!.hash;
    const quote = "12 Quay Street";
    const original = `${quote}, Port Ellen`;
    await w.read(LISTING, [[ADDR, original]]);
    await w.read(other, [[ADDR, `${quote}, another capture`]]);
    const a = `ath://${LISTING}?${ADDR}`;
    const moved = `ath://${LISTING}?${PRICE}`;
    const cited = (anchor: string) => ({ pred: "address", val: quote, ev: [ev(anchor, quote)] });
    const claims = await w.claim("sample-address", [{ pred: "is", val: "residence" }, cited(a)]);
    expect(claims.code, claims.stdout).toBe(0);
    const manifests = await w.claim(
      "sample-listing",
      [LISTING, other].map((h) => ({
        pred: "manifests",
        val: `ath://${h}`,
        ev: [{ anchor: `ath://${h}`, mode: "inferred", binding: "observed", reason: "the same listing" }],
      })),
    );
    expect(manifests.code, manifests.stdout).toBe(0);
    await w.read(
      LISTING,
      [
        [ADDR, "replacement"],
        [PRICE, original],
      ],
      B,
      A,
    );
    const signed = join(w.root, "graph/entities/sa/sample-address.jsonl");
    const before = readFileSync(signed);
    type Result = {
      claims: { pred: string; entries: { state: string; anchor: string; suggestions?: { anchor: string; basis: string }[] }[] }[];
      demand: { kind: string }[];
    };
    const verify = async () => data<Result>(await w.run(["verify", "sample-address"]));
    const current = await verify();
    const old = current.claims.find((c) => c.pred === "address")!.entries[0]!;
    expect(old).toMatchObject({ state: "held", anchor: a });
    expect(old.suggestions).toHaveLength(2);
    expect(old.suggestions).toContainEqual({ anchor: moved, basis: "revision" });
    expect(old.suggestions).toContainEqual({ anchor: `ath://${other}?${ADDR}`, basis: "recapture" });
    expect(current.demand.map((x) => x.kind)).toContain("re-bind");
    expect(readFileSync(signed)).toEqual(before);
    const rebinding = await w.claim("sample-address", [cited(moved)], B, A);
    expect(rebinding.code, rebinding.stdout).toBe(0);
    const next = await verify();
    expect(next.demand.map((x) => x.kind)).not.toContain("re-bind");
    expect(
      next.claims
        .find((c) => c.pred === "address")!
        .entries.map((e) => e.state)
        .sort(),
    ).toEqual(["bound", "held"]);
  });
  test("a re-read holds the entry and owes a re-bind; a later pass's own line re-binds; a distrusted testimony holds what cites it", async () => {
    const w = await world();
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen"]]);
    await w.claim("quay-street-12", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street", { mode: "stated" })] },
    ]);
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen, Islay"]], B, A);
    const v = data<{ claims: { pred: string; entries: { state: string; rebind?: boolean }[] }[]; demand: { kind: string }[] }>(
      await w.run(["verify"]),
    );
    expect(v.claims.find((c) => c.pred === "address")!.entries).toEqual([expect.objectContaining({ state: "held", rebind: true })]);
    expect(v.demand.map((d) => d.kind)).toContain("re-bind");
    await w.claim(
      "quay-street-12",
      [{ pred: "address", val: "12 Quay Street", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street")] }],
      B,
      A,
    );
    const v2 = data<{ claims: { pred: string; status: string; entries: { state: string }[] }[] }>(await w.run(["verify"]));
    expect(
      v2.claims
        .find((c) => c.pred === "address")!
        .entries.map((e) => e.state)
        .sort(),
    ).toEqual(["bound", "held"]);
    expect(v2.claims.find((c) => c.pred === "address")!.status).toBe("provisional");
    // the drive export's testimony, distrusted, holds a claim that cites it
    const zipRec = readFileSync(join(w.root, "corpus/records/da", `${ZIP}.yaml`), "utf8");
    expect(zipRec).toContain("google-drive-export");
    const r = await w.owner(["rule", "distrust", ZIP.slice(0, 8), "--why", "the export was re-run"]);
    expect(r.code, r.stderr).toBe(0);
    await w.claim("lantern", [
      { pred: "is", val: "vessel" },
      { pred: "display-name", val: "Lantern", ev: [ev(`ath://${CSV}?row=1&col=1`, "Lantern")] },
    ]);
    const v3 = data<{ claims: { entity: string; entries: { state: string }[] }[] }>(await w.run(["verify", "lantern"]));
    expect(v3.claims.find((c) => c.entity === "lantern")!.entries[0]!.state).toBe("bound"); // the CSV is its own artifact
    expect((await w.owner(["rule", "distrust", CSV.slice(0, 8)])).code).toBe(0);
    const v4 = data<{ claims: { entity: string; entries: { state: string; reason?: string }[] }[] }>(await w.run(["verify", "lantern"]));
    expect(v4.claims.find((c) => c.entity === "lantern")!.entries[0]).toMatchObject({
      state: "held",
      reason: "it relies on what a ruling distrusts",
    });
    const rl = data<{ rulings: { id: string; pred: string; affects: string[] }[] }>(await w.run(["rulings"]));
    expect(rl.rulings.map((x) => x.id)).toEqual(["r1", "r2"]);
    expect((await w.owner(["rule", "revoke", "r2"])).code).toBe(0);
    expect(data<{ rulings: unknown[] }>(await w.run(["rulings"])).rulings).toHaveLength(1);
  });

  test("an unmet owes is a search; seek demands what it names and makes it relevant; decline removes demand", async () => {
    const w = await world();
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen"]]);
    await w.claim("quay-street-12", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street, Port Ellen", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street, Port Ellen")] },
    ]);
    const d1 = data<{ demand: { kind: string; subject: string; detail: string }[] }>(await w.run(["verify"]));
    expect(d1.demand).toContainEqual({ kind: "search", subject: "quay-street-12", detail: "price" });
    await w.vocab("properties", "tenure", { pred: "range", val: "string" });
    expect((await w.owner(["rule", "seek", "--kind", "residence", "--owes", "tenure", "--why", "compare running costs"])).code).toBe(0);
    const d2 = data<{ demand: { kind: string; subject: string; detail: string; ruling?: string }[] }>(await w.run(["verify"]));
    expect(d2.demand).toContainEqual({ kind: "seek", subject: "quay-street-12", detail: "tenure", ruling: "r1" });
    const rel = data<{ relevant: { ruling: string; subject: string }[] }>(await w.run(["relevant"]));
    expect(rel.relevant.map((r) => r.subject)).toEqual(expect.arrayContaining(["quay-street-12", LISTING]));
    expect((await w.owner(["rule", "decline", "search:quay-street-12:price"])).code).toBe(0);
    const d3 = data<{ demand: { kind: string; detail: string }[] }>(await w.run(["verify"]));
    expect(d3.demand.some((d) => d.kind === "search" && d.detail === "price")).toBe(false);
  });
});

describe("entity verbs and check", () => {
  test("rename, merge and split rewrite every reference; check finds a line the sorts refuse", async () => {
    const w = await world();
    await w.read(LISTING, [[ADDR, "12 Quay Street, Port Ellen"]]);
    await w.vocab("properties", "same-street", { pred: "range", val: "residence" });
    await w.claim("quay-street-12", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street, Port Ellen", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street, Port Ellen")] },
    ]);
    await w.claim("quay-street-14", [
      { pred: "is", val: "residence" },
      { pred: "same-street", val: "ath://quay-street-12" },
    ]);
    expect((await w.run(["entity", "rename", "quay-street-12", "twelve-quay-street"])).code).toBe(0);
    expect(readFileSync(join(w.root, "graph/entities/qu/quay-street-14.jsonl"), "utf8")).toContain('"val":"ath://twelve-quay-street"');
    expect((await w.run(["entity", "merge", "quay-street-14", "twelve-quay-street"])).code).toBe(0);
    const merged = readFileSync(join(w.root, "graph/entities/tw/twelve-quay-street.jsonl"), "utf8");
    expect(merged.match(/"pred":"pass"/g)).toHaveLength(2);
    expect(merged).toContain('"id":"p2"');
    expect((await w.run(["entity", "split", "twelve-quay-street", "quay-street-14", "--claim", "same-street"])).code).toBe(0);
    expect(readFileSync(join(w.root, "graph/entities/qu/quay-street-14.jsonl"), "utf8")).toContain('"pred":"same-street"');
    expect((await w.run(["check"])).code).toBe(0);
    // a hand-written line the sorts refuse, and a file out of canonical order
    const p = join(w.root, "graph/entities/qu/quay-street-14.jsonl");
    writeFileSync(p, `${readFileSync(p, "utf8")}{"pred":"colour","val":"red","pass":"p2"}\n`);
    const c = await w.run(["check", "quay-street-14"]);
    expect(c.code).toBe(1);
    const msgs = data<{ findings: { check: string; message: string }[] }>(c).findings.map((f) => `${f.check}: ${f.message}`);
    expect(msgs).toEqual(
      expect.arrayContaining([
        "sorts: colour is not a property",
        "per file: the file is not sorted by identity in canonical form: `ath sort` it",
      ]),
    );
  });
});

describe("entity file safety", () => {
  test("a stored verdict or fabricated pass cannot give a claim standing or be normalized back to disk", async () => {
    const w = await world();
    await w.read(LISTING, [[ADDR, "12 Quay Street"]]);
    const stage = await w.claim("bay-house", [
      { pred: "is", val: "residence" },
      { pred: "address", val: "12 Quay Street", ev: [ev(`ath://${LISTING}?${ADDR}`, "12 Quay Street")] },
    ]);
    expect(stage.code, stage.stdout).toBe(0);
    const p = join(w.root, "graph/entities/ba/bay-house.jsonl");
    const before = readFileSync(p, "utf8");
    function replace(pred: string, fn: (l: Record<string, unknown>) => void) {
      const text = `${before
        .trim()
        .split("\n")
        .map((s) => {
          const l = JSON.parse(s);
          if (l.pred === pred) fn(l);
          return JSON.stringify(l);
        })
        .join("\n")}\n`;
      writeFileSync(p, text);
      return text;
    }
    for (const field of ["status", "standing", "demand", "relevance", "revision", "history", "verified_at"]) {
      const invalid = replace("address", (l) => {
        l[field] = "injected";
      });
      const check = await w.run(["check", "--all"]);
      expect(check.code, check.stdout).toBe(1);
      expect(check.stdout).toContain(`undeclared entity key ${field}`);
      const verify = await w.run(["verify"]);
      expect(verify.code).toBe(1);
      expect(verify.stdout).toContain("flagged");
      expect((await w.run(["sort", "bay-house"])).code).not.toBe(0);
      expect(readFileSync(p, "utf8")).toBe(invalid);
    }
    for (const fields of [{ stale: true }, { verify: A.ATH_ACTOR }, { vocab: "unknown" }, { date: "2026-02-30" }]) {
      replace("pass", (l) => Object.assign(l.val as object, fields));
      const verify = await w.run(["verify"]);
      expect(verify.code, verify.stdout).toBe(1);
      expect(verify.stdout).toContain("flagged");
    }
    replace("address", (l) => {
      l.ev = [null];
    });
    const invalid = await w.run(["check"]);
    expect(invalid.code).not.toBe(0);
    expect(invalid.stdout).toContain("ev is an array");
    expect(invalid.stdout).not.toContain("INTERNAL");
    writeFileSync(p, before);
    expect((await w.run(["verify"])).code).toBe(0);
  });

  test("a split retains the earlier kind pass, and invalid destinations leave both subjects intact", async () => {
    const w = await world();
    expect((await w.claim("birch-house", [{ pred: "is", val: "residence" }])).code).toBe(0);
    expect((await w.claim("birch-house", [{ pred: "display-name", val: "Birch" }])).code).toBe(0);
    const p = join(w.root, "graph/entities/bi/birch-house.jsonl");
    const before = readFileSync(p, "utf8");
    for (const argv of [
      ["merge", "birch-house", "birch-house"],
      ["rename", "birch-house", "residence"],
      ["split", "birch-house", "vessel", "--claim", "display-name"],
    ]) {
      expect((await w.run(["entity", ...argv])).code).not.toBe(0);
      expect(readFileSync(p, "utf8")).toBe(before);
    }
    const r = await w.run(["entity", "split", "birch-house", "spruce-house", "--claim", "display-name"]);
    expect(r.code, r.stdout).toBe(0);
    const dest = readFileSync(join(w.root, "graph/entities/sp/spruce-house.jsonl"), "utf8");
    expect(dest.match(/"pred":"pass"/g)).toHaveLength(2);
    expect((await w.run(["check", "--all"])).code).toBe(0);
  });

  test("a merge rewrites incoming and destination references and distrust, with literal evidence preserved", async () => {
    const w = await world();
    await w.vocab("properties", "same-block", { pred: "range", val: "residence" });
    await w.read(LISTING, [[ADDR, "ath://red-house"]]);
    expect(
      (
        await w.claim("red-house", [
          { pred: "is", val: "residence" },
          { pred: "display-name", val: "Red" },
        ])
      ).code,
    ).toBe(0);
    for (const name of ["blue-house", "green-house"])
      expect(
        (
          await w.claim(name, [
            { pred: "is", val: "residence" },
            {
              pred: "same-block",
              val: "ath://red-house",
              qual: { as: "ath://red-house" },
              ev: [ev(`ath://${LISTING}?${ADDR}`, "ath://red-house")],
            },
          ])
        ).code,
      ).toBe(0);
    const rule = await w.owner(["rule", "distrust", "ath://red-house#p1", "--why", "ath://red-house"]);
    expect(rule.code, rule.stderr).toBe(0);
    const r = await w.run(["entity", "merge", "red-house", "blue-house"]);
    expect(r.code, r.stdout).toBe(0);
    for (const name of ["blue-house", "green-house"]) {
      const text = readFileSync(join(w.root, "graph/entities", name.slice(0, 2), `${name}.jsonl`), "utf8");
      expect(text).toContain('"val":"ath://blue-house"');
      expect(text).toContain('"as":"ath://red-house"');
      expect(text).toContain('"quote":"ath://red-house"');
    }
    const rules = readFileSync(join(w.root, "rulings.jsonl"), "utf8");
    expect(rules).toContain('"on":"ath://blue-house#p2"');
    expect(rules).toContain('"why":"ath://red-house"');
    const check = await w.run(["check", "--all"]);
    expect(check.code, check.stdout).toBe(0);
  });
});

describe("owner selections stay local to their subject", () => {
  type Hit = { subject: string; ruling: string; scopes?: string[] };
  type Work = { kind: string; subject: string; detail: string; ruling?: string; deferred?: string };
  async function queue(w: Awaited<ReturnType<typeof world>>) {
    const result = await w.run(["verify"]);
    return data<{ demand: Work[] }>(result).demand;
  }
  test("an entity selection cannot defer or remove another entity's work even when both have the same kind", async () => {
    const w = await world();
    for (const n of ["house-a", "house-b"]) expect((await w.claim(n, [{ pred: "is", val: "residence" }])).code).toBe(0);
    const start = await queue(w);
    expect(start.length).toBe(4);
    expect((await w.owner(["rule", "defer", "--entity", "house-a"])).code).toBe(0);
    expect((await queue(w)).map((i) => [i.subject, i.deferred])).toEqual([
      ["house-b", undefined],
      ["house-b", undefined],
      ["house-a", "r1"],
      ["house-a", "r1"],
    ]);
    expect((await w.owner(["rule", "decline", "--entity", "house-b", "--demand", "search"])).code).toBe(0);
    expect((await queue(w)).map((i) => i.subject)).toEqual(["house-a", "house-a"]);
    const rules = data<{ rulings: { id: string; affects: string[] }[] }>(await w.run(["rulings"])).rulings;
    expect(rules.find((r) => r.id === "r2")?.affects).toEqual(["search:house-b:address", "search:house-b:price"]);
    for (const id of ["r2", "r1"]) expect((await w.owner(["rule", "revoke", id])).code).toBe(0);
    expect(await queue(w)).toEqual(start);
    expect((await w.owner(["rule", "decline", "--entity", "ath://bad/name"])).code).not.toBe(0);
    expect((await w.owner(["rule", "decline", "--origin", "page-capture"])).code).toBe(0);
    expect(await queue(w)).toEqual(start);
  });

  test("an origin matches at ingest and signing, a fulfilled reading disappears and relevance stays derived", async () => {
    const w = await world();
    expect((await w.owner(["rule", "seek", "--origin", "page-capture", "--owes", "text", "--owes", "text"])).code).toBe(0);
    const ingest = await w.run(["ingest", join(w.work, "cottage-listing.html"), join(w.work, "sign.jpg")]);
    expect(ingest.code, ingest.stdout).toBe(0);
    const files = data<{ results: { relevant?: Hit[]; record: string }[] }>(ingest).results;
    expect(files[0]!.relevant).toMatchObject([{ subject: LISTING, ruling: "r1" }]);
    expect(files[1]!.relevant).toBeUndefined();
    expect(await queue(w)).toEqual([{ kind: "seek", subject: LISTING, detail: "text", ruling: "r1" }]);
    const fragment = "12 Quay Street, Port Ellen";
    await w.run(["pass", "open", LISTING]);
    await w.run(["pass", "stage", LISTING, "p1", "--at", ADDR, "--text", fragment]);
    const signed = await w.run(["pass", "sign", LISTING, "p1"], B);
    expect(signed.code, signed.stdout).toBe(0);
    expect(data<{ relevant: Hit[] }>(signed).relevant).toEqual(files[0]!.relevant!);
    expect(await queue(w)).toEqual([]);
    const p = join(w.root, files[0]!.record);
    const bytes = readFileSync(p, "utf8");
    expect(bytes).not.toMatch(/relevan|ruling|deferred/);
    expect((await w.owner(["rule", "seek", "--kind", "residence", "--entity", "house-a", "--owes", "address"])).code).toBe(0);
    const entity = await w.claim("house-a", [
      { pred: "is", val: "residence" },
      { pred: "address", val: fragment, ev: [ev(`ath://${LISTING}?${ADDR}`, fragment)] },
    ]);
    expect(entity.code, entity.stdout).toBe(0);
    expect(data<{ relevant: Hit[] }>(entity).relevant).toMatchObject([{ subject: "house-a", ruling: "r2" }]);
    expect((await queue(w)).filter((i) => i.kind === "seek")).toEqual([]);
    const hits = async () => data<{ relevant: Hit[] }>(await w.run(["relevant", LISTING])).relevant.map((h) => h.ruling);
    expect(await hits()).toEqual(["r1", "r2"]);
    await w.owner(["rule", "revoke", "r1"]);
    expect(await hits()).toEqual(["r2"]);
    expect(readFileSync(p, "utf8")).toBe(bytes);
  });

  test("a form selection identifies the matching nested scope at signing and does not silence other artifacts", async () => {
    const w = await world();
    await w.vocab("forms", "cover-page", { pred: "reads", val: "none" });
    await w.vocab("forms", "heading", { pred: "reads", val: "text" }, { pred: "field", val: { name: "level", type: "int" } });
    expect((await w.owner(["rule", "seek", "--form", "heading", "--owes", "text"])).code).toBe(0);
    expect((await w.owner(["rule", "seek", "--origin", "page-capture", "--owes", "text"])).code).toBe(0);
    const at = "page=1&bbox=0.1435,0.5031,0.6121,0.0975";
    const f = join(w.work, "tree.yaml");
    writeFileSync(
      f,
      Bun.YAML.stringify({
        scopes: [
          {
            form: "cover-page",
            at: "page=1",
            scopes: [
              { form: "heading", at, level: 0, text: "Procedure to estimate heat loss from insulated pipework over a reporting period" },
            ],
          },
        ],
        attests: ["structure"],
      }),
    );
    await w.run(["pass", "open", PROC]);
    await w.run(["pass", "stage", PROC, "p1", "--file", f]);
    const sig = await w.run(["pass", "sign", PROC, "p1"], B);
    expect(sig.code, sig.stdout).toBe(0);
    expect(data<{ relevant: Hit[] }>(sig).relevant).toMatchObject([{ ruling: "r1", subject: PROC, scopes: [at] }]);
    expect((await w.owner(["rule", "decline", "--form", "heading"])).code).toBe(0);
    expect(await queue(w)).toMatchObject([{ ruling: "r2", subject: LISTING }]);
    expect((await w.owner(["rule", "decline", "--origin", "page-capture"])).code).toBe(0);
    expect(await queue(w)).toEqual([]);
  });
});

test("a quoted tab remains in its TSV cell. Lookup and binding agree on the MIME argument", async () => {
  const w = await world();
  const f = join(w.work, "harbour.tsv");
  writeFileSync(f, 'port\tvessel\n"Pier\tTwo"\tLantern\n');
  const ingest = await w.run(["ingest", f]);
  expect(ingest.code, ingest.stdout).toBe(0);
  const hash = data<{ results: { hash: string }[] }>(ingest).results[0]!.hash;
  const anchor = `ath://${hash}?row=1&col=1`;
  const lookup = await w.run(["resolve", anchor]);
  expect(lookup.code, lookup.stdout).toBe(0);
  expect(data<{ surface: string }>(lookup).surface).toBe("Lantern");
  const good = await w.claim("boat-lantern", [
    { pred: "is", val: "vessel" },
    { pred: "display-name", val: "Lantern", ev: [ev(anchor, "Lantern")] },
  ]);
  expect(good.code, good.stdout).toBe(0);
  const file = join(w.root, data<{ record: string }>(good).record);
  expect(readFileSync(file, "utf8")).toContain("derived:csv.parse@1 tab");
  const wrong = await w.claim("boat-shadow", [
    { pred: "is", val: "vessel" },
    { pred: "display-name", val: "Two", ev: [ev(anchor, "Two")] },
  ]);
  expect(wrong.code, wrong.stdout).toBe(73);
  const claims = data<{ claims: { entity: string; pred: string; status: string }[] }>(await w.run(["verify"])).claims;
  expect(status(claims, "boat-lantern", "display-name")).toEqual(["provisional"]);
});
test("newline-delimited JSON selects the lines argument at both lookup and signing", async () => {
  const w = await world();
  const f = join(w.work, "list.jsonl");
  writeFileSync(f, '{"name":"Lantern"}\n{"name":"Fin"}\n');
  const hash = data<{ results: { hash: string }[] }>(await w.run(["ingest", f])).results[0]!.hash;
  const anchor = `ath://${hash}`;
  const lookup = await w.run(["resolve", anchor]);
  expect(lookup.code, lookup.stdout).toBe(0);
  expect(data<{ surface: string }>(lookup).surface).toBe("Lantern\nFin");
  const signed = await w.claim("boat-fin", [
    { pred: "is", val: "vessel" },
    { pred: "display-name", val: "Fin", ev: [ev(anchor, "Fin")] },
  ]);
  expect(signed.code, signed.stdout).toBe(0);
  expect(readFileSync(join(w.root, data<{ record: string }>(signed).record), "utf8")).toContain("derived:json.text@1 lines");
});
