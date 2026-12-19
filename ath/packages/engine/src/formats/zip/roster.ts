// roster.ts — a zip's entries (spec §10.3): every file entry's name and decoded bytes. A reader of our own over the
// central directory, so the op is pinned by this code: store (0), deflate (8) and zstd (93), ZIP64 included — its
// end-of-central-directory record and each entry's extended sizes and offset. It reads by offset from a source, so an
// archive larger than one buffer holds is read from its file and never held whole; an entry is hashed as it is
// decoded, and only an entry one buffer holds can be read whole.
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, crc32, createInflateRaw, createZstdDecompress, inflateRawSync } from "node:zlib";
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex, blake3Stream } from "@ath/kit/hash.ts";
import { type Sink, type Source, spoolVerified } from "@ath/kit/source.ts";

export interface MemberBytes {
  path: string;
  bytes: Uint8Array;
  blake3: string;
}

interface Entry {
  path: string;
  method: number;
  crc: number;
  directory: number;
  compressed: number;
  size: number;
  localOffset: number;
  flags: number;
}

const u16 = (b: Uint8Array, p: number) => b[p]! | (b[p + 1]! << 8);
const u32 = (b: Uint8Array, p: number) => (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;
/** A 64-bit little-endian size or offset; no archive this reader meets goes past 2^53. */
const u64 = (b: Uint8Array, p: number) => u32(b, p) + u32(b, p + 4) * 2 ** 32;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
/** How much of an entry is decoded and hashed at a time. */
const CHUNK = 8 * 1024 * 1024;
// Refuse deliberately excessive work before allocating decoders. The byte ceiling is per directory.
// A small, very compressible text member is still useful and is bounded by its decoded size.
const MAX_TOTAL = 2 ** 40;
const MAX_ENTRIES = 1_000_000;
const MAX_EXPANSION = 4096;

/** The end-of-central-directory record: within the archive's last 22 bytes and the 65535 its comment may take. */
function findEocd(src: ByteSource): { tail: Uint8Array; at: number; base: number } {
  const len = Math.min(src.size, 22 + 65535);
  const base = src.size - len;
  const tail = src.read(base, len);
  for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) return { tail, at: i, base };
  throw new AthError("CONFLICT", "zip: no end-of-central-directory record");
}

/** Where the central directory lies and how many entries it holds: from the ZIP64 record where the classic one is
 * saturated. */
function directory(src: ByteSource): { count: number; size: number; offset: number } {
  const { tail, at, base } = findEocd(src);
  let count = u16(tail, at + 10);
  let size = u32(tail, at + 12);
  let offset = u32(tail, at + 16);
  if (count === MAX16 || size === MAX32 || offset === MAX32) {
    // the ZIP64 locator sits just before the classic record and names where the ZIP64 record is
    const locAt = base + at - 20;
    const loc = locAt >= 0 ? src.read(locAt, 20) : new Uint8Array(0);
    if (loc.length < 20 || u32(loc, 0) !== 0x07064b50)
      throw new AthError("CONFLICT", "zip: a saturated directory record without a ZIP64 locator");
    const rec = src.read(u64(loc, 8), 56);
    if (rec.length < 56 || u32(rec, 0) !== 0x06064b50)
      throw new AthError("CONFLICT", "zip: no ZIP64 end-of-central-directory record where its locator says");
    count = u64(rec, 32);
    size = u64(rec, 40);
    offset = u64(rec, 48);
  }
  if (![offset, size, count, offset + size].every(Number.isSafeInteger) || offset + size > base + at)
    throw new AthError("CONFLICT", "zip: the central directory runs past the end of the archive");
  return { count, size, offset };
}

/** The ZIP64 extended information field (0x0001) of an entry: the 64-bit values of those its record saturates, in the
 * order the format fixes — size, compressed size, local header offset. */
