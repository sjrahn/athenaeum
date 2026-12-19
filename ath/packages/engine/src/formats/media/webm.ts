// WebM is identified by its EBML DocType. A part is the encoded frames of
// one track in file order. Container headers, lace lengths and padding are not
// frames. RFC 8794 §§4–6 and RFC 9559 §§5,10 describe the two encodings.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Stream } from "@ath/kit/hash.ts";
import type { Sink } from "@ath/kit/source.ts";
import type { IntrinsicsResult, J } from "../format.ts";
import { Recording } from "./reader.ts";

function invalid(why: string): never {
  throw new AthError("CONFLICT", `webm: ${why}`);
}

interface Element {
  id: number;
  start: number;
  end: number;
  open: boolean;
}

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TRACKS = 0x1654ae6b;
const INFO = 0x1549a966;
const level1 = new Set([INFO, TRACKS, CLUSTER, 0x114d9b74, 0x1c53bb6b, 0x1941a469, 0x1043a770, 0x1254c367]);

// Size fields alone reserve the all-ones payload for an unknown size. Track
// identifiers and lace lengths can use the same payload as an integer.
function vint(b: Recording, p: number, end: number, role: "id" | "size" | "number") {
  if (p >= end) invalid("truncated integer");
  const first = b.byte(p);
  const width = Math.clz32(first) - 23;
  if (!first || width > (role === "id" ? 4 : 8) || p + width > end) invalid("invalid variable-length integer");
  const mask = 0xff >> width;
  let n = role === "id" ? first : first & mask;
  let unknown = role === "size" && n === mask;
  for (let i = 1; i < width; i++) {
    const next = b.byte(p + i);
    n = n * 256 + next;
    if (next !== 255) unknown = false;
  }
  if (!unknown && !Number.isSafeInteger(n)) invalid("integer outside safe range");
  return { n, width, unknown };
}

function element(b: Recording, p: number, end: number): Element {
  const id = vint(b, p, end, "id");
  const size = vint(b, p + id.width, end, "size");
  const start = p + id.width + size.width;
  if (size.unknown) {
    if (id.n !== SEGMENT && id.n !== CLUSTER) invalid("unbounded element");
  } else if (size.n > end - start) invalid("element exceeds parent");
  return { id: id.n, start, end: size.unknown ? end : start + size.n, open: size.unknown };
}

function* elements(b: Recording, parent: Element): Generator<Element> {
  for (let p = parent.start; p < parent.end; ) {
    const el = element(b, p, parent.end);
    if (el.open) invalid("unexpected unbounded element");
    yield el;
    p = el.end;
  }
}

function text(b: Recording, e: Element) {
  const n = e.end - e.start;
  if (!n || n > 128) invalid("bad identifier");
  const label = new TextDecoder().decode(b.read(e.start, n)).replace(/\0+$/, "");
  if (!/^[\x20-\x7e]+$/.test(label)) invalid("bad identifier");
  return label;
}

function headerOf(b: Recording) {
  const header = element(b, 0, b.size);
  if (header.id !== 0x1a45dfa3 || header.end > 65536) return null;
  let type: string | undefined;
  for (const e of elements(b, header)) {
    if (e.id !== 0x4282) continue;
    if (type !== undefined) return null;
    type = text(b, e);
  }
  return type === "webm" ? header : null;
}

export function isWebm(head: Uint8Array): boolean {
  if (head.length < 6 || head[0] !== 0x1a || head[1] !== 0x45 || head[2] !== 0xdf || head[3] !== 0xa3) return false;
  try {
    return headerOf(new Recording(bytesSource(head))) !== null;
  } catch (e) {
    if (e instanceof AthError) return false;
    throw e;
  }
}

function uint(b: Recording, e: Element) {
  if (e.end - e.start > 8) invalid("integer too wide");
  let n = 0;
  for (let i = e.start; i < e.end; i++) n = 256 * n + b.byte(i);
  if (!Number.isSafeInteger(n)) invalid("integer outside safe range");
  return n;
}

function positiveFloat(b: Recording, e: Element) {
  const width = e.end - e.start;
  if (width !== 4 && width !== 8) invalid("bad float");
  const v = b.view(e.start, width);
  const n = width === 4 ? v.getFloat32(0) : v.getFloat64(0);
  if (!Number.isFinite(n) || n <= 0) invalid("invalid floating point value");
  return n;
}

function frameRate(ns: number) {
  // Use the common rational rate if its period rounds to the declared
  // integral nanosecond. Otherwise preserve the stated period exactly.
  for (const den of [1, 1001]) {
    const num = Math.round((1e9 * den) / ns);
    if (num > 0 && Math.abs((1e9 * den) / num - ns) < 1) return `${String(num)}/${den}`;
  }
  return ratio(1e9, ns);
}

