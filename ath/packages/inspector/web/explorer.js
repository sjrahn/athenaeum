import { canonicalAt, formatRegion } from "@ath/engine/address/address.ts";
import { clean, fmt, group, label, lower, movie, raster, shortTime, tableMime, textMime } from "./catalog.js";
import { pager } from "./document.js";
import { timeString } from "./media.js";
import { route } from "./members.js";
import { pdfHint } from "./pdf.js";
import { touches } from "./reading.js";
import { $, $$, action, attr, btn, count, e, human, mono, numeric, shortHash, svg } from "./ui.js";

export function addressPart(c) {
  if (c.at) return canonicalAt(c.at);
  const axes = {};
  if (c.m === "application/pdf") axes.page = c.page || 1;
  if (c.time && (c.explicit || c.box)) axes.t = c.time;
  if (c.box) axes.bbox = c.box;
  if (c.cell) {
    axes.row = c.cell[0];
    if (c.cell[1] != null) axes.col = c.cell[1];
  }
  if (c.column != null) axes.col = c.column;
  if (c.span) axes.bytes = c.span;
  if (!Object.keys(axes).length) return "whole";
  return canonicalAt(formatRegion(axes));
}
export const activeNode = (c) => c.track || c.node;
export function uri(c, stable = false) {
  return route(activeNode(c), addressPart(c), stable);
}
export function rangeLabel(c) {
  if (c.at) return c.at;
  const seg = [];
  if (c.time && c.explicit) seg.push(`${shortTime(c.time[0], true)} – ${shortTime(c.time[1], true)}`);
  if (c.m === "application/pdf") seg.push(`Page ${c.page}`);
  if (c.cell) seg.push(`Row ${c.cell[0]}${c.cell[1] != null ? ` · Column ${c.cell[1]}` : ""}`);
  if (c.column != null) seg.push(`Column ${c.column}`);
  if (c.span) seg.push(`${fmt(c.span[1] - c.span[0])} bytes`);
  if (c.box) seg.push("Region");
  return seg.join(" · ") || c.track?.t || (c.node.c ? "Whole member" : "Whole artifact");
}
export function addressHTML(c, saved) {
  const value = uri(c),
    partial = value.split("?"),
    display = `ath://${shortHash(partial.shift().slice(6))}${partial.length ? `?${partial.join("?")}` : ""}`;
  return (
    '<div class="addressLabel"><span>Source address</span>' +
    btn(
      "save-selection",
      "bookmark",
      saved ? "Remove saved selection" : "Save selection for this session",
      'id="saveSelection"',
      "",
      `icon ${saved ? "saved" : ""}`,
      16,
    ) +
    "</div>" +
    '<button class="addressValue" data-do="full-address" title="' +
    e(value) +
    '"><span>' +
    e(display) +
    "</span>" +
    svg("focus", 13) +
    "</button>" +
    '<div class="join">' +
    action("copy-address", "Copy address", "copy", "", "control primary") +
    btn("address-menu", "down", "More address options", 'aria-haspopup="true"', "", "control primary", 16) +
    "</div>"
  );
}
export function addressChange(c, saved) {
  const a = uri(c),
    el = $(".addressValue");
  if (el) {
    el.title = a;
    el.querySelector("span").textContent = a.slice(0, 6) + shortHash(a.slice(6, 70)) + a.slice(70);
  }
  $("#saveSelection")?.classList.toggle("saved", saved);
}
const section = (name, body, top = "") =>
  `<section class="part"><div class="subheader"><h3>${name}</h3><span class="spacer"></span>${top}</div>${body}</section>`;
const field = (label, value, kind, wide = "", title = "") =>
  '<label class="measure ' +
  wide +
  '"><span>' +
  e(label) +
  '</span><input value="' +
  e(value ?? "") +
  '" inputmode="decimal" spellcheck="false" autocomplete="off" data-field="' +
  kind +
  '" aria-label="' +
  e(title || label) +
  '"></label>';
