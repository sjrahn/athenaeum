// custody.test.ts — custody in full (§18): stores declared and recognised by the id written into them; policies over
// labels, counting a constituent where its container is and a hardlinked copy once; status, plan and reconcile, which
// copies through the cheapest verified route and is a no-op when run again; eviction from the local store only when
// the policies hold without the copy; `custody remove`, the owner's; confinement refusing an ingest; an observed tree
// inventoried from the scanner's manifest, a file of it ingested by hardlink with the scanner's testimony kept; and a
// deleted index rebuilt by inventory, receipts and all.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type CopyView,
  DEFAULT_POLICY,
  evaluate,
  holdsWithout,
  inventory,
  type Labels,
  localDriver,
  observedDriver,
  openIndex,
  openLocalStore,
  type PerformDeps,
  parsePolicy,
  perform,
  rcloneDriver,
  type StoreDecl,
} from "@ath/custody";
import { oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { blake3Factory } from "@ath/scanner/hasher.ts";
import { Logger } from "@ath/scanner/log.ts";
import { scan } from "@ath/scanner/scanner.ts";
import { ath, type RunOpts, scratch, TESTDATA } from "./harness.ts";

const FAKE_BIN = join(import.meta.dir, "fixtures", "bin");
const PATH = process.env.PATH;
beforeAll(() => {
  process.env.PATH = `${FAKE_BIN}:${PATH}`;
});
afterAll(() => {
  process.env.PATH = PATH;
});

/** A host of its own: a scratch home and XDG bases, an actor, and the instance under it. */
async function host() {
  const h = scratch("ath-host-");
  const env = {
    ATH_ACTOR: "owner-a",
    HOME: h,
    XDG_DATA_HOME: join(h, "data"),
    XDG_STATE_HOME: join(h, "state"),
    XDG_CONFIG_HOME: join(h, "config"),
    XDG_CACHE_HOME: join(h, "cache"),
  };
  const root = join(h, "household");
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const run = async (argv: string[], o: RunOpts = {}) => ath(["--json", ...argv], { env, cwd: root, ...o });
  const ok = async (argv: string[], o: RunOpts = {}) => {
    const r = await run(argv, o);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    // biome-ignore lint/suspicious/noExplicitAny: each test reads the verb's data by the shape its contract gives
    return (r.json() as { data: Record<string, unknown> }).data as any;
  };
  const file = (name: string, text: string) => {
    const p = join(h, "in", name);
    mkdirSync(join(h, "in"), { recursive: true });
    writeFileSync(p, text);
    return p;
  };
  return { h, env, root, run, ok, file };
}

const decl = (name: string, tags: string[], role: "managed" | "observed" = "managed"): StoreDecl => ({
  name,
  id: crypto.randomUUID(),
  driver: "local",
  role,
  tags,
  encryption: "none",
  cost: 1,
});
const copy = (store: StoreDecl, o: Partial<CopyView> = {}): CopyView => ({
  store,
  state: "verified",
  verified_at: "2026-03-01T00:00:00Z",
  via: "direct",
  physical: `${store.id}:h`,
  held: "h",
  tree: "artifacts",
  ...o,
});
const labels: Labels = { shapes: ["statement"], origins: ["page-capture"], kinds: [], mime: "application/pdf", size: 10, testimony: false };
const now = new Date("2026-03-20T09:00:00Z");

describe("policies", () => {
  const local = decl("local", ["local"]);
  const nasW = decl("nas", ["hdd", "city:winnipeg"]);
  const offT = decl("offsite", ["object", "city:toronto"]);
  const tree = decl("photos", [], "observed");
  const two = parsePolicy(
    "two-cities",
    "select: {shape: statement}\nrequire:\n  - copies: 2\n    where: {not: [local]}\n    distinct: city\nverify: 30d\n",
    "two-cities.yaml",
  );

  test("the default policy: a copy only on the local store or an observed tree is unpersisted", () => {
    const f = evaluate("h", labels, [copy(local), copy(tree)], [DEFAULT_POLICY], now);
    expect(f.map((x) => x.kind)).toEqual(["unpersisted"]);
    expect(evaluate("h", labels, [copy(local), copy(nasW)], [DEFAULT_POLICY], now)).toEqual([]);
  });

  test("a constituent is held where its container is; one physical copy counts once; distinct values of a key", () => {
    const viaContainer = copy(nasW, { via: "container", physical: `${nasW.id}:container`, held: "container" });
    expect(evaluate("h", labels, [viaContainer], [DEFAULT_POLICY], now)).toEqual([]);
    // the artifact and its container on one store are two physical copies, but in one city
    const both = [copy(nasW, { physical: `${nasW.id}:h` }), viaContainer];
    expect(evaluate("h", labels, both, [two], now).map((x) => x.kind)).toEqual(["below"]);
    expect(evaluate("h", labels, [copy(nasW), copy(offT, { physical: `${offT.id}:h` })], [two], now)).toEqual([]);
    // a hardlinked local copy shares the observed file's storage: one physical copy
    const linked = copy(local, { via: "linked", physical: `${tree.id}:a.pdf` });
    const p1 = parsePolicy("any-two", "require: {copies: 2}\n", "any-two.yaml");
    expect(
      evaluate("h", labels, [linked, copy(local, { via: "linked", physical: `${tree.id}:a.pdf` })], [p1], now).map((x) => x.kind),
    ).toEqual(["below"]);
  });

  test("verification recency, confinement, and holding without a copy", () => {
    const stale = copy(offT, { physical: `${offT.id}:h`, verified_at: "2026-01-01T00:00:00Z" });
    const f = evaluate("h", labels, [copy(nasW), stale], [two], now);
    expect(f.map((x) => x.kind).sort()).toEqual(["below", "overdue"]);
    const ca = parsePolicy("ca", 'select: {origin: page-capture}\nconfine: {all: ["country:ca"]}\n', "ca.yaml");
    expect(evaluate("h", labels, [copy(nasW)], [ca], now).map((x) => x.kind)).toEqual(["outside"]);
    const fresh = [copy(local, { physical: `${local.id}:h` }), copy(nasW), copy(offT, { physical: `${offT.id}:h` })];
    expect(holdsWithout(labels, fresh, (c) => c.store === local, [DEFAULT_POLICY, two], now)).toBe(true);
    expect(holdsWithout(labels, fresh, (c) => c.store === nasW, [DEFAULT_POLICY, two], now)).toBe(false);
  });
});

describe("custody", () => {
  test("store add writes the id into the store; a second declaration of it adopts the id", async () => {
    const a = await host();
    const nas = join(a.h, "nas");
    const d = await a.ok(["store", "add", "nas", "--path", nas, "--tag", "hdd", "--tag", "city:winnipeg"]);
    expect(d.adopted).toBe(false);
    expect(readFileSync(join(nas, "store.yaml"), "utf8")).toContain(`id: ${d.id}`);
    expect(readFileSync(join(a.root, "stores", "nas.yaml"), "utf8")).toBe(
      `id: ${d.id}\ndriver: local\nrole: managed\ntags: ["hdd", "city:winnipeg"]\nencryption: none\n`,
    );
    expect(readFileSync(join(a.h, "config", "athenaeum", "access.yaml"), "utf8")).toContain(`${d.id}:\n  path: ${JSON.stringify(nas)}`);
    const b = await host();
    const again = await b.ok(["store", "add", "media", "--path", nas]);
    expect(again).toMatchObject({ adopted: true, id: d.id });
    expect((await a.run(["store", "add", "nas", "--path", join(a.h, "other")])).code).toBe(73);
    const list = await a.ok(["store", "list"]);
    expect(list.stores.map((s: { name: string; reachable: boolean }) => [s.name, s.reachable])).toEqual([
      ["local", true],
      ["nas", true],
    ]);
  });

  test("status, plan, reconcile: copies to the stores the policies need, then nothing to do", async () => {
    const a = await host();
    const f = a.file("note.txt", "a note kept in two cities\n");
    const ing = await a.ok(["ingest", f]);
    const hash = ing.results[0].hash as string;
    const receipt = ing.results[0].receipt as string;
    // only the local store: the artifact and its receipt are unpersisted, a verdict
    const st = await a.run(["custody", "status"]);
    expect(st.code).toBe(1);
    const findings = (st.json() as { data: { findings: { kind: string; hash: string }[] } }).data.findings;
    expect(findings.map((x) => [x.kind, x.hash]).sort()).toEqual(
      [
        ["unpersisted", hash],
        ["unpersisted", receipt],
      ].sort(),
    );
    await a.ok(["store", "add", "nas", "--path", join(a.h, "nas"), "--tag", "hdd", "--tag", "city:winnipeg", "--cost", "1"]);
    await a.ok([
      "store",
      "add",
      "offsite",
      "--driver",
      "rclone",
      "--remote",
      `fake:${join(a.h, "remote")}`,
      "--tag",
      "object",
      "--tag",
      "city:toronto",
      "--cost",
      "5",
    ]);
    expect(existsSync(join(a.h, "remote", "store.yaml"))).toBe(true);
    // the default policy needs one copy off the local store: the cheaper store takes it
    let plan = await a.ok(["custody", "plan"]);
    expect(plan.actions.map((x: { op: string; hash: string; store: string }) => [x.op, x.hash, x.store]).sort()).toEqual(
      [
        ["copy", hash, "nas"],
        ["copy", receipt, "nas"],
      ].sort(),
    );
    // an owner's policy: two copies off the local store, in distinct cities
    writeFileSync(
      join(a.root, "policies", "two-cities.yaml"),
      "select: {mime: text/plain}\nrequire:\n  - copies: 2\n    where: {not: [local]}\n    distinct: city\n",
    );
    plan = await a.ok(["custody", "plan"]);
    expect(plan.actions.filter((x: { hash: string }) => x.hash === hash).map((x: { store: string }) => x.store)).toEqual([
      "nas",
      "offsite",
    ]);
    const rec = await a.ok(["custody", "reconcile"]);
    expect(rec.failed).toEqual([]);
    expect(rec.done.length).toBe(3);
    expect(existsSync(join(a.h, "nas", "artifacts", hash.slice(0, 2), hash))).toBe(true);
    expect(existsSync(join(a.h, "remote", "artifacts", hash.slice(0, 2), hash))).toBe(true);
    expect((await a.ok(["custody", "reconcile"])).done).toEqual([]);
    expect((await a.run(["custody", "status"])).code).toBe(0);
    const where = await a.ok(["custody", "where", hash.slice(0, 12)]);
    expect(where.copies.map((c: { store: string; state: string }) => `${c.store} ${c.state}`).sort()).toEqual([
      "local verified",
      "nas verified",
      "offsite verified",
    ]);
    // an unreachable store is skipped, and its copies still count as the index believes them
    process.env.FAKE_RCLONE_DOWN = "1";
    try {
      expect((await a.run(["custody", "status"])).code).toBe(0);
      expect((await a.ok(["custody", "status"])).unreachable).toEqual(["offsite"]);
      expect((await a.ok(["custody", "inventory"])).unreachable).toEqual(["offsite"]);
      expect((await a.ok(["custody", "verify"])).unreachable).toEqual(["offsite"]);
      const counts = (await a.ok(["store", "list"])).stores;
      expect(counts).toContainEqual(expect.objectContaining({ name: "offsite", copies: 1, reachable: false }));
      expect((await a.run(["custody", "inventory", "offsite"])).code).toBe(71);
    } finally {
      delete process.env.FAKE_RCLONE_DOWN;
    }
  });

  test("eviction sheds local copies only where the policies hold without them, the others re-hashed then", async () => {
    const a = await host();
    const kept = a.file("kept.txt", "persisted elsewhere\n");
    const lone = a.file("lone.txt", "held only here\n");
    await a.ok(["ingest", kept]);
    const lh = (await a.ok(["ingest", lone])).results[0].hash as string;
    await a.ok(["store", "add", "nas", "--path", join(a.h, "nas"), "--tag", "hdd"]);
    await a.ok(["custody", "reconcile"]);
    // a copy now lost from nas: its local copy must stay
    rmSync(join(a.h, "nas", "artifacts", lh.slice(0, 2), lh));
    writeFileSync(
      join(a.h, "config", "athenaeum", "access.yaml"),
      `${readFileSync(join(a.h, "config", "athenaeum", "access.yaml"), "utf8")}local:\n  evict: {above: 0%}\n  capacity: 1MB\n`,
    );
    const run = await a.run(["custody", "reconcile"]);
    expect(run.code).toBe(1); // a failed action is a verdict
    const rec = (run.json() as { data: { done: { op: string; hash: string }[]; failed: { op: string; hash: string; error: string }[] } })
      .data;
    const evicted = rec.done.filter((x: { op: string }) => x.op === "evict").map((x: { hash: string }) => x.hash);
    const failed = rec.failed.filter((x: { op: string }) => x.op === "evict");
    expect(failed.map((x: { hash: string }) => x.hash)).toEqual([lh]);
    expect(failed[0]!.error).toContain("would not hold");
    expect(existsSync(join(a.h, "data", "athenaeum", "artifacts", lh.slice(0, 2), lh))).toBe(true);
    for (const e of evicted) expect(existsSync(join(a.h, "data", "athenaeum", "artifacts", e.slice(0, 2), e))).toBe(false);
    expect(evicted.length).toBeGreaterThan(0);
  });

  test("custody remove is the owner's, one copy, refused unless the policies hold without it", async () => {
    const a = await host();
    const h = (await a.ok(["ingest", a.file("x.txt", "one copy away\n")])).results[0].hash as string;
    await a.ok(["store", "add", "nas", "--path", join(a.h, "nas"), "--tag", "hdd"]);
    await a.ok(["custody", "reconcile"]);
    const owner = { env: a.env, cwd: a.root, tty: true, confirm: async () => "custody remove" };
    expect((await ath(["custody", "remove", h, "--from", "nas"], { env: a.env, cwd: a.root })).code).toBe(64);
    const refused = await ath(["custody", "remove", h, "--from", "nas"], owner);
    expect(refused.code).toBe(73);
    expect(refused.stdout + refused.stderr).toContain("would not hold");
    await a.ok(["store", "add", "usb", "--path", join(a.h, "usb"), "--tag", "ssd"]);
    writeFileSync(join(a.root, "policies", "two.yaml"), "require: {copies: 2, where: {not: [local]}}\n");
    await a.ok(["custody", "reconcile"]);
    rmSync(join(a.root, "policies", "two.yaml"));
    const r = await ath(["custody", "remove", h, "--from", "nas"], owner);
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(join(a.h, "nas", "artifacts", h.slice(0, 2), h))).toBe(false);
    expect(existsSync(join(a.h, "usb", "artifacts", h.slice(0, 2), h))).toBe(true);
  });

  test("ingest refuses an artifact a policy confines to stores the local one is not", async () => {
    const a = await host();
    writeFileSync(join(a.root, "policies", "canada.yaml"), 'select: {mime: text/plain}\nconfine: {all: ["country:ca"]}\n');
    const r = await a.run(["ingest", a.file("secret.txt", "kept in one country\n")]);
    expect(r.code).toBe(73);
    expect(r.stdout).toContain("policy canada confines it");
    mkdirSync(join(a.h, "config", "athenaeum"), { recursive: true });
    writeFileSync(join(a.h, "config", "athenaeum", "access.yaml"), 'local:\n  tags: ["country:ca"]\n');
    expect((await a.run(["ingest", a.file("secret.txt", "kept in one country\n")])).code).toBe(0);
  });

  test("an observed tree: inventoried from the scanner's manifest; a file of it ingested by hardlink with the scanner's testimony", async () => {
    const a = await host();
    const tree = join(a.h, "photos");
    mkdirSync(join(tree, "2026"), { recursive: true });
    writeFileSync(join(tree, "2026", "trip.txt"), "a day by the lake\n");
    writeFileSync(join(tree, "2026", "other.txt"), "not yet ingested\n");
    await scan({ root: tree, manifestDir: join(tree, ".athenaeum"), factory: blake3Factory, log: new Logger("quiet"), concurrency: 2 });
    const photos = await a.ok(["store", "add", "photos", "--role", "observed", "--path", tree, "--link", "hardlink"]);
    expect(existsSync(join(tree, ".athenaeum", "store.yaml"))).toBe(true);
    const inv = await a.ok(["custody", "inventory", "photos"]);
    expect(inv.stores[0]).toMatchObject({ store: "photos", present: 2, missing: 0 });
    expect((await a.ok(["custody", "inventory", "photos"])).stores[0]).toMatchObject({ present: 2, missing: 0, reused: true });
    expect((await a.ok(["custody", "inventory", "photos", "--full"])).stores[0]).toEqual(inv.stores[0]);
    const ing = await a.ok(["ingest", join(tree, "2026", "trip.txt")]);
    const r = ing.results[0];
    expect(r.placed).toBe("hardlink");
    expect(r.testimony.map((t: { name: string }) => t.name)).toEqual(["ath-scan 2026/trip.txt"]);
    expect(statSync(join(a.h, "data", "athenaeum", "artifacts", r.hash.slice(0, 2), r.hash)).ino).toBe(
      statSync(join(tree, "2026", "trip.txt")).ino,
    );
    const scanned = readFileSync(join(a.h, "data", "athenaeum", "testimony", r.testimony[0].hash.slice(0, 2), r.testimony[0].hash), "utf8");
    expect(scanned).toContain(`subject: b3:${r.hash}`);
    expect(scanned).toContain("  tool: ath-scan");
    expect(scanned).toContain(`  path: ${JSON.stringify(join(tree, "2026", "trip.txt"))}`);
    const where = await a.ok(["custody", "where", r.hash]);
    expect(where.copies.find((c: { store: string }) => c.store === "local").via).toBe("linked");
    expect(where.observed).toEqual([{ store: "photos", path: "2026/trip.txt", link: expect.stringContaining("hardlink") }]);
    const report = await a.ok(["custody", "report", "photos"]);
    expect(report.at_risk.map((x: { path: string }) => x.path)).toEqual([]);
    expect(report.also.map((x: { path: string }) => x.path)).toEqual(["2026/trip.txt"]);
    expect(report.candidates.map((x: { path: string }) => x.path)).toEqual(["2026/other.txt"]);
    // the hardlinked copy is unpersisted until an independent copy is made
    const st = (await a.run(["custody", "status"])).json() as { data: { findings: { kind: string; hash: string }[] } };
    expect(st.data.findings.some((x) => x.kind === "unpersisted" && x.hash === r.hash)).toBe(true);
    // a later generation: a file gone is missing, the same bytes at a second path one copy, the link kept
    rmSync(join(tree, "2026", "other.txt"));
    writeFileSync(join(tree, "2026", "again.txt"), "a day by the lake\n");
    await scan({ root: tree, manifestDir: join(tree, ".athenaeum"), factory: blake3Factory, log: new Logger("quiet"), concurrency: 2 });
    const again = await a.ok(["custody", "inventory", "photos"]);
    expect(again.stores[0]).toMatchObject({ store: "photos", present: 1, missing: 1 });
    const both = await a.ok(["custody", "where", r.hash]);
    expect(both.observed).toEqual([
      { store: "photos", path: "2026/again.txt", link: null },
      { store: "photos", path: "2026/trip.txt", link: expect.stringContaining("hardlink") },
    ]);
    // a hash is looked up in the manifest, not read from the whole tree
    const d = observedDriver({ ...decl("photos", [], "observed"), id: photos.id }, tree);
    expect(await d.has("artifacts", r.hash)).toBe(true);
    expect(await d.has("artifacts", "0".repeat(64))).toBe(false);
    expect(new TextDecoder().decode((await d.get("artifacts", r.hash))!)).toBe("a day by the lake\n");
    // verified where it lies, hashed as it is read
    expect(await d.verify!("artifacts", r.hash)).toEqual({ ok: true, size: 18 });
    expect(await d.verify!("artifacts", "0".repeat(64))).toBeNull();
  });

  test("a copy between stores on this host is made from a file — a clone where the filesystem makes one — never from bytes held whole", async () => {
    const a = await host();
    const text = "cloned or streamed, never held whole\n";
    const hash = (await a.ok(["ingest", a.file("c.txt", text)])).results[0].hash as string;
    const src = join(a.h, "data", "athenaeum", "artifacts", hash.slice(0, 2), hash);
    const nas = decl("nas", ["hdd"]);
    mkdirSync(join(a.h, "nas"), { recursive: true });
    writeFileSync(join(a.h, "nas", "store.yaml"), `id: ${nas.id}\n`);
    const d = localDriver(nas, join(a.h, "nas"));
    // a reconcile copy: the route's file handed to the driver; resolving bytes would fail the action
    const index = openIndex(join(a.h, "copy-index.sqlite"));
    const deps: PerformDeps = {
      sites: [{ decl: nas, driver: d }],
      index,
      policies: [],
      fetch: () => Promise.reject(new Error("bytes resolved whole")),
      locate: (h) => (h === hash ? src : null),
      holding: () => {
        throw new Error("unused");
      },
      now: () => now,
    };
    const r = await perform([{ op: "copy", hash, tree: "artifacts", store: "nas", id: nas.id, size: text.length, why: "test" }], deps);
    expect(r.failed).toEqual([]);
    const placed = d.pathOf!("artifacts", hash)!;
    expect(readFileSync(placed, "utf8")).toBe(text);
    expect(statSync(placed).mode & 0o777).toBe(0o444);
    expect(index.copies(hash)).toEqual([expect.objectContaining({ store: nas.id, state: "verified", size: text.length })]);
    // a source that is not the hash it is placed as leaves nothing behind
    const other = a.file("other.txt", "not those bytes\n");
    await expect(d.putFile!("artifacts", "0".repeat(64), other)).rejects.toThrow("did not verify as written");
    expect(d.pathOf!("artifacts", "0".repeat(64))).toBeNull();
    expect(readdirSync(join(a.h, "nas", "artifacts", "00"))).toEqual([]);
    // where the file a route keeps is not its hash, the copy comes from bytes resolved and verified through every route
    const third = a.file("third.txt", "the located file is corrupt\n");
    const h3 = (await a.ok(["ingest", third])).results[0].hash as string;
    const viaBytes = await perform([{ op: "copy", hash: h3, tree: "artifacts", store: "nas", id: nas.id, size: 28, why: "test" }], {
      ...deps,
      locate: () => other,
      fetch: async () => new Uint8Array(readFileSync(third)),
    });
    expect(viaBytes.failed).toEqual([]);
    expect(readFileSync(d.pathOf!("artifacts", h3)!, "utf8")).toBe("the located file is corrupt\n");
    index.close();
  });

  test("a remounted store with another identity must not be inventoried, modified or counted as available", async () => {
    const root = scratch(),
      site = decl("nas", ["hdd"]),
      marker = join(root, "store.yaml");
    writeFileSync(marker, `id: ${site.id}\nrole: managed\n`);
    const driver = localDriver(site, root);
    expect(await driver.available!()).toBe(true);
    const h = "a".repeat(64),
      dir = join(root, "artifacts", "aa");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, h), "preserve");
    for (const data of ["id: different\nrole: managed\n", `id: ${site.id}\nrole: observed\n`, "abc: ["]) {
      writeFileSync(marker, data);
      expect(await driver.available!()).toBe(false);
      expect(driver.pathOf!("artifacts", h)).toBeNull();
      await expect(driver.inventory()).rejects.toThrow("identity");
      await expect(driver.put("artifacts", h, new Uint8Array())).rejects.toThrow("identity");
      await expect(driver.remove("artifacts", h)).rejects.toThrow("identity");
      expect(readFileSync(join(dir, h), "utf8")).toBe("preserve");
    }
  });

  test("a copy is verified where it lies, hashed as it is read: a corrupt local copy fails, a missing one is none", async () => {
    const a = await host();
    const ing = await a.ok(["ingest", a.file("v.txt", "hashed as it is read\n")]);
    const hash = ing.results[0].hash as string;
    const dir = join(a.h, "data", "athenaeum");
    const id = (Bun.YAML.parse(readFileSync(join(dir, "store.yaml"), "utf8")) as { id: string }).id;
    const d = localDriver({ ...decl("local", ["local"]), id }, dir);
    expect(await d.verify!("artifacts", hash)).toEqual({ ok: true, size: 21 });
    expect(await d.verify!("artifacts", "0".repeat(64))).toBeNull();
    const p = join(dir, "artifacts", hash.slice(0, 2), hash);
    chmodSync(p, 0o644);
    writeFileSync(p, "hashed as it is reaD\n");
    expect(await d.verify!("artifacts", hash)).toEqual({ ok: false, size: 21 });
    const v = await a.run(["custody", "verify", "local"]);
    expect(v.code).toBe(1);
    expect((v.json() as { data: { failed: unknown[] } }).data.failed).toContainEqual({ store: "local", hash });
    expect(readFileSync(p, "utf8")).toBe("hashed as it is reaD\n");
  });

  test("a failed managed copy stays on disk and an idempotent retry cannot relabel it verified", async () => {
    const a = await host();
    const hash = (await a.ok(["ingest", a.file("x.txt", "original\n")])).results[0].hash as string;
    const store = join(a.h, "vault");
    await a.ok(["store", "add", "vault", "--path", store]);
    await a.ok(["custody", "reconcile"]);
    const p = join(store, "artifacts", hash.slice(0, 2), hash);
    chmodSync(p, 0o600);
    writeFileSync(p, "mismatch\n");
    const audit = await a.run(["custody", "verify", "vault"]);
    expect(audit.code).toBe(1);
    expect(readFileSync(p, "utf8")).toBe("mismatch\n");
    const retry = await a.run(["custody", "reconcile"]);
    expect(retry.code).toBe(1);
    expect(readFileSync(p, "utf8")).toBe("mismatch\n");
    expect((await a.run(["custody", "status"])).code).toBe(1);
    expect(readFileSync(join(a.h, "data", "athenaeum", "artifacts", hash.slice(0, 2), hash), "utf8")).toBe("original\n");
  });

  test("a deleted index is rebuilt by inventory, receipts and all", async () => {
    const a = await host();
    const ing = await a.ok(["ingest", a.file("y.txt", "receipts live in the stores\n")]);
    rmSync(join(a.h, "state", "athenaeum", "index.sqlite"), { force: true });
    rmSync(join(a.h, "state", "athenaeum", "index.sqlite-wal"), { force: true });
    rmSync(join(a.h, "state", "athenaeum", "index.sqlite-shm"), { force: true });
    const inv = await a.ok(["custody", "inventory", "local"]);
    expect(inv.stores[0]).toMatchObject({ store: "local", present: 2, receipts: 1 });
    const st = (await a.run(["custody", "status"])).json() as { data: { findings: { hash: string }[] } };
    expect(st.data.findings.map((x) => x.hash).sort()).toEqual([ing.results[0].hash, ing.results[0].receipt].sort());
  });
});