function extended(extra: Uint8Array, e: Entry): void {
  for (let q = 0; q + 4 <= extra.length; ) {
    const id = u16(extra, q);
    const len = u16(extra, q + 2);
    if (id === 0x0001) {
      let r = q + 4;
      const take = () => {
        if (r + 8 > q + 4 + len) throw new AthError("CONFLICT", `zip: ${e.path}'s ZIP64 field is shorter than its record needs`);
        const v = u64(extra, r);
        r += 8;
        return v;
      };
      if (e.size === MAX32) e.size = take();
      if (e.compressed === MAX32) e.compressed = take();
      if (e.localOffset === MAX32) e.localOffset = take();
      return;
    }
    q += 4 + len;
  }
  throw new AthError("CONFLICT", `zip: ${e.path} saturates its sizes or offset and carries no ZIP64 field`);
}

function entriesOf(src: ByteSource): Entry[] {
  const dir = directory(src);
  if (dir.count > Math.floor(dir.size / 46)) throw new AthError("CONFLICT", "zip: entry count exceeds directory size");
  let b = new Uint8Array(0) as Uint8Array;
  let window = 0;
  const fetch = (length: number) => {
    if (window + p + length > dir.size) throw new AthError("CONFLICT", "zip: truncated directory entry");
    if (p + length <= b.length) return;
    window += p;
    p = 0;
    b = src.read(dir.offset + window, Math.min(dir.size - window, Math.max(65536, length)));
    if (b.length < length) throw new AthError("CONFLICT", "zip: short central directory read");
  };
  if (dir.count > MAX_ENTRIES) throw new AthError("CONFLICT", "zip: entry count exceeds reader limit");
  let decoded = 0;
  const out: Entry[] = [];
  let p = 0;
  const dec = new TextDecoder("utf-8");
  const latin = new TextDecoder("latin1");
  for (let i = 0; i < dir.count; i++) {
    fetch(46);
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50)
      throw new AthError("CONFLICT", `zip: bad central directory entry at ${dir.offset + p}`);
    const flags = u16(b, p + 8);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    fetch(46 + nameLen + extraLen + commentLen);
    const nameBytes = b.subarray(p + 46, p + 46 + nameLen);
    const path = flags & 0x800 ? dec.decode(nameBytes) : latin.decode(nameBytes);
    const e: Entry = {
      path,
      crc: u32(b, p + 16),
      directory: dir.offset,
      method: u16(b, p + 10),
      compressed: u32(b, p + 20),
      size: u32(b, p + 24),
      localOffset: u32(b, p + 42),
      flags,
    };
    if (e.size === MAX32 || e.compressed === MAX32 || e.localOffset === MAX32)
      extended(b.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen), e);
    if (![e.localOffset, e.compressed, e.size].every(Number.isSafeInteger) || e.localOffset + 30 + e.compressed > dir.offset)
      throw new AthError("CONFLICT", "zip: invalid entry size or offset");
    decoded += e.size;
    if (decoded > MAX_TOTAL || e.size > Math.max(64 * 1024 * 1024, e.compressed * MAX_EXPANSION))
      throw new AthError("CONFLICT", "zip: decoded volume or expansion exceeds reader limit");
    out.push(e);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The central directory of an archive in memory: its entries' names and where each lies. */
export const readCentralDirectory = (b: Uint8Array): Entry[] => entriesOf(bytesSource(b));

