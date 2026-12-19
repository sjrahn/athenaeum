// Single audio streams. Read their clocks directly without decoding the samples.
// CAF uses big-endian chunks, WAVE little-endian RIFF, FLAC a bit field in
// STREAMINFO, and Vorbis a sample position in the final Ogg page.
import { AthError } from "@ath/kit/errors.ts";
import type { ByteSource } from "@ath/kit/fs.ts";
import type { J } from "../format.ts";
import { Recording } from "./reader.ts";

function invalid(why: string): never {
  throw new AthError("CONFLICT", `audio: ${why}`);
}
const tag = (b: Recording, p: number, n = 4) => String.fromCharCode(...b.read(p, n));
function describe(codec: string, channels: number, rate: number, samples?: number): J {
  if (!channels || !Number.isFinite(rate) || rate <= 0) invalid("invalid channel count or rate");
  const facts: J = { codec, channels, sample_rate: rate };
  if (samples !== undefined) {
    const us = Math.round((samples / rate) * 1e6);
    if (!Number.isSafeInteger(samples) || samples < 0 || !Number.isSafeInteger(us)) invalid("invalid sample count");
    facts.duration = us / 1e6;
  }
  return facts;
}

// In a CAF packet table the valid frame count already excludes priming
// and remainder frames. A data chunk also carries a four-byte edit count.
function caf(b: Recording): J {
  if (b.size < 52 || tag(b, 0) !== "caff" || b.view(4, 2).getUint16(0) !== 1 || tag(b, 8) !== "desc") invalid("bad CAF header");
  let codec = "",
    rate = 0,
    channels = 0,
    packet = 0,
    frames = 0;
  let valid: number | undefined;
  let bytes: number | undefined;
  for (let p = 8; p < b.size; ) {
    if (p > b.size - 12) invalid("truncated CAF chunk");
    const type = tag(b, p);
    const size = Number(b.view(p + 4, 8).getBigInt64(0));
    p += 12;
    const n = size === -1 && type === "data" ? b.size - p : size;
    if (n < 0 || n > b.size - p) invalid("bad CAF chunk size");
    if (type === "desc") {
      if (n !== 32 || p !== 20) invalid("invalid audio description");
      const v = b.view(p, 32);
      rate = v.getFloat64(0);
      codec = tag(b, p + 8).trim();
      if (!/^[\x21-\x7e]{1,4}$/.test(codec)) invalid("invalid codec id");
      if (codec === "lpcm") codec = "pcm";
      packet = v.getUint32(16);
      frames = v.getUint32(20);
      channels = v.getUint32(24);
    } else if (type === "pakt") {
      if (n < 24 || valid !== undefined) invalid("invalid packet table");
      valid = Number(b.view(p + 8, 8).getBigInt64(0));
    } else if (type === "data") {
      if (n < 4 || bytes !== undefined) invalid("invalid audio data");
      bytes = n - 4;
    }
    p += n;
  }
  if (bytes === undefined) invalid("missing audio data");
  if (valid === undefined && packet && frames && bytes % packet === 0) valid = (bytes / packet) * frames;
  return describe(codec, channels, rate, valid);
}