test("sweep uses the verified managed copy after local eviction, preserves every receipt, and reports a damaged source", async () => {
  const a = await host();
  const hash = (await a.ok(["ingest", a.file("notes.txt", "an ordinary text file\n")])).results[0].hash as string;
  const vault = join(a.h, "vault");
  await a.ok(["store", "add", "vault", "--path", vault]);
  await a.ok(["custody", "reconcile"]);
  const suffix = join("artifacts", hash.slice(0, 2), hash);
  const path = join(a.root, "corpus/records", hash.slice(0, 2), `${hash}.yaml`);
  const fresh = readFileSync(path, "utf8");
  expect(fresh).toContain("text.intrinsics@1");
  const stale = fresh.replace("text.intrinsics@1", "bytes.intrinsics@1");
  writeFileSync(path, stale);
  rmSync(join(a.h, "data/athenaeum", suffix));
  expect((await a.ok(["sweep", "--stale"])).stale).toHaveLength(1);
  expect(readFileSync(path, "utf8")).toBe(stale);
  expect((await a.ok(["sweep"])).stale[0].done).toBe(true);
  expect(readFileSync(path, "utf8")).toBe(fresh);
  expect((await a.ok(["sweep"])).stale).toEqual([]);
  writeFileSync(path, stale);
  chmodSync(join(vault, suffix), 0o600);
  writeFileSync(join(vault, suffix), "corrupt");
  const bad = await a.run(["sweep"]);
  expect(bad.code).toBe(1);
  expect(bad.json()).toMatchObject({ data: { stale: [{ hash, done: false, reason: expect.stringContaining("no route") }] } });
  expect(readFileSync(path, "utf8")).toBe(stale);
  expect(readFileSync(join(vault, suffix), "utf8")).toBe("corrupt");
});