/** Where an entry's compressed bytes start: past its local header, whose name and extra lengths are its own. */
function dataStart(src: ByteSource, e: Entry): number {
  const h = src.read(e.localOffset, 30);
  if (h.length < 30 || u32(h, 0) !== 0x04034b50) throw new AthError("CONFLICT", `zip: bad local header for ${e.path}`);
  if (e.flags & 1 || u16(h, 6) & 1) throw new AthError("CONFLICT", "zip: encrypted member unsupported");
  if (u16(h, 8) !== e.method) throw new AthError("CONFLICT", "zip: local and central methods differ");
  const start = e.localOffset + 30 + u16(h, 26) + u16(h, 28);
  if (start + e.compressed > e.directory) throw new AthError("CONFLICT", "zip: truncated member");
  const flags = u16(h, 6);
  if ((flags & 8) !== (e.flags & 8)) throw new AthError("CONFLICT", "zip: inconsistent descriptor flag");
  if (!(flags & 8) && u32(h, 14) !== e.crc) throw new AthError("CONFLICT", "zip: local and central CRC differ");
  const name = new TextDecoder(e.flags & 0x800 ? "utf-8" : "latin1").decode(src.read(e.localOffset + 30, u16(h, 26)));
  if (name !== e.path) throw new AthError("CONFLICT", "zip: local and central names differ");
  return start;
}

const unsupported = (e: Entry) => new AthError("CONFLICT", `zip: ${e.path} uses compression method ${e.method}, which is not supported`);

/** An entry decoded whole: only one that one buffer holds. */
function memberData(src: ByteSource, e: Entry): Uint8Array {
  if (Math.max(e.size, e.compressed) > oneBuffer.most)
    throw new AthError(
      "CONFLICT",
      `zip: ${e.path} is ${e.size} bytes, past the ${oneBuffer.most} one buffer holds, and is never read whole`,
    );
  const raw = src.read(dataStart(src, e), e.compressed);
  let data: Uint8Array;
  switch (e.method) {
    case 0:
      data = raw;
      break;
    case 8:
      data = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) }));
      break;
    case 93:
      data = new Uint8Array(Bun.zstdDecompressSync(raw));
      break;
    default:
      throw unsupported(e);
  }
  if (data.length !== e.size) throw new AthError("CONFLICT", `zip: ${e.path} decompressed to ${data.length} bytes, expected ${e.size}`);
  if (crc32(data) !== e.crc) throw new AthError("CONFLICT", "zip: member CRC mismatch");
  return data;
}

/** Stream just this entry. The sink may stop delivery on cancellation or a disk or size limit. */
async function decodeTo(src: ByteSource, e: Entry, output: Sink) {
  if (e.method !== 0 && e.method !== 8 && e.method !== 93) throw unsupported(e);
  const start = dataStart(src, e);
  function* compressed() {
    for (let off = 0; off < e.compressed; off += CHUNK) {
      const want = Math.min(CHUNK, e.compressed - off);
      const b = src.read(start + off, want);
      if (b.length !== want) throw new AthError("CONFLICT", "zip: truncated input");
      yield b;
    }
  }
  let n = 0;
  let crc = 0;
  const sink = (b: Uint8Array) => {
    n += b.length;
    if (n > e.size) throw new AthError("CONFLICT", "zip: decompressed past declared size");
    crc = crc32(b, crc);
    output(b);
  };
  if (e.method === 0) for (const b of compressed()) sink(b);
  else
    await pipeline(
      Readable.from(compressed(), { objectMode: false }),
      e.method === 8 ? createInflateRaw() : createZstdDecompress(),
      new Writable({
        write(b, _encoding, done) {
          try {
            sink(b);
            done();
          } catch (e) {
            done(e as Error);
          }
        },
      }),
    );
  if (crc !== e.crc) throw new AthError("CONFLICT", "zip: member CRC mismatch");
  if (n !== e.size) throw new AthError("CONFLICT", `zip: ${e.path} decompressed to ${n} bytes, expected ${e.size}`);
}

export async function zipMemberTo(src: ByteSource, path: string, output: Sink): Promise<boolean> {
  const matches = entriesOf(src).filter((e) => e.path === path && !e.path.endsWith("/"));
  if (matches.length > 1) throw new AthError("CONFLICT", "zip: ambiguous member path");
  if (!matches[0]) return false;
  await decodeTo(src, matches[0], output);
  return true;
}

