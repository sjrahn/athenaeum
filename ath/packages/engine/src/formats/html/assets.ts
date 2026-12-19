// The path of an inline file is the half-open byte interval of the complete data URI.
// Read a nested page without constructing a DOM or retaining its other decoded files.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Stream } from "@ath/kit/hash.ts";
import { type Sink, spoolVerified } from "@ath/kit/source.ts";
import type { Constituent } from "../format.ts";

const BLOCK = 256 * 1024;
const HEADER = /^data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+)?(?:;[a-z0-9!#$&^_.+-]+=[^;,"'()\s]*)*(;base64)?,/i;
interface Uri {
  start: number;
  body: number;
  end: number;
  mime: string;
  base64: boolean;
}

function chunk(src: ByteSource, offset: number, end: number) {
  const want = Math.min(end - offset, BLOCK);
  const b = src.read(offset, want);
  if (b.length !== want) throw new AthError("CONFLICT", "html: truncated during read");
  // Single-byte decoding keeps all indices in the artifact's byte coordinates.
  return new TextDecoder("latin1").decode(b);
}

function* uris(src: ByteSource, begin = 0, limit = src.size): Generator<Uri> {
  const candidate = /data:/gi;
  const delimiter = /["'()\s<>]/g;
  let offset = begin;
  while (offset + 5 <= limit) {
    let text = chunk(src, offset, limit);
    let cursor = 0;
    for (;;) {
      candidate.lastIndex = cursor;
      const match = candidate.exec(text);
      if (!match) break;
      const start = offset + match.index;
      let prefix = text.slice(match.index);
      // A header may cross a window. Only retry at an unfinished boundary.
      if (offset + text.length < limit && !/[,"'()\s]/.test(prefix)) {
        prefix = chunk(src, start, limit);
        if (prefix.length === BLOCK && !/[,"'()\s]/.test(prefix)) throw new AthError("CONFLICT", "html: data header exceeds reader limit");
      }
      const m = HEADER.exec(prefix);
      if (!m) {
        cursor = match.index + 5;
        continue;
      }
      const body = start + m[0].length;
      let end = body;
      while (end < limit) {
        if (end >= offset + text.length) {
          offset = end;
          text = chunk(src, offset, limit);
        }
        delimiter.lastIndex = end - offset;
        const stop = delimiter.exec(text);
        if (stop) {
          end = offset + stop.index;
          break;
        }
        end = offset + text.length;
      }
      if (end > body) yield { start, body, end, mime: (m[1] ?? "text/plain").toLowerCase(), base64: !!m[2] };
      cursor = end - offset;
    }
    if (offset + text.length >= limit) break;
    // A possible "data:" crossing a boundary needs at most four prior bytes.
    offset += Math.max(cursor, text.length - 4);
  }
}

// A percent-encoded UTF-8 scalar may span four escapes. Save an incomplete
// suffix between blocks and keep decodeURIComponent's malformed-input behavior.
function percent(text: string, final: boolean): [string, string] {
  let cut = text.length;
  for (let n = 0; ; n++) {
    try {
      return [decodeURIComponent(text.slice(0, cut)), text.slice(cut)];
    } catch (e) {
      if (final || n === 4 || !(e instanceof URIError)) throw e;
      cut = text.lastIndexOf("%", cut - 1);
      if (cut < 0 || cut < text.length - 12) throw e;
    }
  }
}

function decode(src: ByteSource, u: Uri, sink: Sink) {
  let plainBase64 = u.base64;
  let carry = "";
  for (let at = u.body; at < u.end; at += BLOCK) {
    let text = carry + chunk(src, at, u.end);
    const final = at + BLOCK >= u.end;
    if (!u.base64) {
      [text, carry] = percent(text, final);
      sink(Buffer.from(text, "latin1"));
      continue;
    }
    if (plainBase64 && !/^[a-z0-9+/_-]*={0,2}$/i.test(text)) plainBase64 = false;
    const pad = text.indexOf("=");
    if (pad >= 0) text = text.slice(0, pad);
    text = text.replace(/[^a-z0-9+/_-]/gi, "");
    const n = final || pad >= 0 ? text.length : text.length - (text.length % 4);
    if (n) sink(Buffer.from(text.slice(0, n), "base64"));
    if (pad >= 0) return final && plainBase64;
    carry = text.slice(n);
  }
  return plainBase64;
}

/** Extract just the addressed URI into a sink. The caller verifies the decoded digest. */
export function htmlAssetTo(src: ByteSource, path: string, sink: Sink): boolean {
  const match = /^(\d+)-(\d+)$/.exec(path);
  if (!match) return false;
  const start = Number(match[1]),
    end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || end > src.size) return false;
  const item = uris(src, start, end).next().value;
  if (!item || item.start !== start || item.end !== end) return false;
  if (end < src.size && !/["'()\s<>]/.test(chunk(src, end, end + 1))) return false;
  decode(src, item, sink);
  return true;
}

export async function inlineAssets(src: ByteSource, base64Body?: (start: number, end: number) => void): Promise<Constituent[]> {
  const entries: Constituent[] = [];
  let streamHash: Awaited<ReturnType<typeof blake3Stream>> | undefined;
  for (const u of uris(src)) {
    streamHash ??= await blake3Stream();
    const h = streamHash;
    h.reset();
    let size = 0;
    const head = new Uint8Array(Math.min(65536, u.end - u.body));
    const stream = (sink: Sink) => decode(src, u, sink);
    try {
      const plain = stream((bytes) => {
        if (size < head.length) head.set(bytes.subarray(0, head.length - size), size);
        h.update(bytes);
        size += bytes.length;
      });
      if (plain && u.end - u.body >= 16384) base64Body?.(u.body, u.end);
    } catch (e) {
      if (e instanceof URIError) continue;
      throw e;
    }
    if (!size) continue;
    const blake3 = h.digest();
    entries.push({
      path: `${u.start}-${u.end}`,
      blake3,
      kind: "asset",
      fields: { mime: u.mime },
      size,
      head: (n) => head.subarray(0, Math.min(size, n)),
      stream,
      read() {
        if (size > oneBuffer.most) throw new AthError("CONFLICT", "html: inline asset exceeds reader limit");
        const data = new Uint8Array(size);
        let offset = 0;
        stream((b) => {
          data.set(b, offset);
          offset += b.length;
        });
        return data;
      },
      async open() {
        const source = await spoolVerified(blake3, async (sink) => {
          stream(sink);
          return true;
        });
        if (!source) throw new AthError("CONFLICT", "html: missing inline asset");
        return source;
      },
    });
  }
  return entries;
}
