// fs.ts — every write is atomic (spec §19.3.1): written under a temporary name in the target's directory, fsynced,
// renamed into place, and the directory fsynced so the rename survives a crash.
import { closeSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

let seq = 0;
/** A temporary name beside `path`, unique to this process. */
export const tempBeside = (path: string): string => join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.${seq++}.tmp`);

export function fsyncDir(dir: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // some filesystems refuse a directory fsync; the rename is still atomic
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Write `data` to a temporary name beside `path` and fsync it; returns the temporary path. */
export function writeTemp(path: string, data: string | Uint8Array, mode = 0o644): string {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempBeside(path);
  const fd = openSync(tmp, "wx", mode);
  try {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    for (let offset = 0; offset < bytes.length; ) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (n === 0) throw new Error("short write of atomic candidate");
      offset += n;
    }
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fd);
  return tmp;
}

export function writeAtomic(path: string, data: string | Uint8Array, mode = 0o644): void {
  const tmp = writeTemp(path, data, mode);
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  fsyncDir(dirname(path));
}

export const ensureDir = (p: string) => mkdirSync(p, { recursive: true });

/** The most bytes this runtime reads into one buffer (Bun refuses a read of 2^32 bytes or more): a file larger is only
 * ever streamed. An object so a test can lower it rather than write a file of four gigabytes. */
export const oneBuffer = { most: 2 ** 32 - 1 };

/** Bytes read by offset: an artifact in memory, or one on disk too large to hold whole. */
export interface ByteSource {
  size: number;
  read(offset: number, length: number): Uint8Array;
}

export const bytesSource = (b: Uint8Array): ByteSource => ({
  size: b.length,
  read: (offset, length) => b.subarray(offset, offset + length),
});

/** A file read by offset, opened for each read, so what reads it later holds no descriptor. */
export function fileSource(path: string, size: number): ByteSource {
  return {
    size,
    read(offset, length) {
      const fd = openSync(path, "r");
      try {
        const buf = new Uint8Array(length);
        let got = 0;
        while (got < length) {
          const r = readSync(fd, buf, got, length - got, offset + got);
          if (r === 0) break;
          got += r;
        }
        return buf.subarray(0, got);
      } finally {
        closeSync(fd);
      }
    },
  };
}

/** The first `n` bytes of a file, or all of it when it is shorter. */
export function readHead(path: string, n: number): Uint8Array {
  const fd = openSync(path, "r");
  try {
    const buf = new Uint8Array(n);
    let got = 0;
    for (let r = -1; got < n && r !== 0; got += r) r = readSync(fd, buf, got, n - got, got);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}