for (const subject of ["artifact", "testimony", "receipt"] as const) {
  test(`a corrupt ${subject} cannot earn a fresh verification on delivery retry`, async () => {
    const a = await host();
    const source = "Tide at dawn\n";
    const hash = await blake3Hex(source);
    const file = a.file("tide.txt", source);
    a.file(
      "tide.txt.testimony.yaml",
      `subject: b3:${hash}\nproducer: {tool: test, version: "1", at: "2026-03-19T00:00:00Z"}\nsource: {name: pier}\n`,
    );
    const first = (await a.ok(["ingest", file])).results[0];
    const which = subject === "artifact" ? hash : subject === "testimony" ? first.testimony[0].hash : first.receipt;
    const tree = subject === "artifact" ? "artifacts" : "testimony";
    const data = join(a.h, "data", "athenaeum");
    const copy = join(data, tree, which.slice(0, 2), which);
    const record = join(a.root, first.record);
    const before = readFileSync(record);
    const bad = Buffer.alloc(statSync(copy).size, 65);
    chmodSync(copy, 0o600);
    writeFileSync(copy, bad);
    const retry = await a.run(["ingest", file]);
    expect(retry.code, retry.stdout).toBe(73);
    expect(retry.stdout).toContain("failed verification");
    expect(readFileSync(copy)).toEqual(bad);
    expect(readFileSync(record)).toEqual(before);
    const index = openIndex(join(a.h, "state", "athenaeum", "index.sqlite"));
    try {
      expect(index.copies(which)).toEqual([expect.objectContaining({ state: "missing", verified_at: null })]);
      expect(index.receipts({ artifact: hash })).toHaveLength(1);
    } finally {
      index.close();
    }
    // A separately recovered copy can be verified later.
    rmSync(copy);
    await a.ok(["ingest", file]);
    expect(await blake3Hex(readFileSync(copy))).toBe(which);
  });
}

