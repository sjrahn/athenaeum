import type { ByteSource } from "@ath/kit/fs.ts";
// index.ts — the formats the tooling registers (spec §10.4.3), each with its class, its axes and which are physical,
// its surface or hint ops, its container role and its intrinsics op; importing it registers them and the surface
// and hint ops. `intrinsicsOf` is a record's `intrinsics` (§8.2.1): the op, mime, size, encoding for text, the
// format's facts, then its constituents.
import { bytesSource, fileSource, oneBuffer } from "@ath/kit/fs.ts";
import { csvIntrinsics } from "./csv/intrinsics.ts";
import "./csv/parse.ts";
import { AthError } from "@ath/kit/errors.ts";
import type { Source } from "@ath/kit/source.ts";
import { epubFromSource, epubIntrinsics } from "./epub/intrinsics.ts";
import {
  type Constituent,
  constituentEntry,
  type Format,
  formatOf,
  type IntrinsicsResult,
  intrinsicsOp,
  type J,
  registerFormat,
  textEncoding,
  textEncodingOf,
} from "./format.ts";
import { inlineAssets } from "./html/assets.ts";
import { htmlIntrinsics, htmlIntrinsicsOf } from "./html/intrinsics.ts";
import "./html/text.ts";
import { rasterIntrinsics } from "./image/image.ts";
import { mboxIntrinsics, messageIntrinsics } from "./mail/intrinsics.ts";
import { mboxOf } from "./mail/window.ts";
import "./mail/text.ts";
import { mediaFromSource, mediaIntrinsics } from "./media/media.ts";
import { pdfIntrinsics } from "./pdf/intrinsics.ts";
import { sniffMime, zipKindFrom } from "./sniff.ts";
import { zipNames } from "./zip/roster.ts";
import "./json/json.ts";
import "./markdown/markdown.ts";
import "./media/hints.ts";
import "./package/text.ts";
import "./pdf/words.ts";
import "./text/text.ts";
import "./vcard/vcard.ts";
import "./yaml/yaml.ts";
import { ooxmlFromSource, ooxmlIntrinsics, zipIntrinsics, zipIntrinsicsOf } from "./zip/intrinsics.ts";

export { type Hint, hintAt, type Op, opNamed, opNames, opProblem, Parses, parseOpRef, surfaceAt, type Unit } from "./ops.ts";

const text = (b: Uint8Array) => ({ facts: {}, encoding: textEncoding(b) });
const textFromSource = async (s: ByteSource) => ({ facts: {}, encoding: textEncodingOf(s) });
const OOXML = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];
const RASTERS = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/tiff",
  "image/heic",
  "image/avif",
  "image/x-icon",
  "image/x-sony-arw",
  "image/x-adobe-dng",
];
const MEDIA = [
  "video/mp4",
  "video/quicktime",
  "video/3gpp",
  "audio/mp4",
  "audio/mpeg",
  "audio/aac",
  "audio/opus",
  "audio/wav",
  "audio/flac",
  "audio/x-caf",
  "audio/ogg",
  "video/webm",
  "video/av1",
  "video/x-ivf",
  "video/h264",
  "video/hevc",
];

