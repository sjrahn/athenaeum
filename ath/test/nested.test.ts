// nested.test.ts — assets of assets, held to any depth (spec §5.7, §7.2.2, §10.2.1): a container's intrinsics list
// under each asset that is itself a container its own constituents, and so on down; the containers index finds a
// constituent at every depth, so `record` places it, `resolve` reads it through the chain of containers, and its
// prefix resolves; an asset too large for one buffer, or one its reader cannot read, is listed without its own
// constituents; sweep rewrites each stale record on its own and names one it cannot project.

import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { intrinsicsOf, intrinsicsOfFile } from "@ath/engine/formats/index.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { emitRecord, loadRecord } from "@ath/engine/record/document.ts";
import { oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { ath, scratch } from "./harness.ts";

const env = { ATH_ACTOR: "reader-a" };
type Env<D> = { ok: boolean; data: D; error?: { code: string; message: string } };
const json = <D>(r: { json: () => unknown }) => r.json() as Env<D>;

const le = (n: number, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Math.floor(n / 2 ** (8 * i)) % 256);

/** A classic archive of stored entries. */
function zip(entries: [string, Uint8Array][]): Uint8Array {
  const out: number[] = [];
  const central: number[] = [];
  const enc = new TextEncoder();
  for (const [path, data] of entries) {
    const name = enc.encode(path);
    const offset = out.length;
    const sizes = [...le(data.length, 4), ...le(data.length, 4)];
    out.push(
      ...le(0x04034b50, 4),
      ...le(20, 2),
      ...le(0x800, 2),
      0,
      0,
      0,
      0,
      0,
      0,
      ...le(crc32(data), 4),
      ...sizes,
      ...le(name.length, 2),
      0,
      0,
      ...name,
    );
    for (const b of data) out.push(b);
    central.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), ...le(0x800, 2), 0, 0, 0, 0, 0, 0, ...le(crc32(data), 4), ...sizes);
    central.push(...le(name.length, 2), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...le(offset, 4), ...name);
  }
  const at = out.length;
  out.push(...central, ...le(0x06054b50, 4), 0, 0, 0, 0, ...le(entries.length, 2), ...le(entries.length, 2));
  out.push(...le(central.length, 4), ...le(at, 4), 0, 0);
  return new Uint8Array(out);
}

const text = (s: string) => new TextEncoder().encode(s);
const leaf = text("the tide table for the second week\n");
const deep = zip([["tides/week-2.txt", leaf]]);
const inner = zip([
  ["readme.txt", text("an export inside an export\n")],
  ["archive/deep.zip", deep],
]);
const outer = zip([
  ["notes.txt", text("the outer archive\n")],
  ["exports/inner.zip", inner],
]);