function wave(b: Recording): J {
  if (b.size < 12 || tag(b, 0) !== "RIFF" || tag(b, 8) !== "WAVE") invalid("bad WAVE header");
  const declared = b.view(4, 4).getUint32(0, true);
  const end = declared === 0xffffffff ? b.size : declared + 8;
  if (end > b.size) invalid("truncated RIFF");
  let code = 0,
    rate = 0,
    channels = 0,
    align = 0,
    bytes: number | undefined,
    count: number | undefined;
  for (let p = 12; p < end; ) {
    if (p > end - 8) invalid("truncated RIFF chunk");
    const type = tag(b, p);
    let n = b.view(p + 4, 4).getUint32(0, true);
    p += 8;
    if (n === 0xffffffff && type === "data" && declared === 0xffffffff) n = end - p;
    if (n > end - p) invalid("bad RIFF chunk size");
    if (type === "fmt ") {
      if (n < 16 || code) invalid("invalid audio format");
      const v = b.view(p, 16);
      code = v.getUint16(0, true);
      channels = v.getUint16(2, true);
      rate = v.getUint32(4, true);
      align = v.getUint16(12, true);
      if (code === 0xfffe && n >= 40) {
        const sub = b.view(p + 24, 16);
        if (sub.getUint32(4) === 0x00001000 && sub.getUint32(8) === 0x800000aa && sub.getUint32(12) === 0x00389b71)
          code = sub.getUint32(0, true);
      }
    } else if (type === "fact" && n >= 4) count = b.view(p, 4).getUint32(0, true);
    else if (type === "data") {
      if (bytes !== undefined) invalid("ambiguous data chunks");
      bytes = n;
    }
    p += n + (n % 2);
  }
  if (bytes === undefined || !code || !align) invalid("missing WAVE format or audio");
  const codec = ({ 1: "pcm", 3: "pcm_float", 6: "alaw", 7: "mulaw" } as Record<number, string>)[code];
  if (codec) count = bytes / align;
  return describe(codec ?? `wave-${code}`, channels, rate, count);
}

function flac(b: Recording): J {
  if (b.size < 42 || tag(b, 0) !== "fLaC" || (b.view(4, 4).getUint32(0) & 0x7fffffff) !== 34) invalid("invalid FLAC STREAMINFO");
  const v = b.view(18, 8);
  const rate = v.getUint32(0) >>> 12;
  const channels = 1 + ((v.getUint32(0) >>> 9) & 7);
  const samples = (v.getUint32(0) & 15) * 2 ** 32 + v.getUint32(4);
  return describe("flac", channels, rate, samples || undefined);
}

export function vorbisHeader(b: Uint8Array): boolean {
  const start = 27 + (b[26] ?? 0);
  return (
    b.length >= start + 30 &&
    String.fromCharCode(...b.subarray(0, 4)) === "OggS" &&
    start > 27 &&
    b[4] === 0 &&
    b[5] === 2 &&
    b[27] === 30 &&
    b[start] === 1 &&
    String.fromCharCode(...b.subarray(start + 1, start + 7)) === "vorbis"
  );
}

function vorbis(b: Recording): J {
  let serial = 0,
    expected = 0,
    channels = 0,
    rate = 0,
    finished = false;
  let count: number | undefined;
  for (let p = 0; p < b.size; ) {
    if (finished || p > b.size - 27 || tag(b, p) !== "OggS") invalid("chained or malformed Ogg stream");
    const v = b.view(p, 27);
    const flags = v.getUint8(5);
    const segments = v.getUint8(26);
    const body = p + 27 + segments;
    if (body > b.size || v.getUint8(4) !== 0) invalid("invalid Ogg page");
    let end = body;
    for (let j = p + 27; j < body; j++) end += b.byte(j);
    if (end > b.size) invalid("truncated Ogg page");
    if (!p) {
      if (!segments || b.byte(27) !== 30 || end - body < 30 || b.byte(body) !== 1 || tag(b, body + 1, 6) !== "vorbis" || flags !== 2)
        invalid("invalid Vorbis header");
      const id = b.view(body, 30);
      if (id.getUint32(7, true) !== 0 || !(id.getUint8(29) & 1)) invalid("unsupported Vorbis header");
      channels = id.getUint8(11);
      rate = id.getUint32(12, true);
      serial = v.getUint32(14, true);
    } else if (flags & 2) invalid("multiple Ogg streams");
    if (v.getUint32(14, true) !== serial || v.getUint32(18, true) !== expected++) invalid("non-contiguous Ogg stream");
    finished = (flags & 4) !== 0;
    if (finished) {
      const granule = v.getBigInt64(6, true);
      if (granule >= 0n) count = Number(granule);
    }
    p = end;
  }
  return describe("vorbis", channels, rate, count);
}

export function sound(source: ByteSource, mime: string): J | null {
  const b = new Recording(source);
  switch (mime) {
    case "audio/wav":
      return wave(b);
    case "audio/flac":
      return flac(b);
    case "audio/x-caf":
      return caf(b);
    case "audio/ogg":
      return vorbis(b);
    default:
      return null;
  }
}