const FORMATS: Format[] = [
  {
    name: "pdf",
    mimes: ["application/pdf"],
    class: "rendered",
    axes: ["page", "bbox"],
    physical: ["page"],
    ops: ["pdf.words@1"],
    container: null,
    version: 1,
    intrinsics: pdfIntrinsics,
  },
  {
    name: "html",
    mimes: ["text/html", "application/xhtml+xml"],
    class: "rendered",
    axes: ["bytes"],
    physical: [],
    ops: ["html.text@1", "html.attr@1"],
    container: "assets",
    version: 5,
    intrinsics: htmlIntrinsics,
    fromSource: htmlIntrinsicsOf,
  },
  {
    name: "image",
    mimes: RASTERS,
    class: "rendered",
    axes: ["bbox"],
    physical: [],
    ops: [],
    container: null,
    version: 1,
    intrinsics: rasterIntrinsics,
  },
  {
    name: "media",
    mimes: MEDIA,
    class: "rendered",
    axes: ["t", "bbox"],
    physical: [],
    ops: ["audio.speech@1", "media.subtitles@1"],
    container: "parts",
    version: 3,
    intrinsics: mediaIntrinsics,
    fromSource: mediaFromSource,
  },
  {
    name: "epub",
    mimes: ["application/epub+zip"],
    class: "rendered",
    axes: ["path", "bytes"],
    physical: [],
    ops: ["epub.text@1"],
    container: "both",
    version: 5,
    intrinsics: epubIntrinsics,
    fromSource: epubFromSource,
  },
  {
    name: "ooxml",
    mimes: OOXML,
    class: "rendered",
    axes: ["path", "bytes"],
    physical: [],
    ops: ["ooxml.text@1"],
    container: "both",
    version: 5,
    intrinsics: ooxmlIntrinsics,
    fromSource: ooxmlFromSource,
  },
  {
    name: "rfc822",
    mimes: ["message/rfc822"],
    class: "rendered",
    axes: ["path", "bytes"],
    physical: [],
    ops: ["eml.text@1"],
    container: "both",
    version: 5,
    intrinsics: messageIntrinsics,
  },
  {
    name: "csv",
    mimes: ["text/csv", "text/tab-separated-values"],
    class: "structured",
    axes: ["row", "col"],
    physical: ["col"],
    ops: ["csv.parse@1"],
    container: null,
    version: 1,
    intrinsics: csvIntrinsics,
  },
  {
    name: "json",
    mimes: ["application/json", "application/x-ndjson"],
    class: "structured",
    axes: ["bytes"],
    physical: [],
    ops: ["json.text@1"],
    container: null,
    version: 1,
    intrinsics: text,
    fromSource: textFromSource,
  },
  {
    name: "yaml",
    mimes: ["application/yaml"],
    class: "structured",
    axes: ["bytes"],
    physical: [],
    ops: ["yaml.text@1"],
    container: null,
    version: 1,
    intrinsics: text,
    fromSource: textFromSource,
  },
  {
    name: "vcard",
    mimes: ["text/vcard"],
    class: "structured",
    axes: ["bytes"],
    physical: [],
    ops: ["vcard.text@1"],
    container: null,
    version: 1,
    intrinsics: text,
    fromSource: textFromSource,
  },
  {
    name: "markdown",
    mimes: ["text/markdown"],
    class: "structured",
    axes: ["bytes"],
    physical: [],
    ops: ["markdown.text@1"],
    container: null,
    version: 1,
    intrinsics: text,
    fromSource: textFromSource,
  },
  {
    name: "text",
    mimes: ["text/plain"],
    class: "structured",
    axes: ["bytes"],
    physical: [],
    ops: ["text.text@1"],
    container: null,
    version: 1,
    intrinsics: text,
    fromSource: textFromSource,
  },
  {
    name: "mbox",
    mimes: ["application/mbox"],
    class: "structured",
    axes: ["path"],
    physical: [],
    ops: [],
    container: "assets",
    version: 5,
    intrinsics: mboxIntrinsics,
    fromSource: mboxOf,
  },
  {
    name: "zip",
    mimes: ["application/zip"],
    class: "structured",
    axes: ["path"],
    physical: [],
    ops: [],
    container: "assets",
    version: 5,
    intrinsics: zipIntrinsics,
    fromSource: zipIntrinsicsOf,
  },
  { name: "bytes", mimes: [], axes: [], physical: [], ops: [], container: null, version: 1, intrinsics: () => ({ facts: {} }) },
];
for (const f of FORMATS) registerFormat(f);

export interface Projection {
  /** The record's `intrinsics` value. */
  value: J;
  constituents: Constituent[];
  format: Format;
}

/** What the format defines about these bytes (§8.2.1, §10.2): the record's `intrinsics` and the constituents. */
export async function intrinsicsOf(bytes: Uint8Array, mime: string): Promise<Projection> {
  const format = formatOf(mime);
  return project(format, mime, bytes.length, await format.intrinsics(bytes, mime));
}

/** The projection of an artifact too large to read whole, from its file: by its format's reader over bytes read by
 * offset where it has one, from mime and size alone where the format defines nothing more (§10.4.4); null where the
 * format's reader takes its bytes whole. */
export async function intrinsicsOfFile(path: string, size: number, mime: string): Promise<Projection | null> {
  return intrinsicsOfSource(fileSource(path, size), mime);
}

export async function intrinsicsOfSource(source: ByteSource, mime: string): Promise<Projection | null> {
  const size = source.size;
  const format = formatOf(mime);
  if (format.name === "bytes") return { value: { op: intrinsicsOp(format), mime, bytes: size }, constituents: [], format };
  if (!format.fromSource) return null;
  const result = await format.fromSource(source, mime);
  return result ? project(format, mime, size, result) : null;
}

