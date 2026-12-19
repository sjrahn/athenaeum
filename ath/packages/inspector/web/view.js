import { leadIllustration } from "./article.js";
import { fmt, group, htmlMime, imageMime, label, lower, movie, shortTime, size } from "./catalog.js";
import { longText, memberList, pager } from "./document.js";
import { chain } from "./members.js";
import { touches } from "./reading.js";
import { action, attr, btn, e, empty, human, mono, shortHash, svg } from "./ui.js";

function tags(parts) {
  return parts
    .filter(Boolean)
    .map((p) => `<span class="ell">${e(p)}</span>`)
    .join("<i></i>");
}
export function mast(c, record) {
  const r = c.r,
    n = record ? c.top : c.node,
    root = n === c.top;
  const m = root ? r.m : c.m;
  const dims = root && r.w && r.v ? [r.w, r.v] : movie(m) ? c.dimensions : null;
  const extras = [
    label(m),
    root ? size(r.b) : n.file ? size(n.file.size) : "",
    dims ? dims.map((v) => fmt(v)).join(" × ") : "",
    m === "application/pdf" ? `${root ? r.pages : c.pages} page${c.pages === 1 ? "" : "s"}` : null,
    movie(m) && c.duration ? shortTime(c.duration) : null,
    root && !movie(m) && !imageMime(m) && r.count ? `${fmt(r.count)} nested` : null,
  ];
  const title = root ? r.title : n.t;
  const trail = chain(n);
  return (
    '<div class="heading">' +
    (!root
      ? '<div class="trail">' +
        trail
          .slice(0, -1)
          .map(
            (x) =>
              '<button class="ell" data-do="' +
              (x === c.top ? "root" : "member") +
              '" ' +
              attr(x.k) +
              ' title="' +
              e(x.t) +
              '">' +
              e(x.t) +
              "</button>" +
              svg("next", 12),
          )
          .join("") +
        "</div>"
      : "") +
    '<h1 title="' +
    e(title) +
    '">' +
    e(title) +
    "</h1>" +
    '<div class="bits">' +
    tags(extras) +
    '<i></i><button class="hashLink" data-do="' +
    (root ? "copy-hash" : "copy-node") +
    '" title="Copy BLAKE3 · ' +
    e(n.h) +
    '"><span>' +
    e(shortHash(n.h)) +
    "</span>" +
    svg("copy", 13) +
    "</button></div></div>"
  );
}
export function fileFooter(c) {
  const node = c.node,
    source = node.origin;
  let text = c.file ? (node.verified ? "Verified file" : c.r.online ? "Original available" : "Local file") : "Embedded preview",
    title = source;
  if (c.view !== "artifact") {
    text = c.r.online ? (c.r.combined ? "Combined record" : "Live record") : c.r.live ? "Opened record" : "Snapshot record";
    title = `${c.r.h}.yaml`;
  } else if (!c.file) {
    if (c.layoutOnly) text = "Text map";
    else if (c.textLayer) text = "Extracted text";
    else if (c.clip) text = "Video preview";
    else if (c.node.nodes?.length && !c.sample.blocks?.length && !c.sample.ratio) text = "Contents index";
    else if (!c.memberPoster && !c.sample.blocks?.length && !c.sample.partial && !c.sample.mail && !c.sample.ratio) text = "Record only";
    if (c.partial) text = "Text excerpt";
    title = c.r.online ? "Check the instance’s store connections." : "Connect a folder to read the full source.";
  }
  const store = c.r.online && source && c.node === c.top ? human(source) : c.r.s ? human(c.r.s) : "Catalogue";
  return (
    '<div class="row footleft" title="' +
    e(title || text) +
    '"><span class="signal ' +
    (c.file && c.view === "artifact" ? "ok" : "") +
    '"></span><span class="ell">' +
    e(text) +
    '</span><i></i><span class="ell">' +
    e(store) +
    '</span></div><span class="spacer"></span>' +
    (c.view !== "artifact"
      ? btn("save-yaml", "download", "Save YAML", "", "Save YAML", "textCtrl", 15)
      : c.file
        ? node.verified
          ? btn("download", "download", "Save local copy", "", "Save file", "textCtrl", 15)
          : btn("verify", "verify", "Check the full BLAKE3 digest", "", "Verify file", "textCtrl", 15)
        : c.r.online
          ? btn("connect", "drive", "View the current connections", "", "Stores", "textCtrl", 15)
          : btn("connect", "folder", "Choose a folder or file to view the original", "", "Open original", "textCtrl", 15))
  );
}
export function stageTools(c) {
  const isPDF = c.m === "application/pdf";
  const pages = isPDF
    ? '<div class="pageBtns">' +
      btn("page", "back", "Previous page", attr(c.page - 1) + (c.page <= 1 ? " disabled" : "")) +
      "<span>" +
      fmt(c.page) +
      " <i>/</i> " +
      fmt(c.pages) +
      "</span>" +
      btn("page", "next", "Next page", attr(c.page + 1) + (c.page >= c.pages ? " disabled" : "")) +
      "</div>"
    : "";
  return (
    '<div class="stageTools">' +
    pages +
    (c.layoutOnly
      ? '<span class="mapLabel" title="Reconstructed text positions. Connect the original for graphics and typography.">Text map</span>'
      : "") +
    '<span class="spacer"></span>' +
    (isPDF && (c.sample.pages?.[c.page - 1] || c.layout)
      ? btn(
          "pdf-text",
          c.textLayer ? "image" : "text",
          c.textLayer ? "Page image" : "Extracted text",
          "",
          "",
          `icon ${c.textLayer ? "active" : ""}`,
        )
      : "") +
    (!c.noFrame
      ? btn("draw", "region", "Draw a selection (R)", "", "", `icon ${c.drawing ? "active" : ""}`) +
        btn("zoom-out", "minus", "Zoom out", c.zoom <= 1 ? "disabled" : "") +
        '<button class="textCtrl zoom" data-do="fit" title="Fit to view">' +
        (c.zoom === 1 ? "Fit" : `${Math.round(c.zoom * 100)}%`) +
        "</button>" +
        btn("zoom-in", "plus", "Zoom in", c.zoom >= 4 ? "disabled" : "")
      : "") +
    btn("expand", "focus", "Expand preview (F)") +
    "</div>"
  );
}
const inline = (s) =>
  e(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");
function readingBlock(role, text, k, depth, kind) {
  if (kind === "json")
    return (
      '<div class="jsonLine" style="--level:' +
      Math.min(Number.isInteger(depth) ? depth : 0, 10) +
      '"><span>' +
      e(k) +
      "</span><span>" +
      longText(text, 1300) +
      "</span></div>"
    );
  if (/^h[1-6]$/.test(role)) return `<h${role[1]}>${e(text)}</h${role[1]}>`;
  switch (role) {
    case "break":
      return "<hr>";
    case "li":
      return `<div class="bullet">${inline(text)}</div>`;
    case "blockquote":
      return `<blockquote>${inline(text)}</blockquote>`;
    case "front-matter":
    case "pre":
    case "code":
    case "table":
      return `<pre>${e(text)}</pre>`;
    case "tr":
      return `<div class="tr">${e(text)}</div>`;
    case "figcaption":
      return `<figcaption>${e(text)}</figcaption>`;
    default:
      return `<p>${kind === "markdown" ? inline(text) : longText(text, 3100)}</p>`;
  }
}
export function readingView(c, shelf) {
  const v = c.reading,
    rows = v.blocks || [],
    json = v.kind === "json",
    range = c.docStart || 0;
  const title = v.title || c.doc.intrinsics.title || c.node.t;
  let html = "";
  const picture = shelf.live && v.pictures && c.node === c.top ? leadIllustration(v.pictures, c.doc.intrinsics.constituents) : null;
  const mark = picture ? [picture[4], picture[5]] : c.r.cover != null && c.node === c.top && c.sample.illustration;
  const display = rows.slice(range, range + 160);
  if (range === 0 && !json && !display.slice(0, 7).some((row) => row[0] === "h1")) {
    html += `<h1>${e(title)}</h1>`;
    if (c.node === c.top && htmlMime(c.m) && c.doc.intrinsics.author) html += `<p class="author">${e(c.doc.intrinsics.author)}</p>`;
  }
  if (mark && range === 0 && c.node.nodes[mark[0]])
    html +=
      '<button class="leadImage" data-do="member" ' +
      attr(c.node.nodes[mark[0]].k) +
      '><img decoding="sync" src="' +
      (picture ? e(shelf.memberURL(c.r, c.node.nodes[mark[0]])) : shelf.image(`a${c.r.cover}`)) +
      '" alt="' +
      e(mark[1] || "Embedded image") +
      '">' +
      svg("focus", 14) +
      "</button>";
  if (v.labels)
    html +=
      '<div class="envelope">' +
      Object.entries(v.labels)
        .map(([k, v]) => mono(k, v))
        .join("") +
      "</div>";
  for (let j = 0; j < display.length; j++) {
    const [role, a, b, text, k, depth] = display[j];
    if (a == null || b == null) {
      html += readingBlock(role, text, k, depth, v.kind);
      continue;
    }
    const selected = touches(c.span, a, b);
    html +=
      '<div class="piece ' +
      (selected ? "selected" : "") +
      '" data-do="block" tabindex="0" role="button" ' +
      attr(range + j) +
      ' title="bytes=' +
      a +
      "," +
      b +
      '">' +
      '<span class="gutter">' +
      (range + j + 1) +
      "</span>" +
      readingBlock(role, text, k, depth, v.kind) +
      "</div>";
  }
  if (!display.length && !mark)
    html += '<p class="explain">No visible text in this rendering. Select an embedded member or inspect the source.</p>';
  if (rows.length > 160) html += pager("doc-page", range, 160, rows.length);
  if (c.span && !display.some(([, a, b]) => touches(c.span, a, b)) && !c.rawText)
    html +=
      '<div class="infoNote">The selected range is outside these text blocks. ' +
      (c.file ? action("show-span", "Show in source", "code") : action("connect", "Open original", "folder")) +
      "</div>";
  if (v.excerpt || v.limited)
    html +=
      '<div class="infoNote">' +
      svg("info", 16) +
      (v.excerpt
        ? "Saved excerpt. Open the original to explore its current text and inline files."
        : "Showing a bounded view. Open the source to address other bytes.") +
      "</div>";
  return `<article class="paper article ${json ? "json" : ""}">${html}</article>`;
}
export function readerBar(c) {
  const v = c.reading;
  const title =
    v?.kind === "html"
      ? v?.excerpt
        ? "Saved excerpt"
        : "Reading view"
      : v?.kind === "mail"
        ? "Message"
        : v?.kind === "table"
          ? "Table"
          : "Rendered";
  const blockSet =
    c.file && ["text/markdown", "text/plain", "text/vcard", "application/json", "application/x-ndjson"].includes(c.m) && !c.rawText;
  return (
    '<div class="readerBar"><div class="smallSwitch">' +
    '<button data-do="read-view" class="' +
    (!c.rawText ? "sel" : "") +
    '">' +
    e(title) +
    "</button>" +
    '<button data-do="raw-text" class="' +
    (c.rawText ? "sel" : "") +
    '">' +
    (c.file ? "Source" : "Open source") +
    "</button></div>" +
    '<span class="spacer"></span>' +
    (blockSet
      ? '<label class="inlineField"><select id="seg-size" aria-label="Segmentation"><option value="native">Blocks</option><option value="lines" ' +
        (c.granularity === "lines" ? "selected" : "") +
        ">Lines</option></select></label>"
      : "") +
    (v?.until && c.dataFile?.size > v.until && !c.rawText && !c.partial
      ? btn("next-text", "next", "Next section", "", "Next", "textCtrl", 15)
      : "") +
    (v?.from && !c.rawText ? btn("first-text", "back", "First section", "", "First", "textCtrl", 15) : "") +
    btn("expand", "focus", "Expand preview (F)") +
    "</div>"
  );
}
export function tabular(c) {
  const data = c.reading.table,
    offset = c.docStart || 0,
    maxCol = c.reading.cols;
  const colStart = c.colStart || 0,
    step = 40,
    cut = 24;
  const column = c.column;
  let html = '<table class="csv"><thead><tr><th class="indexCell">#</th>';
  for (let k = colStart; k < Math.min(maxCol, colStart + cut); k++)
    html +=
      '<th scope="col"><button data-do="column" ' +
      attr(k) +
      ' class="' +
      (column === k ? "selected" : "") +
      '">Col ' +
      k +
      "</button></th>";
  html += "</tr></thead><tbody>";
  for (const row of data.slice(offset, offset + step)) {
    const selected = row.index === c.cell?.[0];
    html +=
      '<tr class="' +
      (selected ? "highlight" : "") +
      '"><th class="indexCell" scope="row"><button data-do="row" ' +
      attr(row.index) +
      ">" +
      row.index +
      "</button></th>";
    row.cells.slice(colStart, colStart + cut).forEach((cell, j) => {
      const idx = j + colStart;
      html +=
        '<td class="' +
        (column === idx ? "colHit" : "") +
        '"><button data-do="cell" ' +
        attr(row.index) +
        ' data-col="' +
        idx +
        '" class="' +
        (selected && c.cell[1] === idx ? "selected" : "") +
        '" title="row=' +
        row.index +
        "&amp;col=" +
        idx +
        '">' +
        e(cell.value.length > 2500 ? `${cell.value.slice(0, 2500)}…` : cell.value) +
        "</button></td>";
    });
    html += "</tr>";
  }
  return (
    '<div class="tableScroll">' +
    html +
    '</tbody></table></div><div class="tableFoot">' +
    pager("doc-page", offset, step, data.length) +
    (maxCol > cut ? pager("col-page", colStart, cut, maxCol) : "") +
    "</div>"
  );
}
export function archive(c) {
  const n = c.node,
    rows = n.nodes;
  const types = {};
  for (const node of rows) {
    const k = group(node.m);
    types[k] = (types[k] || 0) + 1;
  }
  const groups = Object.entries(types)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7);
  return (
    '<div class="archiveHead"><div class="archiveIntro"><span class="largeMark archive">' +
    svg("archive", 27) +
    '</span><div class="shrink"><h2>' +
    fmt(rows.length) +
    ' direct members</h2><div class="muted">' +
    (n === c.top ? `${fmt(c.r.count)} including nested entries` : e(n.c.path)) +
    "</div></div></div>" +
    '<div class="fileBar">' +
    groups
      .map(
        ([type, num]) =>
          '<button class="' +
          type +
          '" title="' +
          e(type) +
          '" data-do="type-member" ' +
          attr(type) +
          ' style="flex-grow:' +
          num +
          '"></button>',
      )
      .join("") +
    "</div>" +
    '<div class="fileLegend">' +
    groups
      .map(
        ([type, num]) =>
          '<button data-do="type-member" ' +
          attr(type) +
          ' class="' +
          type +
          (c.group === type ? " sel" : "") +
          '"><i></i>' +
          e(human(type)) +
          " " +
          fmt(num) +
          "</button>",
      )
      .join("") +
    "</div>" +
    '<label class="findLocal">' +
    svg("search", 16) +
    '<input type="search" id="member-search" value="' +
    e(c.memberQuery) +
    '" placeholder="Find by name, path or digest" aria-label="Search archive members"></label></div><div id="fileRows">' +
    archiveRows(c) +
    "</div>"
  );
}
export function archiveRows(c) {
  let n = c.node,
    all = n.nodes,
    q = lower(c.memberQuery || ""),
    start = c.memberStart || 0;
  if (q) {
    all = [];
    const add = (node) => {
      for (const x of node.nodes) {
        if (lower(`${x.c.path} ${x.t} ${x.h} ${x.m}`).includes(q)) all.push(x);
        add(x);
      }
    };
    add(n);
  }
  if (c.group) all = all.filter((x) => group(x.m) === c.group);
  const display = all.slice(start, start + 50);
  if (c.sample.mail && n === c.top)
    for (const item of display) if (item.parent === n && c.sample.mail[item.idx]?.[0]) item.t = c.sample.mail[item.idx][0];
  return (
    (display.length
      ? memberList(display)
      : empty("No members found", "Try another name or clear the type filter.", action("reset-members", "Clear", "reset"))) +
    (all.length > 50 ? pager("member-page", start, 50, all.length) : "")
  );
}
export function bytePreview(b, base) {
  if (!b?.length) return "";
  const rows = [];
  for (let i = 0; i < b.length; i += 16) {
    const slice = b.subarray(i, i + 16);
    rows.push(
      "<div><span>" +
        (base + i).toString(16).padStart(8, "0") +
        "</span> " +
        Array.from(slice, (x) => x.toString(16).padStart(2, "0"))
          .join(" ")
          .padEnd(47) +
        "  <em>" +
        e(Array.from(slice, (x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : ".")).join("")) +
        "</em></div>",
    );
  }
  return `<pre class="hex">${rows.join("")}</pre>`;
}
export function binary(c) {
  return (
    '<article class="paper otherView"><span class="largeMark ' +
    group(c.m) +
    '">' +
    svg(group(c.m), 31) +
    "</span><h2>" +
    e(c.node.t) +
    "</h2><p>" +
    e(c.m) +
    " · " +
    (c.length ? size(c.length) : "Member") +
    "</p>" +
    (c.file
      ? '<div class="pageCode"><strong>Byte viewer</strong><span class="spacer"></span>' +
        btn("hex-page", "back", "Previous bytes", attr(Math.max(0, c.hex - 512)) + (c.hex === 0 ? " disabled" : "")) +
        btn("hex-page", "next", "Next bytes", attr(c.hex + 512) + (c.hex + 512 >= c.length ? " disabled" : "")) +
        '</div><div id="binary"></div>'
      : '<p class="explain">The record and its metadata are included. Open the source to view the bytes or use the native reader for this format.</p>') +
    '<div class="row groupButtons">' +
    (c.file ? action("download", "Save file", "download") : action("connect", "Open original", "folder")) +
    action("copy-command", "Copy reader command", "code") +
    "</div></article>"
  );
}
