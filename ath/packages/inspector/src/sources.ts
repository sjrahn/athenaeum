// Keep a bounded set of verified, pinned descriptors for repeated seeks. Never turn a request into a file path.
import { type Readable, resolveSource } from "@ath/custody/resolve.ts";
import { htmlAssetTo } from "@ath/engine/formats/html/assets.ts";
import { parseMessage, partBytes } from "@ath/engine/formats/mail/parse.ts";
import { mboxMemberTo } from "@ath/engine/formats/mail/window.ts";
import { zipMemberTo } from "@ath/engine/formats/zip/roster.ts";
import { type Sink, type Source, spoolVerified } from "@ath/kit/source.ts";
import { htmlMime, inferMime, raster, zipMime } from "../web/catalog.js";
import { type Catalogue, full, type ListedMember, localPath, Problem } from "./catalog.ts";

export class Limit {
  running = 0;
  waiters: (() => void)[] = [];
  constructor(
    private capacity: number,
    private maximum = 48,
  ) {}
  async run<T>(f: () => Promise<T>): Promise<T> {
    if (this.running >= this.capacity) {
      if (this.waiters.length >= this.maximum) throw new Problem(503, "The inspector is busy. Try again shortly.");
      await new Promise<void>((done) => this.waiters.push(done));
    } else this.running++;
    try {
      return await f();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.running--;
    }
  }
}

type Open = { src: Source; hash: string; mime: string; origin: string; backing: { store: string; hash: string } };
type Entry = {
  users: number;
  task: Promise<Open>;
  open?: Open;
  controller: AbortController;
  removed?: boolean;
  alarm?: ReturnType<typeof setTimeout>;
};
export type Lease = Open & { release: () => void };

async function extract(src: Pick<Source, "read" | "size">, m: string, path: string, sink: Sink) {
  if (htmlMime(m)) return htmlAssetTo(src, path, sink);
  if (zipMime(m)) return zipMemberTo(src, path, sink);
  if (m === "application/mbox") return mboxMemberTo(src, path, sink);
  if (m === "message/rfc822" && src.size <= 96 * 1024 * 1024) {
    const doc = parseMessage(src.read(0, src.size));
    const part = doc.parts.find((p) => p.path === path);
    if (!part) return false;
    sink(partBytes(doc, part));
    return true;
  }
  throw new Problem(415, "This member requires an Athenaeum reader command.");
}
export class Sources {
  private entries = new Map<string, Entry>();
  private jobs = new Limit(3);
  constructor(
    public cat: Catalogue,
    private capacity = 16,
    private ttl = 90000,
  ) {}
  private drop(key: string, e: Entry) {
    if (this.entries.get(key) === e) this.entries.delete(key);
    clearTimeout(e.alarm);
    e.removed = true;
    if (!e.users) {
      e.controller.abort();
      e.open?.src.close();
    }
  }
  private trim() {
    // Release the oldest idle handles first. A fresh video must survive the HEAD-to-GET handoff.
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.capacity) break;
      if (!e.users) this.drop(k, e);
    }
  }
  close() {
    for (const [key, e] of this.entries) {
      this.drop(key, e);
      e.controller.abort();
      e.open?.src.close();
    }
  }
  private async direct(hash: string, signal: AbortSignal): Promise<Open> {
    const cat = this.cat;
    const { card } = cat.current(hash).row;
    const formats = new Map<string, string>();
    let candidate = false;
    const readers: Readable[] = this.cat.stores.map((s) => ({
      name: s.name,
      id: s.id,
      tags: [],
      async get() {
        return null;
      },
      paths(tree, h) {
        if (tree !== "artifacts" || !full.test(h)) return [];
        const held = cat.rows.get(h)?.card;
        const file = localPath(s, h);
        if (file) candidate = true;
        return file && (!held || file.bytes === held.b) ? [file.path] : [];
      },
    }));
    try {
      const base = cat.stores.findIndex((s) => s.base);
      const { source, trace } = await resolveSource(
        hash,
        {
          stores: base < 0 ? readers : readers.slice(0, base),
          later: base < 0 ? [] : readers.slice(base),
          *containersOf(h) {
            for (const ref of cat.containersOf(h)) {
              signal.throwIfAborted();
              formats.set(ref.container, ref.mime);
              yield ref;
            }
          },
          extractTo: (src, parent, path, sink) => extract(src, formats.get(parent) ?? "", path, sink),
          extract: async () => null,
        },
        "artifacts",
        signal,
      );
      try {
        signal.throwIfAborted();
        this.cat.current(hash);
        if (source.size !== card.b) throw Error();
        let root = trace;
        while (root.within) root = root.within.container;
        const store = root.store!.name;
        return {
          src: source,
          hash,
          mime: card.m,
          origin: trace.within ? `Member · ${store}` : store,
          backing: { store, hash: root.hash },
        };
      } catch (err) {
        source.close();
        throw err;
      }
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof Problem) throw err;
      throw candidate
        ? new Problem(409, "No connected copy passed the size and BLAKE3 checks.")
        : new Problem(404, "The original is unavailable on the connected stores.");
    }
  }
  private async child(h: string, indices: number[], signal: AbortSignal): Promise<Open> {
    let children = this.cat.record(h).doc.intrinsics?.constituents as ListedMember[] | undefined;
    let child: ListedMember | undefined;
    for (const index of indices) {
      child = children?.[index];
      if (!Number.isSafeInteger(index) || index < 0 || !child || !full.test(child.blake3) || typeof child.path !== "string")
        throw new Problem(404, "No such member in the record.");
      children = child.constituents;
    }
    if (!child) throw new Problem(404, "Missing member.");
    const path = child.path;
    let parent: Lease;
    try {
      parent = await this.acquire(h, indices.slice(0, -1), signal);
    } catch (err) {
      if (h !== child.blake3 && this.cat.rows.get(child.blake3)?.card.s) {
        const standalone = child.blake3;
        return this.jobs.run(() => this.direct(standalone, signal));
      }
      throw err;
    }
    try {
      const mime = inferMime(child, parent.mime);
      const source = await spoolVerified(child.blake3, (sink) => extract(parent.src, parent.mime, path, sink), signal);
      if (!source) throw new Problem(404, "The member is absent from the container.");
      return { src: source, hash: child.blake3, mime, origin: "member", backing: parent.backing };
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof Problem) throw err;
      throw new Problem(409, "The decoded member could not be verified.");
    } finally {
      parent.release();
    }
  }
  async acquire(h: string, indices: number[] = [], signal?: AbortSignal): Promise<Lease> {
    signal?.throwIfAborted();
    if (indices.length > 32) throw new Problem(400, "Container depth exceeds the reader limit.");
    const { card } = this.cat.current(h).row;
    const key = `${this.cat.revision}/${card.sum}/${h}/${indices.join(".")}`;
    let e = this.entries.get(key);
    if (e?.open) {
      try {
        e.open.src.read(0, 0);
        const backing = e.open.backing;
        if (!this.cat.stores.some((s) => s.name === backing.store && localPath(s, backing.hash))) throw Error();
      } catch {
        this.drop(key, e);
        e = undefined;
      }
    }
    if (!e) {
      const controller = new AbortController();
      const task = indices.length ? this.child(h, indices, controller.signal) : this.jobs.run(() => this.direct(h, controller.signal));
      e = { task, controller, users: 0 };
      const slot = e;
      task.then(
        (open) => {
          slot.open = open;
          if (slot.removed && !slot.users) open.src.close();
        },
        () => this.drop(key, slot),
      );
    }
    const entry = e;
    clearTimeout(entry.alarm);
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.users++;
    this.trim();
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", release);
      if (--entry.users) return;
      if (!entry.open || entry.removed) this.drop(key, entry);
      else {
        entry.alarm = setTimeout(() => this.drop(key, entry), this.ttl);
        entry.alarm.unref?.();
        this.trim();
      }
    };
    signal?.addEventListener("abort", release, { once: true });
    try {
      const open = await entry.task;
      signal?.throwIfAborted();
      this.cat.current(h);
      return { ...open, release };
    } catch (err) {
      release();
      throw err;
    }
  }
}

