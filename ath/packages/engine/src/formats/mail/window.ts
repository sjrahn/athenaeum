// Scan mboxrd without buffering a mailbox, a message, or even an entire long line.
// Offsets here are in the original. Ordinals and hashes refer to the unstuffed message.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Stream } from "@ath/kit/hash.ts";
import type { Sink } from "@ath/kit/source.ts";
import type { Constituent, IntrinsicsResult } from "../format.ts";
import { header, parseHeaders } from "./parse.ts";

const windowSize = 256 * 1024;
const prefix = [70, 114, 111, 109, 32];
interface Span {
  start: number;
  end: number;
}

// Adjacent small messages share the same window. A second cursor never invalidates a previous offset.
class Mailbox {
  private cache: Uint8Array = new Uint8Array();
  private base = -1;
  constructor(readonly src: ByteSource) {}
  private block(at: number) {
    const base = Math.floor(at / windowSize) * windowSize;
    if (this.base !== base) {
      const n = Math.min(windowSize, this.src.size - base);
      const bytes = this.src.read(base, n);
      if (bytes.length !== n) throw new AthError("CONFLICT", "mbox: short read");
      this.base = base;
      this.cache = bytes;
    }
    return this.cache;
  }
  private byte(at: number) {
    if (at >= this.src.size) return undefined;
    return this.block(at)[at - this.base];
  }
  private from(at: number) {
    return prefix.every((v, i) => this.byte(at + i) === v);
  }
  private next(at: number, end: number) {
    while (at < end) {
      const b = this.block(at);
      const i = b.indexOf(10, at - this.base);
      if (i >= 0) return Math.min(this.base + i + 1, end);
      at = this.base + b.length;
    }
    return end;
  }
  *members(): Generator<Span> {
    let blank = true,
      last = 0,
      start: number | undefined;
    const end = this.src.size;
    for (let at = 0; at < end; ) {
      const next = this.next(at, end);
      if (blank && this.from(at)) {
        // One blank line before a following separator belongs to the delimiter.
        if (start !== undefined) yield { start, end: last };
        start = next;
      }
      const n = next - at;
      blank = (n === 1 && this.byte(at) === 10) || (n === 2 && this.byte(at) === 13 && this.byte(at + 1) === 10);
      last = at;
      at = next;
    }
    if (start !== undefined) yield { start, end };
  }
  write({ start, end }: Span, sink: Sink, limit = Infinity) {
    let pending = start;
    const flush = (to: number) => {
      while (pending < to && limit > 0) {
        const b = this.block(pending);
        const i = pending - this.base;
        const n = Math.min(limit, to - pending, b.length - i);
        sink(b.subarray(i, i + n));
        pending += n;
        limit -= n;
      }
    };
    for (let at = start; at < end && limit > 0; ) {
      if (this.byte(at) === 62) {
        let j = at + 1;
        while (j < end && this.byte(j) === 62) j++;
        if (this.from(j)) {
          flush(at);
          pending = at + 1;
        }
      }
      at = this.next(at, end);
      if (at - pending >= windowSize) flush(at);
    }
    flush(end);
  }
  read(span: Span, n: number) {
    if (n > oneBuffer.most) throw new AthError("CONFLICT", "mbox: message is too large to read whole");
    const out = new Uint8Array(n);
    let i = 0;
    this.write(
      span,
      (b) => {
        out.set(b, i);
        i += b.length;
      },
      n,
    );
    if (i !== n) throw new AthError("CONFLICT", "mbox: incomplete message");
    return out;
  }
}

export function mboxMemberTo(src: ByteSource, path: string, sink: Sink): boolean {
  if (!/^[1-9]\d*$/.test(path)) return false;
  const mail = new Mailbox(src);
  let ordinal = 0;
  for (const span of mail.members()) {
    if (String(++ordinal) !== path) continue;
    mail.write(span, sink);
    return true;
  }
  return false;
}

export async function mboxOf(src: ByteSource): Promise<IntrinsicsResult> {
  const mail = new Mailbox(src);
  const constituents: Constituent[] = [];
  const buf = new Uint8Array(65536);
  const h = await blake3Stream();
  for (const span of mail.members()) {
    h.reset();
    let size = 0;
    mail.write(span, (b) => {
      if (size < buf.length) buf.set(b.subarray(0, buf.length - size), size);
      size += b.length;
      h.update(b);
    });
    const head = buf.subarray(0, Math.min(size, buf.length));
    const sep = new TextDecoder("latin1").decode(head).search(/\r?\n\r?\n/);
    const id = header(parseHeaders(head, 0, sep === -1 ? head.length : sep), "Message-ID");
    const path = String(constituents.length + 1);
    constituents.push({
      path,
      kind: "asset",
      blake3: h.digest(),
      size,
      name: `${path}.eml`,
      ...(id ? { fields: { message_id: id } } : {}),
      head: (n) => mail.read(span, Math.min(n, size, oneBuffer.most)),
      read: () => mail.read(span, size),
    });
  }
  return { facts: { messages: constituents.length }, constituents };
}