test("a link or managed transfer verifies prior and temporary files, leaving corrupt bytes available for inspection", async () => {
  const a = await host();
  const store = openLocalStore(join(a.h, "storage"));
  const nas = { ...decl("nas", []), id: store.id };
  const driver = localDriver(nas, store.dir);
  const src = a.file("input.txt", "ordinary file");
  const bytes = readFileSync(src);
  const hash = await blake3Hex(bytes);
  const p = store.path("artifacts", hash);
  const other = a.file("other", "different");
  await expect(store.link("artifacts", hash, other, [])).rejects.toThrow("no longer hashes");
  expect(existsSync(p)).toBe(false);
  expect(readdirSync(join(p, ".."))).toEqual([]);
  expect(await store.link("artifacts", hash, src, ["hardlink"])).toBe("hardlink");
  expect(await store.link("artifacts", hash, src, [])).toBe("present");
  writeFileSync(src, "edited in place");
  await expect(store.link("artifacts", hash, other, [])).rejects.toThrow("failed verification");
  await expect(driver.put("artifacts", hash, bytes)).rejects.toThrow("failed verification");
  await expect(driver.putFile!("artifacts", hash, src)).rejects.toThrow("failed verification");
  expect(readFileSync(p, "utf8")).toBe("edited in place");
  expect(readdirSync(join(p, ".."))).toEqual([hash]);
});

