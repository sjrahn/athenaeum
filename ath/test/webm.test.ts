import { expect, test } from "bun:test";
import { isWebm, webm } from "@ath/engine/formats/media/webm.ts";
import { bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";

const bytes = (...xs: number[]) => Buffer.from(xs);
function elm(id: number, data: Uint8Array, open = false) {
  const tag = Buffer.from(id.toString(16), "hex");
  const n = data.length;
  if (n >= 16383) throw Error("fixture too long");
  return Buffer.concat([tag, open ? bytes(255) : n < 127 ? bytes(0x80 | n) : bytes(0x40 | (n >> 8), n & 255), data]);
}
const master = (id: number, ...fields: Buffer[]) => elm(id, Buffer.concat(fields));
const ebml = master(0x1a45dfa3, elm(0x4282, Buffer.from("webm")));
const audio = (num: number, extra = bytes()) =>
  master(0xae, elm(0xd7, bytes(num)), elm(0x83, bytes(2)), elm(0x86, Buffer.from("A_OPUS")), extra);
const block = (track: number, mode: number, data: Buffer, group = false) => {
  const body = Buffer.concat([bytes(0x80 | track, 0, 0, mode << 1), data]);
  return group ? master(0xa0, elm(0xa1, body)) : elm(0xa3, body);
};
const cluster = (...bs: Buffer[]) => elm(0x1f43b675, Buffer.concat([elm(0xe7, bytes(0)), ...bs]), true);
const doc = (...fields: Buffer[]) => Buffer.concat([ebml, elm(0x18538067, Buffer.concat(fields), true)]);

test("WebM requires the DocType in the EBML header, not a signature in an attachment", () => {
  expect(isWebm(ebml)).toBe(true);
  expect(isWebm(ebml.subarray(0, -1))).toBe(false);
  expect(isWebm(master(0x1a45dfa3, elm(0x4282, Buffer.from("matroska")), elm(0xec, ebml)))).toBe(false);
  expect(isWebm(Buffer.concat([bytes(0x1a, 0x45, 0xdf, 0xa3, 0xff), ebml]))).toBe(false);
  expect(isWebm(master(0x1a45dfa3, elm(0x4282, Buffer.from("webm")), elm(0x4282, Buffer.from("webm"))))).toBe(false);
});

test("all WebM laces drop only their headers, including negative deltas across open clusters", async () => {
  const first = bytes(1, 2, 3, 4, 5, 6);
  const second = Buffer.alloc(256, 4);
  const payload = doc(
    master(0x1654ae6b, audio(7), audio(2)),
    cluster(block(2, 0, bytes(0x1f, 0x43, 0xb6, 0x75)), block(7, 1, Buffer.concat([bytes(1, 255, 0), second]))),
    cluster(block(7, 2, Buffer.concat([bytes(2), first]), true), block(7, 3, Buffer.concat([bytes(2, 0x83, 0xbd), first]))),
    master(0x1c53bb6b),
  );
  const saved = oneBuffer.most;
  try {
    oneBuffer.most = 48;
    let maximum = 0;
    const source = {
      size: payload.length,
      read: (p: number, n: number) => {
        maximum = Math.max(n, maximum);
        return payload.subarray(p, p + n);
      },
    };
    const tracks = (await webm(source)).constituents!;
    expect(tracks.map((t) => [t.path, t.kind, t.intrinsics?.codec])).toEqual([
      ["0", "part", "opus"],
      ["1", "part", "opus"],
    ]);
    expect(tracks[0]!.blake3).toEqual(await blake3Hex(Buffer.concat([second, first, first])));
    expect(tracks[1]!.read()).toEqual(new Uint8Array([0x1f, 0x43, 0xb6, 0x75]));
    const decoded: Uint8Array[] = [];
    tracks[0]!.stream!((chunk) => decoded.push(chunk));
    expect(Buffer.concat(decoded)).toEqual(Buffer.concat([second, first, first]));
    expect(() => tracks[0]!.read()).toThrow("too large");
    expect(maximum).toBeLessThanOrEqual(48);
  } finally {
    oneBuffer.most = saved;
  }
});

test("truncated blocks, overlong laces, encoded frames and ambiguous track ids fail closed", async () => {
  const tracks = master(0x1654ae6b, audio(1));
  for (const bad of [
    doc(tracks, cluster(elm(0xa3, bytes(0x81, 0)))),
    doc(tracks, cluster(block(1, 1, bytes(1, 255, 9)))),
    doc(tracks, cluster(block(1, 2, bytes(2, 10, 11)))),
    doc(tracks, cluster(block(1, 3, bytes(2, 0x81, 0xbc, 12, 13)))),
    doc(tracks, cluster(block(1, 3, bytes(0, 1)))),
    doc(tracks, cluster(block(2, 0, bytes(1)))),
    doc(tracks, cluster(master(0xa0))),
    doc(tracks, cluster(elm(0xa3, bytes(0xff, 1), true))),
    doc(master(0x1654ae6b, audio(1), audio(1))),
    doc(master(0x1654ae6b, audio(2, elm(0x6d80, bytes())))),
    doc(master(0x1654ae6b, audio(1, elm(0x9c, bytes(0)))), cluster(block(1, 2, bytes(1, 2, 3)))),
    doc(tracks, bytes(0xa3, 1, 255, 255, 255, 255, 255, 255, 254)),
  ])
    await expect(webm(bytesSource(bad))).rejects.toThrow("webm:");
  const good = doc(tracks, cluster(block(1, 0, bytes(1))));
  await expect(webm({ size: good.length, read: (at, n) => good.subarray(at, at + n - 1) })).rejects.toThrow("truncated during read");
});

test("declared frame duration takes precedence over the legacy rate and neither replaces the playback clock", async () => {
  const dbl = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeDoubleBE(n);
    return b;
  };
  const video = (num: number, period = bytes()) =>
    master(
      0xae,
      elm(0xd7, bytes(num)),
      elm(0x83, bytes(1)),
      elm(0x86, Buffer.from("V_VP9")),
      period,
      master(0xe0, elm(0xb0, bytes(48)), elm(0xba, bytes(24)), elm(0x2383e3, dbl(30))),
    );
  const clock = master(0x1549a966, elm(0x2ad7b1, bytes(0x07, 0xa1, 0x20)), elm(0x4489, dbl(3000)));
  const period = Buffer.alloc(4);
  period.writeUInt32BE(33366667);
  const result = await webm(
    bytesSource(
      doc(clock, master(0x1654ae6b, video(1), video(2, elm(0x23e383, period))), cluster(block(1, 0, bytes(1)), block(2, 0, bytes(2)))),
    ),
  );
  expect(result.facts.duration).toEqual(1.5);
  expect(result.constituents?.map((c) => c.intrinsics?.frame_rate)).toEqual(["30/1", "30000/1001"]);
  expect(result.constituents?.[0]?.intrinsics).toEqual({ type: "video", codec: "vp9", width: 48, height: 24, frame_rate: "30/1" });
});

test("a sparse WebM segment skips a sized four-GiB element without allocating it", async () => {
  const start = doc(master(0x1654ae6b, audio(1)), bytes(0xec, 0x09, 0, 0, 0, 0));
  const end = cluster(block(1, 0, bytes(42, 43)));
  const gap = 2 ** 32;
  let read = 0;
  const result = await webm({
    size: start.length + gap + end.length,
    read: (p, n) => {
      read += n;
      const chunk = new Uint8Array(n);
      for (const [offset, data] of [
        [0, start],
        [start.length + gap, end],
      ] as const) {
        const lo = Math.max(offset, p),
          hi = Math.min(offset + data.length, p + n);
        if (hi > lo) chunk.set(data.subarray(lo - offset, hi - offset), lo - p);
      }
      return chunk;
    },
  });
  expect(result.constituents![0]!.blake3).toBe(await blake3Hex(bytes(42, 43)));
  expect(result.constituents![0]!.read()).toEqual(new Uint8Array([42, 43]));
  expect(read).toBeLessThan(256 * 1024);
});
