// Inert reading views. Never give a captured document to a browser's HTML loader.
// A shortened data URL must not move the byte addresses of the following paragraphs.

import { byteMap, charsetLabel } from "@ath/engine/formats/html/dom.ts";
import { Parser } from "htmlparser2";

const blockTags = new Set(
  "h1 h2 h3 h4 h5 h6 p article section div blockquote pre li tr table ul ol dl dd dt address figure figcaption details summary main header footer aside nav fieldset form br hr".split(
    " ",
  ),
);
const skipTags = new Set(
  "script style title template noscript svg head iframe object embed canvas link select button textarea dialog".split(" "),
);
const roles = new Set("h1 h2 h3 h4 h5 h6 p blockquote pre li tr dt dd figcaption summary".split(" "));
const squeeze = (s) =>
  s
    .replace(/[\u200b\u00ad\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const utf8 = new TextEncoder();

export function inlineCuts(i, limit) {
  const cuts = [];
  for (const [k, c] of (i.constituents || []).entries()) {
    const a = /^([0-9]+)-([0-9]+)$/.exec(c.path);
    if (!a) continue;
    const start = Number(a[1]),
      end = Number(a[2]);
    if (end - start >= 48 && end <= limit) cuts.push([start, end, k]);
  }
  return cuts.sort((a, b) => a[0] - b[0]);
}

// reader returns the exact requested range. Only the markup and very small data URIs remain.
export async function htmlSkeleton(reader, size, intr, budget = 12 * 1024 * 1024) {
  let segments = [],
    delta = [],
    off = 0,
    n = 0;
  async function keep(a, b) {
    if (a >= b || n >= budget) return;
    const buf = await reader(a, Math.min(b, a + budget - n));
    segments.push(buf);
    n += buf.length;
  }
  for (const [start, end, index] of inlineCuts(intr, size)) {
    if (start < off) continue;
    await keep(off, start);
    if (n >= budget) break;
    const mark = utf8.encode(`ath-img-${index}`);
    segments.push(mark);
    n += mark.length;
    delta.push([n, end - n]);
    off = end;
  }
  await keep(off, size);
  const out = new Uint8Array(n);
  let at = 0;
  for (const part of segments) {
    out.set(part, at);
    at += part.length;
  }
  return { out, delta, limited: n + (delta.at(-1)?.[1] || 0) < size };
}
export function article({ out, delta, limited }, intr, cap = 12000) {
  const enc = charsetLabel(intr.encoding || "utf-8");
  const markup = new TextDecoder(enc, { ignoreBOM: true }).decode(out);
  const map = enc === "utf-8" ? byteMap(markup) : null;
  const exact = !map || map[markup.length] === out.length;
  function offset(i) {
    const n = map ? map[i] : i;
    let a = 0,
      b = delta.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (delta[mid][0] <= n) a = mid + 1;
      else b = mid;
    }
    return n + (a ? delta[a - 1][1] : 0);
  }
  const rows = [],
    pictures = [],
    stack = [];
  let title = "",
    chunk = "",
    start = -1,
    end = 0,
    tag = "",
    nav = 0,
    main = 0,
    skip = 0,
    pre = 0,
    nbytes = 0,
    clipped = limited;
  function finish() {
    const val = pre ? chunk.trim() : squeeze(chunk);
    if (val && start >= 0 && end > start && val.length <= 200000) {
      if (rows.length < cap && nbytes < 2000000) {
        const role = tag || "p";
        if (role === "h1" && !title) title = val;
        const a = exact ? offset(start) : null,
          b = exact ? offset(end) : null;
        if ((b > a && a >= 0) || !exact) {
          rows.push([role, a, b, val, nav ? -1 : main ? 1 : 0]);
          nbytes += val.length;
        }
      } else clipped = true;
    }
    start = -1;
    chunk = "";
    tag = "";
  }
  const p = new Parser(
    {
      onopentag(name, attrs) {
        const hidden =
          skipTags.has(name) ||
          attrs.hidden !== undefined ||
          attrs["aria-hidden"] === "true" ||
          /(?:^|;)\s*display\s*:\s*none\b/i.test(attrs.style || "");
        const isNav = ["nav", "footer", "aside"].includes(name) || attrs.role === "navigation";
        const isMain = ["article", "main"].includes(name) || attrs.role === "main";
        if (!skip && (blockTags.has(name) || hidden)) finish();
        if (hidden) skip++;
        if (isNav) nav++;
        if (isMain) main++;
        if (name === "pre") pre++;
        stack.push([name, hidden, isNav, isMain]);
        if (skip) return;
        if (name === "img" || name === "video") {
          const ref = /^ath-img-(\d+)$/.exec(attrs.src || "");
          const alt = squeeze((attrs.alt || "").slice(0, 180));
          if (ref && pictures.length < 400) {
            const index = Number(ref[1]);
            if (intr.constituents?.[index]) pictures.push([index, alt, nav ? -1 : main ? 1 : 0, rows.length]);
          }
          if (alt && alt.length >= 4 && start === -1 && !nav && alt.length < 120) {
            start = p.startIndex;
            end = p.endIndex + 1;
            tag = "figcaption";
            chunk = alt;
            finish();
          }
        }
        if (name === "td" || name === "th") {
          if (chunk) chunk += "  ·  ";
        }
      },
      ontext(value) {
        if (skip || nbytes >= 2000000 || rows.length >= cap) {
          if (!skip) clipped = true;
          return;
        }
        if (start < 0 && !value.trim()) return;
        if (start < 0) {
          start = p.startIndex;
          for (let i = stack.length - 1; i >= 0; i--)
            if (roles.has(stack[i][0])) {
              tag = stack[i][0];
              break;
            }
        }
        chunk += value;
        end = p.endIndex + 1;
      },
      onclosetag(name) {
        const row = stack.pop();
        if (!row) return;
        if (!skip && blockTags.has(name)) finish();
        if (row[1]) skip--;
        if (row[2]) nav--;
        if (row[3]) main--;
        if (row[0] === "pre") pre--;
      },
    },
    { decodeEntities: true },
  );
  p.end(markup);
  finish();
  return { rows, pictures, title, limited: clipped, exact };
}

// A short self-contained sample retains true address endpoints even when the visible label is clipped.
export function excerpt(data, budget = 2600) {
  const all = data.rows;
  const main = all.filter((r) => r[4] === 1),
    primary = main.reduce((a, b) => a + b[3].length, 0) > 350 ? main : all.filter((r) => r[4] >= 0);
  let selection = primary.length ? primary : all;
  const start = selection.findIndex((r) => r[0] === "h1" || r[3].length > 88);
  if (start >= 6) selection = selection.slice(Math.max(0, start - 1));
  let size = 0,
    seen = new Set(),
    out = [];
  for (const row of selection) {
    if (size >= budget || out.length >= 37) break;
    const val = row[3];
    if (val.length <= 1 || (seen.has(val) && val.length < 160)) continue;
    seen.add(val);
    const clip = val.length > budget - size + 120;
    if (clip && budget - size < 90) break;
    out.push([row[0], row[1], row[2], clip ? `${val.slice(0, budget - size)}…` : val]);
    size += val.length;
  }
  return {
    blocks: out,
    total: all.length,
    limited: data.limited || out.length !== all.length || size > budget,
    exact: data.exact,
  };
}

// Favor real images in the main article over icons, logos and navigation decorations.
export function leadIllustration(pictures, constituents) {
  const covers = [];
  const seen = new Set();
  for (const [index, alt, score, order] of pictures) {
    const member = constituents[index];
    if (!member || seen.has(member.blake3) || !/^image\/(png|jpeg|webp|avif|gif)$/.test(member.mime ?? "")) continue;
    const [start, end] = member.path.split("-").map(Number);
    const n = end - start;
    if (n < 15500 || n > 12000000) continue;
    seen.add(member.blake3);
    const weight = (alt.length > 3 ? 0.5 : 0) + score * 2 + Math.log10(n) - Math.log10(2 + order) * 0.52;
    covers.push([weight, member.blake3, start, end, index, alt]);
  }
  return covers.sort((a, b) => b[0] - a[0])[0];
}