test("repair a damaged cache from a ZIP on the same volume, using bounded reads and leaving the parent intact", async () => {
  const a = await host();
  const archive = join(TESTDATA, "synthetic/drive-folder.zip");
  const outer = (await a.ok(["ingest", archive])).results[0].hash as string;
  const extracted = join(a.h, "berth.csv");
  const leaf = (await a.ok(["resolve", `ath://${outer}?path=Harbour plans/Berth list.csv`, "--out", extracted])).artifact as string;
  expect((await a.ok(["ingest", extracted])).results[0].hash).toBe(leaf);
  const file = (h: string) => join(a.h, "data/athenaeum/artifacts", h.slice(0, 2), h);
  chmodSync(file(leaf), 0o600);
  writeFileSync(file(leaf), "changed");
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 8;
    const audit = await a.ok(["custody", "verify", "local"]);
    expect(audit.restored).toEqual([{ store: "local", hash: leaf }]);
    expect(audit.failed).toEqual([]);
    expect(readFileSync(file(leaf))).toEqual(readFileSync(extracted));
    expect(readFileSync(file(outer))).toEqual(readFileSync(archive));
    const again = await a.ok(["custody", "verify", "local"]);
    expect(again.restored).toBeUndefined();
  } finally {
    oneBuffer.most = old;
  }
});

