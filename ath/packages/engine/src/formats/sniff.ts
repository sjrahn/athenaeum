// sniff.ts — an artifact's mime from its bytes (spec §10.1): a signature where the format has one, never the name; a
// zip told apart by its entries, an ISO base media file by its brand, a message and a mailbox by their header lines,
// JSON by parsing. Where no signature decides, the extension of the name it arrived under may name a text format;
// what nothing names is application/octet-stream.

import { quickTimeWide } from "./media/bmff.ts";
import { vorbisHeader } from "./media/sound.ts";
import { isWebm } from "./media/webm.ts";
import { readCentralDirectory } from "./zip/roster.ts";

const text = (b: Uint8Array, n = 512): string => new TextDecoder("latin1").decode(b.subarray(0, n));

const BRANDS: Record<string, string> = {
  heic: "image/heic",
  heix: "image/heic",
  hevc: "image/heic",
  hevx: "image/heic",
  mif1: "image/heic",
  msf1: "image/heic",
  avif: "image/avif",
  avis: "image/avif",
  "M4A ": "audio/mp4",
  "M4B ": "audio/mp4",
  "qt  ": "video/quicktime",
  "3gp4": "video/3gpp",
  "3gp5": "video/3gpp",
  "3gp6": "video/3gpp",
  "3gp7": "video/3gpp",
  "3ge6": "video/3gpp",
  "3gg6": "video/3gpp",
};

/** A zip's kind from its roster: epub by the OCF mimetype member, OOXML by its parts; else a plain zip. */
function zipKind(b: Uint8Array): string {
  let names: string[];
  try {
    names = readCentralDirectory(b).map((e) => e.path);
  } catch {
    return "application/zip";
  }
  return zipKindFrom(names, b);
}

