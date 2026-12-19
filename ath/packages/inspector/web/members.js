// Slice a verified member out of a local container. Never unpack paths to the filesystem.

import { canonicalAt, encodePath } from "@ath/engine/address/address.ts";
import { separators, unstuff } from "@ath/engine/formats/mail/mbox.ts";
import { parseMessage, partBytes } from "@ath/engine/formats/mail/parse.ts";
import { Inflate } from "../vendor/fflate.module.js";
import zstdBinary from "../vendor/zstd-wasm.js";
import { basename, htmlMime, inferMime, movie, zipMime } from "./catalog.js";
import { checkFile, read64 } from "./shelf.js";

const MiB = 1048576;
const decoder = new TextDecoder("utf-8");
function requireValue(ok, msg = "Cannot open this member. The archive layout is inconsistent.") {
  if (!ok) throw Error(msg);
}
export const range = async (f, a = 0, b = f.size) => new Uint8Array(await f.slice(a, b).arrayBuffer());
async function view(file, start, size) {
  requireValue(Number.isSafeInteger(start) && Number.isSafeInteger(size) && start >= 0 && size >= 0 && start + size <= file.size);
  return new DataView(await file.slice(start, start + size).arrayBuffer());
}
const u16 = (v, p) => v.getUint16(p, true),
  u32 = (v, p) => v.getUint32(p, true);