const PEEK = 64 * 1024;
const MOST_DEPTH = 32;
const MOST_ENTRIES = 1_000_000;
const MOST_DECODED = 2 ** 40;

interface Expanded {
  parts: J[];
  count: number;
}
interface Walk {
  seen: Map<string, Expanded>;
  decoded: number;
  entries: number;
}

function spend(walk: Walk, count: number, bytes = 0) {
  walk.entries += count;
  walk.decoded += bytes;
  if (walk.entries > MOST_ENTRIES || walk.decoded > MOST_DECODED)
    throw new AthError("CONFLICT", "container: nested expansion exceeds reader limit");
}

/** An asset can contain parts alone, including the tracks of an embedded recording. Never open members
 * by pathname. A nested source remains available until its children have been read, then is closed. */
async function nest(cs: Constituent[], above: ReadonlySet<string>, walk: Walk): Promise<void> {
  spend(walk, cs.length);
  for (const c of cs) {
    if (c.kind !== "asset" || above.has(c.blake3)) continue;
    let source: Source | undefined;
    try {
      let mime: string;
      let peek: Uint8Array;
      try {
        peek = c.head ? c.head(PEEK) : c.read().subarray(0, PEEK);
        mime = sniffMime(peek, c.name);
      } catch {
        continue;
      }
      const f = formatOf(mime);
      if (!f.container) continue;
      if (above.size >= MOST_DEPTH) throw new AthError("CONFLICT", "container: nesting depth exceeds reader limit");
      const key = `${c.blake3}/${mime}`;
      const cached = walk.seen.get(key);
      if (cached) {
        spend(walk, cached.count);
        if (cached.parts.length) c.constituents = cached.parts;
        continue;
      }
      spend(walk, 0, c.size ?? 0);
      let own: Constituent[];
      try {
        let projection: IntrinsicsResult | null = null;
        if (f.name === "html") {
          // Only paths and decoded assets survive nesting. Do not build an unused
          // DOM and byte map for a page that can contain gigabytes of inline data.
          if (c.open && (c.size ?? 0) > Math.min(oneBuffer.most, 8 * 1024 * 1024)) source = await c.open();
          projection = { facts: {}, constituents: await inlineAssets(source ?? bytesSource(c.read())) };
        } else if (c.open && f.fromSource && (c.size ?? 0) > Math.min(oneBuffer.most, 8 * 1024 * 1024)) {
          source = await c.open();
          if (mime === "application/zip") mime = zipKindFrom(zipNames(source), peek);
          projection = (await formatOf(mime).fromSource?.(source, mime)) ?? null;
        }
        if (!projection) {
          if ((c.size ?? 0) > oneBuffer.most) continue;
          const bytes = c.read();
          mime = sniffMime(bytes, c.name);
          const inner = formatOf(mime);
          if (!inner.container) continue;
          projection = await inner.intrinsics(bytes, mime);
        }
        own = projection.constituents ?? [];
      } catch (error) {
        // A malformed attachment is still an asset (§10.2.1). A budget or scratch failure must not
        // turn a previously complete projection into a silently truncated one.
        if (error instanceof AthError && /reader limit|scratch space|source changed|truncated during read/.test(error.message)) throw error;
        if (error instanceof Error && "code" in error && ["ENOSPC", "EIO", "EACCES", "EMFILE"].includes(String(error.code))) throw error;
        continue;
      }
      const before = walk.entries;
      await nest(own, new Set([...above, c.blake3]), walk);
      const parts = own.map(constituentEntry);
      walk.seen.set(key, { parts, count: walk.entries - before });
      if (parts.length) c.constituents = parts;
    } finally {
      source?.close();
    }
  }
}

async function project(format: Format, mime: string, size: number, r: IntrinsicsResult, self?: string): Promise<Projection> {
  const constituents = r.constituents ?? [];
  await nest(constituents, new Set(self ? [self] : []), { seen: new Map(), decoded: 0, entries: 0 });
  const value: J = { op: intrinsicsOp(format), mime, bytes: size };
  if (r.encoding) value.encoding = r.encoding;
  Object.assign(value, r.facts);
  if (constituents.length) value.constituents = constituents.map(constituentEntry);
  return { value, constituents, format };
}

export { type Format, formatNamed, formatOf, formats, intrinsicsOp, parseIntrinsicsOp } from "./format.ts";