test("reconcile copies an artifact available only through the remote reader beyond the buffer budget", async () => {
  const a = await host();
  const file = a.file("logs.txt", "Fictional boarding list\n".repeat(60000));
  const hash = (await a.ok(["ingest", file])).results[0].hash as string;
  const remote = join(a.h, "offsite");
  await a.ok(["store", "add", "offsite", "--driver", "rclone", "--remote", `fake:${remote}`, "--tag", "remote"]);
  expect((await a.ok(["custody", "reconcile"])).failed).toEqual([]);
  const at = (d: string) => join(d, "artifacts", hash.slice(0, 2), hash);
  expect(readFileSync(at(remote))).toEqual(readFileSync(file));
  rmSync(at(join(a.h, "data/athenaeum")));
  await a.ok(["custody", "inventory", "local"]);
  const vault = join(a.h, "vault");
  await a.ok(["store", "add", "backup", "--path", vault, "--tag", "backup"]);
  writeFileSync(
    join(a.root, "policies", "backup.yaml"),
    "select: {mime: text/plain}\nrequire:\n  - copies: 1\n    where: {all: [backup]}\n",
  );
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 8192;
    const rec = await a.ok(["custody", "reconcile"]);
    expect(rec.failed).toEqual([]);
    expect(rec.done).toContainEqual(expect.objectContaining({ op: "copy", hash, store: "backup" }));
    expect(readFileSync(at(vault))).toEqual(readFileSync(file));
    expect((await a.ok(["custody", "plan"])).actions).toHaveLength(0);
  } finally {
    oneBuffer.most = old;
  }
});