function u64(v, p) {
  const n = Number(v.getBigUint64(p, true));
  requireValue(Number.isSafeInteger(n));
  return n;
}
// ZIP method 93. Never allocate a decoder output from an untrusted frame header.
// The caller supplies the length from the bounded directory entry and checks the decoded member digest.
let zstd;
async function decompressZstd(file, size, signal) {
  requireValue(size <= 256 * MiB && file.size <= 256 * MiB, "This Zstandard entry exceeds the browser limit. Use the native reader.");
  const input = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted?.();
  zstd ??= WebAssembly.instantiate(read64(zstdBinary), { env: { emscripten_notify_memory_growth() {} } });
  const {
    instance: { exports: m },
  } = await zstd;
  const src = m.malloc(Math.max(1, input.length)),
    dst = m.malloc(Math.max(1, size));
  try {
    requireValue(src && dst, "Not enough memory to unpack this Zstandard entry.");
    new Uint8Array(m.memory.buffer, src, input.length).set(input);
    const written = m.ZSTD_decompress(dst, size, src, input.length);
    requireValue(!m.ZSTD_isError(written) && written === size, "Invalid or incomplete Zstandard entry.");
    return new Uint8Array(m.memory.buffer, dst, size).slice();
  } finally {
    if (src) m.free(src);
    if (dst) m.free(dst);
  }
}
const max = 0xffffffff;
async function directory(f) {
  const n = Math.min(f.size, 65557),
    base = f.size - n,
    tail = await view(f, base, n);
  let p = n - 22;
  for (; p >= 0; p--) if (u32(tail, p) === 0x06054b50 && p + 22 + u16(tail, p + 20) === n) break;
  requireValue(p >= 0 && u16(tail, p + 4) === 0 && u16(tail, p + 6) === 0);
  let count = u16(tail, p + 10),
    size = u32(tail, p + 12),
    start = u32(tail, p + 16);
  if (count === 65535 || size === max || start === max) {
    const loc = await view(f, base + p - 20, 20);
    requireValue(u32(loc, 0) === 0x07064b50 && u32(loc, 16) === 1);
    const end = await view(f, u64(loc, 8), 56);
    requireValue(u32(end, 0) === 0x06064b50);
    count = u64(end, 32);
    size = u64(end, 40);
    start = u64(end, 48);
  }
  requireValue(
    count <= 1_000_000 && size <= 96 * MiB && size >= count * 46 && size + start <= base + p,
    "The ZIP directory is too large or invalid. Use the reader command for this selection.",
  );
  return { count, start, bytes: await view(f, start, size) };
}
function zipEntry({ count, start, bytes: v }, path) {
  const decoder = new TextDecoder(),
    latin = new TextDecoder("latin1");
  let found;
  for (let p = 0, i = 0; i < count; i++) {
    requireValue(p + 46 <= v.byteLength && u32(v, p) === 0x02014b50);
    const flags = u16(v, p + 8),
      len = u16(v, p + 28),
      ex = u16(v, p + 30),
      comment = u16(v, p + 32);
    const q = p + 46 + len,
      stop = q + ex;
    requireValue(stop + comment <= v.byteLength);
    const name = (flags & 2048 ? decoder : latin).decode(new Uint8Array(v.buffer, p + 46, len));
    if (name === path) {
      requireValue(!found && !name.endsWith("/"), "The member path is ambiguous.");
      let pos = u32(v, p + 42),
        clen = u32(v, p + 20),
        size = u32(v, p + 24);
      if (pos === max || clen === max || size === max) {
        let j = q;
        while (j + 4 <= stop && u16(v, j) !== 1) j += 4 + u16(v, j + 2);
        requireValue(j + 4 <= stop && u16(v, j) === 1);
        let ptr = j + 4,
          end = ptr + u16(v, j + 2);
        requireValue(end <= stop);
        const take = () => {
          ptr += 8;
          requireValue(ptr <= end);
          return u64(v, ptr - 8);
        };
        if (size === max) size = take();
        if (clen === max) clen = take();
        if (pos === max) pos = take();
      }
      found = { pos, clen, size, start, flags, method: u16(v, p + 10), crc: u32(v, p + 16) };
    }
    p = stop + comment;
  }
  requireValue(!!found, "This path is absent from the selected ZIP.");
  return found;
}
async function zipFile(f, path, m, signal) {
  const { pos, clen, size, start, flags, method, crc } = zipEntry(await directory(f), path);
  requireValue(!(flags & 1), "Encrypted ZIP members require a separate local reader.");
  requireValue(pos + 30 + clen <= start && size <= Math.max(64 * MiB, clen * 4096), "The archive exceeds the safe extraction bounds.");
  const h = await view(f, pos, 30);
  requireValue(
    u32(h, 0) === 0x04034b50 && u16(h, 8) === method && !(u16(h, 6) & 1) && !((u16(h, 6) ^ flags) & 8) && (flags & 8 || u32(h, 14) === crc),
  );
  const len = u16(h, 26),
    dt = pos + 30 + len + u16(h, 28);
  const name = new TextDecoder(flags & 2048 ? "utf-8" : "latin1").decode(await range(f, pos + 30, pos + 30 + len));
  requireValue(name === path && dt + clen <= start);
  if (method === 0) {
    requireValue(clen === size);
    return f.slice(dt, dt + size, m);
  }
  if (method === 93) return new Blob([await decompressZstd(f.slice(dt, dt + clen), size, signal)], { type: m });
  requireValue(method === 8, "This ZIP compression method requires the native reader. Copy the command from the address menu.");
  requireValue(size <= 1.5 * 1024 * MiB, "This compressed member exceeds the 1.5 GiB browser limit. Use the reader command.");
  const compressed = f.slice(dt, dt + clen);
  let n = 0,
    parts = [];
  const push = (b) => {
    n += b.byteLength;
    requireValue(n <= size);
    parts.push(b);
  };
  let decoder;
  if (typeof DecompressionStream !== "undefined")
    try {
      decoder = new DecompressionStream("deflate-raw");
    } catch {}
  if (decoder && compressed.stream) {
    const stream = compressed.stream().pipeThrough(decoder).getReader();
    try {
      while (true) {
        signal?.throwIfAborted?.();
        const { value, done } = await stream.read();
        if (done) break;
        push(value);
      }
    } finally {
      await stream.cancel().catch(() => {});
    }
  } else {
    const dec = new Inflate((b) => push(b));
    for (let i = 0; i < clen; i += 16384) {
      signal?.throwIfAborted?.();
      const end = Math.min(clen, i + 16384);
      dec.push(await range(compressed, i, end), end === clen);
    }
  }
  requireValue(n === size, "The member ended early.");
  return new Blob(parts, { type: m });
}
async function inline(f, path, m, signal) {
  const match = /^(\d+)-(\d+)$/.exec(path);
  requireValue(match, "This is not a data URI route.");
  const [a, b] = match.slice(1).map(Number);
  requireValue(a < b && b <= f.size && b - a <= 1.8 * 1024 * MiB);
  const header = decoder.decode(await range(f, a, Math.min(b, a + 4096)));
  const comma = header.indexOf(",");
  requireValue(/^data:/i.test(header) && comma > 0);
  const start = a + comma + 1,
    is64 = /;base64$/i.test(header.slice(0, comma));
  if (!is64) {
    requireValue(b - a <= 64 * MiB, "Use the native reader for this large percent-encoded asset.");
    const src = new TextDecoder("latin1").decode(await range(f, start, b));
    const decoded = decodeURIComponent(src);
    return new Blob([Uint8Array.from(decoded, (c) => c.charCodeAt(0) & 255)], { type: m });
  }
  const parts = [];
  let rest = "";
  for (let i = start; i < b; i += 2 * MiB) {
    signal?.throwIfAborted?.();
    const end = Math.min(b, i + 2 * MiB);
    const t = rest + decoder.decode(await range(f, i, end));
    const last = t.lastIndexOf("%"),
      cut = last >= 0 && last + 3 > t.length && end < b ? last : t.length;
    let body = t.slice(0, cut);
    if (body.includes("%")) body = decodeURIComponent(body);
    body = body
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .replace(/[^a-z0-9+/=]/gi, "");
    const size = end === b ? body.length : body.length - (body.length % 4);
    rest = body.slice(size) + t.slice(cut);
    parts.push(read64(body.slice(0, size)));
  }
  return new Blob(parts, { type: m });
}
async function mail(f, path, m, box) {
  requireValue(f.size < 192 * MiB, "This mailbox is too large for in-browser extraction. Use the reader command.");
  const b = await range(f);
  if (box) {
    const sep = separators(b),
      k = Number(path) - 1;
    requireValue(Number.isSafeInteger(k) && k >= 0 && k < sep.length);
    const start = b.indexOf(10, sep[k]) + 1;
    let end = sep[k + 1] ?? b.length;
    if (k + 1 < sep.length) {
      if (end > start && b[end - 1] === 10) end--;
      if (end > start && b[end - 1] === 13) end--;
    }
    return new Blob([unstuff(b.subarray(start, end))], { type: "message/rfc822" });
  }
  const doc = parseMessage(b),
    part = doc.parts.find((v) => v.path === path);
  requireValue(part, "This attachment is not in the selected email.");
  return new Blob([partBytes(doc, part)], { type: m });
}
export async function sniff(f, guess) {
  const b = await range(f, 0, 64),
    hex = new TextDecoder("latin1").decode(b);
  if (b[0] === 80 && b[1] === 75 && b[2] === 3 && b[3] === 4 && !zipMime(guess)) return "application/zip";
  if (/^%PDF-/.test(hex)) return "application/pdf";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (b[0] === 137 && hex.slice(1, 4) === "PNG") return "image/png";
  if (hex.slice(4, 8) === "ftyp" && !movie(guess) && !/^image/.test(guess)) return "video/mp4";
  if (/^\s*(?:<!doctype\s+html|<html)/i.test(hex)) return "text/html";
  return guess;
}
export async function openMember(parent, entry, signal) {
  const f = parent.file,
    path = entry.path,
    m = inferMime(entry, parent.m);
  if (!f) throw Error("Connect the store containing the parent file to open this member.");
  let file;
  if (zipMime(parent.m)) file = await zipFile(f, path, m, signal);
  else if (htmlMime(parent.m)) file = await inline(f, path, m, signal);
  else if (["application/mbox", "message/rfc822"].includes(parent.m)) file = await mail(f, path, m, parent.m === "application/mbox");
  else throw Error("Use the reader command to export this part.");
  await checkFile(file, entry.blake3, signal);
  const mime = await sniff(file, m);
  return { file: file.slice(0, file.size, mime), verified: true, origin: "Extracted member", m: mime };
}
export function nodeTitle(c, m, idx = 0) {
  const k = c.intrinsics || {};
  if (k.type) return `${k.type[0].toUpperCase() + k.type.slice(1)} track ${c.path}`;
  if (c.filename) return basename(c.filename);
  if (/^\d+-\d+$/.test(c.path))
    return `${m.startsWith("image/") ? "Image" : m.startsWith("font/") ? "Font" : m.split("/").pop()?.toUpperCase() || "Asset"} ${idx + 1}`;
  if (m === "message/rfc822" && /^\d+$/.test(c.path)) return `Message ${c.path}`;
  return basename(c.path) || c.path;
}
export function buildTree(root, doc) {
  const top = {
    h: root.h,
    m: root.m,
    t: root.title,
    intr: doc.intrinsics,
    depth: 0,
    k: -1,
    nodes: [],
    parent: null,
    c: null,
  };
  const nodes = [];
  function add(parent, list) {
    if (!list?.length) return;
    if (parent.depth > 48) throw Error("Too many levels");
    for (let j = 0; j < list.length; j++) {
      const c = list[j],
        m = inferMime(c, parent.m);
      const node = {
        h: c.blake3,
        m,
        t: nodeTitle(c, m, j),
        idx: j,
        c,
        k: nodes.length,
        nodes: [],
        parent,
        depth: parent.depth + 1,
        intr: c.intrinsics || {},
      };
      nodes.push(node);
      parent.nodes.push(node);
      add(node, c.constituents);
    }
  }
  add(top, doc.intrinsics.constituents);
  return { top, nodes };
}
export function route(node, at = "whole", direct = false) {
  const parent = node.parent;
  const path = node.c?.path;
  if (!parent || (direct && node.c.kind === "asset")) return `ath://${node.h}${at === "whole" ? "" : `?${canonicalAt(at)}`}`;
  if (node.c.kind === "asset" && at !== "whole") return `ath://${node.h}?${canonicalAt(at)}`;
  return `ath://${parent.h}?${canonicalAt(`path=${encodePath(path)}${at === "whole" ? "" : `&${at}`}`)}`;
}
export function chain(n) {
  const list = [];
  while (n) {
    list.push(n);
    n = n.parent;
  }
  return list.reverse();
}
