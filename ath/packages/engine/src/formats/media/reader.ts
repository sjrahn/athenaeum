// Bounded read-ahead for recordings with interleaved headers and encoded samples.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, oneBuffer } from "@ath/kit/fs.ts";
import type { Sink } from "@ath/kit/source.ts";

export class Recording {
  private start = -1;
  private block: Uint8Array = new Uint8Array();
  constructor(private readonly src: ByteSource) {}
  get size() {
    return this.src.size;
  }

  private refill(pos: number, n: number) {
    if (!Number.isSafeInteger(pos) || pos < 0 || pos > this.src.size - n) throw new AthError("CONFLICT", "recording: invalid byte offset");
    if (n > oneBuffer.most) throw new AthError("CONFLICT", "recording: header exceeds reader limit");
    this.start = pos;
    const length = Math.min(this.size - pos, Math.max(n, Math.min(oneBuffer.most, 64 * 1024)));
    this.block = this.src.read(pos, length);
    if (this.block.length !== length) throw new AthError("CONFLICT", "recording: truncated during read");
  }

  read(pos: number, n: number): Uint8Array {
    if (this.start < 0 || pos < this.start || pos + n > this.start + this.block.length) this.refill(pos, n);
    return this.block.subarray(pos - this.start, pos - this.start + n);
  }

  byte(pos: number) {
    if (this.start < 0 || pos < this.start || pos >= this.start + this.block.length) this.refill(pos, 1);
    return this.block[pos - this.start]!;
  }

  view(pos: number, n: number) {
    const b = this.read(pos, n);
    return new DataView(b.buffer, b.byteOffset, b.byteLength);
  }

  stream(start: number, end: number, sink: Sink) {
    for (let pos = start; pos < end; ) {
      if (this.start < 0 || pos < this.start || pos >= this.start + this.block.length) this.refill(pos, 1);
      const stop = Math.min(end, this.start + this.block.length);
      sink(this.block.subarray(pos - this.start, stop - this.start));
      pos = stop;
    }
  }
}