export function interval(input: string | null, size: number) {
  if (input === null) return { start: 0, end: size, partial: false };
  const m = /^bytes=(\d*)-(\d*)$/i.exec(input.trim());
  if (!m || (!m[1] && !m[2]) || !size) return null;
  const a = Number(m[1]),
    b = Number(m[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
  const start = m[1] ? a : Math.max(0, size - b);
  const end = m[1] && m[2] ? Math.min(b + 1, size) : size;
  return start < end ? { start, end, partial: true } : null;
}
// Only passive raster and native audiovisual formats are navigable. Everything else is an attachment.
const safeMedia =
  /^(?:video\/(?:mp4|webm|quicktime|ogg|x-m4v|mpeg|3gpp|3gpp2)|audio\/(?:mpeg|mp3|mp4|wav|x-wav|aac|flac|webm|ogg|opus|x-m4a))$/i;
export function original(req: Request, lease: Lease, download = false) {
  const { src, hash, mime, origin, release } = lease;
  const etag = `"b3-${hash}"`;
  const target = req.headers.get("if-range");
  const range = interval(!target || target === etag ? req.headers.get("range") : null, src.size);
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    ETag: etag,
    "X-Athenaeum-Digest": hash,
    "X-Athenaeum-Source": encodeURIComponent(origin),
    "Cache-Control": "private, no-store, no-transform",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  if (!range) {
    release();
    headers.set("Content-Range", `bytes */${src.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end, partial } = range,
    status = partial ? 206 : 200;
  if (partial) headers.set("Content-Range", `bytes ${start}-${end - 1}/${src.size}`);
  headers.set("Content-Length", String(end - start));
  const inline = !download && (raster(mime) || safeMedia.test(mime));
  headers.set("Content-Type", inline ? mime : "application/octet-stream");
  if (!inline) headers.set("Content-Disposition", "attachment");
  if (req.method === "HEAD" || start === end) {
    release();
    return new Response(null, { status, headers });
  }
  let pos = start;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      try {
        req.signal.throwIfAborted();
        const len = Math.min(256 * 1024, end - pos);
        const chunk = src.read(pos, len);
        controller.enqueue(chunk);
        pos += len;
        if (pos === end) {
          controller.close();
          release();
        }
      } catch (err) {
        controller.error(err);
        release();
      }
    },
    cancel() {
      release();
    },
  });
  return new Response(body, { status, headers });
}