async function memberHash(src: ByteSource, e: Entry, h: Awaited<ReturnType<typeof blake3Stream>>, prefix?: Uint8Array): Promise<string> {
  if (e.method !== 93 && Math.max(e.size, e.compressed) <= Math.min(oneBuffer.most, CHUNK)) return blake3Hex(memberData(src, e));
  h.reset();
  let pos = 0;
  await decodeTo(src, e, (c) => {
    if (prefix && pos < prefix.length) prefix.set(c.subarray(0, prefix.length - pos), pos);
    pos += c.length;
    h.update(c);
  });
  return h.digest();
}

/** An entry's first `n` bytes, decoding only as much as they take: a stored entry read in place, a deflated one
 * inflated from a prefix of its stream. A zstd entry keeps its first bytes as it is hashed. */
function memberHead(src: ByteSource, e: Entry, n: number): Uint8Array {
  const want = Math.min(n, e.size);
  if (e.method === 0) return src.read(dataStart(src, e), want);
  if (e.method === 8) {
    const raw = src.read(dataStart(src, e), Math.min(e.compressed, want + 1024));
    return new Uint8Array(inflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH })).subarray(0, want);
  }
  return new Uint8Array(0);
}

export async function zipMembers(bytes: Uint8Array): Promise<MemberBytes[]> {
  const src = bytesSource(bytes);
  const out: MemberBytes[] = [];
  for (const e of entriesOf(src)) {
    if (e.path.endsWith("/")) continue;
    const data = memberData(src, e);
    out.push({ path: e.path, bytes: data, blake3: await blake3Hex(data) });
  }
  return out;
}

export interface ZipEntry {
  path: string;
  blake3: string;
  size: number;
  read: () => Uint8Array;
  head: (n: number) => Uint8Array;
  open: () => Promise<Source>;
}

/** Container metadata is parsed as text. Never materialize unrelated package members. */
export function packageMetadata(e: ZipEntry): Uint8Array {
  if (e.size > 16 * 1024 * 1024) throw new AthError("CONFLICT", "zip: package metadata exceeds reader limit");
  return e.read();
}

async function openEntry(src: ByteSource, e: Entry, hash: string): Promise<Source> {
  if (e.method === 0) {
    const start = dataStart(src, e);
    if (e.size !== e.compressed) throw new AthError("CONFLICT", "zip: stored size mismatch");
    let closed = false;
    return {
      size: e.size,
      read(offset, n) {
        if (closed || ![offset, n].every(Number.isSafeInteger) || offset < 0 || n < 0 || offset > e.size - n)
          throw new AthError("CONFLICT", "zip: read outside member");
        return src.read(start + offset, n);
      },
      close() {
        closed = true;
      },
    };
  }
  const s = await spoolVerified(hash, async (sink) => {
    await decodeTo(src, e, sink);
    return true;
  });
  if (!s) throw new AthError("CONFLICT", "zip: missing member");
  return s;
}

/** Every file entry with its hash and size, hashed as it is decoded and decoded again only when read. */
export async function zipEntriesOf(src: ByteSource): Promise<ZipEntry[]> {
  const out: ZipEntry[] = [];
  const h = await blake3Stream();
  for (const e of entriesOf(src)) {
    if (e.path.endsWith("/")) continue;
    const prefix = e.method === 93 ? new Uint8Array(Math.min(e.size, 4096)) : undefined;
    const blake3 = await memberHash(src, e, h, prefix);
    out.push({
      path: e.path,
      blake3,
      open: () => openEntry(src, e, blake3),
      size: e.size,
      read: () => memberData(src, e),
      head: (n) => (prefix ? prefix.subarray(0, n) : memberHead(src, e, n)),
    });
  }
  return out;
}

export const zipEntries = (bytes: Uint8Array): Promise<ZipEntry[]> => zipEntriesOf(bytesSource(bytes));

/** The names of an archive's file entries, from its central directory alone. */
export const zipNames = (src: ByteSource): string[] => entriesOf(src).map((e) => e.path);