test("a switched or missing remote identity grants neither reads, writes, removal nor an authoritative empty inventory", async () => {
  const a = await host();
  const root = join(a.h, "remote");
  const remote = `fake:${root}`;
  const def = await a.ok(["store", "add", "remote", "--driver", "rclone", "--remote", remote]);
  const file = a.file("empty.txt", "");
  const hash = (await a.ok(["ingest", file])).results[0].hash as string;
  const d = rcloneDriver({ ...decl("remote", []), id: def.id, driver: "rclone" }, remote);
  const entry = join(root, "artifacts", hash.slice(0, 2), hash);
  await d.put("artifacts", hash, new Uint8Array());
  expect(await d.get("artifacts", hash)).toEqual(new Uint8Array());
  expect(await d.verify!("artifacts", hash)).toEqual({ ok: true, size: 0 });
  expect((await a.ok(["custody", "inventory", "remote"])).stores[0].present).toBe(1);
  const marker = join(root, "store.yaml");
  const saved = readFileSync(marker);
  writeFileSync(marker, `id: ${crypto.randomUUID()}\nrole: managed\n`);
  expect(await d.available()).toBe(false);
  await expect(d.remove("artifacts", hash)).rejects.toThrow("identity");
  await expect(d.inventory()).rejects.toThrow("identity");
  await expect(d.get("artifacts", hash)).rejects.toThrow("identity");
  await expect(d.putFile!("artifacts", hash, file)).rejects.toThrow("identity");
  expect((await a.ok(["custody", "inventory"])).unreachable).toEqual(["remote"]);
  expect((await a.ok(["custody", "plan"])).actions).toHaveLength(0);
  expect((await a.ok(["store", "list"])).stores).toContainEqual(expect.objectContaining({ name: "remote", copies: 1, reachable: false }));
  expect(existsSync(entry)).toBe(true);
  writeFileSync(marker, saved);
  expect((await a.ok(["custody", "verify", "remote"])).verified).toBe(1);
  writeFileSync(entry, "unexpected");
  await expect(d.put("artifacts", hash, new Uint8Array())).rejects.toThrow("failed verification");
  expect(readFileSync(entry, "utf8")).toEqual("unexpected");
  const wrong = "b".repeat(64);
  await expect(d.putFile!("artifacts", wrong, file)).rejects.toThrow("did not verify as written");
  expect(readdirSync(join(root, "artifacts", "bb"))).toEqual([]);
});

test("unsupported encryption or an invalid existing marker cannot initialize a plaintext store", async () => {
  const a = await host();
  const root = join(a.h, "warehouse");
  const args = ["store", "add", "warehouse", "--path", root];
  const stopped = await a.run([...args, "--encryption", "client"]);
  expect(stopped.code).not.toBe(0);
  expect(stopped.stdout).toContain("client encryption");
  expect(existsSync(root)).toBe(false);
  mkdirSync(root);
  const mark = join(root, "store.yaml");
  for (const text of ["", "id: not-a-store\n", `id: ${crypto.randomUUID()}\nrole: observed\n`]) {
    writeFileSync(mark, text);
    expect((await a.run(args)).code).not.toBe(0);
    expect(readFileSync(mark, "utf8")).toBe(text);
    expect(existsSync(join(a.root, "stores/warehouse.yaml"))).toBe(false);
  }
  rmSync(mark);
  await a.ok(args);
  const declaration = join(a.root, "stores/warehouse.yaml");
  writeFileSync(declaration, readFileSync(declaration, "utf8").replace("encryption: none", "encryption: client"));
  expect((await a.ok(["store", "list"])).stores).toContainEqual(
    expect.objectContaining({
      name: "warehouse",
      reachable: false,
      unavailable: expect.stringContaining("client encryption"),
    }),
  );
  expect((await a.run(["custody", "inventory", "warehouse"])).stdout).toContain("client encryption");
  expect(readdirSync(root)).toEqual(["store.yaml"]);
});

