import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAddress } from "@ath/engine/address/address.ts";
import { parseAnchor, regionProblem } from "@ath/engine/address/anchor.ts";
import { intrinsicsOf } from "@ath/engine/formats/index.ts";
import { article, htmlSkeleton } from "../../packages/inspector/web/article.js";
import { htmlMime, zipMime } from "../../packages/inspector/web/catalog.js";
import { addressPart, uri } from "../../packages/inspector/web/explorer.js";
import { setWindow, timeInput, validBox } from "../../packages/inspector/web/media.js";
import { buildTree, openMember, route } from "../../packages/inspector/web/members.js";
import { byteWindow, parseText, sourceText, touches } from "../../packages/inspector/web/reading.js";
import { checkFile } from "../../packages/inspector/web/shelf.js";

const kit = join(import.meta.dir, "../../../testdata");
const cases = Bun.YAML.parse(readFileSync(join(kit, "exemplars.yaml"), "utf8")) as Array<{ file: string; mime: string; blake3: string }>;
const bytes = (s: string) => new TextEncoder().encode(s);
test("HTML ranges survive a removed inline asset, entities and UTF-8", async () => {
  const asset = `data:image/png;base64,${"A".repeat(1400)}`;
  const lead = '<h1>Δ</h1><img src="';
  const text = `${lead + asset}"><script>unsafe()</script><p>Boat &amp; dock é</p><p hidden>hide</p>`;
  const b = bytes(text),
    p = bytes(lead).length;
  const intr = { encoding: "utf-8", constituents: [{ path: `${p}-${p + asset.length}` }] };
  const reduced = await htmlSkeleton((i: number, j: number) => b.slice(i, j), b.length, intr);
  const { rows, exact } = article(reduced, intr);
  expect(exact).toBe(true);
  expect(rows.map((x) => x[3])).toEqual(["Δ", "Boat & dock é"]);
  expect(new TextDecoder().decode(b.slice(rows[1][1], rows[1][2]))).toBe("Boat &amp; dock é");
  expect(touches([rows[1][1] - 1, rows[1][2] + 1], rows[1][1], rows[1][2])).toBe(true);
  expect(touches([0, rows[1][1]], rows[1][1], rows[1][2])).toBe(false);
});
test("textarea offsets preserve CRLF, bare CR, Unicode and a split final code point", async () => {
  const b = bytes("a\r\n🐚\réx");
  const d = sourceText(b, 11);
  expect(d.text).toBe("a\n🐚\néx");
  expect(d.exact).toBe(true);
  expect(d.map[2]).toBe(14);
  expect(d.map[4]).toBe(18);
  expect(d.map.at(-1)).toBe(b.length + 11);
  const f = new Blob([b]);
  const a = await byteWindow(f, 0, 5);
  expect(a.until).toBe(3);
  expect(a.text).toBe("a\n");
  expect((await byteWindow(f, a.until, b.length)).text).toBe("🐚\néx");
  const split = await byteWindow(f, 0, 2);
  expect(split.until).toBe(1);
  expect(split.text).toBe("a");
  expect((await byteWindow(f, split.until, b.length)).text).toBe("\n🐚\néx");
  expect(sourceText(new Uint8Array([0xe2, 0x82])).exact).toBe(false);
});
test("timestamps, handles and crop boxes have bounded canonical coordinates", () => {
  expect(timeInput("1:00:02.345")).toBeCloseTo(3602.345);
  expect(timeInput("1:61")).toBeNaN();
  expect(timeInput("00:00.125")).toBe(0.125);
  expect(timeInput("")).toBeNaN();
  const c: { duration: number; m: string; box?: number[] } = { duration: 6.5, m: "video/mp4" };
  expect(() => setWindow(c, 1, 7)).toThrow();
  expect(() => setWindow(c, 1, 1)).toThrow();
  setWindow(c, 0.5, 6.5);
  c.box = validBox([0, 0.13337, 0.4, 0.7]);
  expect(addressPart(c)).toBe("t=0.5,6.5&bbox=0,0.1334,0.4,0.7");
  expect(() => validBox([0, 0.25, 0.01, 0.9])).toThrow();
  expect(() => validBox([0, 0, 0, 0.5])).toThrow();
});
test("CSV quoted separators and newlines have zero-based row and column addresses", () => {
  const t = parseText(bytes('a,b\r\n"x,y","z""a"\r\n"m\nn",p\r\n'), "text/csv");
  if (!("table" in t)) throw Error("CSV reader did not return a table.");
  expect(t.table[1]!.index).toBe(1);
  expect(t.table[1]!.cells.map((c) => c.value)).toEqual(["x,y", 'z"a']);
  expect(t.table[2]!.cells[0]!.value).toBe("m\nn");
  expect(addressPart({ cell: [0, 0] })).toBe("row=0&col=0");
  expect(addressPart({ column: 0 })).toBe("col=0");
});
test("asset and part addresses preserve routes and encode reserved path characters", () => {
  const root = { h: "b".repeat(64) },
    member = { h: "d".repeat(64), parent: root, c: { kind: "asset", path: "folder/a&b=1;100%.html" } };
  const a = parseAnchor(route(member));
  expect(a.hash).toBe(root.h);
  expect(a.address.regions[0]!.path).toBe(member.c.path);
  expect(parseAnchor(route(member, "bytes=10,30")).hash).toBe(member.h);
  member.c = { kind: "part", path: "1" };
  expect(uri({ node: root, track: member, time: [1, 2], explicit: true })).toBe(`ath://${root.h}?path=1&t=1,2`);
  expect(
    regionProblem(
      { mime: "video/mp4", constituents: [{ path: "1", intrinsics: { type: "audio" } }] },
      parseAddress("path=1&t=1,2&bbox=0,0,1,1").regions[0]!,
    ),
  ).toBeTruthy();
});
test("wrong bytes and cancelled reads stop before a file can be opened", async () => {
  const input = new Blob([bytes("test")]);
  await expect(checkFile(input, "e".repeat(64))).rejects.toThrow();
  const signal = AbortSignal.abort();
  await expect(checkFile(input, null, signal)).rejects.toThrow();
});
for (const { file, mime, blake3: h } of cases) {
  if (!(zipMime(mime) || htmlMime(mime) || ["message/rfc822", "application/mbox"].includes(mime))) continue;
  test(`member extraction and digests · ${file}`, async () => {
    const b = readFileSync(join(kit, file.includes("/") ? "" : "synthetic", file));
    const intrinsics = (await intrinsicsOf(b, mime)).value;
    const tree = buildTree({ title: file, h, m: mime }, { intrinsics });
    Object.assign(tree.top, { file: new Blob([b], { type: mime }) });
    let seen = 0;
    for (const n of tree.nodes) {
      if (!n.parent.file || !(htmlMime(n.parent.m) || zipMime(n.parent.m) || ["message/rfc822", "application/mbox"].includes(n.parent.m)))
        continue;
      const result = await openMember(n.parent, n.c);
      expect(result.verified).toBe(true);
      const at = parseAnchor(route(n));
      expect(at.hash).toBe(n.parent.h);
      expect(at.address.regions[0]!.path).toBe(n.c.path);
      Object.assign(n, result);
      seen++;
    }
    expect(seen).toBeGreaterThanOrEqual(tree.top.nodes.length);
  }, 60000);
}
