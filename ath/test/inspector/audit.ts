// Verify the single-file client and the record API, then read a representative set of verified originals.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { chain, holdings, recordPath, recordView } from "@ath/engine/instance/instance.ts";
import { emitRecord } from "@ath/engine/record/document.ts";
import { createInspector } from "@ath/inspector";
import { hostPaths } from "@ath/kit/xdg.ts";
import { createBLAKE3 } from "hash-wasm";
import { fixtureEnv } from "./env.ts";

const [path, root, host] = process.argv.slice(2);
if (!path || !root || !host) throw Error("Missing inputs.");
const html = readFileSync(path, "utf8");
const code = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const tag = createHash("sha256").update(code).digest("base64");
assert(html.includes(`script-src 'sha256-${tag}' 'wasm-unsafe-eval'`));
assert(html.includes("connect-src 'self'"));
assert(!html.includes('id="u-index"'));
assert(!html.includes("/Users/") && !html.includes("/Volumes/"));
assert(!html.includes("http://localhost:"));
assert.deepEqual(
  [...html.matchAll(/<script [^>]*id="u-([^"]+)"/g)].map((m) => m[1]),
  ["pdf", "licenses"],
);
assert.equal(statSync(path).mode & 0o077, 0);
const app = createInspector({ root, host: hostPaths(fixtureEnv(host)) });
const reader = app.readers[0]!.catalog;
const port = 8840,
  authority = `127.0.0.1:${port}`;
const get = (op: string, headers = {}) =>
  app.fetch(new Request(`http://${authority}${app.prefix}api/v1/0/${op}`, { headers: { Host: authority, ...headers } }), port);
try {
  const served = await app.fetch(new Request(`http://${authority}${app.prefix}`, { headers: { Host: authority } }), port);
  assert.equal(served.status, 200);
  assert((await served.text()) === html, "The packaged HTML differs from the browser under test.");
  const packed = await get("catalog", { "accept-encoding": "gzip" });
  assert.equal(packed.status, 200);
  const bytes = new Uint8Array(await packed.arrayBuffer());
  const { records, skipped, placements } = JSON.parse(
    new TextDecoder().decode(packed.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(bytes) : bytes),
  );
  assert.equal(skipped, 0);
  const held = holdings(reader.inst);
  assert.equal(records.length, held.size);
  const digest = await createBLAKE3();
  let loaded = 0,
    located = 0;
  for (const r of records) {
    const holder = held.get(r.h);
    assert(holder);
    const response = await get(`record/${r.h}`);
    assert.equal(response.status, 200);
    const data = (await response.json()) as { combined: boolean; sum: string; doc: { intrinsics: { mime: string; bytes: number } } };
    const raw = data.combined ? emitRecord(recordView(reader.inst, r.h)!.record) : readFileSync(recordPath(holder, r.h), "utf8");
    assert(!Object.hasOwn(data, "raw"));
    const yaml = await get(`yaml/${r.h}`);
    if (!yaml.ok || raw !== (await yaml.text()) || r.sum !== digest.init().update(raw).digest("hex") || r.sum !== data.sum)
      throw Error(`Record differs at row ${loaded}`);
    assert.equal(data.doc.intrinsics.mime, r.m);
    assert.equal(data.doc.intrinsics.bytes, r.b);
    loaded++;
    if (r.s) located++;
  }
  const inspected = new Set(),
    stores = new Set();
  let checked = 0;
  const samples = [...records].filter((x) => x.s && x.b && x.b <= 40 * 1024 * 1024).sort((a, b) => a.b - b.b);
  for (const r of samples) {
    if (inspected.has(r.m) && stores.has(r.s) && !r.featured && records.length > 500) continue;
    const start = await get(`original/${r.h}`, { Range: "bytes=0-0" });
    assert.equal(start.status, 206);
    assert.equal((await start.arrayBuffer()).byteLength, 1);
    assert.equal(start.headers.get("x-athenaeum-digest"), r.h);
    const end = await get(`original/${r.h}`, { Range: "bytes=-1" });
    assert.equal(end.headers.get("Content-Range"), `bytes ${r.b - 1}-${r.b - 1}/${r.b}`);
    assert.equal((await end.arrayBuffer()).byteLength, 1);
    inspected.add(r.m);
    stores.add(r.s);
    checked++;
    if (records.length <= 500) {
      const all = await get(`original/${r.h}`);
      const b = new Uint8Array(await all.arrayBuffer());
      assert.equal(digest.init().update(b).digest("hex"), r.h);
    }
  }
  console.log(
    "Live audit",
    JSON.stringify({
      records: loaded,
      located,
      placements,
      verifiedOriginals: checked,
      types: inspected.size,
      stores: stores.size,
      layers: chain(reader.inst).length,
      clientBytes: Buffer.byteLength(html),
    }),
  );
} finally {
  app.close();
}
