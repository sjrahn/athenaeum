import { expect, test } from "bun:test";
import { audioEntry } from "@ath/engine/formats/media/audio-entry.ts";
import type { Box } from "@ath/engine/formats/media/bmff.ts";

function parse(type: string, body: Buffer, length = body.length) {
  const b = Buffer.concat([Buffer.alloc(13), body]).subarray(5);
  const entry: Box = { type, start: 0, body: 8, end: 8 + length };
  return audioEntry(b, entry);
}

test("QuickTime extended sound descriptions carry the rate and channels after the legacy placeholders", () => {
  const b = Buffer.alloc(64);
  b.writeUInt16BE(2, 8);
  b.writeUInt16BE(3, 16);
  b.writeUInt16BE(1, 24);
  b.writeUInt32BE(72, 28);
  b.writeDoubleBE(44100, 32);
  b.writeUInt32BE(1, 40);
  expect(parse("lpcm", b)).toEqual({ channels: 1, sample_rate: 44100 });
  b.writeDoubleBE(48000, 32);
  b.writeUInt32BE(4, 40);
  expect(parse("apac", b)).toEqual({ channels: 4, sample_rate: 48000 });
  expect(parse("apac", b, 42)).toEqual({});
  b.writeDoubleBE(Number.NaN, 32);
  b.writeUInt32BE(0, 40);
  expect(parse("lpcm", b)).toEqual({});
  b.writeUInt16BE(0, 8);
  b.writeUInt16BE(0, 24);
  expect(parse("samr", b)).toEqual({ channels: 1, sample_rate: 8000 });
  expect(parse("sawb", b)).toEqual({ channels: 1, sample_rate: 16000 });
});

function mp4a(hex: string, long: boolean, version = 0) {
  const bytes = Buffer.from(hex, "hex");
  const desc = (tag: number, data: number[]) => [tag, ...(long ? [128, 128, 128] : []), data.length, ...data];
  const core = desc(4, [64, 21, ...Array(11).fill(0), ...desc(5, [...bytes])]);
  const es = desc(3, [0, 1, 0, ...core, ...desc(6, [2])]);
  const header = Buffer.alloc(version ? 44 : 28);
  header.writeUInt16BE(version, 8);
  header.writeUInt16BE(2, 16);
  const box = Buffer.alloc(12);
  box.writeUInt32BE(12 + es.length);
  box.write("esds", 4);
  return Buffer.concat([header, box, Buffer.from(es)]);
}

test("AAC uses the decoder settings for mono, high rates and both forms of SBR signalling", () => {
  for (const long of [true, false]) {
    expect(parse("mp4a", mp4a("1408", long))).toEqual({ channels: 1, sample_rate: 16000 });
    expect(parse("mp4a", mp4a("1010", long, 1))).toEqual({ channels: 2, sample_rate: 96000 });
    expect(parse("mp4a", mp4a("2b8a0800", long))).toEqual({ channels: 2, sample_rate: 44100 });
    expect(parse("mp4a", mp4a("130856e598", long))).toEqual({ channels: 2, sample_rate: 48000 });
    expect(parse("mp4a", mp4a("158856e500", long))).toEqual({ channels: 1, sample_rate: 8000 });
  }
});

test("truncated and oversized descriptors cannot borrow bytes from a following box", () => {
  const body = mp4a("1010", true);
  body.writeUInt16BE(48000, 24);
  const retained = { channels: 2, sample_rate: 48000 };
  expect(parse("mp4a", body, body.length - 1)).toEqual(retained);
  body[44] = 129;
  expect(parse("mp4a", body)).toEqual(retained);
  expect(parse("mp4a", mp4a("10", false))).toEqual({ channels: 2 });
  expect(parse("mp4a", mp4a("1478", false))).toEqual({ channels: 2, sample_rate: 16000 });
});