function region(c) {
  const first = c.box || [0, 0, 1, 1];
  const names = ["X", "Y", "Width", "Height"];
  const controls = first.map((v, j) => field(names[j], v, `box${j}`)).join("");
  return section(
    "Region",
    '<div class="measures boxGrid">' +
      controls +
      "</div>" +
      '<div class="row regionTools">' +
      action(
        "draw",
        c.drawing ? "Cancel drawing" : c.box ? "Redraw region" : "Draw region",
        "region",
        "",
        `control mini${c.drawing ? " active" : ""}`,
      ) +
      (c.box ? btn("clear-box", "reset", "Clear region") : "") +
      '</div><p class="explain">' +
      (c.drawing
        ? "Drag inside the image to select a box."
        : c.box
          ? "Coordinates are fractions of the full frame."
          : "Select a box or enter values from 0 to 1.") +
      "</p>",
  );
}
function frameRate(value) {
  const [num, den = 1] = String(value).split("/").map(Number),
    fps = num / den;
  return Number.isFinite(fps) && fps > 0 ? `${Number(fps.toFixed(2))} fps` : "";
}
function streamTracks(c) {
  const nodes = c.node.nodes.filter((n) => n.intr.type);
  if (!nodes.length) return "";
  const list = nodes
    .map((n) => {
      const t = n.intr;
      const kind = t.type;
      const right =
        kind === "video"
          ? [t.width && t.height ? `${t.width} × ${t.height}` : "", frameRate(t.frame_rate)]
          : kind === "audio"
            ? [t.sample_rate ? `${t.sample_rate / 1000} kHz` : "", t.channels === 2 ? "Stereo" : t.channels ? `${t.channels} ch` : ""]
            : [];
      const desc = [t.codec ? String(t.codec).toUpperCase() : "", ...right].filter(Boolean).join(" · ");
      return (
        '<button data-do="track" ' +
        attr(n.k) +
        ' class="track ' +
        (c.track === n ? "sel" : "") +
        '" title="' +
        e(`${n.t} · ${n.h}`) +
        '" aria-pressed="' +
        (c.track === n) +
        '">' +
        '<span class="trackIcon ' +
        e(kind) +
        '">' +
        svg(kind, 17) +
        '</span><span class="shrink"><b class="ell">' +
        e(n.t) +
        '</b><small class="ell">' +
        e(desc || n.c.path) +
        "</small></span>" +
        '<span class="spacer"></span><span class="radio">' +
        (c.track === n ? svg("check", 12) : "") +
        "</span></button>"
      );
    })
    .join("");
  return section(
    `Tracks ${count(nodes.length)}`,
    list + (c.track ? '<p class="explain">Addressing this track. Playback uses the browser’s default streams.</p>' : ""),
    c.track ? '<button data-do="clear-track" class="textBtn">All tracks</button>' : "",
  );
}
function timeEditor(c) {
  const [a, b] = c.time;
  return section(
    "Time range",
    '<div class="measures">' +
      field("In", shortTime(a, true), "in", "", "Start time") +
      field("Out", shortTime(b, true), "out", "", "End time") +
      "</div>" +
      '<div class="timeSummary"><span id="length">' +
      svg("clock", 14) +
      timeString(b - a) +
      " s</span>" +
      action("play-selection", "Play range", "play", c.canPlay ? "" : "disabled", "control mini") +
      "</div>",
    c.explicit ? btn("reset-time", "reset", "Use the whole duration", "", "", "icon", 15) : "",
  );
}
function blockEditor(c) {
  const bytes = c.span || [0, c.length || 0];
  return section(
    "Byte range",
    '<div class="measures">' +
      field("Start", bytes[0], "start") +
      field("End", bytes[1], "end") +
      "</div>" +
      '<p class="explain">' +
      (c.span ? `${fmt(bytes[1] - bytes[0])} bytes selected. End is exclusive.` : "Choose a text segment or enter byte offsets.") +
      "</p>" +
      (c.span && c.dataFile && c.span[0] < c.dataFile.size ? action("show-span", "Show in source", "code", "", "control mini") : ""),
    c.span ? btn("reset-address", "reset", "Clear selection") : "",
  );
}
export function listChoices(c) {
  const v = c.reading || {},
    out = [];
  if (c.scopes.length && c.node === c.top) out.push(["readings", "Record", c.scopes.length]);
  if (c.m === "application/pdf" && c.pages) out.push(["pages", "Pages", c.pages]);
  if (c.layout) {
    out.push(["lines", "Lines", c.layout.lines.length], ["words", "Words", c.layout.words.length]);
  }
  if (v.blocks?.some((b) => b[1] != null)) out.push(["blocks", v.kind === "json" ? "Values" : "Blocks", v.blocks.length]);
  if (v.table) out.push(["rows", "Rows", v.table.length]);
  if (c.node.nodes.length && !movie(c.m)) out.push(["children", "Members", c.node.nodes.length]);
  return out;
}
function markNode(n, sel, info) {
  const kind = group(n.m);
  return (
    '<button class="pick ' +
    (sel ? "sel" : "") +
    '" data-do="member" ' +
    attr(n.k) +
    ' title="' +
    e(n.c.path) +
    '"><div class="smIco ' +
    kind +
    '">' +
    svg(kind, 15) +
    '</div><span class="shrink"><b>' +
    e(info || n.t) +
    "</b><small>" +
    e([label(n.m), n.c.kind, n.nodes.length ? `${n.nodes.length} inside` : ""].filter(Boolean).join(" · ")) +
    "</small></span>" +
    svg("next", 14) +
    "</button>"
  );
}
const entry = (act, j, sel, a, b, sub = "") =>
  '<button data-do="' +
  act +
  '" class="pick ' +
  (sel ? "sel" : "") +
  '" ' +
  attr(j) +
  '><span class="ordinal">' +
  e(a) +
  '</span><span class="shrink"><b>' +
  e(b) +
  "</b>" +
  (sub ? `<small>${e(sub)}</small>` : "") +
  "</span></button>";