describe("nested assets", () => {
  test("a container's intrinsics list each asset container's own constituents, to any depth", async () => {
    const [innerH, deepH, leafH] = await Promise.all([blake3Hex(inner), blake3Hex(deep), blake3Hex(leaf)]);
    const v = (await intrinsicsOf(outer, "application/zip")).value as { constituents: Record<string, unknown>[] };
    expect(v.constituents[0]).not.toHaveProperty("constituents");
    expect(v.constituents[1]).toMatchObject({
      path: "exports/inner.zip",
      blake3: innerH,
      kind: "asset",
      constituents: [
        { path: "readme.txt", kind: "asset" },
        { path: "archive/deep.zip", blake3: deepH, constituents: [{ path: "tides/week-2.txt", blake3: leafH, kind: "asset" }] },
      ],
    });
    // the stored nested archive remains addressable through its byte source past the buffer ceiling
    const most = oneBuffer.most;
    oneBuffer.most = inner.length - 1;
    try {
      const shallow = (await intrinsicsOf(outer, "application/zip")).value as { constituents: Record<string, unknown>[] };
      expect(shallow.constituents[1]).toMatchObject({ path: "exports/inner.zip", blake3: innerH });
      expect(shallow.constituents[1]).toEqual(v.constituents[1]);
    } finally {
      oneBuffer.most = most;
    }
    // an attachment that names itself an archive but is truncated is listed, and the rest of its container with it
    const broken = deep.subarray(0, deep.length - 22);
    const mixed = zip([
      ["mail/broken.zip", broken],
      ["mail/inner.zip", inner],
    ]);
    const m = (await intrinsicsOf(mixed, "application/zip")).value as { constituents: Record<string, unknown>[] };
    expect(m.constituents[0]).toMatchObject({ path: "mail/broken.zip", blake3: await blake3Hex(broken), kind: "asset" });
    expect(m.constituents[0]).not.toHaveProperty("constituents");
    expect(m.constituents[1]!.constituents).toHaveLength(2);
  });

  test("a constituent at any depth is placed, resolved through its containers and found by prefix", async () => {
    const root = join(scratch(), "keep");
    expect((await ath(["--json", "instance", "init", root], { env })).code).toBe(0);
    const work = scratch();
    writeFileSync(join(work, "outer.zip"), outer);
    const ing = await ath(["--root", root, "ingest", "outer.zip"], { env, cwd: work });
    expect(ing.code, ing.stderr).toBe(0);
    const [outerH, innerH, deepH, leafH] = await Promise.all([blake3Hex(outer), blake3Hex(inner), blake3Hex(deep), blake3Hex(leaf)]);
    const rec = json<{ record: string | null; within: unknown[] }>(await ath(["--json", "record", leafH.slice(0, 12)], { env, cwd: root }));
    expect(rec.ok).toBe(true);
    expect(rec.data.record).toBeNull();
    expect(rec.data.within).toEqual([{ container: deepH, path: "tides/week-2.txt", kind: "asset" }]);
    const mid = json<{ within: unknown[] }>(await ath(["--json", "record", deepH], { env, cwd: root }));
    expect(mid.data.within).toEqual([{ container: innerH, path: "archive/deep.zip", kind: "asset" }]);
    const top = json<{ within: unknown[] }>(await ath(["--json", "record", innerH], { env, cwd: root }));
    expect(top.data.within).toEqual([{ container: outerH, path: "exports/inner.zip", kind: "asset" }]);
    const found = json<{ members: { hash: string; uri: string; kind: string }[]; page: { total: number } }>(
      await ath(["--json", "holdings", "--match", "TIDES/Week-2"], { env, cwd: root }),
    );
    expect(found.data.page.total).toBe(1);
    expect(found.data.members).toEqual([
      expect.objectContaining({ hash: leafH, kind: "asset", uri: `ath://${deepH}?path=tides/week-2.txt` }),
    ]);
    const reopened = json<{ artifact: string }>(await ath(["--json", "resolve", found.data.members[0]!.uri], { env, cwd: root }));
    expect(reopened.data.artifact).toBe(leafH);
    // the leaf's bytes come out of the outer archive's, through two containers without records of their own
    const out = join(work, "leaf.txt");
    const res = json<{ artifact: string; mime: string; bytes: number }>(
      await ath(["--json", "resolve", leafH, "--out", out], { env, cwd: root }),
    );
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    expect(res.data).toMatchObject({ artifact: leafH, mime: "text/plain", bytes: leaf.length });
    expect(await Bun.file(out).text()).toBe(new TextDecoder().decode(leaf));
    // a route by path into the middle container canonicalises to the deepest asset's id
    const routed = json<{ artifact: string }>(
      await ath(["--json", "resolve", `ath://${deepH}?path=tides%2Fweek-2.txt`], { env, cwd: root }),
    );
    expect(routed.data.artifact).toBe(leafH);
  });

  test("sweep rewrites each stale record on its own, and names one its reader cannot project", async () => {
    const root = join(scratch(), "keep");
    expect((await ath(["--json", "instance", "init", root], { env })).code).toBe(0);
    const work = scratch();
    writeFileSync(join(work, "outer.zip"), outer);
    writeFileSync(join(work, "notes.txt"), "not an archive at all\n");
    expect((await ath(["--root", root, "ingest", "outer.zip", "notes.txt"], { env, cwd: work })).code).toBe(0);
    const [outerH, notesH] = await Promise.all([blake3Hex(outer), blake3Hex(new TextEncoder().encode("not an archive at all\n"))]);
    const at = (h: string) => join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`);
    const good = readFileSync(at(outerH), "utf8");
    writeFileSync(at(outerH), good.replace("zip.intrinsics@5", "zip.intrinsics@1"));
    // a record that says a zip, of bytes that are none: its reader fails, sorted before the good one or after
    const doc = loadRecord(readFileSync(at(notesH), "utf8"));
    writeFileSync(at(notesH), emitRecord({ ...doc, intrinsics: { op: "zip.intrinsics@1", mime: "application/zip", bytes: 22 } }));
    const r = await ath(["--json", "sweep"], { env, cwd: root });
    const swept = json<{ stale: { hash: string; done: boolean; reason?: string }[] }>(r);
    expect(swept.ok).toBe(true);
    const by = new Map(swept.data.stale.map((s) => [s.hash, s]));
    expect(by.get(outerH)).toMatchObject({ done: true });
    expect(by.get(notesH)).toMatchObject({ done: false, reason: expect.stringContaining("end-of-central-directory") });
    expect(r.stderr).toContain(notesH);
    expect(readFileSync(at(outerH), "utf8")).toBe(good);
  });
});

test("two archives preserve both tracks of a movie, and a track reopens from the remaining parent", async () => {
  const movie = new Uint8Array(readFileSync(join(import.meta.dir, "../../testdata/synthetic/countdown.mp4")));
  const h = await blake3Hex(movie);
  const expected = await intrinsicsOf(movie, "video/mp4");
  const audio = expected.constituents.find((x) => x.intrinsics?.type === "audio")!;
  const a = zip([
    ["first clip.mp4", movie],
    ["again.mp4", movie],
  ]);
  const b = zip([["archive/repeated.mp4", movie]]);
  const max = oneBuffer.most;
  oneBuffer.most = movie.length - 1;
  try {
    const indexed = await intrinsicsOf(a, "application/zip");
    for (const c of indexed.constituents) {
      expect(c.blake3).toBe(h);
      expect(expected.value.constituents).toEqual(c.constituents);
    }
  } finally {
    oneBuffer.most = max;
  }
  const home = scratch();
  const root = join(home, "library");
  const local = {
    ...env,
    HOME: home,
    XDG_DATA_HOME: join(home, "data"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
  };
  expect((await ath(["instance", "init", root], { env: local })).code).toBe(0);
  const run = (...cmd: string[]) => ath(["--json", ...cmd], { env: local, cwd: root });
  for (const [name, data] of [
    ["a.zip", a],
    ["b.zip", b],
    ["movie.mp4", movie],
  ] as const) {
    writeFileSync(join(home, name), data);
    const r = await run("ingest", join(home, name));
    expect(r.code, r.stdout).toBe(0);
  }
  const fs = await import("node:fs");
  for (const hash of [h, await blake3Hex(a)]) fs.unlinkSync(join(home, "data/athenaeum/artifacts", hash.slice(0, 2), hash));
  const target = join(home, "track.raw");
  const r = await run("resolve", audio.blake3, "--trace", "--out", target);
  expect(r.code, r.stdout).toBe(0);
  expect(await blake3Hex(readFileSync(target))).toBe(audio.blake3);
  expect(r.stdout).toContain(await blake3Hex(b));
  const view = await run("resolve", `ath://${h}?path=${audio.path}&t=0,0.3`, "--trace");
  expect(view.code, view.stdout).toBe(0);
  expect(view.stdout).toContain(h);
});

test("member names remain literal data when searching and re-opening them", async () => {
  const root = join(scratch(), "lookup");
  const work = scratch();
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const unusual = "quay/Théâtre & 10%=x;test.txt";
  const bytes = zip([[unusual, leaf]]);
  writeFileSync(join(work, "export.zip"), bytes);
  expect((await ath(["--root", root, "ingest", "export.zip"], { env, cwd: work })).code).toBe(0);
  const hits = json<{ members: { uri: string }[] }>(await ath(["--json", "holdings", "--match", "THÉÂTRE"], { env, cwd: root }));
  const uri = hits.data.members[0]!.uri;
  expect(uri).toBe(`ath://${await blake3Hex(bytes)}?path=quay/Th%C3%A9%C3%A2tre %26 10%25%3Dx%3Btest.txt`);
  const out = join(work, "excerpt");
  const reopened = json<{ artifact: string }>(await ath(["--json", "resolve", uri, "--out", out], { env, cwd: root }));
  expect(reopened.data.artifact).toBe(await blake3Hex(leaf));
  expect(new Uint8Array(readFileSync(out))).toEqual(leaf);
});

test("declared MIME types and attachment names find members without descriptive paths", async () => {
  const root = join(scratch(), "library");
  const work = scratch();
  const synthetic = join(import.meta.dir, "../../testdata/synthetic");
  const movie = readFileSync(join(synthetic, "countdown.mp4"));
  const prefix = '<!doctype html><html><head><title>Pat Example</title></head><body>Café <video src="';
  const uri = `data:video/mp4;base64,${movie.toString("base64")}`;
  const page = Buffer.from(`${prefix}${uri}"></video></body></html>`);
  const span = `${Buffer.byteLength(prefix)}-${Buffer.byteLength(prefix + uri)}`;
  const eml = readFileSync(join(synthetic, "synthetic-message.eml"));
  const source = zip([
    ["profile.html", page],
    ["inbox.eml", eml],
  ]);
  writeFileSync(join(work, "source.zip"), source);
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  expect((await ath(["--root", root, "ingest", "source.zip"], { env, cwd: work })).code).toBe(0);
  const find = async (label: string) => {
    const result = await ath(["--profile", "reader", "--json", "holdings", "--match", label], { env, cwd: root });
    expect(result.code, result.stdout).toBe(0);
    return json<{ members: { uri: string; hash: string }[]; page: { total: number } }>(result).data;
  };
  const video = await find("VIDEO/MP4");
  expect(video.page.total).toBe(1);
  expect(video.members[0]).toMatchObject({
    mime: "video/mp4",
    uri: `ath://${await blake3Hex(page)}?path=${span}`,
    hash: await blake3Hex(movie),
  });
  const out = join(work, "movie.mp4");
  const r = await ath(["--profile", "reader", "--json", "resolve", video.members[0]!.uri, "--out", out], { env, cwd: root });
  expect(r.code, r.stdout).toBe(0);
  expect(readFileSync(out)).toEqual(movie);
  const letter = await blake3Hex(eml);
  const picture = await find("PIXEL.PNG");
  expect(picture.members[0]).toMatchObject({ mime: "image/png", filename: "pixel.png", uri: `ath://${letter}?path=3` });
  expect((await find("image/png")).members).toEqual(picture.members);
  expect((await find("image/PNG")).members).toHaveLength(1);
  expect((await find("text/plain")).members.some((m) => m.uri === `ath://${letter}?path=1`)).toBe(true);
});

test("a QuickTime wide and mdat header without ftyp still identifies tracks by bytes at every depth", async () => {
  const input = readFileSync(join(import.meta.dir, "../../testdata/synthetic/harbour-clip.mov"));
  const old = Buffer.from(input);
  const moov = old.indexOf("moov") - 4;
  expect(old.subarray(24, 28).toString()).toBe("wide");
  expect(old.subarray(32, 36).toString()).toBe("mdat");
  // Replace the initial brand and pad the payload before its first sample. Offsets in
  // the original sample tables still identify exactly the same byte ranges.
  old.fill(0, 0, 36);
  old.writeUInt32BE(8, 0);
  old.write("wide", 4);
  old.writeUInt32BE(moov - 8, 8);
  old.write("mdat", 12);
  expect(sniffMime(old.subarray(0, 16))).toBe("video/quicktime");
  expect(sniffMime(old, "irrelevant.bin")).toBe("video/quicktime");
  const fake = Buffer.from(old.subarray(0, 16));
  fake.write("junk", 12);
  expect(sniffMime(fake)).not.toBe("video/quicktime");
  fake.write("mdat", 12);
  fake.writeUInt32BE(2, 8);
  expect(sniffMime(fake)).not.toBe("video/quicktime");
  const expected = await intrinsicsOf(input, "video/quicktime");
  const projected = await intrinsicsOf(old, "video/quicktime");
  expect(projected.value.constituents).toEqual(expected.value.constituents);
  expect(projected.value.duration).toEqual(expected.value.duration);
  const outer = zip([["export/raw", old]]);
  const home = scratch();
  const file = join(home, "old.bin");
  writeFileSync(file, old);
  const root = join(home, "library");
  const out = join(home, "selected");
  const prior = oneBuffer.most;
  oneBuffer.most = old.length - 1;
  try {
    const offset = await intrinsicsOfFile(file, old.length, "video/quicktime");
    expect(offset?.value).toEqual(projected.value);
    const nested = await intrinsicsOf(outer, "application/zip");
    expect(expected.value.constituents).toEqual(nested.constituents[0]?.constituents);
    const h = await blake3Hex(old);
    expect((await ath(["instance", "init", root], { env })).code).toBe(0);
    const run = (...args: string[]) => ath(["--json", ...args], { env, cwd: root });
    const ingested = await run("ingest", file);
    expect(ingested.code, ingested.stdout).toBe(0);
    const track = expected.constituents.find((x) => x.intrinsics?.type === "video")!;
    const got = await run("resolve", `ath://${h}?path=${track.path}`, "--out", out);
    expect(got.code, got.stdout).toBe(0);
    expect(await blake3Hex(readFileSync(out))).toBe(track.blake3);
  } finally {
    oneBuffer.most = prior;
  }
});
