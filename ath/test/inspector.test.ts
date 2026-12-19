import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { intrinsicsOf } from "@ath/engine/formats/index.ts";
import { emitRecord } from "@ath/engine/record/document.ts";
import type { Catalogue } from "@ath/inspector/catalog.ts";
import { inspector } from "@ath/inspector/http.ts";
import { interval, original, Sources } from "@ath/inspector/sources.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { hostPaths } from "@ath/kit/xdg.ts";
import { zipSync } from "../packages/inspector/vendor/fflate.module.js";
import { fixtureEnv } from "./inspector/env.ts";

function location(root: string, host = `${root}-host`) {
  return { root, host: hostPaths(fixtureEnv(host)) };
}

const size = 2 ** 18,
  marker = "340a9719-52a0-41a0-b6c6-4268f2879019",
  key = "7".repeat(32);
const file = (p: string, b: string | Uint8Array) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, b);
};
const clients: { close(): void }[] = [];
const disposable: string[] = [];
afterEach(() => {
  for (const x of clients.splice(0)) x.close();
  for (const p of disposable.splice(0)) rmSync(p, { recursive: true, force: true });
});
function lib() {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "inspect-fixture-")));
  disposable.push(temp);
  const root = join(temp, "case"),
    host = `${root}-host`,
    store = join(host, "objects");
  const declare = `id: ${marker}\nrole: managed\n`;
  file(join(root, "athenaeum.yaml"), "id: d91b9633-243a-410d-a6ea-7e3c547a8977\nname: regression\nshard: {records: 2}\n");
  file(join(root, "stores/main.yaml"), `${declare}driver: local\n`);
  file(join(store, "store.yaml"), declare);
  file(join(host, "config/athenaeum/access.yaml"), `${marker}:\n  path: ${JSON.stringify(store)}\n  credentials: NEVER_SEND_THIS\n`);
  function path(h: string) {
    return join(store, "artifacts", h.slice(0, 2), h);
  }
  async function add(bytes: Uint8Array = Buffer.from("abcdefghij"), mime = "text/plain") {
    const h = await blake3Hex(bytes);
    const rec = join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`);
    const raw = emitRecord({
      intrinsics: { mime, bytes: bytes.length },
      receipts: [{ received: "2026-10-10T00:00:00Z", actor: "test", name: "fixture.txt" }],
    });
    file(rec, raw);
    file(path(h), bytes);
    return { h, rec, raw, bytes, artifact: path(h), route: `api/v1/0/original/${h}` };
  }
  return { root, host, store, path, add };
}
type Listing = ReturnType<Catalogue["list"]>;
function start(targets: ReturnType<typeof location>[]) {
  const app = inspector(targets, Buffer.from("<html>inspector</html>"), key);
  clients.push(app);
  const host = "127.0.0.1:8800",
    origin = `http://${host}`;
  const call = (path: string, headers: Record<string, string> = {}, method = "GET", base = app.prefix, signal?: AbortSignal) => {
    const req = new Request(origin + base + path, { method, headers: { Host: host, ...headers }, signal });
    return app.fetch(req, 8800);
  };
  const catalog = async (id = 0) => (await call(`api/v1/${id}/catalog?refresh=1`)).json() as Promise<Listing>;
  return { call, catalog, app, origin };
}

