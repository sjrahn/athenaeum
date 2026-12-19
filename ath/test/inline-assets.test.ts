import { expect, test } from "bun:test";
import { htmlAssetTo, inlineAssets } from "@ath/engine/formats/html/assets.ts";
import { dataUris } from "@ath/engine/formats/html/intrinsics.ts";
import { bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { readAll } from "@ath/kit/source.ts";

const block = 256 * 1024;
const describeUri = ({ path, blake3, kind, fields }: Awaited<ReturnType<typeof dataUris>>[number]) => ({ path, blake3, kind, fields });

test("inline byte ranges match the original parser across headers, padding, escapes and media boundaries", async () => {
  const base = Buffer.alloc(2 * block + 13, 137).toString("base64");
  const pct = `${"a".repeat(block - 62)}%F0%9F%96%BC${"b".repeat(60)}`;
  for (const shift of [0, 1, 3, 5, 7, 13, 24, 25, 36, 50, 62, 63, 64, 70]) {
    const page = Buffer.from(
      " ".repeat(block - shift) +
        `DaTa:audio/aac;charset=utf-8;base64,${base}"data:,${pct} #data:,hi%20there data:;base64,dHdv data:,invalid% data:;base64, data:audio/bad;notvalid,A data:,three`,
    );
    const expected = await dataUris(page);
    const got = await inlineAssets(bytesSource(page));
    expect(got.map(describeUri)).toEqual(expected.map(describeUri));
    for (const entry of got) {
      expect(await blake3Hex(entry.read())).toBe(entry.blake3);
      const parts: Buffer[] = [];
      expect(htmlAssetTo(bytesSource(page), entry.path, (b) => parts.push(Buffer.from(b)))).toBe(true);
      expect(await blake3Hex(Buffer.concat(parts))).toBe(entry.blake3);
    }
  }
});

test("project and extract an inline recording beyond the buffer limit, without reading its siblings", async () => {
  const bytes = Buffer.alloc(block * 4, 75);
  bytes.write("recording");
  const prefix = `<html>é雪<img src="data:;base64,YQ=="><audio src="`;
  const uri = `data:audio/mp4;base64,${bytes.toString("base64")}`;
  const page = Buffer.from(`${prefix}${uri}"><img src="data:,b"></html>`);
  const a = Buffer.byteLength(prefix),
    b = a + uri.length;
  const reads: number[] = [];
  const src = {
    size: page.length,
    read(offset: number, n: number) {
      if (n > block) throw Error("unbounded");
      reads.push(offset);
      return page.subarray(offset, offset + n);
    },
  };
  const limit = oneBuffer.most;
  try {
    oneBuffer.most = block;
    const items = await inlineAssets(src);
    expect(items).toHaveLength(3);
    const entry = items[1]!;
    expect(entry.path).toBe(`${a}-${b}`);
    expect(entry.head!(9)).toEqual(new Uint8Array(Buffer.from("recording")));
    expect(() => entry.read()).toThrow("limit");
    expect(entry.blake3).toBe(await blake3Hex(bytes));
    reads.length = 0;
    const nested = await entry.open!();
    try {
      expect(nested.read(bytes.length - 1, 1)[0]).toBe(75);
      expect(() => readAll(nested)).toThrow();
    } finally {
      nested.close();
    }
    expect(Math.min(...reads)).toBeGreaterThanOrEqual(a);
    const chunks: Uint8Array[] = [];
    expect(htmlAssetTo(src, entry.path, (b) => chunks.push(b))).toBe(true);
    expect(Math.min(...reads)).toBeGreaterThanOrEqual(a);
    expect(await blake3Hex(Buffer.concat(chunks))).toEqual(entry.blake3);
    for (const bad of ["0-1", "-1-3", "0-999999999999999999999", `${a}-${b - 1}`, `${a + 1}-${b}`])
      expect(
        htmlAssetTo(src, bad, () => {
          throw Error("unexpected payload");
        }),
      ).toBe(false);
  } finally {
    oneBuffer.most = limit;
  }
});
