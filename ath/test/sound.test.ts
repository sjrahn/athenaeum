import { expect, test } from "bun:test";
import { sound, vorbisHeader } from "@ath/engine/formats/media/sound.ts";
import { bytesSource } from "@ath/kit/fs.ts";

function chunk(id: string, payload: Buffer) {
  const hdr = Buffer.alloc(12);
  hdr.write(id);
  hdr.writeBigInt64BE(BigInt(payload.length), 4);
  return Buffer.concat([hdr, payload]);
}
const signature = Buffer.from("6361666600010000", "hex");
function description(codec: string, packet: number, frames: number) {
  const desc = Buffer.alloc(32);
  desc.writeDoubleBE(24000, 0);
  desc.write(codec, 8);
  desc.writeUInt32BE(packet, 16);
  desc.writeUInt32BE(frames, 20);
  desc.writeUInt32BE(1, 24);
  return chunk("desc", desc);
}
test("Core Audio uses valid frames and the description clock even for compressed audio", () => {
  const packet = Buffer.alloc(26);
  packet.writeBigInt64BE(2n);
  packet.writeBigInt64BE(768n, 8);
  packet.writeInt32BE(128, 16);
  packet.writeInt32BE(64, 20);
  packet.set([12, 8], 24);
  const data = chunk("data", Buffer.alloc(24));
  const caf = (...fields: Buffer[]) => sound(bytesSource(Buffer.concat([signature, ...fields])), "audio/x-caf");
  const variable = description("opus", 0, 480);
  expect(caf(variable, data, chunk("pakt", packet))).toEqual({ codec: "opus", sample_rate: 24000, channels: 1, duration: 0.032 });
  expect(caf(variable, data)).toEqual({ codec: "opus", sample_rate: 24000, channels: 1 });
  const pcm = description("lpcm", 2, 1);
  const streamed = chunk("data", Buffer.alloc(484));
  streamed.writeBigInt64BE(-1n, 4);
  expect(caf(pcm, streamed)).toEqual({ codec: "pcm", sample_rate: 24000, channels: 1, duration: 0.01 });
  expect(() => caf(variable, data, data)).toThrow("invalid audio data");
  expect(() => caf(variable, data, chunk("pakt", packet.subarray(0, 12)))).toThrow("packet table");
  expect(() => caf(variable, data.subarray(0, -1))).toThrow("chunk size");
});

function riff(id: string, body: Buffer) {
  const head = Buffer.alloc(8);
  head.write(id);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}
test("RIFF WAV respects odd chunk padding, channel counts, block alignment and extensible subformats", () => {
  const info = Buffer.alloc(40);
  info.writeUInt16LE(65534);
  info.writeUInt16LE(2, 2);
  info.writeUInt32LE(48000, 4);
  info.writeUInt32LE(192000, 8);
  info.writeUInt16LE(4, 12);
  info.writeUInt16LE(16, 14);
  info.writeUInt16LE(22, 16);
  info.writeUInt16LE(16, 18);
  info.set(Buffer.from("0100000000001000800000aa00389b71", "hex"), 24);
  const wav = (count: number) =>
    riff(
      "RIFF",
      Buffer.concat([Buffer.from("WAVE"), riff("LIST", Buffer.from([1, 2, 3])), riff("fmt ", info), riff("data", Buffer.alloc(count))]),
    );
  const read = (b: Buffer) => sound(bytesSource(b), "audio/wav");
  expect(read(wav(19200))).toEqual({ codec: "pcm", sample_rate: 48000, channels: 2, duration: 0.1 });
  expect(() => read(wav(19201))).toThrow("sample count");
  expect(() => read(wav(19200).subarray(0, -1))).toThrow("truncated");
});
test("FLAC STREAMINFO counts samples past 32 bits and leaves a missing duration unknown", () => {
  const b = Buffer.alloc(42);
  b.write("fLaC");
  b.writeUInt32BE(0x80000022, 4);
  const clock = (96000n << 44n) | (5n << 41n) | (23n << 36n);
  b.writeBigUInt64BE(clock + (1n << 34n), 18);
  const read = () => sound(bytesSource(b), "audio/flac");
  expect(read()).toEqual({ codec: "flac", channels: 6, sample_rate: 96000, duration: 178956.970667 });
  b.writeBigUInt64BE(clock, 18);
  expect(read()).toEqual({ codec: "flac", channels: 6, sample_rate: 96000 });
  b[7] = 32;
  expect(read).toThrow("STREAMINFO");
});
function page(sequence: number, serial = 1) {
  const id = Buffer.alloc(30);
  id[0] = 1;
  id.write("vorbis", 1);
  id[11] = 2;
  id.writeUInt32LE(48000, 12);
  id[28] = 0xb8;
  id[29] = 1;
  const b = Buffer.alloc(28);
  b.write("OggS");
  b[5] = sequence === 0 ? 2 : 4;
  b.writeBigUInt64LE(sequence === 0 ? 0n : 96000n, 6);
  b.writeUInt32LE(serial, 14);
  b.writeUInt32LE(sequence, 18);
  b[26] = 1;
  b[27] = 30;
  return Buffer.concat([b, id]);
}
test("Ogg Vorbis uses one logical stream and requires a complete final page for duration", () => {
  const parse = (...pages: Buffer[]) => sound(bytesSource(Buffer.concat(pages)), "audio/ogg");
  expect(vorbisHeader(page(0))).toBe(true);
  expect(vorbisHeader(page(0).subarray(0, -1))).toBe(false);
  expect(parse(page(0), page(1))).toEqual({ codec: "vorbis", channels: 2, sample_rate: 48000, duration: 2 });
  expect(parse(page(0))).toEqual({ codec: "vorbis", channels: 2, sample_rate: 48000 });
  expect(() => parse(page(0), page(2))).toThrow("non-contiguous");
  expect(() => parse(page(0), page(1, 2))).toThrow("non-contiguous");
  expect(() => parse(page(0), page(1), page(0))).toThrow("chained");
  expect(() => parse(page(0), page(1).subarray(0, -2))).toThrow("truncated");
});