export function sideRows(c) {
  const q = lower(c.childQ || ""),
    items = [];
  switch (c.list) {
    case "pages":
      for (let i = 1; i <= c.pages; i++) {
        const word = clean(c.sample.pages?.[i - 1] || "", 114);
        if (q && !lower(`page ${i} ${word}`).includes(q)) continue;
        items.push([i, `Page ${i}`, word]);
      }
      break;
    case "lines":
    case "words":
      c.layout[c.list].forEach(({ text, bbox }, j) => {
        if (!q || lower(text).includes(q)) items.push([j, text, bbox]);
      });
      break;
    case "blocks":
      c.reading.blocks.forEach(([role, a, b, s, k], j) => {
        if (a == null || b == null) return;
        const tag = c.reading.kind === "json" ? k || role : /^h[1-6]$/.test(role) ? "Heading" : role === "p" ? "Paragraph" : human(role);
        if (!q || lower(`${s} ${tag}`).includes(q)) items.push([j, clean(s, 104) || role, `${tag} · ${fmt(b - a)} B`]);
      });
      break;
    case "rows":
      c.reading.table.forEach((row, j) => {
        const name = row.cells.map((x) => x.value).join(" · ");
        if (!q || lower(name).includes(q) || String(j) === q) items.push([j, clean(name, 108), `${row.cells.length} cells`]);
      });
      break;
    case "readings":
      c.scopes.forEach((s, j) => {
        const body = s.value.text || s.value.tex || s.value.cells?.join(" · ") || s.form;
        if (!q || lower(`${body} ${s.form} ${s.at}`).includes(q)) items.push([j, clean(body, 114), `${s.form} · ${s.at}`]);
      });
      break;
    case "children": {
      let nodes = c.node.nodes;
      if (q) {
        if (c.node === c.top) nodes = c.nodes;
        else {
          nodes = [];
          function add(n) {
            for (const sub of n.nodes) {
              nodes.push(sub);
              add(sub);
            }
          }
          add(c.node);
        }
      }
      for (const n of nodes) {
        const display = c.node === c.top ? c.sample.mail?.[n.idx]?.[0] : null;
        if (!q || lower(`${n.h} ${n.t} ${n.m} ${n.c.kind} ${n.c.path} ${n.c.message_id || ""} ${display || ""}`).includes(q))
          items.push([n.k, n, display]);
      }
    }
  }
  if (!items.length) return '<p class="explain">No matching segments in this view.</p>';
  const start = numeric(c.listStart || 0, 0, Math.max(0, items.length - 1)),
    batch = 36;
  const rows = items
    .slice(start, start + batch)
    .map(([j, name, desc]) => {
      if (c.list === "children") return markNode(name, false, desc);
      if (c.list === "lines" || c.list === "words") {
        const selected = c.box?.join(",") === desc.join(",");
        return (
          '<button data-do="pdf-unit" class="pick ' +
          (selected ? "sel" : "") +
          '" data-layer="' +
          c.list +
          '" ' +
          attr(j) +
          ' title="' +
          e(name) +
          '"><span class="ordinal">' +
          (j + 1) +
          '</span><span class="shrink"><b>' +
          e(clean(name, 112)) +
          "</b></span></button>"
        );
      }
      let current = false,
        action = "block";
      if (c.list === "pages") {
        current = j === c.page;
        action = "page";
      }
      if (c.list === "blocks") {
        const row = c.reading.blocks[j];
        current = touches(c.span, row[1], row[2]);
      }
      if (c.list === "rows") {
        current = c.cell?.[0] === j;
        action = "row";
      }
      if (c.list === "readings") {
        current = c.at === c.scopes[j].at;
        action = "scope";
      }
      const idx = c.list === "pages" || c.list === "rows" ? j : j + 1;
      return entry(action, j, current, idx, name, desc);
    })
    .join("");
  return rows + (items.length > batch ? pager("side-page", start, batch, items.length) : "");
}
function selections(c, lists) {
  if (!lists.length) return "";
  if (!lists.some(([type]) => c.list === type)) {
    c.list = lists[0][0];
    c.childQ = "";
    c.listStart = 0;
  }
  const label =
    lists.length === 1
      ? `<h3>${e(lists[0][1])} ${count(lists[0][2])}</h3>`
      : lists
          .map(
            ([key, name, total]) =>
              '<button data-do="list-type" ' +
              attr(key) +
              ' class="listType ' +
              (key === c.list ? "sel" : "") +
              '">' +
              name +
              count(total) +
              "</button>",
          )
          .join("");
  const n = lists.find(([type]) => c.list === type)?.[2] || 0;
  return (
    '<section class="part explorerList"><div class="subheader">' +
    label +
    "</div>" +
    (n >= 6 || c.childQ || c.list === "children"
      ? '<label class="findLocal">' +
        svg("search", 15) +
        '<input id="within" placeholder="' +
        (c.list === "children" ? "Find nested files" : "Filter segments") +
        '" aria-label="Filter segments" value="' +
        e(c.childQ) +
        '" type="search"></label>'
      : "") +
    '<div id="sideRows">' +
    sideRows(c) +
    "</div></section>"
  );
}
export function segments(c, notes) {
  const m = c.m,
    lists = listChoices(c);
  let body = "";
  if (c.node.parent)
    body += `<button class="toParent" data-do="parent">${svg("back", 15)}<span class="ell">${e(c.node.parent.t)}</span></button>`;
  if (movie(m)) {
    if (c.time) body += timeEditor(c);
    body += streamTracks(c);
    if (c.time && m.startsWith("video/") && (!c.track || c.track.intr.type === "video")) body += region(c);
  } else if (raster(m) || m === "application/pdf") {
    if (m === "application/pdf") {
      body += section(
        "Page",
        '<div class="pageChooser">' +
          btn("page", "back", "Previous page", attr(c.page - 1) + (c.page <= 1 ? " disabled" : "")) +
          '<input id="pageInput" value="' +
          c.page +
          '" aria-label="Page number" type="number" min="1" max="' +
          c.pages +
          '"><span>of ' +
          fmt(c.pages) +
          "</span>" +
          btn("page", "next", "Next page", attr(c.page + 1) + (c.page >= c.pages ? " disabled" : "")) +
          "</div>",
      );
    }
    if (!c.noFrame) body += region(c);
    if (c.layout) {
      const txt = pdfHint(c);
      body +=
        '<div id="pageExtract" class="part" ' +
        (c.box ? "" : "hidden") +
        '><div class="subheader"><h3>Text in region</h3><span class="spacer"></span>' +
        btn("copy-page-hint", "copy", "Copy extracted text", txt ? "" : "disabled") +
        "</div><p>" +
        e(txt || "No visible PDF words in this box.") +
        "</p><small>PDF text hint · unreviewed</small></div>";
    }
  } else if (tableMime(m)) {
    body += section(
      "Table location",
      '<div class="measures">' +
        field("Row", c.cell?.[0] ?? "", "row") +
        field("Column", c.cell?.[1] ?? c.column ?? "", "col") +
        '</div><p class="explain">Rows and columns start at 0.</p>',
      c.cell || c.column != null ? btn("reset-address", "reset", "Clear cell") : "",
    );
  } else if ((textMime(m) || m === "message/rfc822") && c.length) body += blockEditor(c);
  if (c.at)
    body =
      section(
        c.recorded ? "Recorded selection" : "Source selection",
        `<code class="wrap">${e(c.at)}</code>`,
        btn("reset-address", "x", "Clear reading"),
      ) + body;
  if (!body && !lists.length)
    body = section("Selection", '<p class="explain">The whole file is selected. This format has no indexed subdivisions.</p>');
  if (c.node.c && c.node.c.kind === "asset" && c.node.nodes.length)
    body += section("Container", mono("Within", label(c.node.parent.m)) + mono("Members", fmt(c.node.nodes.length)));
  body += selections(c, lists);
  if (notes?.length)
    body += section(
      `Saved selections ${count(notes.length)}`,
      notes.map((x, j) => entry("restore-note", j, uri(c) === x.uri, j + 1, x.label, x.uri.split("?")[1] || "Whole artifact")).join(""),
    );
  return `<div class="segments">${body}</div>`;
}
export function syncEditors(c) {
  const values = {};
  if (c.time) {
    values.in = shortTime(c.time[0], true);
    values.out = shortTime(c.time[1], true);
  }
  if (c.box)
    c.box.forEach((v, i) => {
      values[`box${i}`] = v;
    });
  if (c.span) {
    values.start = c.span[0];
    values.end = c.span[1];
  }
  for (const input of $$("[data-field]"))
    if (input !== document.activeElement && values[input.dataset.field] != null) input.value = values[input.dataset.field];
  const box = $("#pageExtract");
  if (box && c.layout && c.box) {
    const hint = pdfHint(c);
    box.hidden = false;
    $("p", box).textContent = hint || "No visible PDF words in this box.";
    $("button", box).disabled = !hint;
  }
  const length = $("#length");
  if (length && c.time) length.innerHTML = `${svg("clock", 14) + timeString(c.time[1] - c.time[0])} s`;
}
