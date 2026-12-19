import { delimiterFor, parseCsv } from "@ath/engine/formats/csv/parse.ts";
import { byteMap, charsetLabel } from "@ath/engine/formats/html/dom.ts";
import { parseJson } from "@ath/engine/formats/json/json.ts";
import { decodeCharset, decodeEncodedWords, header, isBodyPart, leaves, parseMessage, partBytes } from "@ath/engine/formats/mail/parse.ts";
import { parseMarkdown } from "@ath/engine/formats/markdown/markdown.ts";
import { parseVcard } from "@ath/engine/formats/vcard/vcard.ts";
import { article, htmlSkeleton } from "./article.js";
import { htmlMime, tableMime } from "./catalog.js";
import { range } from "./members.js";

function mdblocks(doc) {
  const out = [];
  function blocks(list) {
    for (const n of list) {
      const role =
        n.kind === "heading"
          ? `h${n.level}`
          : n.kind === "list-item"
            ? "li"
            : n.kind === "quote"
              ? "blockquote"
              : n.kind === "code"
                ? "pre"
                : n.kind === "paragraph"
                  ? "p"
                  : n.kind;
      if (n.children?.length) blocks(n.children);
      else out.push([role, n.start, n.end, n.text]);
    }
  }
  blocks(doc.blocks);
  return out;
}
function jsonBlocks(doc) {
  const out = [];
  function append(n, name, depth) {
    if (out.length >= 15000) return;
    if (n.children) {
      out.push([n.kind, n.start, n.end, `${n.children.length} ${n.kind === "array" ? "items" : "properties"}`, name, depth]);
      if (depth < 50)
        n.children.forEach(({ key, node }, j) => {
          append(node, key ?? String(j), depth + 1);
        });
    } else out.push([n.kind, n.start, n.end, n.text ?? n.kind, name, depth]);
  }
  doc.roots.forEach((r, i) => {
    append(r, doc.roots.length > 1 ? `Line ${i + 1}` : "Root", 0);
  });
  return out;
}
export function lineBlocks(b, base = 0, encoding = "utf-8") {
  const rows = [],
    decoder = new TextDecoder(charsetLabel(encoding), { ignoreBOM: true });
  for (let start = 0; start < b.length && rows.length < 30000; ) {
    let end = b.indexOf(10, start);
    if (end < 0) end = b.length;
    if (end > start) {
      const stop = b[end - 1] === 13 ? end - 1 : end;
      const s = decoder.decode(b.subarray(start, stop));
      if (s.trim()) rows.push(["line", start + base, stop + base, s]);
    }
    start = end + 1;
  }
  return rows;
}
export function parseText(bytes, m, encoding = "utf-8", base = 0) {
  const view = { blocks: [], exact: true };
  try {
    if (tableMime(m)) {
      const { rows, cols } = parseCsv(bytes, delimiterFor(m));
      return { ...view, table: rows, cols, kind: "table" };
    }
    if (m === "text/markdown") {
      view.blocks = mdblocks(parseMarkdown(bytes));
      view.kind = "markdown";
    } else if (m === "application/json" || m === "application/x-ndjson") {
      view.blocks = jsonBlocks(parseJson(bytes, m === "application/x-ndjson"));
      view.kind = "json";
    } else if (m === "text/vcard") {
      view.blocks = parseVcard(bytes).lines.map((l) => ["property", l.start, l.end, l.raw, l.name, 0]);
      view.kind = "json";
    } else return { ...view, blocks: lineBlocks(bytes, base, encoding), kind: "lines" };
    if (base)
      for (const b of view.blocks) {
        b[1] += base;
        b[2] += base;
      }
  } catch {
    return { ...view, blocks: lineBlocks(bytes, base, encoding), kind: "lines", fallback: true };
  }
  return view;
}
export async function textPreview(file, m, intr = {}, sample = {}, from = 0) {
  if (!file) return { ...sample, blocks: sample.blocks ?? [], kind: htmlMime(m) ? "html" : "lines", excerpt: true };
  if (htmlMime(m)) {
    const visible = await htmlSkeleton((a, b) => range(file, a, b), file.size, intr);
    const result = article(visible, intr);
    return {
      blocks: result.rows,
      kind: "html",
      title: result.title,
      exact: result.exact,
      limited: result.limited,
      pictures: result.pictures,
    };
  }
  if (m === "message/rfc822") {
    if (file.size > 80 * 1024 * 1024) throw Error("This email is too large to parse here. Use a byte selection.");
    const doc = parseMessage(await range(file)),
      labels = {};
    for (const k of ["From", "To", "Date", "Subject"]) labels[k] = decodeEncodedWords(header(doc.root.headers, k) || "");
    const list = leaves(doc),
      body = list.find(isBodyPart) || list.find((p) => p.mime === "text/html" && p.disposition !== "attachment");
    const text = body ? decodeCharset(partBytes(doc, body), body.charset) : "";
    const blocks =
      body?.mime === "text/html"
        ? article({ out: new TextEncoder().encode(text), delta: [] }, { encoding: "utf-8" }).rows.map((b) => [b[0], null, null, b[3]])
        : text
            .split(/\r?\n/)
            .filter((s) => s.trim())
            .slice(0, 5000)
            .map((s) => ["p", null, null, s]);
    return { kind: "mail", exact: false, labels, blocks, title: labels.Subject };
  }
  const chunkSize = m === "application/x-ndjson" ? 262144 : 4194304;
  const stop = Math.min(file.size, from + chunkSize);
  let b = await range(file, from, stop);
  if (stop < file.size) {
    const last = b.lastIndexOf(10);
    if (last > 0) b = b.subarray(0, last + 1);
  }
  const view = parseText(b, m, intr.encoding, from);
  view.from = from;
  view.until = from + b.length;
  view.limited = from > 0 || view.until < file.size || sample.partial;
  return view;
}