function ratio(n: number, d: number) {
  let a = n,
    c = d;
  while (c) [a, c] = [c, a % c];
  return `${n / a}/${d / a}`;
}

const formats = new Map([
  ["V_VP8", "vp8"],
  ["V_VP9", "vp9"],
  ["V_AV1", "av1"],
  ["A_OPUS", "opus"],
  ["A_VORBIS", "vorbis"],
  ["D_WEBVTT/SUBTITLES", "webvtt"],
  ["D_WEBVTT/CAPTIONS", "webvtt"],
]);

function parseTrack(b: Recording, t: Element) {
  let number = 0,
    kind = 0,
    codec = "",
    period = 0,
    legacyRate = 0,
    lacing = true;
  let width = 0,
    height = 0,
    rate = 0,
    outputRate = 0,
    channels = 1;
  const seen = new Set<number>();
  for (const field of elements(b, t)) {
    if ([0xd7, 0x83, 0x86, 0xe0, 0xe1, 0x23e383, 0x9c].includes(field.id)) {
      if (seen.has(field.id)) invalid("duplicate track field");
      seen.add(field.id);
    }
    switch (field.id) {
      case 0xd7:
        number = uint(b, field);
        break;
      case 0x83:
        kind = uint(b, field);
        break;
      case 0x86:
        codec = text(b, field);
        break;
      case 0x23e383:
        period = uint(b, field);
        break;
      case 0x9c:
        lacing = uint(b, field) !== 0;
        break;
      case 0x6d80:
        return invalid("content encodings are unsupported");
      case 0xe0:
        for (const entry of elements(b, field)) {
          if (entry.id === 0xb0) width = uint(b, entry);
          if (entry.id === 0xba) height = uint(b, entry);
          if (entry.id === 0x2383e3) legacyRate = positiveFloat(b, entry);
        }
        break;
      case 0xe1:
        for (const entry of elements(b, field)) {
          if (entry.id === 0xb5) rate = positiveFloat(b, entry);
          if (entry.id === 0x78b5) outputRate = positiveFloat(b, entry);
          if (entry.id === 0x9f) channels = uint(b, entry);
        }
        break;
    }
  }
  if (!number || !kind || !codec) invalid("incomplete track");
  const type = kind === 1 ? "video" : kind === 2 ? "audio" : kind === 17 ? "text" : "meta";
  const facts: J = { type, codec: formats.get(codec) ?? codec };
  if (type === "video") {
    if (!width || !height) invalid("missing dimensions");
    facts.width = width;
    facts.height = height;
    if (period) facts.frame_rate = frameRate(period);
    else if (legacyRate) {
      // The old FrameRate element is informational and never a clock for rendering.
      const n = Math.round(legacyRate * 1e6);
      if (Number.isSafeInteger(n) && n > 0) facts.frame_rate = ratio(n, 1e6);
    }
  }
  if (type === "audio") {
    if (!channels) invalid("zero channels");
    facts.channels = channels;
    facts.sample_rate = outputRate || rate || 8000;
  }
  return { number, lacing, facts };
}

// Locate the first frame. Laced frames are contiguous, so the exact bytes of
// a block can be streamed as one range once every frame length has been checked.
function frames(b: Recording, p: number, end: number, mode: number) {
  if (mode === 0) return p;
  if (p >= end) invalid("missing lace count");
  const count = 1 + b.byte(p++);
  if (count === 1) invalid("lace contains only one frame");
  if (mode === 2) {
    if ((end - p) % count !== 0) invalid("uneven fixed-size lace");
    return p;
  }
  let sum = 0,
    previous = 0;
  for (let i = 0; i < count - 1; i++) {
    let size = 0;
    if (mode === 1) {
      let next: number;
      do {
        if (p >= end) invalid("truncated Xiph lace");
        next = b.byte(p++);
        size += next;
        if (size > end - p) invalid("oversized lace");
      } while (next === 255);
    } else {
      const v = vint(b, p, end, "number");
      p += v.width;
      if (i > 0 && v.width > 7) invalid("lace difference too large");
      size = i === 0 ? v.n : previous + (v.n - (2 ** (7 * v.width - 1) - 1));
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > end - p - sum) invalid("invalid lace length");
    previous = size;
    sum += size;
  }
  return p;
}

