import { fmt, group, size } from "./catalog.js";
import { action, attr, btn, card, count, e, fmtField, human, mono, shortHash, svg } from "./ui.js";

const limit = 61440;
export function longText(s, max = 560) {
  const value = String(s ?? "");
  if (value.length <= max) return e(value);
  return (
    '<details class="longtext"><summary>' +
    e(value.slice(0, max)) +
    "…</summary><div>" +
    e(value.slice(0, 50000)) +
    (value.length > 50000 ? "… (full text in YAML)" : "") +
    "</div></details>"
  );
}
export function dataTable(obj, depth = 0, skip = [], take = 80) {
  if (obj === null || obj === undefined) return '<span class="muted">None</span>';
  if (typeof obj !== "object") return longText(obj);
  if (Array.isArray(obj) && obj.length < 12 && obj.every((x) => typeof x !== "object")) return longText(obj.join(" · "));
  const entries = Object.entries(obj).filter(([k]) => !skip.includes(k));
  if (!entries.length) return "<small>None</small>";
  const html = entries
    .slice(0, take)
    .map(([k, v]) => {
      const key = Array.isArray(obj) ? String(Number(k) + 1) : fmtField(k);
      if (v && typeof v === "object" && (!Array.isArray(v) || v.some((x) => typeof x === "object") || v.length > 10)) {
        if (depth >= 6) return `<dt>${e(key)}</dt><dd>See complete YAML</dd>`;
        return (
          '<div><details class="nested"><summary>' +
          e(key) +
          " " +
          count(Object.keys(v).length) +
          "</summary>" +
          dataTable(v, depth + 1, [], Math.max(8, Math.min(30, take))) +
          "</details></div>"
        );
      }
      return `<div><dt>${e(key)}</dt><dd>${dataTable(v, depth + 1)}</dd></div>`;
    })
    .join("");
  return `<dl class="values">${html}</dl>${entries.length > take ? `<small>${fmt(entries.length - take)} more in YAML</small>` : ""}`;
}
function provenance(list, tag) {
  return list
    .slice(0, 64)
    .map((obj, i) => `<div class="origin">${list.length > 1 ? `<h4>${tag} ${i + 1}</h4>` : ""}${dataTable(obj)}</div>`)
    .join("");
}
function recordScope(s, i) {
  const o = s.value,
    fields = Object.fromEntries(Object.entries(o).filter(([k]) => !["form", "scopes", "at", "cells", "text", "tex"].includes(k)));
  return (
    '<section class="scopeRow" style="--depth:' +
    Math.min(7, s.level) +
    '"><button data-do="scope" ' +
    attr(i) +
    ' class="scopeTop"><b>' +
    e(s.form) +
    "</b><code>" +
    e(s.at) +
    "</code>" +
    svg("go", 15) +
    "</button>" +
    (Object.keys(fields).length ? dataTable(fields) : "") +
    (o.text != null ? `<p>${longText(o.text, 4000)}</p>` : "") +
    (o.tex != null ? `<pre>${longText(o.tex)}</pre>` : "") +
    (o.cells
      ? '<div class="cells">' +
        o.cells.map((x, j) => `<button data-do="scope" data-col="${j}" ${attr(i)}>${e(x)}</button>`).join("") +
        "</div>"
      : "") +
    "</section>"
  );
}
export function memberList(items, description = "", n = 60) {
  return (
    '<div class="filelist">' +
    items
      .slice(0, n)
      .map((node) => {
        const c = node.c;
        return (
          '<button class="memberrow" data-do="member" ' +
          attr(node.k) +
          '><span class="smallmark ' +
          group(node.m) +
          '">' +
          svg(group(node.m), 18) +
          "</span>" +
          "<span><b>" +
          e(node.t) +
          "</b><small>" +
          e(c.path) +
          '</small></span><span class="tag">' +
          e(c.kind) +
          "</span>" +
          svg("next", 15) +
          "</button>"
        );
      })
      .join("") +
    "</div>" +
    (items.length > n
      ? `<p class="muted">${fmt(items.length - n)} more. ${e(description || "Use the Segments panel to browse all entries.")}</p>`
      : "")
  );
}
function intrinsic(obj, cacheKeys = ["constituents"]) {
  return dataTable(obj, 0, cacheKeys);
}
export function renderedRecord(r, doc, top, scopes, start = 0) {
  const i = doc.intrinsics || {};
  const n = top.nodes.length,
    p = doc.passes || {},
    list = Object.entries(p);
  const snippets = scopes.slice(start, start + 110);
  return (
    '<article class="paper record"><header><span class="kicker">' +
    svg("record", 16) +
    " Corpus record</span><h2>" +
    e(r.title) +
    "</h2>" +
    '<div class="bits"><span class="tag">' +
    e(r.stage) +
    "</span><span>" +
    e(i.mime) +
    "</span><span>" +
    size(i.bytes) +
    "</span>" +
    "<span>" +
    fmt(r.origins) +
    " source" +
    (r.origins === 1 ? "" : "s") +
    "</span></div>" +
    '<button class="digest" title="Copy full digest" data-do="copy-hash">' +
    e(r.h) +
    svg("copy", 14) +
    "</button></header>" +
    (doc.shape || doc.chrome
      ? card("Shape and chrome", dataTable({ ...(doc.shape ? { shape: doc.shape } : {}), ...(doc.chrome ? { chrome: doc.chrome } : {}) }))
      : "") +
    (scopes.length
      ? card(
          `${doc.scopes ? "Structure" : "Readings"} · ${fmt(scopes.length)}`,
          '<p class="explain">Choose a reading or scope to inspect its source region.</p>' +
            snippets.map((s, k) => recordScope(s, start + k)).join("") +
            (scopes.length > 110 ? pager("scope-page", start, 110, scopes.length) : ""),
        )
      : "") +
    card("Intrinsics", intrinsic(i)) +
    (n
      ? card(
          `Contents · ${fmt(n)}`,
          memberList(top.nodes, "See all members and their paths in Segments.", 10) + action("all-members", "Explore contents", "tree"),
        )
      : "") +
    (doc.receipts?.length ? card(`Delivery receipts · ${fmt(doc.receipts.length)}`, provenance(doc.receipts, "Receipt")) : "") +
    (doc.origins?.length ? card(`Origins · ${fmt(doc.origins.length)}`, provenance(doc.origins, "Origin")) : "") +
    (list.length
      ? card("Review passes", list.map(([id, data]) => `<div class="origin"><h4>${e(id)}</h4>${dataTable(data)}</div>`).join(""))
      : "") +
    (!scopes.length
      ? '<p class="infoNote">' +
        svg("info", 16) +
        e(
          r.stage === "structured"
            ? "The source parser supplies the structure. Explore it in Artifact."
            : "This record has no reviewed readings. Selections and previews do not modify it.",
        ) +
        "</p>"
      : "") +
    "</article>"
  );
}
export function metadata(r, doc, node, source, verified = false) {
  const active = node.c != null;
  const i = doc.intrinsics || {};
  const type = active ? node.m : i.mime;
  const section = (title, body) => `<section class="metaSection"><h3>${e(title)}</h3>${body}</section>`;
  const meta = active
    ? {
        ...Object.fromEntries(Object.entries(node.c).filter(([k]) => !["blake3", "constituents", "intrinsics"].includes(k))),
        ...node.intr,
      }
    : i;
  return (
    '<div class="metas">' +
    section(
      active ? "Selected member" : "Artifact",
      '<div class="facts">' +
        mono("Format", type) +
        mono("Size", active ? (node.file ? size(node.file.size) : "See parent") : `${size(r.b)} · ${fmt(r.b)} bytes`) +
        mono(active ? "Kind" : "Stage", active ? human(node.c.kind) : human(r.stage)) +
        mono("Store", r.sources?.join(", ") || r.s || "Not mapped") +
        mono("Source", source || "Catalogue") +
        (verified ? mono("BLAKE3", "Verified in this view") : "") +
        "</div>" +
        '<button class="digest" data-do="copy-active" title="Copy BLAKE3">' +
        e(node.h) +
        svg("copy", 14) +
        "</button>",
    ) +
    section(active ? "Member details" : "Intrinsics", intrinsic(meta)) +
    (node.nodes?.length ? section("Contents", action("all-members", `Browse ${fmt(node.nodes.length)} items`, "tree")) : "") +
    (active ? section("Parent record", action("root", shortHash(r.h), "back")) : "") +
    (doc.receipts?.length ? section(`Receipts · ${fmt(doc.receipts.length)}`, provenance(doc.receipts, "Receipt")) : "") +
    (doc.origins?.length ? section(`Origins · ${fmt(doc.origins.length)}`, provenance(doc.origins, "Origin")) : "") +
    (doc.passes ? section("Passes", dataTable(doc.passes)) : "") +
    section("Record", action("show-yaml", "View canonical YAML", "code")) +
    "</div>"
  );
}
export function pager(actionId, start, count, total) {
  return (
    '<div class="pager">' +
    btn(actionId, "back", "Previous page", attr(Math.max(0, start - count)) + (start <= 0 ? " disabled" : "")) +
    "<span>" +
    fmt(Math.min(start + 1, total)) +
    "–" +
    fmt(Math.min(total, start + count)) +
    " of " +
    fmt(total) +
    "</span>" +
    btn(actionId, "next", "Next page", attr(start + count) + (start + count >= total ? " disabled" : "")) +
    "</div>"
  );
}
// YAML is paged by character, not line. A single nested entry can exceed 3 MiB.
function syntax(line) {
  const out = [];
  let at = 0;
  const pat = /"(?:[^"\\]|\\.)*"|(?<![\w.-])[\w.-]+(?=:\s)|\b(?:true|false|null|-?\d+(?:\.\d+)?)\b|\b[0-9a-f]{64}\b/g;
  for (const token of line.matchAll(pat)) {
    const value = token[0],
      next = token.index + value.length;
    out.push(e(line.slice(at, token.index)));
    out.push(
      '<span class="' +
        (line[next] === ":" ? "yKey" : value.startsWith('"') ? "yString" : value.length === 64 ? "yHash" : "yVal") +
        '">' +
        e(value) +
        "</span>",
    );
    at = next;
  }
  return out.join("") + e(line.slice(at));
}
function chunkEnd(text, a) {
  const b = Math.min(text.length, a + limit);
  const line = text.lastIndexOf("\n", b - 1);
  return b < text.length && line > a + limit / 2 ? line + 1 : b;
}
export function yamlPanel(text, r, cursor = 0, needle = "", pos = -1, wrap = true) {
  const a = Math.max(0, Math.min(cursor, text.length - 1)),
    b = chunkEnd(text, a);
  let prev = 0;
  if (a > 0) {
    let after = chunkEnd(text, 0);
    while (after < a) {
      prev = after;
      after = chunkEnd(text, prev);
    }
  }
  const sub = text.slice(a, b),
    base = text.slice(0, a).split("\n").length;
  const within = pos >= a && pos < b ? pos - a : -1;
  let n = 0;
  const lines = sub
    .split("\n")
    .map((line, i) => {
      const min = within - n,
        max = min + needle.length,
        hit = within >= 0 && min >= 0 && min < line.length;
      n += line.length + 1;
      return (
        '<div class="yamlrow' +
        (hit ? " hit" : "") +
        '"><span class="linenumber">' +
        (base + i) +
        "</span><code>" +
        (hit ? `${e(line.slice(0, min))}<mark>${e(line.slice(min, max))}</mark>${e(line.slice(max))}` : syntax(line)) +
        "</code></div>"
      );
    })
    .join("");
  return (
    '<div class="yamlBar"><label class="findLocal">' +
    svg("search", 15) +
    '<input id="yaml-search" spellcheck="false" value="' +
    e(needle) +
    '" placeholder="Find in YAML" aria-label="Find in YAML"></label>' +
    btn("yaml-find", "up", "Previous match", 'data-dir="-1"') +
    btn("yaml-find", "down", "Next match") +
    '<span class="spacer"></span>' +
    btn("yaml-wrap", "wrapLines", "Wrap long lines", `aria-pressed="${wrap}"`, "", `icon${wrap ? " active" : ""}`) +
    btn("copy-yaml", "copy", "Copy entire YAML") +
    btn("save-yaml", "download", "Save entire YAML") +
    "</div>" +
    '<div class="sourceCode' +
    (wrap ? " wrapped" : "") +
    '" tabindex="0" aria-label="Canonical YAML">' +
    lines +
    "</div>" +
    '<div class="pageCode"><span class="ell">' +
    e(r.h.slice(0, 13)) +
    '.yaml</span><span class="spacer"></span>' +
    (text.length > limit
      ? btn("yaml-page", "back", "Previous chunk", attr(prev) + (a === 0 ? " disabled" : "")) +
        "<span>" +
        fmt(a + 1) +
        "–" +
        fmt(b) +
        " / " +
        fmt(text.length) +
        "</span>" +
        btn("yaml-page", "next", "Next chunk", attr(b) + (b >= text.length ? " disabled" : ""))
      : `${fmt(text.length)} characters`) +
    "</div>"
  );
}