/** A zip's kind from its entry names and its first bytes, where the OCF mimetype member is stored. */
export function zipKindFrom(names: readonly string[], b: Uint8Array): string {
  if (names.includes("mimetype") && names.includes("META-INF/container.xml")) {
    // the OCF mimetype member is stored first, uncompressed: its content sits right after the local header
    const nameLen = b[26]! | (b[27]! << 8);
    const extraLen = b[28]! | (b[29]! << 8);
    const at = 30 + nameLen + extraLen;
    if (
      text(b.subarray(0, 30 + nameLen), 30 + nameLen).endsWith("mimetype") &&
      text(b.subarray(at, at + 20), 20) === "application/epub+zip"
    )
      return "application/epub+zip";
  }
  if (names.includes("[Content_Types].xml")) {
    if (names.some((n) => n.startsWith("xl/"))) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (names.some((n) => n.startsWith("word/"))) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (names.some((n) => n.startsWith("ppt/"))) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  if (names.includes("Document.xml") && names.includes("GuiDocument.xml")) return "application/x-extension-fcstd";
  return "application/zip";
}

const HEADER_LINE = /^[!-9;-~]+:[ \t]/;
const MAIL_NAMES = new Set([
  "received",
  "from",
  "date",
  "message-id",
  "subject",
  "to",
  "cc",
  "mime-version",
  "return-path",
  "delivered-to",
  "content-type",
  "x-gm-thrid",
]);

/** A message begins with a header block (RFC 5322): every line to the first blank one a header field or its folded
 * continuation, at least two of them fields a message carries. YAML's `key:` alone on a line is no header field. */
function looksLikeMessage(head: string): boolean {
  const lines = head.split(/\r?\n/);
  const block: string[] = [];
  for (const l of lines.slice(0, 200)) {
    if (l === "") break;
    block.push(l);
  }
  if (!block.length || !HEADER_LINE.test(block[0]!)) return false;
  if (!block.every((l) => HEADER_LINE.test(l) || /^[ \t]\S/.test(l))) return false;
  const fields = block.filter((l) => HEADER_LINE.test(l)).map((l) => l.slice(0, l.indexOf(":")).toLowerCase());
  return fields.filter((f) => MAIL_NAMES.has(f)).length >= 2;
}

function looksLikeMbox(head: string): boolean {
  if (!head.startsWith("From ")) return false;
  const second = head.split("\n")[1] ?? "";
  return HEADER_LINE.test(second);
}

function looksLikeJson(b: Uint8Array): "object" | "lines" | null {
  const head = text(b, 64)
    .replace(/^\xef\xbb\xbf/, "")
    .trimStart();
  if (!(head.startsWith("{") || head.startsWith("["))) return null;
  const whole = new TextDecoder("utf-8").decode(b.subarray(0, Math.min(b.length, 4 * 1024 * 1024)));
  if (b.length <= 4 * 1024 * 1024) {
    try {
      JSON.parse(whole);
      return "object";
    } catch {
      // maybe lines
    }
  }
  const first = whole.split("\n", 1)[0] ?? "";
  try {
    JSON.parse(first);
    return whole.includes("\n") ? "lines" : null;
  } catch {
    return null;
  }
}

export function sniffMime(bytes: Uint8Array, name = ""): string {
  const b = bytes;
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const starts = (sig: number[], off = 0) => sig.every((v, i) => b[off + i] === v);
  if (starts([0x25, 0x50, 0x44, 0x46])) return "application/pdf"; // %PDF
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06])) return zipKind(b);
  if (starts([0x1f, 0x8b])) return "application/gzip";
  if (starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a]))
    return ext === "arw" ? "image/x-sony-arw" : ext === "dng" ? "image/x-adobe-dng" : "image/tiff";
  if (starts([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return "application/vnd.rar";
  if (starts([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "application/x-7z-compressed";
  if (starts([0x4d, 0x5a])) return "application/x-msdownload";
  if (starts([0x7f, 0x45, 0x4c, 0x46])) return "application/x-executable";
  if (starts([0x5a, 0x49, 0x4d, 0x04])) return "application/x-openzim";
  if (
    b.length > 12 &&
    b[0] === 0 &&
    b[1] === 0 &&
    b[2] === 0 &&
    b[3]! > 0 &&
    b[3]! < 64 &&
    text(b.subarray(4, 4 + b[3]!), 64).includes("OSMHeader")
  )
    return "application/x-osm+pbf";
  if (isWebm(b)) return "video/webm";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x41, 0x56, 0x45], 8)) return "audio/wav";
  if (starts([0x66, 0x4c, 0x61, 0x43]) && b.length >= 8 && (b[4]! & 127) === 0 && starts([0, 0, 34], 5)) return "audio/flac";
  if (starts([0x63, 0x61, 0x66, 0x66, 0, 1]) && starts([0x64, 0x65, 0x73, 0x63], 8)) return "audio/x-caf";
  if (starts([0x4f, 0x67, 0x67, 0x53])) {
    if (vorbisHeader(b)) return "audio/ogg";
    return text(b.subarray(0, 512), 512).includes("OpusHead") ? "audio/opus" : "application/ogg";
  }
  if (starts([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1]! & 0xf6) === 0xf2)) return "audio/mpeg";
  if (b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return "audio/aac";
  if (starts([0x44, 0x4b, 0x49, 0x46])) return text(b.subarray(8, 12), 4) === "AV01" ? "video/av1" : "video/x-ivf";
  if (starts([0x00, 0x00, 0x01, 0x00]) && b.length > 6 && b[4]! + (b[5]! << 8) <= 64) return "image/x-icon";
  if (starts([0x00, 0x00, 0x00, 0x01]) || starts([0x00, 0x00, 0x01])) {
    // an Annex B elementary stream: the first NAL unit's header says which codec (H.264 types 1–23 in the low five
    // bits; HEVC types in bits 1–6 with the forbidden bit clear)
    const off = starts([0x00, 0x00, 0x00, 0x01]) ? 4 : 3;
    const h = b[off]!;
    // a stream, not any zero-led binary: a second start code follows within the first 4 KB
    let second = false;
    for (let i = off + 1; i < Math.min(b.length - 3, 4096) && !second; i++) second = b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1;
    if ((h & 0x80) === 0 && second) {
      const hevcType = (h >> 1) & 0x3f;
      const hevcTid = (b[off + 1] ?? 0) & 0x07;
      if ([32, 33, 34, 39, 40].includes(hevcType) && hevcTid >= 1 && (h & 0x01) === 0) return "video/hevc";
      const h264Type = h & 0x1f;
      if (h264Type >= 1 && h264Type <= 23) return "video/h264";
    }
  }
  if (quickTimeWide(b)) return "video/quicktime";
  if (b.length >= 12 && starts([0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = text(b.subarray(8, 12), 4);
    return BRANDS[brand] ?? (ext === "m4a" ? "audio/mp4" : ext === "mov" ? "video/quicktime" : "video/mp4");
  }
  const head = text(b, 8192).replace(/^\xef\xbb\xbf/, "");
  const lower = head.trimStart().toLowerCase();
  // a message starts with header lines; it may well mention <html> within its first kilobyte
  if (looksLikeMbox(head)) return "application/mbox";
  if (looksLikeMessage(head)) return "message/rfc822";
  if (/^(<\?xml[^>]*\?>\s*(<!--[\s\S]*?-->\s*)*)?<svg[\s>]/.test(lower) || /^<!doctype svg/.test(lower)) return "image/svg+xml";
  if (
    /^(<!doctype html|<html|<head|<meta |<\?xml[^>]*\?>\s*(<!doctype[^>]*>\s*)?<html)/.test(lower) ||
    /<html[\s>]/.test(lower.slice(0, 1024))
  )
    return "text/html";
  if (lower.startsWith("<?xml")) return "application/xml";
  if (head.startsWith("BEGIN:VCARD")) return "text/vcard";
  if (head.startsWith("BEGIN:VCALENDAR")) return "text/calendar";
  if (head.startsWith("ISO-10303-21;")) return "application/p21";
  if (/^\s*0\r?\nSECTION\r?\n/.test(head)) return "image/vnd.dxf";
  const json = looksLikeJson(b);
  if (json === "object" && !(ext === "jsonl" || ext === "ndjson")) return "application/json";
  if (json === "lines" || ((ext === "jsonl" || ext === "ndjson") && json !== null)) return "application/x-ndjson";
  const byExt: Record<string, string> = {
    csv: "text/csv",
    tsv: "text/tab-separated-values",
    md: "text/markdown",
    yaml: "application/yaml",
    yml: "application/yaml",
    markdown: "text/markdown",
    txt: "text/plain",
    json: "application/json",
    jsonl: "application/x-ndjson",
    ndjson: "application/x-ndjson",
    xml: "application/xml",
    html: "text/html",
    htm: "text/html",
    xhtml: "application/xhtml+xml",
    eml: "message/rfc822",
    mbox: "application/mbox",
    vcf: "text/vcard",
    ics: "text/calendar",
    css: "text/css",
    js: "text/javascript",
    mjs: "text/javascript",
    ts: "text/typescript",
    py: "text/x-python",
    mp4: "video/mp4",
    mov: "video/quicktime",
    mp3: "audio/mpeg",
    opus: "audio/opus",
    m4a: "audio/mp4",
    p21: "application/p21",
    cfg: "text/plain",
    conf: "text/plain",
    log: "text/plain",
    gpx: "application/xml",
    tcx: "application/xml",
    ifc: "application/p21",
    step: "application/p21",
    stp: "application/p21",
  };
  if (byExt[ext]) return byExt[ext]!;
  // text or binary?
  const sample = b.subarray(0, 4096);
  let control = 0;
  for (const c of sample) if (c < 9 || (c > 13 && c < 32)) control++;
  return control > sample.length / 64 ? "application/octet-stream" : "text/plain";
}
