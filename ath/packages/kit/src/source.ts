// A verified source holds the same file descriptor from hashing through the last read.
// Its owner closes it in finally. No range, even a small one, bypasses complete verification.
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AthError } from "./errors.ts";
import { type ByteSource, fsyncDir, oneBuffer, tempBeside } from "./fs.ts";
import { blake3Stream } from "./hash.ts";

export interface Source extends ByteSource {
  close(): void;
}
export type Sink = (chunk: Uint8Array) => void;
const chunk = 1024 * 1024;
function range(size: number, at: number, length: number) {
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(length) || at < 0 || length < 0 || at > size - length)
    throw new AthError("CONFLICT", "read outside verified source");
}
export function readAll(s: ByteSource) {
  if (s.size > oneBuffer.most)
    throw new AthError(
      "CONFLICT",
      `source is ${s.size} bytes, past the ${oneBuffer.most} one buffer holds; select a byte range or stream to a file`,
    );
  return s.read(0, s.size);
}

export async function openVerifiedFile(path: string, hash: string, signal?: AbortSignal): Promise<Source> {
  signal?.throwIfAborted();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      closeSync(fd);
    }
  };
  try {
    const initial = fstatSync(fd, { bigint: true });
    const size = Number(initial.size);
    if (!initial.isFile() || !Number.isSafeInteger(size)) throw new AthError("CONFLICT", "expected a regular file");
    const check = () => {
      signal?.throwIfAborted();
      if (closed) throw new AthError("CONFLICT", "source already closed");
      const s = fstatSync(fd, { bigint: true });
      if (s.size !== initial.size || s.mtimeNs !== initial.mtimeNs || s.ctimeNs !== initial.ctimeNs)
        throw new AthError("CONFLICT", "source changed during verification or read");
    };
    const fill = (position: number, out: Uint8Array) => {
      let n = 0;
      while (n < out.length) {
        const got = readSync(fd, out, n, out.length - n, position + n);
        if (!got) throw new AthError("CONFLICT", "source truncated during read");
        n += got;
      }
      return out;
    };
    const h = await blake3Stream();
    const scratch = new Uint8Array(Math.min(size, chunk));
    for (let at = 0; at < size; at += chunk) {
      signal?.throwIfAborted();
      h.update(fill(at, scratch.subarray(0, Math.min(chunk, size - at))));
      if (at && at % (16 * chunk) === 0) await new Promise<void>((done) => setImmediate(done));
    }
    check();
    if (h.digest() !== hash) throw new AthError("CONFLICT", "its copy does not verify");
    return {
      size,
      close,
      read(at, length) {
        range(size, at, length);
        check();
        const body = fill(at, new Uint8Array(length));
        check();
        return body;
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}

function append(fd: number, bytes: Uint8Array) {
  for (let at = 0; at < bytes.length; ) {
    const n = writeSync(fd, bytes, at, bytes.length - at);
    if (!n) throw new AthError("EXTERNAL", "short write of verified source");
    at += n;
  }
}

/** Write exactly one range, or the whole source. A late failure leaves the destination alone. */
export function writeRange(path: string, source: ByteSource, start = 0, end = source.size) {
  range(source.size, start, end - start);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempBeside(path);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      for (let at = start; at < end; at += chunk) {
        const n = Math.min(chunk, end - at);
        const bytes = source.read(at, n);
        if (bytes.length !== n) throw new AthError("CONFLICT", "unexpected end of source");
        append(fd, bytes);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    fsyncDir(dirname(path));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// Only private, verified spools can be handed directly to a file-based transfer.
// The recipient must verify the candidate after copying and before publication.
const spools = new WeakMap<Source, string>();
export async function withTransferFile<T>(source: Source, transfer: (file: string) => Promise<T>): Promise<T> {
  const path = spools.get(source);
  if (path) {
    source.read(0, 0);
    return transfer(path);
  }
  const dir = mkdtempSync(join(tmpdir(), "ath-transfer-"));
  try {
    const file = join(dir, "payload");
    writeRange(file, source);
    return await transfer(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A decoded member or remote stream is private until the full digest, including its last chunk, verifies. */
export async function spoolVerified(hash: string, produce: (sink: Sink) => Promise<boolean>, signal?: AbortSignal): Promise<Source | null> {
  signal?.throwIfAborted();
  const folder = mkdtempSync(join(tmpdir(), "ath-verified-"));
  const path = join(folder, "source");
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  let retained = false;
  try {
    const stat = statfsSync(folder);
    const max = stat.bavail * stat.bsize;
    let written = 0;
    const fd = openSync(path, "wx", 0o600);
    try {
      const found = await produce((bytes) => {
        signal?.throwIfAborted();
        written += bytes.length;
        if (written > max) throw new AthError("EXTERNAL", "insufficient scratch space for a verified source");
        append(fd, bytes);
      });
      if (!found) return null;
    } finally {
      closeSync(fd);
    }
    const source = await openVerifiedFile(path, hash, signal);
    retained = true;
    let released = false;
    const handle: Source = {
      ...source,
      close() {
        if (released) return;
        released = true;
        spools.delete(handle);
        try {
          source.close();
        } finally {
          cleanup();
        }
      },
    };
    spools.set(handle, path);
    return handle;
  } finally {
    if (!retained) cleanup();
  }
}