function segment(b: Recording) {
  const root = headerOf(b);
  if (!root) invalid("missing WebM header");
  let result: Element | undefined;
  for (let p = root.end; p < b.size; ) {
    const e = element(b, p, b.size);
    if (e.id === SEGMENT) {
      if (result) invalid("multiple segments");
      result = e;
    } else if (e.id !== 0xec && e.id !== 0xbf) invalid("unexpected top-level element");
    p = e.end;
  }
  if (!result) invalid("missing segment");
  return result;
}

function scan(b: Recording, seg: Element, header?: (el: Element) => void, block?: (el: Element) => void) {
  for (let p = seg.start; p < seg.end; ) {
    const child = element(b, p, seg.end);
    if (child.id === SEGMENT || child.id === 0x1a45dfa3) invalid("multiple segments");
    if (child.id !== CLUSTER) {
      header?.(child);
      p = child.end;
      continue;
    }
    if (!block && !child.open) {
      p = child.end;
      continue;
    }
    p = child.start;
    // For live WebM the next level-one element ends an open cluster.
    // Examine element boundaries only, never scan for signatures in frames.
    while (p < child.end) {
      const e = element(b, p, child.end);
      if (child.open && level1.has(e.id)) break;
      if (e.open || level1.has(e.id) || e.id === SEGMENT || e.id === 0x1a45dfa3) invalid("invalid nested element");
      if (block) {
        if (e.id === 0xa3) block(e);
        else if (e.id === 0xa0) {
          let found = false;
          for (const k of elements(b, e)) {
            if (k.id !== 0xa1) continue;
            if (found) invalid("duplicate block");
            found = true;
            block(k);
          }
          if (!found) invalid("empty block group");
        }
      }
      p = e.end;
    }
  }
}

export async function webm(source: ByteSource): Promise<IntrinsicsResult> {
  const b = new Recording(source);
  const seg = segment(b);
  let scale = 1e6,
    duration = 0,
    hasInfo = false;
  const tracks = new Map<number, ReturnType<typeof parseTrack>>();
  scan(b, seg, (element) => {
    if (element.id === INFO) {
      if (hasInfo) invalid("duplicate segment information");
      hasInfo = true;
      for (const e of elements(b, element)) {
        if (e.id === 0x2ad7b1) scale = uint(b, e);
        if (e.id === 0x4489) duration = positiveFloat(b, e);
      }
    }
    if (element.id === TRACKS) {
      if (tracks.size) invalid("duplicate track list");
      for (const e of elements(b, element)) {
        if (e.id !== 0xae) continue;
        const t = parseTrack(b, e);
        if (tracks.has(t.number)) invalid("duplicate track number");
        if (tracks.size >= 128) invalid("too many tracks");
        tracks.set(t.number, t);
      }
    }
  });
  if (!tracks.size || !scale) invalid("missing tracks or clock");
  const facts: J = {};
  if (duration) {
    const us = Math.round((duration * scale) / 1000);
    if (!Number.isSafeInteger(us)) invalid("invalid duration");
    facts.duration = us / 1e6;
  }
  const visit = (consume: (track: number, start: number, end: number) => void) => {
    scan(b, seg, undefined, (e) => {
      const track = vint(b, e.start, e.end, "number");
      const info = tracks.get(track.n);
      if (!info) invalid("block refers to an unknown track");
      const start = e.start + track.width + 3;
      if (start > e.end) invalid("truncated block");
      const lace = (b.byte(start - 1) >> 1) & 3;
      if (lace && !info.lacing) invalid("lacing disabled on track");
      consume(track.n, frames(b, start, e.end, lace), e.end);
    });
  };
  // Revisit block headers on extraction. A long recording needs only a
  // read-ahead window and one hash state per track, never a packet table.
  const sums = new Map<number, { hash: Awaited<ReturnType<typeof blake3Stream>>; size: number }>();
  for (const n of tracks.keys()) sums.set(n, { hash: await blake3Stream(), size: 0 });
  visit((n, s, e) => {
    const row = sums.get(n)!;
    row.size += e - s;
    b.stream(s, e, row.hash.update);
  });
  const constituents = [...tracks.values()].map(({ number, facts: intrinsics }, index) => {
    const { size, hash } = sums.get(number)!;
    if (tracks.size === 1 && facts.duration !== undefined) intrinsics.duration = facts.duration;
    const stream = (sink: Sink) =>
      visit((track, s, e) => {
        if (number === track) b.stream(s, e, sink);
      });
    const read = () => {
      if (size > oneBuffer.most) invalid("track too large to materialize in one buffer");
      const out = new Uint8Array(size);
      let off = 0;
      stream((chunk) => {
        out.set(chunk, off);
        off += chunk.length;
      });
      return out;
    };
    return { path: String(index), kind: "part" as const, intrinsics, blake3: hash.digest(), size, read, stream };
  });
  return { facts, constituents };
}