test("only local authorized reads, even for the document and session list", async () => {
  const a = lib();
  await a.add();
  const { call, origin } = start([location(a.root)]);
  const ok = await call("");
  expect(await ok.text()).toContain("inspector");
  expect(ok.headers.get("Cache-Control")).toContain("no-store");
  expect(ok.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(ok.headers.get("X-Frame-Options")).toBe("DENY");
  expect(ok.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect((await call("", {}, "GET", "/")).status).toBe(404);
  expect((await call("", {}, "GET", `/${"a".repeat(32)}/`)).status).toBe(404);
  expect((await call("", { Host: "not-local.invalid" })).status).toBe(404);
  for (const path of ["api/v1/instances", "api/v1/0/catalog", ""]) {
    for (const method of ["POST", "DELETE", "PATCH", "OPTIONS", "PUT"]) expect((await call(path, {}, method)).status).toBe(405);
    for (const o of ["null", "http://127.0.0.1:8000", "https://other.invalid"]) expect((await call(path, { Origin: o })).status).toBe(403);
    expect((await call(path, { "Sec-Fetch-Site": "same-site" })).status).toBe(403);
    expect((await call(path, { Origin: origin, "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
  }
  for (const path of [
    "api/v1/2/catalog",
    "api/v1/0/write",
    "api/v1/0/original/../store.yaml",
    "api/v1/0/original/%2e%2e%2fconfig",
    "api/v1/0/record/00000000",
    "athenaeum.yaml",
  ])
    expect((await call(path)).status).toBe(404);
});
test("published catalogue and records contain no host bindings, paths or original bodies", async () => {
  const a = lib(),
    b = lib(),
    x = await a.add(),
    y = await b.add(Buffer.from("application body"));
  const { call, catalog } = start([location(a.root), location(b.root, b.host)]);
  const sessions = await (await call("api/v1/instances")).json();
  expect(sessions).toEqual([
    { id: 0, name: "regression" },
    { id: 1, name: "regression" },
  ]);
  const data = await catalog();
  expect(data.records.map((v) => v.h)).toEqual([x.h]);
  expect((await catalog(1)).records[0]!.h).toBe(y.h);
  for (const value of [a.host, a.root, a.store, "NEVER_SEND_THIS", "abcdefghij", marker, "intrinsics:"])
    expect(JSON.stringify(data)).not.toContain(value);
  const record = (await (await call(`api/v1/0/record/${x.h}`)).json()) as { raw?: string; sum: string };
  expect(record.raw).toBeUndefined();
  expect(await (await call(`api/v1/0/yaml/${x.h}`)).text()).toBe(x.raw);
  expect(record.sum).toBe(await blake3Hex(Buffer.from(x.raw)));
  expect((await call(`api/v1/1/record/${x.h}`)).status).toBe(404);
  file(a.path(y.h), y.bytes);
  expect((await call(y.route)).status).toBe(404);
  const inert = await call(x.route);
  expect(inert.headers.get("Content-Disposition")).toBe("attachment");
  expect(inert.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(inert.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(await inert.text()).toBe("abcdefghij");
});
test("refresh detects edits, additions, invalid records and removals without a rebuild", async () => {
  const a = lib(),
    x = await a.add();
  const { call, catalog } = start([location(a.root)]);
  const before = await catalog();
  const cond = `api/v1/0/catalog?since=${before.revision}&refresh=1`;
  expect((await call(cond)).status).toBe(204);
  file(x.rec, x.raw.replace("fixture.txt", "another.txt"));
  expect((await call(`api/v1/0/record/${x.h}`)).status).toBe(409);
  const edited = (await (await call(cond)).json()) as Listing;
  expect(edited.revision).not.toBe(before.revision);
  expect(edited.records[0]!.title).toBe("another.txt");
  const y = await a.add(Buffer.from("new material"));
  expect((await catalog()).records).toHaveLength(2);
  file(y.rec, "not: a valid record\n");
  const partial = await catalog();
  expect(partial.records).toHaveLength(1);
  expect(partial.skipped).toBe(1);
  rmSync(x.rec);
  expect((await call(x.route)).status).toBe(404);
  expect((await catalog()).records).toHaveLength(0);
});
test("single byte ranges are inclusive on the wire including suffix and open ends", async () => {
  const a = lib(),
    x = await a.add(Buffer.from("abcdefghij"), "video/mp4");
  const { call } = start([location(a.root)]);
  const res = await call(x.route, {}, "HEAD");
  expect(res.headers.get("Content-Length")).toBe("10");
  expect(res.headers.get("Accept-Ranges")).toBe("bytes");
  expect(res.headers.get("Content-Type")).toBe("video/mp4");
  expect(await res.text()).toBe("");
  const tag = res.headers.get("etag")!;
  for (const [range, start, end] of [
    ["0-0", 0, 1],
    ["3-", 3, 10],
    ["-4", 6, 10],
    ["-20", 0, 10],
    ["8-99", 8, 10],
    ["1-8", 1, 9],
  ] as const) {
    const r = await call(x.route, { Range: `bytes=${range}`, "If-Range": tag });
    expect(r.status).toBe(206);
    expect(r.headers.get("Content-Range")).toBe(`bytes ${start}-${end - 1}/10`);
    expect(await r.text()).toBe("abcdefghij".slice(start, end));
  }
  for (const range of ["-0", "-", "10-", "9-8", "0-1,3-5", "invalid", "1.5-7", "-9007199254740992"]) {
    const r = await call(x.route, { Range: `bytes=${range}` });
    expect(r.status).toBe(416);
    expect(r.headers.get("Content-Range")).toBe("bytes */10");
  }
  const fallback = await call(x.route, { Range: "bytes=0-1", "If-Range": '"other"' });
  expect(fallback.status).toBe(200);
  expect(await fallback.text()).toBe("abcdefghij");
  const down = await call(`${x.route}?download=1`);
  expect(down.headers.get("Content-Disposition")).toBe("attachment");
  await down.body?.cancel();
  expect(interval("bytes=0-0", 0)).toBeNull();
  expect(interval("bytes=4294967296-", 4294967297)).toEqual({ start: 4294967296, end: 4294967297, partial: true });
});

test("rejects equal-size corruption, changed identities and substituted links", async () => {
  const a = lib(),
    x = await a.add();
  const { call, catalog } = start([location(a.root)]);
  const read = () => call(x.route, { Range: "bytes=0-1" });
  expect(await (await read()).text()).toBe("ab");
  file(x.artifact, "abXXXXXXij");
  expect((await read()).status).toBe(409);
  file(x.artifact, x.bytes);
  expect(await (await read()).text()).toBe("ab");
  file(join(a.store, "store.yaml"), "id: f4af36bb-554a-4e38-a451-d6aebc392b5b\nrole: managed\n");
  expect((await read()).status).toBe(404);
  const offline = await catalog();
  expect(offline.stores.main!.online).toBeFalse();
  expect(offline.records[0]!.sources).toEqual([]);
  expect((await call(`api/v1/0/record/${x.h}`)).status).toBe(200);
  file(join(a.store, "store.yaml"), `id: ${marker}\nrole: managed\n`);
  const other = join(a.host, "outside");
  renameSync(x.artifact, other);
  symlinkSync(other, x.artifact);
  expect((await catalog()).records[0]!.sources).toEqual([]);
  expect((await read()).status).toBe(404);
  rmSync(x.artifact);
  renameSync(other, x.artifact);
  const shard = dirname(x.artifact);
  renameSync(shard, other);
  symlinkSync(other, shard);
  expect((await read()).status).toBe(404);
  renameSync(x.rec, join(a.host, "detached"));
  symlinkSync(join(a.host, "detached"), x.rec);
  const untrusted = await catalog();
  expect(untrusted.skipped).toBe(1);
  expect(untrusted.records).toHaveLength(0);
});
test("fallback only accepts a verified second copy and reports its actual origin", async () => {
  const a = lib(),
    x = await a.add();
  const local = join(a.host, "data/athenaeum");
  file(join(local, "store.yaml"), "id: e0520771-e2ba-4b39-a7ed-f6b566ac615d\nrole: managed\n");
  file(join(local, "artifacts", x.h.slice(0, 2), x.h), "inconsistent".slice(0, 10));
  const { call, catalog } = start([location(a.root)]);
  expect((await catalog()).records[0]!.sources).toEqual(["local", "main"]);
  const got = await call(x.route);
  expect(got.headers.get("x-athenaeum-source")).toBe("main");
  expect(await got.text()).toBe("abcdefghij");
});
test("parallel range clients share the verified descriptor until the last stream finishes", async () => {
  const a = lib(),
    x = await a.add(Buffer.alloc(size * 5 + 5, 73));
  const { app, catalog } = start([location(a.root)]);
  await catalog();
  const pool = new Sources(app.readers[0]!.catalog, 1, 30000);
  try {
    const [first, second] = await Promise.all([pool.acquire(x.h), pool.acquire(x.h)]);
    expect(first.src).toBe(second.src);
    const req = new Request("http://127.0.0.1/");
    const stream = original(req, first),
      next = original(req, second);
    const reader = stream.body!.getReader();
    expect((await reader.read()).value!.byteLength).toBeLessThanOrEqual(size);
    await reader.cancel();
    expect((await next.arrayBuffer()).byteLength).toBe(x.bytes.length);
    const third = await pool.acquire(x.h);
    expect(third.src).toBe(first.src);
    const changed = original(req, third).body!.getReader();
    await changed.read();
    file(x.artifact, Buffer.alloc(x.bytes.length, 12));
    let failed = false;
    try {
      while (!(await changed.read()).done) {}
    } catch {
      failed = true;
    }
    expect(failed).toBeTrue();
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(pool.acquire(x.h, [], cancelled.signal)).rejects.toThrow();
  } finally {
    pool.close();
  }
});
test("an empty library, a zero-byte object and a missing store all remain inspectable", async () => {
  const a = lib(),
    { call, catalog } = start([location(a.root)]);
  expect((await catalog()).records.length).toBe(0);
  const x = await a.add(Buffer.alloc(0));
  expect((await catalog()).records).toHaveLength(1);
  const res = await call(x.route);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("");
  expect((await call(x.route, { Range: "bytes=0-1" })).status).toBe(416);
  renameSync(a.store, join(a.host, "offline"));
  expect((await catalog()).records[0]!.sources).toHaveLength(0);
  expect((await call(`api/v1/0/record/${x.h}`)).status).toBe(200);
});
test("directly opened HTML never renders or executes a captured page", async () => {
  const a = lib(),
    x = await a.add(Buffer.from("<script>window.evil=true</script>"), "text/html");
  const { call } = start([location(a.root)]);
  const page = await call(x.route);
  expect(page.headers.get("content-type")).toBe("application/octet-stream");
  expect(page.headers.get("content-disposition")).toBe("attachment");
  expect(page.headers.get("x-content-type-options")).toBe("nosniff");
  expect(page.headers.get("content-security-policy")).toContain("sandbox");
  expect(await page.text()).toContain("<script>");
});

test("a warm thumbnail cache does not evict newly verified video seeks", async () => {
  const a = lib(),
    old = await a.add(),
    recent = await a.add(Buffer.alloc(size + 1, 5), "video/mp4");
  const { app, catalog } = start([location(a.root)]);
  await catalog();
  const pool = new Sources(app.readers[0]!.catalog, 1, 30000);
  try {
    const thumb = await pool.acquire(old.h);
    thumb.release();
    const head = await pool.acquire(recent.h);
    head.release();
    const seek = await pool.acquire(recent.h);
    expect(seek.src).toBe(head.src);
    expect(() => thumb.src.read(0, 1)).toThrow();
    seek.release();
  } finally {
    pool.close();
  }
});

test("resolve a record from a verified nested container when its loose file is gone", async () => {
  const a = lib(),
    x = await a.add();
  const zip = async (name: string, data: Uint8Array) => {
    const bytes = zipSync({ [name]: data });
    const outer = await a.add(bytes, "application/zip");
    const intrinsics = (await intrinsicsOf(bytes, "application/zip")).value;
    file(outer.rec, emitRecord({ intrinsics }));
    return outer;
  };
  const mid = await zip("fixture.txt", x.bytes);
  const outer = await zip("inner.zip", mid.bytes);
  const top = await intrinsicsOf(outer.bytes, "application/zip");
  const member = (top.value.constituents as { constituents?: unknown }[])[0]!;
  member.constituents = (await intrinsicsOf(mid.bytes, "application/zip")).value.constituents;
  file(outer.rec, emitRecord({ intrinsics: top.value }));
  rmSync(mid.artifact);
  rmSync(mid.rec);
  rmSync(x.artifact);
  const { call } = start([location(a.root)]);
  const hit = await call(x.route, { Range: "bytes=1-4" });
  expect(hit.status).toBe(206);
  expect(await hit.text()).toBe("bcde");
  expect(hit.headers.get("x-athenaeum-digest")).toBe(x.h);
  const nested = await call(`${outer.route}/0.0?digest=${x.h}`);
  expect(await nested.text()).toBe("abcdefghij");
  expect((await call(`${outer.route}/0.0?digest=${outer.h}`)).status).toBe(409);
  expect((await call(`${outer.route}/7`)).status).toBe(404);
  expect(await (await call(`api/v1/0/owner/${x.h.slice(0, 12)}`)).json()).toEqual({ owner: outer.h, hash: x.h });
  rmSync(outer.artifact);
  expect((await call(x.route)).status).toBe(404);
});

test("a warm session rechecks access, store declarations and the instance identity before serving another range", async () => {
  const a = lib(),
    x = await a.add();
  const { call } = start([location(a.root)]);
  const read = () => call(x.route, { Range: "bytes=0-1" });
  expect(await (await read()).text()).toBe("ab");
  const access = join(a.host, "config/athenaeum/access.yaml");
  rmSync(access);
  expect((await read()).status).toBe(404);
  expect((await call(`api/v1/0/record/${x.h}`)).status).toBe(200);
  file(access, `${marker}:\n  path: ${JSON.stringify(a.store)}\n`);
  expect(await (await read()).text()).toBe("ab");
  rmSync(join(a.root, "stores/main.yaml"));
  expect((await read()).status).toBe(404);
  file(join(a.root, "athenaeum.yaml"), "id: 98e502f1-2281-47ec-bd26-838daa3b847d\nname: changed\n");
  expect((await read()).status).toBe(409);
  expect((await call("api/v1/instances")).status).toBe(409);
});
