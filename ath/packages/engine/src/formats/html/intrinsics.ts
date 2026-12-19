// Ordinary HTML fields and inline assets have separate readers. Only surface and
// selection requests need the original DOM's source locations and UTF-16 byte map.
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, bytesSource } from "@ath/kit/fs.ts";
import { parse } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";
import type { IntrinsicsResult } from "../format.ts";
import { inlineAssets } from "./assets.ts";
import { charsetLabel, selectFirst, sniffCharset } from "./dom.ts";

function fields(text: string) {
  const d = { doc: parse(text, { treeAdapter: adapter }) };
  const facts: Record<string, string> = {};
  const title = selectFirst(d, "title")
    ?.children.filter((c) => c.type === "text")
    .map((c) => c.data)
    .join("")
    .trim();
  if (title) facts.title = title;
  for (const name of ["generator", "description", "author"]) {
    const value = selectFirst(d, `meta[name="${name}"]`)?.attribs.content;
    if (value) facts[name] = value;
  }
  return facts;
}

function readText(src: ByteSource, encoding: string, start: number, end: number) {
  const decoder = new TextDecoder(charsetLabel(encoding), { ignoreBOM: true });
  const parts: string[] = [];
  for (let at = start; at < end; at += 256 * 1024) {
    const n = Math.min(end - at, 256 * 1024);
    const bytes = src.read(at, n);
    if (bytes.length !== n) throw new AthError("CONFLICT", "html: truncated during read");
    parts.push(decoder.decode(bytes, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

export async function htmlIntrinsicsOf(src: ByteSource): Promise<IntrinsicsResult> {
  const encoding = sniffCharset(src.read(0, Math.min(src.size, 2048)));
  const ranges: [number, number][] = [];
  const constituents = await inlineAssets(src, (a, b) => ranges.push([a, b]));
  // Base64 payloads contain no HTML markup. Keep their headers and delimiters,
  // substituting short text only while parsing the standard metadata fields.
  const chunks: string[] = [];
  let start = 0;
  for (const [a, b] of ranges) {
    chunks.push(readText(src, encoding, start, a));
    start = b;
  }
  chunks.push(readText(src, encoding, start, src.size));
  const parseFields = (tag: string) => fields(chunks.map((s, i) => (i === 0 ? s : `ATH${tag}${i}END${s}`)).join(""));
  const facts = parseFields("A");
  // A title or meta value can itself contain the URI or literal marker text.
  // A second parse with equal-length markers distinguishes the two exactly.
  let other: Record<string, string> | undefined;
  if (ranges.length)
    for (const [key, value] of Object.entries(facts)) {
      facts[key] = value.replace(/ATHA(\d+)END/g, (match, id, at) => {
        other ??= parseFields("B");
        const span = ranges[Number(id) - 1];
        if (!span || !other[key]?.startsWith(`ATHB${id}END`, at)) return match;
        return readText(src, encoding, ...span);
      });
    }
  return { encoding, facts, constituents };
}

export const htmlIntrinsics = (bytes: Uint8Array) => htmlIntrinsicsOf(bytesSource(bytes));