test("inventory publishes one generation after all reads and database writes succeed", async () => {
  const root = scratch(),
    index = openIndex(join(root, "index.sqlite"));
  const source = join(root, "managed");
  const local = openLocalStore(source);
  const nas = { ...decl("nas", []), id: local.id };
  const driver = localDriver(nas, source);
  const load = () => inventory({ driver, decl: nas }, index, () => null);
  const data = Buffer.from("first version"),
    h = await blake3Hex(data);
  await driver.put("artifacts", h, data);
  try {
    expect((await load()).present).toBe(1);
    const before = index.copiesOn(local.id);
    await driver.remove("artifacts", h);
    const t = Buffer.from("new delivery"),
      th = await blake3Hex(t);
    await driver.put("testimony", th, t);
    await expect(inventory({ decl: nas, driver: { ...driver, get: async () => null } }, index, () => null)).rejects.toThrow("disappeared");
    expect(index.copiesOn(local.id)).toEqual(before);
    await expect(inventory({ decl: nas, driver: { ...driver, available: async () => false } }, index, () => null)).rejects.toThrow(
      "unavailable",
    );
    expect(index.copiesOn(local.id)).toEqual(before);
    index.db.run("CREATE TEMP TRIGGER fail_inventory BEFORE UPDATE ON copies BEGIN SELECT RAISE(ABORT,'interrupted inventory'); END");
    await expect(load()).rejects.toThrow("interrupted inventory");
    expect(index.copiesOn(local.id)).toEqual(before);
    index.db.run("DROP TRIGGER fail_inventory");
    expect(await load()).toEqual({ present: 1, missing: 1, receipts: 0 });
    expect(index.copies(th)).toEqual([expect.objectContaining({ state: "claimed", generation: 2 })]);
    expect(index.copies(h)).toEqual([expect.objectContaining({ state: "missing", generation: 2 })]);
  } finally {
    index.close();
  }
});

test("only complete scanner publications can change observed custody and their index cursor", async () => {
  const a = await host();
  const tree = join(a.h, "camera");
  const manifestDir = join(tree, ".athenaeum");
  const manifest = join(manifestDir, "manifest.sqlite");
  const mark = join(manifestDir, "store.yaml");
  const first = join(tree, "first.txt");
  const normal = () => scan({ root: tree, manifestDir, factory: blake3Factory, log: new Logger("quiet"), concurrency: 1 });
  mkdirSync(tree);
  writeFileSync(first, "one");
  const hash = await blake3Hex(new TextEncoder().encode("one"));
  await normal();
  const { id } = await a.ok(["store", "add", "camera", "--role", "observed", "--path", tree]);
  const camera = { ...decl("camera", [], "observed"), id };
  const d = observedDriver(camera, tree);
  const idx = openIndex(join(a.h, "test-inventory.sqlite"));
  const load = (driver = d) => inventory({ decl: camera, driver }, idx, () => null);
  const noRead = {
    ...d,
    observed: () => {
      throw new Error("rescanned");
    },
  };
  const edit = (...sql: string[]) => {
    const db = new Database(manifest);
    try {
      for (const q of sql) db.run(q);
    } finally {
      db.close();
    }
  };
  try {
    expect(await load()).toEqual({ present: 1, missing: 0, receipts: 0 });
    expect((await load(noRead)).reused).toBe(true);
    idx.db.run("DELETE FROM meta WHERE key LIKE 'manifest:%'");
    await expect(load(noRead)).rejects.toThrow("rescanned");
    expect((await load()).present).toBe(1);
    for (const file of [mark, manifest]) {
      const temp = join(a.h, "detached");
      renameSync(file, temp);
      try {
        if (file === mark) writeFileSync(file, "id: other\nrole: observed\n");
        expect(await d.available()).toBe(false);
        expect(d.pathOf!("artifacts", hash)).toBeNull();
        expect(await d.get("artifacts", hash)).toBeNull();
        await expect(load()).rejects.toThrow("unavailable");
        expect(idx.observed({ store: id })).toHaveLength(1);
      } finally {
        renameSync(temp, file);
      }
    }
    // The same generation with a replaced manifest still requires a fresh inventory.
    edit("ALTER TABLE identities DROP COLUMN btime_ns", "PRAGMA user_version=2");
    expect([...d.observed!()][0]).toMatchObject({ hash, birth: null });
    expect((await load()).reused).toBeUndefined();
    expect(await d.has("artifacts", hash)).toBe(true);
    edit("UPDATE generations SET finished_at=NULL");
    await expect(load()).rejects.toThrow("complete publication");
    expect(d.observedPaths!(hash)).toEqual([]);
    expect(idx.observed({ store: id })).toHaveLength(1);
    edit("UPDATE generations SET finished_at='2026-01-01T00:00:00Z'", "UPDATE paths SET path='../escape'");
    await expect(load()).rejects.toThrow("relative path");
    expect(idx.observed({ store: id })[0]?.path).toBe("first.txt");
    edit("UPDATE paths SET path='first.txt'");
    rmSync(first);
    const elsewhere = a.file("outside.txt", "one");
    symlinkSync(elsewhere, first);
    expect(d.observedPaths!(hash)).toEqual([]);
    rmSync(first);
    writeFileSync(join(tree, "second.txt"), "two");
    await normal();
    let count = 0;
    await expect(load({ ...d, observedStamp: () => String(++count) })).rejects.toThrow("changed during inventory");
    expect(idx.copies(hash)[0]?.state).toBe("claimed");
    expect(idx.observed({ store: id })[0]?.path).toBe("first.txt");
    expect(await load()).toEqual({ present: 1, missing: 1, receipts: 0 });
    expect(idx.copies(hash)[0]?.state).toBe("missing");
    expect(idx.observed({ store: id })[0]?.path).toBe("second.txt");
    expect((await load(noRead)).reused).toBe(true);
  } finally {
    idx.close();
  }
});