// Textarea values have LF line breaks. Preserve original byte boundaries, including CRLF, BOM and emoji.
export function sourceText(bytes, offset = 0, encoding = "utf-8") {
  const label = charsetLabel(encoding);
  const original = new TextDecoder(label, { ignoreBOM: true }).decode(bytes);
  const rawMap = label === "utf-8" ? byteMap(original) : Uint32Array.from({ length: original.length + 1 }, (_, i) => i);
  let exact = rawMap[original.length] === bytes.length;
  if (exact && original.includes("\uFFFD")) {
    try {
      new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      exact = false;
    }
  }
  const text = original.replace(/\r\n?/g, "\n"),
    map = new Uint32Array(text.length + 1);
  for (let i = 0, j = 0; i <= original.length; i++, j++) {
    map[j] = rawMap[i] + offset;
    if (original[i] === "\r" && original[i + 1] === "\n") i++;
  }
  return { text, map, exact };
}
export async function byteWindow(file, start, end, encoding = "utf-8") {
  let a = Math.max(0, start),
    b = Math.min(file.size, end);
  let bytes = await range(file, a, b);
  if (charsetLabel(encoding) === "utf-8") {
    if (a > 0) {
      while (bytes.length && (bytes[0] & 192) === 128) {
        a++;
        bytes = bytes.subarray(1);
      }
    }
    if (b < file.size && bytes.length) {
      // Only trim an incomplete final scalar. Interior malformed data stays identifiable.
      const n = bytes.length;
      let j = n - 1;
      while (j >= 0 && (bytes[j] & 192) === 128) j--;
      const len = bytes[j] >= 240 ? 4 : bytes[j] >= 224 ? 3 : bytes[j] >= 192 ? 2 : 1;
      if (j > 0 && n - j < len) bytes = bytes.subarray(0, j);
    }
  }
  // A browser presents CRLF as one character. Keep the pair in the same window.
  if (bytes.length > 1 && bytes.at(-1) === 13 && b < file.size && (await range(file, b, b + 1))[0] === 10) bytes = bytes.subarray(0, -1);
  return { ...sourceText(bytes, a, encoding), from: a, until: a + bytes.length };
}
export function nearest(map, val) {
  let a = 0,
    b = map.length;
  while (a < b) {
    const j = (a + b) >>> 1;
    if (map[j] < val) a = j + 1;
    else b = j;
  }
  return a;
}
export function touches(span, a, b) {
  return span != null && a != null && b != null && span[0] < b && span[1] > a;
}
export function scopes(doc) {
  const list = [];
  function rec(nodes, level) {
    for (const s of nodes || []) {
      list.push({ at: s.at, form: [s.form].flat().join(" · "), value: s, level });
      rec(s.scopes, level + 1);
    }
  }
  rec(doc.scopes, 0);
  for (const [at, value] of Object.entries(doc.readings || {})) list.push({ at, form: "Reading", value, level: 0 });
  return list;
}
