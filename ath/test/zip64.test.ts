// zip64.test.ts — the zip reader over ZIP64 (spec §10.3.1): the ZIP64 end-of-central-directory record and locator,
// each entry's extended sizes and offset, read from memory and by offset from a file alike; entries past the chunk
// the reader decodes at once hashed as they stream, stored, deflated and zstd; a saturated record without its locator, or
// an entry without its extended field, refused.

import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { intrinsicsOf, intrinsicsOfFile } from "@ath/engine/formats/index.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { zipEntries, zipEntriesOf, zipMemberTo } from "@ath/engine/formats/zip/roster.ts";
import { bytesSource, fileSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { scratch } from "./harness.ts";

interface Member {
  path: string;
  data: Uint8Array;
  method: 0 | 8 | 93;
}

const le = (n: number, bytes: number): number[] => {
  const out: number[] = [];
  for (let i = 0; i < bytes; i++) out.push(Math.floor(n / 2 ** (8 * i)) % 256);
  return out;
};

/** An archive written the way a ZIP64 writer writes one: every entry's sizes and offset saturated and carried in its
 * extended field, the directory's count, size and offset saturated and carried in the ZIP64 record. With `plain`,
 * the classic records alone; with `noLocator`, the ZIP64 record and locator left out. */
function archive(members: Member[], o: { plain?: boolean; noLocator?: boolean; noExtra?: boolean } = {}): Uint8Array {
  const out: number[] = [];
  const central: number[] = [];
  const enc = new TextEncoder();
  for (const m of members) {
    const name = enc.encode(m.path);
    const body = m.method === 8 ? new Uint8Array(deflateRawSync(m.data)) : m.method === 93 ? Bun.zstdCompressSync(m.data) : m.data;
    const offset = out.length;
    const z64 = !o.plain && !o.noExtra;
    const extra = z64 ? [...le(1, 2), ...le(24, 2), ...le(m.data.length, 8), ...le(body.length, 8), ...le(offset, 8)] : [];
    const sizes = o.plain ? [...le(body.length, 4), ...le(m.data.length, 4)] : [...le(0xffffffff, 4), ...le(0xffffffff, 4)];
    out.push(...le(0x04034b50, 4), ...le(45, 2), ...le(0x800, 2), ...le(m.method, 2), 0, 0, 0, 0, ...le(crc32(m.data), 4), ...sizes);
    out.push(...le(name.length, 2), ...le(0, 2), ...name);
    for (const b of body) out.push(b);
    central.push(
      ...le(0x02014b50, 4),
      ...le(45, 2),
      ...le(45, 2),
      ...le(0x800, 2),
      ...le(m.method, 2),
      0,
      0,
      0,
      0,
      ...le(crc32(m.data), 4),
    );
    central.push(...sizes, ...le(name.length, 2), ...le(extra.length, 2), ...le(0, 2), 0, 0, 0, 0, 0, 0, 0, 0);
    central.push(...le(o.plain ? offset : 0xffffffff, 4), ...name, ...extra);
  }
  const cdOffset = out.length;
  out.push(...central);
  if (!o.plain && !o.noLocator) {
    const recAt = out.length;
    out.push(...le(0x06064b50, 4), ...le(44, 8), ...le(45, 2), ...le(45, 2), ...le(0, 4), ...le(0, 4));
    out.push(...le(members.length, 8), ...le(members.length, 8), ...le(central.length, 8), ...le(cdOffset, 8));
    out.push(...le(0x07064b50, 4), ...le(0, 4), ...le(recAt, 8), ...le(1, 4));
  }
  const sat = !o.plain;
  out.push(...le(0x06054b50, 4), 0, 0, 0, 0);
  out.push(...le(sat ? 0xffff : members.length, 2), ...le(sat ? 0xffff : members.length, 2));
  out.push(...le(sat ? 0xffffffff : central.length, 4), ...le(sat ? 0xffffffff : cdOffset, 4), 0, 0);
  return new Uint8Array(out);
}

const text = (s: string) => new TextEncoder().encode(s);
/** Past the 8 MiB the reader decodes at once, so its hash is taken as the entry streams. */
const big = new Uint8Array(9 * 1024 * 1024).map((_, i) => (i * 31 + (i >> 12)) % 251);

describe("ZIP64", () => {
  test("entries listed and hashed from the ZIP64 records, in memory and from the file alike", async () => {
    const members: Member[] = [
      { path: "notes/first.txt", data: text("the first entry\n"), method: 0 },
      { path: "notes/second.txt", data: text("the second entry, deflated\n".repeat(40)), method: 8 },
      { path: "video/stored.bin", data: big, method: 0 },
      { path: "video/deflated.bin", data: big, method: 8 },
      { path: "video/zstd.bin", data: big, method: 93 },
    ];
    const zip = archive(members);
    const want = await Promise.all(members.map(async (m) => ({ path: m.path, blake3: await blake3Hex(m.data), size: m.data.length })));
    const mem = await zipEntries(zip);
    expect(mem.map((e) => ({ path: e.path, blake3: e.blake3, size: e.size }))).toEqual(want);
    expect(new TextDecoder().decode(mem[1]!.read())).toBe("the second entry, deflated\n".repeat(40));
    const f = join(scratch(), "export.zip");
    writeFileSync(f, zip);
    const disk = await zipEntriesOf(fileSource(f, zip.length));
    expect(disk.map((e) => ({ path: e.path, blake3: e.blake3, size: e.size }))).toEqual(want);
    expect(disk[3]!.read()).toEqual(big);
    // an entry past what one buffer holds is still hashed as it streams, whatever its method, so the archive is listed
    const most = oneBuffer.most;
    oneBuffer.most = 1000;
    try {
      const past = await zipEntriesOf(fileSource(f, zip.length));
      expect(past.map((e) => ({ path: e.path, blake3: e.blake3, size: e.size }))).toEqual(want);
      for (const m of members) {
        const chunks: Buffer[] = [];
        expect(await zipMemberTo(fileSource(f, zip.length), m.path, (b) => chunks.push(Buffer.from(b)))).toBe(true);
        expect(Buffer.concat(chunks).equals(m.data)).toBe(true);
      }
      const dup = archive([members[0]!, members[0]!]);
      await expect(zipMemberTo(bytesSource(dup), members[0]!.path, () => {})).rejects.toThrow("ambiguous");
      expect(await zipMemberTo(bytesSource(dup), "unknown", () => {})).toBe(false);
      expect(() => past[4]!.read()).toThrow("never read whole");
    } finally {
      oneBuffer.most = most;
    }
    // the same projection whether the archive is read whole or by offset from its file
    expect(sniffMime(zip, "export.zip")).toBe("application/zip");
    expect((await intrinsicsOfFile(f, zip.length, "application/zip"))!.value).toEqual((await intrinsicsOf(zip, "application/zip")).value);
  });

  test("a classic archive reads as before; a saturated one without its locator or extended field is refused", async () => {
    const members: Member[] = [{ path: "a.txt", data: text("plain\n"), method: 0 }];
    expect((await zipEntries(archive(members, { plain: true }))).map((e) => e.path)).toEqual(["a.txt"]);
    await expect(zipEntries(archive(members, { noLocator: true }))).rejects.toThrow("without a ZIP64 locator");
    await expect(zipEntries(archive(members, { noExtra: true }))).rejects.toThrow("carries no ZIP64 field");
  });
});

test("CRC, a descriptor, a bad offset and an excessive projection", async () => {
  const members: Member[] = [{ path: "note.txt", data: text("Reader check"), method: 0 }];
  const whole = archive(members, { plain: true });
  const body = 30 + members[0]!.path.length;
  const central = body + members[0]!.data.length;
  const damaged = whole.slice();
  damaged[body] = damaged[body]! ^ 1;
  await expect(zipEntries(damaged)).rejects.toThrow("CRC");
  await expect(zipMemberTo(bytesSource(damaged), "note.txt", () => {})).rejects.toThrow("CRC");
  const off = whole.slice();
  off[central + 42] = 0x7f;
  await expect(zipEntries(off)).rejects.toThrow("offset");
  const excessive = whole.slice();
  excessive[central + 27] = 0x10;
  await expect(zipEntries(excessive)).rejects.toThrow("limit");
  const descriptor = new Uint8Array([
    ...whole.subarray(0, central),
    ...le(0x08074b50, 4),
    ...whole.slice(14, 26),
    ...whole.subarray(central),
  ]);
  descriptor.fill(0, 14, 26);
  descriptor[6] = 8;
  descriptor[central + 16 + 8] = 8;
  new DataView(descriptor.buffer).setUint32(descriptor.length - 6, central + 16, true);
  const entry = (await zipEntries(descriptor))[0]!;
  expect(entry.read()).toEqual(members[0]!.data);
});

test("package projections match when source access is required and unrelated members exceed a buffer", async () => {
  const fs = await import("node:fs");
  for (const name of ["lantern-novel.epub", "regatta-roles.docx"]) {
    const f = join(import.meta.dir, "../../testdata/synthetic", name);
    const bytes = new Uint8Array(fs.readFileSync(f));
    const mime = sniffMime(bytes, name);
    const current = await intrinsicsOf(bytes, mime);
    const max = oneBuffer.most;
    oneBuffer.most = bytes.length - 1;
    try {
      const fromFile = await intrinsicsOfFile(f, bytes.length, mime);
      expect(fromFile!.value).toEqual(current.value);
    } finally {
      oneBuffer.most = max;
    }
  }
});

test("a compressed media entry above a buffer is indexed by its hash and both tracks", async () => {
  const data = new Uint8Array((await import("node:fs")).readFileSync(join(import.meta.dir, "../../testdata/synthetic/countdown.mp4")));
  const want = await intrinsicsOf(data, "video/mp4");
  for (const method of [0, 8, 93] as const) {
    const bytes = archive([{ path: "media.mp4", data, method }]);
    const max = oneBuffer.most;
    oneBuffer.most = data.length - 1;
    try {
      const got = await intrinsicsOf(bytes, "application/zip");
      expect(want.value.constituents).toEqual(got.constituents[0]?.constituents);
    } finally {
      oneBuffer.most = max;
    }
  }
});
