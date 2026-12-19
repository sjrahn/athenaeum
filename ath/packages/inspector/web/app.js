import { formatAddress, parseAddress } from "@ath/engine/address/address.ts";
import { parseAnchor, regionProblem } from "@ath/engine/address/anchor.ts";
import { basename, fmt, label, lower, movie, raster, size, tableMime, textMime } from "./catalog.js";
import { metadata, renderedRecord, yamlPanel } from "./document.js";
import { activeNode, addressChange, addressHTML, rangeLabel, segments, sideRows, syncEditors, uri } from "./explorer.js";
import { hideMenu, Library, option, showMenu } from "./library.js";
import { connections, LiveShelf, liveFooter, session, welcome } from "./live.js";
import {
  bindPlayer,
  bindSurface,
  bindTimeline,
  drawBox,
  mediaMarkup,
  mediaPaint,
  overlay,
  pausePlayer,
  playback,
  seek,
  setWindow,
  timeInput,
  timeline,
  validBox,
} from "./media.js";
import { buildTree, chain, openMember, range, sniff } from "./members.js";
import { layoutOf, pdfHint, pdfPage, spots, textMap } from "./pdf.js";
import { byteWindow, lineBlocks, nearest, scopes, textPreview, touches } from "./reading.js";
import { bytes, checkFile, delay, Folder, read64, Shelf } from "./shelf.js";
import {
  $,
  $$,
  action,
  attr,
  btn,
  clipboard,
  closeDialog,
  download,
  e,
  empty,
  human,
  initIcons,
  numeric,
  shortHash,
  showDialog,
  svg,
  toast,
} from "./ui.js";
import { archive, archiveRows, binary, bytePreview, fileFooter, mast, readerBar, readingView, stageTools, tabular } from "./view.js";

// The only mutable state is this tab. The inspector never writes to an instance or a store.
let shelf,
  lib,
  c,
  serial = 0,
  paintId = 0,
  progressId = 0,
  task,
  back = [],
  forward = [],
  notes = new Map(),
  folderRequest;
const isSmall = () => innerWidth <= 790,
  collapsible = () => innerWidth <= 1110;
const mobilePanel = () => $("#app").classList;
const saved = () => notes.get(c.r.h) ?? [];
const bookmarked = () => saved().some((x) => x.uri === uri(c));
const qValue = (s) => `'${s.replaceAll("'", "'\\''")}'`;
const current = () => (c ? { h: c.r.h, k: c.node.k, at: uri(c), view: c.view } : null);
function stale(id) {
  return id !== serial;
}
function updateHistory() {
  for (const [name, arr] of [
    ["back", back],
    ["forward", forward],
  ])
    $(`[data-do="${name}"]`).disabled = arr.length === 0;
}
function pushHistory() {
  if (c) {
    back.push(current());
    if (back.length > 90) back.shift();
    forward = [];
  }
  updateHistory();
}
function dismiss() {
  mobilePanel().remove("drawerLeft", "drawerRight");
  hideMenu();
}
function right(force = false) {
  mobilePanel().remove("expanded", "drawerLeft");
  if (collapsible()) mobilePanel().toggle("drawerRight", force || !mobilePanel().contains("drawerRight"));
  else mobilePanel().toggle("noRight", !force && !mobilePanel().contains("noRight"));
}
function fail(err) {
  if (err?.name === "AbortError") return;
  toast(err?.message?.slice?.(0, 275) || String(err), true);
}
function showIssue(c) {
  const notice = $("#notice");
  notice.textContent = c.issue || "";
  notice.hidden = !c.issue || c.view !== "artifact";
}
function busy(label = "", ratio) {
  const el = $("#progress");
  el.hidden = !label;
  el.innerHTML = !label
    ? ""
    : '<span class="loader"></span><span class="ell">' +
      e(label) +
      "</span>" +
      (ratio != null ? `<progress max="1" value="${ratio}"></progress>` : "") +
      btn("stop", "x", "Cancel");
}
function cleanVisual() {
  if (!c) return;
  c.observer?.disconnect();
  c.observer = null;
  c.stripObserver?.disconnect();
  c.stripObserver = null;
  pausePlayer();
  if (c.url) URL.revokeObjectURL(c.url);
  c.url = null;
}
function blobLink(blob) {
  if (blob.url) return blob.url;
  c.url = URL.createObjectURL(blob);
  return c.url;
}
function abort() {
  task?.abort();
  task = null;
  progressId++;
  busy();
}
function connectFooter() {
  if (shelf.live) return liveFooter(shelf);
  const n = shelf.roots.size,
    qty = n + shelf.attached.size + (shelf.joinedRecords ? 1 : 0);
  $("#connect").innerHTML =
    '<span class="driveIcon">' +
    svg("drive", 19) +
    '<i class="' +
    (qty ? "ok" : "") +
    '"></i></span><span class="shrink"><strong>' +
    (qty ? "Connected files" : "Local snapshot") +
    "</strong><small>" +
    (n
      ? `${n} of ${Object.keys(shelf.stores).length} stores`
      : shelf.joinedRecords
        ? "Records linked"
        : shelf.attached.size
          ? `${fmt(shelf.attached.size)} attached`
          : "Connect originals") +
    "</small></span>";
}
function storeDialog() {
  if (shelf.live) return connections(shelf);
  const folders = Object.entries(shelf.stores)
    .map(([key, store]) => {
      const attached = shelf.roots.has(key);
      return (
        '<div class="folderRow"><div class="row">' +
        svg("drive", 19) +
        "<b>" +
        e(human(key)) +
        "</b>" +
        '<span class="spacer"></span>' +
        (attached
          ? `<span class="connected">${svg("check", 14)} Connected</span>`
          : action("store", "Choose folder", "folder", attr(key), "control mini")) +
        "</div>" +
        '<button class="pathLine" title="Copy path" data-do="copy-path" ' +
        attr(key) +
        "><code>" +
        e(store.path) +
        "</code>" +
        svg("copy", 14) +
        "</button></div>"
      );
    })
    .join("");
  showDialog(
    "Local files",
    "<p>This HTML contains a private catalogue and reading previews. Choose a folder to open full originals on demand. Files stay on this device.</p>" +
      '<div class="stack">' +
      folders +
      '</div><p class="explain">Choose the folder containing <code>store.yaml</code> and <code>artifacts</code>. On a Mac, copy the path and press <kbd>⇧ ⌘ G</kbd> in the picker. Folder access lasts for this tab.</p>' +
      '<div class="row wrapRow">' +
      action("file", "Open a file", "file") +
      action("records", "Link records folder", "folder") +
      action("record-file", "Open YAML", "code") +
      "</div>" +
      '<p class="explain">A file opens by content hash. Link the instance or its <code>corpus/records</code> folder to read updated records on selection and discover new ones. Drop files here at any time.</p>' +
      (shelf.joinedRecords ? action("discover", "Scan for new records", "refresh") : "") +
      (shelf.roots.size || shelf.attached.size || shelf.joinedRecords
        ? `<div class="modalActions">${action("disconnect", "Reload without linked files", "x")}</div>`
        : ""),
  );
}
async function chooseFolder(requested) {
  folderRequest = requested;
  if (typeof window.showDirectoryPicker === "function") {
    try {
      const handle = await window.showDirectoryPicker({ mode: "read" });
      if (handle) return attachFolder(new Folder(handle), requested);
    } catch (err) {
      if (err.name === "AbortError") return;
      if (!["SecurityError", "TypeError", "NotSupportedError"].includes(err.name)) throw err;
    }
  }
  $("#pick-folder").click();
}
async function discover() {
  if (!shelf.joinedRecords) return;
  let n = 0,
    skipped = 0;
  const id = ++progressId;
  for await (const file of shelf.joinedRecords.newFiles(shelf.shard, shelf.byId)) {
    if (id !== progressId) break;
    if (n % 20 === 0) {
      busy(`Finding new records · ${n}`);
      await delay();
    }
    try {
      await shelf.acceptRecord(file, true);
      n++;
    } catch {
      skipped++;
    }
  }
  if (id === progressId) {
    busy();
    await lib.apply(true);
    toast(`${fmt(n)} new records${skipped ? ` · ${skipped} incompatible files ignored` : ""}`, !!skipped);
  }
}
async function attachFolder(folder, request) {
  if (request === "records") {
    const f = await folder.yaml(c.r.h, shelf.shard);
    if (!f) throw Error("Select the corresponding records folder.");
    await shelf.acceptRecord(f);
    shelf.joinedRecords = folder;
  } else await shelf.connectStore(folder, request);
  closeDialog();
  connectFooter();
  await restore(current(), true);
  if (request === "records") await discover();
  else if (!c.issue) toast(`Store connected · ${folder.name}`);
}
async function attachOne(f) {
  if (!f) return;
  closeDialog();
  if (/^[a-f0-9]{64}\.yaml$/i.test(f.name)) {
    const r = await shelf.acceptRecord(f);
    await lib.apply();
    await open(r, { view: "record" });
    toast("Record opened in this tab");
    return;
  }
  abort();
  task = new AbortController();
  const id = ++progressId;
  try {
    const h = await shelf.attachFile(f, null, task.signal, (v, n) => busy(`Checking BLAKE3 · ${size(v)}`, v / n));
    if (id !== progressId) return;
    busy();
    connectFooter();
    if (c && (c.r.h === h || c.node.h === h)) await restore(current(), true);
    else await goAddress(h);
    toast("Original verified by BLAKE3");
  } finally {
    if (id === progressId) {
      busy();
      task = null;
    }
  }
}
async function verify() {
  if (!c.file) throw Error("Open the original to check its digest.");
  const x = c;
  abort();
  task = new AbortController();
  const id = ++progressId;
  try {
    if (x.file.verify) {
      busy("Checking original with Athenaeum…");
      await x.file.verify(task.signal);
    } else await checkFile(x.file, x.node.h, task.signal, (v, n) => busy(`Verifying ${size(v)} of ${size(n)}`, v / n));
    if (x !== c || id !== progressId) return;
    x.node.verified = true;
    $("#footer").innerHTML = fileFooter(c);
    refreshAside();
    toast("BLAKE3 matches the record.");
  } catch (err) {
    if (x === c && err.name !== "AbortError") {
      Object.assign(x, {
        file: null,
        dataFile: null,
        reading: null,
        rawText: false,
        layerPage: null,
        layout: null,
        canPlay: false,
        issue: err.message,
      });
      Object.assign(x.node, { file: null, origin: null, verified: false });
      if (x.r.clip && x.node === x.top) {
        x.clip = x.canPlay = true;
      }
      await visual();
    }
    throw err;
  } finally {
    if (id === progressId) {
      busy();
      task = null;
    }
  }
}
function help() {
  showDialog(
    "Athenaeum inspector",
    "<p>Browse the catalogue, inspect the canonical record and build exact source addresses. This is a read-only view. Previews, extracted text and selections are never signed readings.</p>" +
      '<div class="helpGrid">' +
      [
        ["⌘ K  /", "Search the catalogue or paste an ath:// address"],
        ["↑  ↓", "Previous or next result"],
        ["1  2  3", "Artifact, rendered record or YAML"],
        ["R", "Draw a region on a page, image or video"],
        ["Space", "Play or pause a recording"],
        ["I  O", "Set in and out points at the playhead"],
        ["Shift + drag", "Draw a new interval on the timeline"],
        ["F", "Expand or restore the viewer"],
        ["Esc", "Close an overlay or leave focus mode"],
      ]
        .map(([k, v]) => `<div><kbd>${e(k)}</kbd><span>${e(v)}</span></div>`)
        .join("") +
      "</div>" +
      "<p>Choose an embedded member to follow its source path. Byte and time ranges include their start and exclude their end. Pages start at 1. Rows and columns start at 0. Marks last for this tab.</p>" +
      '<p class="explain">' +
      e(shelf.instance) +
      " · " +
      fmt(shelf.records.length) +
      " records · " +
      fmt(shelf.placements) +
      (shelf.live
        ? " nested entries. The local session verifies originals by BLAKE3 and serves file ranges on demand.</p>"
        : " embedded entries at export. This file includes private metadata and excerpts. Keep it with your private files.</p>") +
      '<div class="row wrapRow">' +
      action("connect", shelf.live ? "Instance" : "Local files", shelf.live ? "drive" : "folder") +
      action("credits", "Components", "info") +
      "</div>",
  );
}

function freshState(r, doc, tree, node, paneName = "segments") {
  return {
    r,
    doc,
    tree,
    top: tree.top,
    nodes: tree.nodes,
    node,
    m: node.m,
    view: "artifact",
    pane: paneName,
    scopes: scopes(doc),
    scopeStart: 0,
    sample: node === tree.top ? shelf.sample(r) : {},
    track: null,
    box: null,
    cell: null,
    column: null,
    time: null,
    now: 0,
    playing: false,
    duration: 0,
    explicit: false,
    pages: node.intr.page_count || 1,
    page: 1,
    zoom: 1,
    hex: 0,
    span: null,
    at: "",
    textLayer: false,
    rawText: false,
    rawStart: 0,
    docStart: 0,
    colStart: 0,
    reading: null,
    granularity: "native",
    drawing: false,
    list: "",
    childQ: "",
    listStart: 0,
    memberStart: 0,
    memberQuery: "",
    group: null,
    issue: "",
    playable: false,
    yamlWrap: true,
    yamlStart: 0,
    yamlQ: "",
    yamlMatch: -1,
    yamlText: null,
    loop: false,
    muted: false,
  };
}
async function locateNode(x, node, signal) {
  if (shelf.live) return shelf.source(x.r, node, signal);
  if (shelf.attached.has(node.h)) return { file: shelf.attached.get(node.h), origin: "Opened file", verified: true };
  if (node === x.top) return shelf.fromStore(x.r);
  if (shelf.byId.has(node.h)) {
    const data = await shelf.fromStore(shelf.byId.get(node.h));
    if (data) return data;
  }
  if (!node.parent) return null;
  const parent = node.parent;
  if (!parent.file) {
    const d = await locateNode(x, parent, signal);
    if (!d?.file) return null;
    Object.assign(parent, d);
    parent.m = await sniff(parent.file, parent.m);
  }
  return openMember(parent, node.c, signal);
}
function clearAddress() {
  Object.assign(c, { span: null, cell: null, column: null, box: null, at: "", explicit: false, drawing: false });
  if (c.duration) c.time = [0, c.duration];
}
function useTrack(node) {
  c.track = node;
  c.duration = Math.min(...[c.fullD, node?.intr.duration].filter((d) => Number.isFinite(d) && d > 0));
  if (!Number.isFinite(c.duration)) c.duration = 0;
  c.time = c.duration ? [0, c.duration] : null;
  c.explicit = false;
  c.at = "";
  if (node?.intr.type !== "video") c.box = null;
}
function applyAt(at, recorded = false) {
  const address = parseAddress(at),
    r = address.regions[0];
  if (!recorded && address.regions.length > 1) throw Error("Only single regions and recorded unions can be opened here.");
  const intr = { ...c.node.intr, bytes: c.length || undefined, mime: c.m };
  if (c.duration) intr.duration = c.duration;
  if (c.node.nodes?.length) intr.constituents = c.node.nodes.map((n) => n.c);
  const error = regionProblem(intr, r);
  if (error && !recorded && !r.path) throw Error(`This address is outside the source. ${error}`);
  if (!recorded) {
    if (r.page && !/pdf/.test(c.m)) throw Error("This file has no pages.");
    if ((r.row != null || r.col != null) && !tableMime(c.m)) throw Error("This is not tabular data.");
    if (r.bbox && c.track && c.track.intr.type !== "video") throw Error("This track has no video frames.");
    if (r.bbox && !raster(c.m) && c.m !== "application/pdf" && !c.m.startsWith("video/")) throw Error("No visual surface at this address.");
    if (r.t && !movie(c.m)) throw Error("This source has no time axis.");
    if (r.bytes && (!(textMime(c.m) || c.m === "message/rfc822" || c.m === "image/svg+xml") || tableMime(c.m)))
      throw Error("This source does not use byte selections.");
  }
  clearAddress();
  c.recorded = recorded;
  if (r.page) c.page = r.page;
  if (r.bbox) c.box = [...r.bbox];
  if (r.t) {
    if (c.duration) setWindow(c, ...r.t);
    else {
      c.time = [...r.t];
      c.explicit = true;
    }
    c.now = r.t[0];
  }
  if (r.bytes) c.span = [...r.bytes];
  if (r.row != null) c.cell = [r.row, r.col ?? null];
  if (r.col != null && r.row == null && !recorded) {
    if (Number.isInteger(intr.columns) && r.col >= intr.columns) throw Error("That column does not exist.");
    c.column = r.col;
  }
  if (recorded || address.aspect) c.at = formatAddress(address);
}
async function open(r, options = {}) {
  if (!r) return;
  const id = ++serial;
  if (!options.restore) pushHistory();
  dismiss();
  abort();
  cleanVisual();
  paintId++;
  if (shelf.live) {
    task = new AbortController();
    busy("Reading the record…");
    try {
      await shelf.ensure(r, task.signal);
    } catch (err) {
      if (stale(id)) return;
      busy();
      task = null;
      if (c) await visual();
      if (err.name === "AbortError") return;
      throw err;
    }
    if (stale(id)) return;
    busy();
  }
  const prev = c,
    was = prev?.pane || "segments";
  if (shelf.joinedRecords && !options.same)
    try {
      await shelf.reload(r);
    } catch {
      if (stale(id)) return;
      toast("Could not read the linked YAML. Showing the last available record.", true);
    }
  if (stale(id)) return;
  const doc = shelf.doc(r),
    tree = options.tree || (options.same && c && c.r === r && c.doc === doc ? c.tree : buildTree(r, doc));
  let node = tree.nodes[options.k] || tree.top;
  if (options.subject && options.subject !== r.h) node = tree.nodes.find((n) => n.h === options.subject) ?? tree.top;
  let track = null;
  if (node.parent && movie(node.parent.m) && node.c.kind === "part" && node.intr.type) {
    track = node;
    node = node.parent;
  }
  const x = freshState(r, doc, tree, node, options.pane ?? (options.same ? was : "segments"));
  c = x;
  lib.active(r);
  updateHistory();
  Object.assign(x, { view: options.view || "artifact" });
  if (!options.at && !options.restore && x.node === tree.top) {
    const match = lib.matches?.get(r.h);
    if (lib.childHits.has(r.h)) {
      x.list = "children";
      x.childQ = lib.childHits.get(r.h);
    }
    if (match?.kind === "pages") {
      x.page = match.i + 1;
      x.list = "pages";
      x.childQ = match.token;
    } else if (match?.kind === "children") {
      x.list = "children";
      x.childQ = match.token;
    } else if (match?.kind === "record") x.view = "record";
    else if (match) x.textMatch = match;
  }
  $("#mast").innerHTML = mast(x, false);
  $("#primary").innerHTML = '<div class="loadingPane"><span class="loader"></span></div>';
  $("#notice").hidden = true;
  $("#details").textContent = "";
  $("#address").textContent = "";
  $("#footer").textContent = "";
  task = new AbortController();
  const signal = task.signal;
  if (node !== tree.top) busy("Opening member…");
  else if (shelf.live) busy("Locating and verifying the original…");
  try {
    const accessed = await locateNode(x, node, signal);
    if (stale(id)) return;
    if (accessed?.file) {
      if (!accessed.verified && accessed.file.size <= 32 * 1024 * 1024) {
        await checkFile(accessed.file, node.h, signal);
        accessed.verified = true;
      }
      if (stale(id)) return;
      if (node !== tree.top) accessed.m = await sniff(accessed.file, node.m);
      Object.assign(node, accessed);
    }
  } catch (err) {
    if (stale(id) || (signal.aborted && !shelf.live)) return;
    x.issue = signal.aborted ? "Reading stopped. Refresh the record to retry." : err.message;
    Object.assign(node, { file: null, origin: null, verified: false });
  }
  if (stale(id)) return;
  busy();
  task = null;
  x.m = node.m;
  x.file = node.file || null;
  if (!x.file && raster(x.m) && shelf.art?.[node.h] != null) {
    x.memberPoster = shelf.image(`a${shelf.art[node.h]}`);
    node.origin = "Embedded illustration";
  }
  x.length = x.file?.size ?? node.intr?.bytes ?? 0;
  if (x.file) x.dataFile = x.file;
  else if (x.sample.raw && !x.issue) {
    x.dataFile = new Blob([read64(x.sample.raw)], { type: x.m });
    x.partial = !!x.sample.partial;
  }
  const visualTrack = node.nodes.find((n) => n.intr?.type === "video")?.intr;
  x.dimensions =
    node.intr?.width && node.intr?.height
      ? [node.intr.width, node.intr.height]
      : visualTrack?.width
        ? [visualTrack.width, visualTrack.height]
        : null;
  if (movie(x.m)) {
    x.clip = !x.file && node === tree.top && r.clip;
    x.canPlay = !!(x.file || x.clip);
    x.fullD = node.intr.duration || Math.max(0, ...node.nodes.map((n) => n.intr?.duration || 0));
    useTrack(track);
    if (options.track != null) useTrack(tree.nodes[options.track]);
  }
  if (options.at)
    try {
      applyAt(options.at, !!options.recorded);
    } catch (err) {
      fail(err);
    }
  if (x.issue && x.view !== "artifact") toast(x.issue, true);
  await visual();
  if (stale(id)) return;
  if (options.toTop) $("#primary").scrollTop = 0;
}
function selectNode(k) {
  const node = c.nodes[k];
  if (node?.parent === c.node && movie(c.m) && node.intr.type) {
    trackSelected(node);
    return;
  }
  return open(c.r, { same: true, k, view: "artifact", pane: "segments" });
}
function trackSelected(node) {
  const prior = c.time,
    explicit = c.explicit;
  useTrack(c.track === node ? null : node);
  if (explicit && prior && prior[0] < c.duration) setWindow(c, prior[0], Math.min(prior[1], c.duration));
  changed();
  if (c.view === "artifact" && movie(c.m)) mediaPaint(c);
}
async function visitAnchor(r, subject, at, opts = {}) {
  if (shelf.live) {
    const start = serial;
    await shelf.ensure(r);
    if (start !== serial) return;
  }
  const parsed = parseAddress(at),
    reg = parsed.regions[0],
    tree = c?.r === r && c.doc === shelf.doc(r) ? c.tree : buildTree(r, shelf.doc(r));
  const base = subject === r.h ? tree.top : tree.nodes.find((n) => n.h === subject);
  if (!base) throw Error("That member digest is not present in this record.");
  let node = base;
  if (reg.path != null) {
    const matches = base.nodes.filter((n) => n.c.path === reg.path);
    if (matches.length !== 1) throw Error("The path is missing or ambiguous in this container.");
    node = matches[0];
    delete reg.path;
    if (!Object.keys(reg).length) reg.whole = true;
  }
  const news = node.k;
  const target = formatAddress(parsed);
  await open(r, { ...opts, tree, k: news, at: target });
}
async function goAddress(text, opts = {}) {
  const m = /^(?:ath:\/\/|b3:)?([a-fA-F0-9]{8,64})(?:\?(.+))?$/.exec(text.trim());
  if (!m) throw Error("Paste an ath:// address or at least 8 digest characters.");
  const pref = m[1].toLowerCase(),
    top = shelf.records.filter((r) => r.h.startsWith(pref));
  if (top.length > 1) throw Error("Several records match. Use a longer digest.");
  const match = top.length ? { item: top[0], hash: top[0].h } : await shelf.owner(pref);
  if (!match) throw Error("No matching record or member.");
  return visitAnchor(match.item, match.hash, m[2] || "whole", opts);
}
async function restore(snapshot, reopen = false) {
  if (!snapshot) return;
  const r = shelf.byId.get(snapshot.h);
  if (!r) return;
  const { hash: h, address } = parseAnchor(snapshot.at);
  const anchor = formatAddress(address);
  try {
    return await visitAnchor(r, h, anchor, {
      restore: true,
      view: snapshot.view,
      pane: reopen ? c?.pane : "segments",
      recorded: address.regions.length > 1,
    });
  } catch {
    if (!r) return;
    return open(r, { restore: true, k: snapshot.k, view: snapshot.view });
  }
}
async function travel(backwards) {
  const origin = backwards ? back : forward,
    target = backwards ? forward : back;
  if (!origin.length) return;
  target.push(current());
  await restore(origin.pop());
  updateHistory();
}

function refreshAside(keep = true) {
  if (!c) return;
  const detail = $("#details"),
    pos = keep ? detail.scrollTop : 0,
    oldSide = keep ? $("#sideRows")?.scrollTop || 0 : 0;
  const meta = c.pane === "metadata",
    node = activeNode(c);
  for (const b of $$("[data-pane]")) {
    b.classList.toggle("active", b.dataset.pane === c.pane);
    b.setAttribute("aria-pressed", String(b.dataset.pane === c.pane));
  }
  detail.innerHTML = meta ? metadata(c.r, c.doc, node, c.node.origin, node === c.node && node.verified) : segments(c, saved());
  detail.scrollTop = pos;
  if ($("#sideRows")) $("#sideRows").scrollTop = oldSide;
  if (c.layout) spots(c, $("#hotspots"));
  $("#address").innerHTML = addressHTML(c, bookmarked());
}
function changed(mode = "finish") {
  if (mode !== "duration") c.at = "";
  if (mode === "duration" && !c.fullD) c.fullD = c.duration;
  if (mode === "drag") {
    syncEditors(c);
    addressChange(c, bookmarked());
    return;
  }
  refreshAside();
  mediaPaint(c);
  drawBox(c);
  $("#regionBtn")?.classList.toggle("active", c.drawing);
  $('.stageTools [data-do="draw"]')?.classList.toggle("active", c.drawing);
  for (const el of $$(".piece")) {
    const row = c.reading?.blocks?.[Number(el.dataset.idx)];
    el.classList.toggle("selected", !!(row && touches(c.span, row[1], row[2])));
  }
}
function editField(input) {
  const key = input.dataset.field,
    v = input.value.trim();
  const parse = (key) => {
    const text = $(`[data-field="${key}"]`).value.trim();
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) throw Error("Enter a number.");
    return Number(text);
  };
  try {
    if (key === "in" || key === "out") {
      const t = timeInput(v),
        j = key === "out" ? 1 : 0;
      setWindow(c, j ? c.time[0] : t, j ? t : c.time[1]);
      seek(c, t);
    } else if (key?.startsWith("box")) {
      const values = [0, 1, 2, 3].map((i) => parse(`box${i}`));
      const axis = Number(key.at(-1));
      if (axis < 2 && values[axis] >= 0 && values[axis] < 1) values[axis + 2] = Math.min(values[axis + 2], 1 - values[axis]);
      c.box = validBox(values);
      c.drawing = false;
    } else if (key === "row" || key === "col") {
      const a = $('[data-field="row"]').value.trim(),
        b = $('[data-field="col"]').value.trim();
      const row = a ? parse("row") : null,
        col = b ? parse("col") : null;
      if (row == null && col == null) {
        clearAddress();
        changed();
        return;
      }
      if (row === null) {
        if (!Number.isInteger(col) || col < 0 || col >= (c.reading?.cols ?? c.node.intr.columns))
          throw Error("Choose a column from this table.");
        return sheet(null, col);
      }
      if (
        !Number.isSafeInteger(row) ||
        row < 0 ||
        row >= (c.reading?.table?.length ?? c.node.intr.rows) ||
        (col != null && (!Number.isInteger(col) || col < 0 || col >= (c.reading?.table?.[row]?.cells.length ?? c.node.intr.columns)))
      )
        throw Error("Choose a row and column that exist.");
      return sheet(row, col);
    } else {
      const a = parse("start"),
        b = parse("end");
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b > c.length || a >= b)
        throw Error("Enter a nonempty range within the source file.");
      c.span = [a, b];
      if (c.rawText) void sourceWindow(a);
    }
    changed();
  } catch (err) {
    fail(err);
    refreshAside();
  }
}
function setupGeneral() {
  const all = $$("[data-view]");
  for (const v of all) {
    v.classList.toggle("active", v.dataset.view === c.view);
    v.setAttribute("aria-pressed", String(v.dataset.view === c.view));
  }
  $("#mast").innerHTML = mast(c, c.view !== "artifact");
  $("#footer").innerHTML = fileFooter(c);
  $("#primary").className = c.view;
}
async function visual(refresh = false) {
  if (!c) return;
  cleanVisual();
  const token = ++paintId,
    x = c,
    valid = () => token === paintId && c === x;
  const area = $("#primary");
  setupGeneral();
  area.innerHTML = "";
  area.scrollTop = 0;
  const m = x.m,
    r = x.r;
  try {
    if (x.view === "yaml") {
      area.classList.add("yamlPane");
      if (shelf.live && !x.yamlText) area.innerHTML = '<div class="loadingPane"><span class="loader"></span></div>';
      x.yamlText ??= await shelf.raw(r);
      const text = x.yamlText;
      if (!valid()) return;
      area.innerHTML = yamlPanel(text, r, x.yamlStart, x.yamlQ, x.yamlMatch, x.yamlWrap);
      if (x.yamlMatch >= 0) {
        const mark = $(".yamlrow mark");
        mark?.scrollIntoView({ block: "center", inline: "center" });
      }
    } else if (x.view === "record") {
      area.classList.add("docPane");
      area.innerHTML = renderedRecord(r, x.doc, x.top, x.scopes, x.scopeStart);
    } else if (movie(m)) {
      const audio = m.startsWith("audio/");
      const src = x.file
        ? blobLink(x.file.slice(0, x.file.size, m))
        : x.clip
          ? blobLink(new Blob([bytes("movie")], { type: "video/mp4" }))
          : "";
      const poster = x.r.media && x.node === x.top ? shelf.image(`p${x.r.index}`) : "";
      area.classList.add("mediaArea");
      area.innerHTML = mediaMarkup(x, x.sample, src, poster, audio);
      bindSurface(x, x.sample.ratio || (x.dimensions ? x.dimensions[0] / x.dimensions[1] : 16 / 9), changed);
      bindPlayer(x, x.sample, changed);
      if (shelf.live && x.file && x.node === x.top && r.d > 0 && !x.sample.frames && !x.sample.peaks) {
        shelf
          .timeline(r)
          .then((data) => {
            if (!valid() || !$("#timing") || !x.duration) return;
            Object.assign(x.sample, data);
            $("#timing").innerHTML = timeline(x, x.sample);
            bindTimeline(x, changed);
            if ($("#player")?.error) seek(x, x.now || 0);
          })
          .catch(() => {});
      }
      $("#loop")?.classList.toggle("active", x.loop);
      if (x.muted && $("#volume")) $("#volume").innerHTML = svg("mute");
    } else if (m === "application/pdf" || raster(m)) {
      area.classList.add("staticArea");
      const pdf = m === "application/pdf",
        scan = pdf && x.sample.scans?.includes(x.page);
      const poster =
        x.memberPoster ||
        (x.node === x.top && r.media
          ? scan
            ? shelf.image(`s${r.index}-${x.page}`)
            : !pdf || x.page === 1
              ? shelf.image(`p${r.index}`)
              : ""
          : "");
      if (pdf && x.layerPage !== x.page) {
        x.layerPage = x.page;
        x.layout = layoutOf(x.sample, x.page);
      }
      const text = pdf && (x.sample.pages?.[x.page - 1] || x.layout?.lines.map((item) => item.text).join("\\n"));
      const usePdf = pdf && x.file && !x.textLayer,
        layoutOnly = pdf && !x.file && !poster && x.layout && !x.textLayer;
      const src = !pdf && x.file ? blobLink(x.file.slice(0, x.file.size, m)) : !x.textLayer ? poster : "";
      x.noFrame = !usePdf && !src && !layoutOnly;
      x.layoutOnly = !!layoutOnly;
      if (x.noFrame) {
        area.innerHTML =
          stageTools(x) +
          (text
            ? `<div class="pdfHint"><div class="hintMark">Extracted text · Page ${x.page}</div><pre>${e(text)}</pre></div>`
            : empty(
                "Open the original",
                pdf ? "This page has no saved image. Connect the store to render it." : "This member needs the original file.",
                action("connect", "Open original", "folder"),
              ));
      } else {
        area.innerHTML =
          stageTools(x) +
          '<div id="stageArea" class="pictureArea ' +
          (pdf ? "pdfArea" : "") +
          '"><div class="stageCenter"><div id="surface">' +
          (usePdf || layoutOnly
            ? `<canvas id="pageImage" aria-label="${layoutOnly ? "Text layout of" : "Rendered"} page ${x.page}"></canvas>`
            : '<img decoding="sync" alt="Artifact preview" id="pageImage" draggable="false">') +
          (pdf ? '<div id="hotspots" aria-label="Page text regions"></div>' : "") +
          overlay() +
          "</div></div></div>";
        if (usePdf) {
          try {
            const res = await pdfPage(x.file, x.page, $("#pageImage"), Math.max(2, x.zoom * 2));
            if (!valid()) return;
            x.pages = res.count;
            x.layout = res.layer || x.layout;
            $(".stageTools").outerHTML = stageTools(x);
            bindSurface(x, res.width / res.height, changed);
          } catch (err) {
            if (!valid()) return;
            x.noFrame = true;
            area.innerHTML =
              stageTools(x) +
              empty(
                "Page unavailable",
                err.message,
                (text ? action("pdf-text", "Extracted text", "text") : "") + action("download", "Save PDF", "download"),
              );
          }
        } else if (layoutOnly) {
          textMap($("#pageImage"), x.layout);
          bindSurface(x, x.layout.ratio, changed);
        } else {
          const image = $("#pageImage");
          image.onload = () => {
            if (valid() && image.isConnected) bindSurface(x, image.naturalWidth / image.naturalHeight, changed);
          };
          image.onerror = () => {
            if (!valid()) return;
            if (poster && image.src !== poster) {
              image.src = poster;
              toast(
                shelf.live
                  ? "Showing a local preview. This browser cannot decode the original."
                  : "Showing the embedded image. This browser cannot decode the original.",
              );
              return;
            }
            area.innerHTML = empty(
              "Preview unavailable",
              "The browser cannot decode this image.",
              x.file ? action("download", "Save file", "download") : action("connect", "Open original", "folder"),
            );
          };
          bindSurface(x, x.sample.ratio || (x.dimensions ? x.dimensions[0] / x.dimensions[1] : 0.77), changed);
          image.src = src;
        }
      }
    } else if ((textMime(m) || m === "message/rfc822" || m === "image/svg+xml") && (x.dataFile || x.sample.blocks)) {
      area.classList.add("textArea");
      if (!x.reading || refresh) {
        const intr = x.node === x.top ? x.doc.intrinsics : { ...x.node.intr, constituents: x.node.c?.constituents };
        if (x.granularity === "lines" && x.dataFile) {
          const b = await range(x.dataFile, 0, Math.min(4194304, x.dataFile.size));
          x.reading = { blocks: lineBlocks(b, 0, intr.encoding), kind: "lines", limited: x.dataFile.size > b.length };
        } else x.reading = await textPreview(x.dataFile, m, intr, x.sample, x.readFrom || 0);
        if (!valid()) return;
        if (x.reading.exact === false && x.reading.kind === "mail") x.list = "children";
      }
      if (x.textMatch && !x.span && !x.cell) {
        const token = x.textMatch.token;
        const row = x.reading.table?.find((r) => r.cells.some((k) => lower(k.value).includes(token)));
        if (row) x.cell = [row.index, row.cells.findIndex((k) => lower(k.value).includes(token))];
        else {
          const block = x.reading.blocks?.find((b) => b[1] != null && lower(b[3]).includes(token));
          if (block) {
            x.span = block.slice(1, 3);
            x.list = "blocks";
            x.childQ = token;
          }
        }
        x.textMatch = null;
      }
      if (x.cell) {
        x.docStart = Math.floor(x.cell[0] / 40) * 40;
        if (x.cell[1] != null) x.colStart = Math.floor(x.cell[1] / 24) * 24;
      }
      if (x.column != null) x.colStart = Math.floor(x.column / 24) * 24;
      const table = x.reading?.table;
      if (table && !x.recorded) {
        if (
          (x.cell && (x.cell[0] >= table.length || (x.cell[1] != null && x.cell[1] >= table[x.cell[0]]?.cells?.length))) ||
          (x.column != null && x.column >= x.reading.cols)
        ) {
          x.docStart = x.colStart = 0;
          clearAddress();
          toast("The selected cell is outside this table.", true);
        }
      }
      let dest = null;
      if (x.span && !x.rawText) {
        const rows = x.reading.blocks || [];
        let idx = rows.findIndex((b) => b[1] === x.span[0] && b[2] === x.span[1]);
        if (idx < 0) idx = rows.findIndex((b) => touches(x.span, b[1], b[2]));
        if (idx !== -1) {
          x.docStart = Math.floor(idx / 160) * 160;
          dest = idx;
        }
      }
      area.innerHTML = `${readerBar(x)}<div id="reader" class="${x.rawText ? "sourcePane" : x.reading.table ? "tablePane" : "readingPane"}"></div>`;
      if (x.rawText) await sourceWindow(x.rawStart);
      else $("#reader").innerHTML = x.reading.table ? tabular(x) : readingView(x, shelf);
      if (!valid()) return;
      if (dest != null || x.cell || x.column != null)
        ($(".piece.selected,.csv .selected") || $(".csv .highlight"))?.scrollIntoView({
          block: "center",
          inline: "nearest",
        });
    } else if (x.node.nodes.length) {
      area.classList.add("archivePane");
      area.innerHTML = archive(x);
    } else {
      area.classList.add("otherPane");
      area.innerHTML = binary(x);
      if (x.file) {
        const raw = await range(x.file, x.hex, Math.min(x.length, x.hex + 512));
        if (!valid()) return;
        $("#binary").innerHTML = bytePreview(raw, x.hex);
      }
    }
  } catch (err) {
    if (!valid()) return;
    area.innerHTML = empty(
      "This view is unavailable",
      err.message,
      x.view === "yaml" && shelf.live ? action("refresh", "Reload record", "refresh") : action("show-yaml", "View record YAML", "code"),
    );
  }
  if (!valid()) return;
  $("#footer").innerHTML = fileFooter(x);
  $("#mast").innerHTML = mast(x, x.view !== "artifact");
  showIssue(x);
  refreshAside(false);
}
async function sourceWindow(request = 0) {
  if (!c.dataFile) {
    storeDialog();
    return;
  }
  const x = c,
    stage = $("#reader"),
    raw = x.dataFile;
  if (!stage) return;
  const base = Math.max(0, Math.min(raw.size - 1, request));
  const doc = await byteWindow(raw, base, Math.min(raw.size, base + 65536), x.node.intr?.encoding || "utf-8");
  if (!stage.isConnected || x !== c) return;
  x.rawStart = doc.from;
  x.map = doc.map;
  stage.innerHTML =
    '<div class="rawHead"><span>Bytes ' +
    fmt(doc.from) +
    "–" +
    fmt(doc.until) +
    " of " +
    fmt(raw.size) +
    '</span><span class="spacer"></span>' +
    btn("raw-page", "back", "Previous bytes", attr(Math.max(0, doc.from - 65536)) + (doc.from ? "" : " disabled")) +
    btn("raw-page", "next", "Next bytes", attr(doc.until) + (doc.until >= raw.size ? " disabled" : "")) +
    "</div>" +
    '<textarea wrap="soft" spellcheck="false" autocapitalize="off" aria-label="Source text, select text to address its bytes" id="sourceText" readonly></textarea><p class="sourceTip">' +
    e(
      tableMime(x.m)
        ? "Use Table to address a row, column or cell."
        : doc.exact
          ? "Select text to set its byte range."
          : "This byte window is not valid text. Use the numeric byte range.",
    ) +
    "</p>";
  const el = $("#sourceText");
  el.value = doc.text;
  let projected = null;
  if (x.span && x.span[0] < doc.until && x.span[1] > doc.from) {
    const a = nearest(doc.map, x.span[0]),
      b = nearest(doc.map, x.span[1]);
    el.focus();
    el.setSelectionRange(a, b);
    projected = [el.selectionStart, el.selectionEnd];
  }
  const select = () => {
    if (tableMime(x.m) || c !== x || !doc.exact || !el.isConnected || el.selectionEnd <= el.selectionStart) return;
    if (projected && el.selectionStart === projected[0] && el.selectionEnd === projected[1]) return;
    projected = null;
    const a = doc.map[el.selectionStart],
      b = doc.map[el.selectionEnd];
    if (b > a && (!x.span || x.span[0] !== a || x.span[1] !== b)) {
      x.span = [a, b];
      changed();
    }
  };
  el.onselect = select;
  el.onkeyup = select;
  el.onpointerup = select;
}
async function setPage(n) {
  if (n < 1 || n > c.pages || !Number.isInteger(n)) throw Error("That page is outside the document.");
  clearAddress();
  c.page = n;
  c.view = "artifact";
  c.textLayer = false;
  c.list = "pages";
  c.listStart = Math.floor((n - 1) / 36) * 36;
  await visual();
}
async function sheet(row, col = null) {
  c.at = "";
  c.span = null;
  c.column = row == null ? col : null;
  c.cell = row == null ? null : [row, col];
  c.view = "artifact";
  c.rawText = false;
  if (c.list !== "rows") {
    c.list = "rows";
    c.childQ = "";
  }
  if (!c.childQ) c.listStart = Math.floor((row || 0) / 36) * 36;
  if (c.reading?.table) {
    if (row != null) c.docStart = Math.floor(row / 40) * 40;
    if (col != null) c.colStart = Math.floor(col / 24) * 24;
    const pane = $("#reader");
    if (pane?.classList.contains("tablePane")) {
      const sc = $(".tableScroll"),
        x = sc?.scrollLeft,
        y = sc?.scrollTop;
      pane.innerHTML = tabular(c);
      $(".tableScroll").scrollLeft = x || 0;
      $(".tableScroll").scrollTop = y || 0;
      ($(".csv .selected") || $(".csv .highlight"))?.scrollIntoView({ block: "nearest", inline: "nearest" });
      changed();
      return;
    }
  }
  await visual();
}
function selectBlock(index) {
  const b = c.reading?.blocks?.[index];
  if (!b || b[1] == null) return;
  c.span = b.slice(1, 3);
  c.at = "";
  if (c.list !== "blocks") {
    c.list = "blocks";
    c.childQ = "";
  }
  if (!c.childQ) c.listStart = Math.floor(index / 36) * 36;
  if (c.view !== "artifact" || c.rawText || index < c.docStart || index >= c.docStart + 160) {
    c.view = "artifact";
    c.rawText = false;
    c.docStart = Math.floor(index / 160) * 160;
    return visual();
  }
  changed();
  $(".piece.selected")?.scrollIntoView({ block: "nearest" });
  const el = $(`.pick[data-do="block"][data-idx="${index}"]`);
  el?.scrollIntoView({ block: "nearest" });
}
function toggleSaved() {
  const data = saved(),
    address = uri(c),
    i = data.findIndex((x) => x.uri === address);
  if (i >= 0) data.splice(i, 1);
  else data.push({ uri: address, label: rangeLabel(c), entry: { ...current(), view: "artifact" } });
  notes.set(c.r.h, data);
  if (!data.length) lib.saved.delete(c.r.h);
  else lib.saved.add(c.r.h);
  refreshAside();
  if (lib.type === "saved") lib.apply(true);
  toast(i < 0 ? "Saved for this session" : "Selection removed");
}
function exportType() {
  const { regions, aspect } = parseAnchor(uri(c)).address;
  if (regions.length !== 1 || aspect) return null;
  const r = regions[0];
  if (r.col != null || r.row != null) return null;
  if (r.t) return c.track?.intr.type === "audio" || c.m.startsWith("audio/") ? "wav" : "mp4";
  if (r.page && c.m === "application/pdf") return "png";
  if (r.bytes) return "txt";
  if (!r.whole && r.path == null) return null;
  if (c.track || activeNode(c)?.c?.kind === "part") return "bin";
  const ext = label(c.m).toLowerCase();
  return /^(?:avif|png|jpg|jpeg|webp|gif|heic|pdf|zip|mp4|mov|webm|mp3|m4a|ogg|wav|json|txt|tsv|csv|md|xlsx|epub)$/.test(ext) ? ext : "bin";
}
function copyCommand(exporting = false) {
  let text = `./ath --profile reader --json resolve ${qValue(uri(c))} --trace`;
  if (exporting) {
    const ext = exportType();
    if (!ext) throw Error("The reader has no byte export for this selection.");
    text = `out=$(mktemp -d "$HOME/Downloads/ath-${c.node.h.slice(0, 12)}-XXXXXXXX") && ${text} --out "$out/selection.${ext}"`;
  }
  return clipboard(text, exporting ? "Export command" : "Reader command");
}
function moreMenu(button) {
  showMenu(
    button,
    (innerWidth <= 470 ? option("pin", lib.pins.has(c.r.h) ? "Remove bookmark" : "Bookmark artifact", "bookmark") : "") +
      option("copy-hash", "Copy artifact hash", "hash") +
      (c.node !== c.top ? option("copy-node", "Copy member hash", "copy") : "") +
      option("save-yaml", "Save YAML", "download") +
      option("copy-yaml", "Copy YAML", "code") +
      (c.file ? option("verify", "Verify original", "verify") + option("download", "Save file", "download") : "") +
      "<hr>" +
      option("connect", shelf.live ? "Instance connection" : "Local files", shelf.live ? "drive" : "folder") +
      option("refresh", "Reload record", "refresh") +
      option("help", "Help & shortcuts", "help"),
  );
}
function addressMenu(button) {
  const n = activeNode(c);
  showMenu(
    button,
    option("full-address", "Inspect address", "link") +
      (n.c?.kind === "asset" ? option("stable-uri", "Copy asset address", "copy") : "") +
      option("copy-command", "Copy reader command", "code") +
      (exportType() ? option("copy-export", "Copy export command", "download") : "") +
      option("go", "Open an address", "go") +
      option("reset-address", "Reset selection", "reset"),
  );
}
function fullAddress() {
  const n = activeNode(c);
  showDialog(
    "Source address",
    "<p>" +
      e(rangeLabel(c)) +
      '</p><textarea aria-label="Source address" id="exactAddress" class="uri" spellcheck="false" readonly>' +
      e(uri(c)) +
      "</textarea>" +
      '<div class="row wrapRow">' +
      action("copy-address", "Copy address", "copy", "", "control primary") +
      action("copy-command", "Copy reader command", "code") +
      "</div>" +
      (n.parent
        ? '<h3>Route through containers</h3><ol class="breadcrumbs">' +
          chain(n)
            .map((x) => `<li>${e(x.t)}<code>${e(x.c?.path || shortHash(x.h))}</code></li>`)
            .join("") +
          "</ol>"
        : "") +
      '<p class="explain">Run the reader command from the instance checkout to inspect this address and trace its source. It prints JSON.</p>' +
      (exportType()
        ? '<div class="row wrapRow">' +
          action("copy-export", "Copy export command", "download") +
          '</div><p class="explain">Run the export command to write a .' +
          e(exportType()) +
          " file in a new directory under Downloads." +
          (c.track && !c.explicit && !c.box ? " A track path alone exports encoded samples." : "") +
          "</p>"
        : "") +
      (n.c?.kind === "asset" ? action("stable-uri", "Copy the asset’s own address", "copy") : ""),
  );
}
async function saveAs() {
  if (!c.file) throw Error("Open the original first.");
  if (!c.node.verified) {
    await verify();
    if (!c.node.verified) return;
  }
  const n = c.node,
    file = c.file;
  let name = basename(n.c?.filename || n.c?.path || c.r.filename || n.h);
  if (!name || /^\d+-\d+$/.test(name) || !name.includes(".")) name = `${n.h.slice(0, 20)}.${label(c.m).toLowerCase()}`;
  if (!/\.(txt|csv|tsv|pdf|jpe?g|avif|png|webp|gif|heic|mp4|mov|webm|mp3|wav|m4a|flac|zip|epub|md|json|yaml|eml|xlsx)$/i.test(name))
    name += ".bin";
  download(file.slice(0, file.size, "application/octet-stream"), name);
}

async function act(id, el) {
  const key = el?.dataset.idx,
    n = Number(key);
  if (lib.choose(id, el)) return;
  switch (id) {
    case "open": {
      const typed = lib.search.value.trim();
      if (/^(?:ath:\/\/|b3:)?[a-f0-9]{8,64}(?:\?.+)?$/i.test(typed) && lib.hits.length === 1 && lib.hits[0].index === n)
        return goAddress(typed);
      return open(shelf.records[n]);
    }
    case "tab":
      if (el.dataset.view !== c.view) {
        c.view = el.dataset.view;
        return visual();
      }
      break;
    case "show-yaml":
      c.view = "yaml";
      return visual();
    case "pane":
      c.pane = el.dataset.pane;
      refreshAside(false);
      break;
    case "dismiss":
      return dismiss();
    case "back":
      return travel(true);
    case "forward":
      return travel(false);
    case "left":
      mobilePanel().remove("drawerRight", "expanded");
      mobilePanel().toggle(isSmall() ? "drawerLeft" : "noLeft");
      break;
    case "right":
      right();
      break;
    case "expand":
      mobilePanel().toggle("expanded");
      dismiss();
      break;
    case "help":
      return help();
    case "credits":
      return showDialog(
        "Components",
        '<p>The inspector runs locally with Athenaeum’s record and address code. The following licenses accompany its bundled components.</p><pre class="credits">' +
          e(new TextDecoder().decode(bytes("licenses"))) +
          "</pre>",
      );
    case "close-dialog":
      closeDialog();
      break;
    case "more":
      return moreMenu(el);
    case "address-menu":
      return addressMenu(el);
    case "full-address":
      return fullAddress();
    case "copy-hash":
      return clipboard(c.r.h, "Artifact hash");
    case "copy-node":
      return clipboard(c.node.h, "Member hash");
    case "copy-active":
      return clipboard(activeNode(c).h, "Digest");
    case "copy-address":
      return clipboard(uri(c));
    case "stable-uri":
      return clipboard(uri(c, true));
    case "copy-command":
      return copyCommand();
    case "copy-export":
      return copyCommand(true);
    case "copy-yaml":
      return clipboard(await shelf.verifiedYaml(c.r), "YAML");
    case "save-yaml": {
      const r = c.r,
        raw = await shelf.verifiedYaml(r);
      download(new Blob([raw], { type: "text/yaml;charset=utf-8" }), `${r.h}.yaml`);
      return;
    }
    case "go":
      showDialog(
        "Open an address",
        '<form id="addressForm"><label class="formField"><span>Artifact hash or ath:// address</span><textarea spellcheck="false" id="goto" class="uri" placeholder="ath://…"></textarea></label><div class="modalActions"><button class="control primary" type="submit">Open address</button></div></form>',
      );
      $("#goto").focus();
      break;
    case "save-selection":
      toggleSaved();
      break;
    case "restore-note":
      pushHistory();
      dismiss();
      return restore(saved()[n].entry);
    case "connect":
      return storeDialog();
    case "instance":
      if (!shelf.live || !shelf.instances.some((x) => x.id === n)) return;
      if (n === shelf.id) {
        closeDialog();
        return refreshLive(true);
      }
      location.assign(`?instance=${n}`);
      return;
    case "live-refresh":
      closeDialog();
      return refreshLive(true);
    case "copy-path":
      return clipboard(shelf.stores[key].path, "Folder path");
    case "file":
      $("#pick-original").click();
      break;
    case "record-file":
      $("#pick-record").click();
      break;
    case "store":
      return chooseFolder(key);
    case "records":
      return chooseFolder("records");
    case "discover":
      closeDialog();
      return discover();
    case "disconnect":
      return location.reload();
    case "refresh": {
      if (shelf.live) return refreshLive(true, true);
      const snapshot = current();
      if (shelf.joinedRecords) await shelf.reload(c.r);
      await restore(snapshot, true);
      toast(shelf.joinedRecords ? "Record reloaded from disk" : "Reopened the snapshot record");
      break;
    }
    case "verify":
      return verify();
    case "download":
      return saveAs();
    case "stop": {
      if (shelf.live) {
        abort();
        break;
      }
      const isOpening = !!task && !c?.dataFile && $("#progress")?.textContent.includes("member");
      abort();
      if (isOpening) {
        serial++;
        return open(c.r, { restore: true });
      }
      break;
    }
    case "page":
      if (collapsible()) dismiss();
      return setPage(n);
    case "pdf-text":
      c.textLayer = !c.textLayer;
      return visual();
    case "pdf-unit": {
      const kind = el.dataset.layer,
        row = c.layout?.[kind]?.[n];
      if (!row) return;
      c.box = row.bbox.slice();
      c.drawing = false;
      c.at = "";
      if (c.list !== kind) {
        c.childQ = "";
        c.list = kind;
      }
      if (!c.childQ) c.listStart = Math.floor(n / 36) * 36;
      if (collapsible()) dismiss();
      if (c.view !== "artifact" || c.textLayer) {
        c.view = "artifact";
        c.textLayer = false;
        await visual();
      } else changed();
      if (c.zoom > 1) $("#box")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    case "copy-page-hint": {
      const text = pdfHint(c);
      if (text) return clipboard(text, "Extracted text");
      break;
    }
    case "zoom-in":
    case "zoom-out":
    case "fit":
      c.zoom = numeric(id === "fit" ? 1 : c.zoom + (id === "zoom-in" ? 0.25 : -0.25), 1, 4);
      c.fit?.();
      if ($(".stageTools")) $(".stageTools").outerHTML = stageTools(c);
      break;
    case "draw":
      if (collapsible()) dismiss();
      c.drawing = !c.drawing;
      c.textLayer = false;
      if (c.view !== "artifact") {
        c.view = "artifact";
        await visual();
      }
      if (c.drawing) {
        $("#player")?.pause();
        toast("Drag on the image to draw a region.");
      }
      return changed();
    case "clear-box":
      c.drawing = false;
      c.box = null;
      return changed();
    case "reset-address":
      clearAddress();
      c.track = null;
      if (c.fullD) useTrack(null);
      if (c.view === "artifact") return visual();
      return changed();
    case "reset-time":
      c.time = [0, c.duration];
      c.explicit = false;
      return changed();
    case "mark-in":
      setWindow(c, Math.round(c.now * 1000) / 1000, c.time[1]);
      return changed();
    case "mark-out":
      setWindow(c, c.time[0], Math.min(c.duration, Math.round(c.now * 1000) / 1000));
      return changed();
    case "play":
      return playback(c);
    case "play-selection":
      if (collapsible()) dismiss();
      if (c.view !== "artifact") {
        c.view = "artifact";
        await visual();
      }
      $("#player")?.pause();
      seek(c, c.time[0]);
      return playback(c);
    case "mute": {
      const p = $("#player");
      if (!p) return;
      p.muted = !p.muted;
      c.muted = p.muted;
      el.innerHTML = svg(c.muted ? "mute" : "sound");
      break;
    }
    case "loop":
      c.loop = !c.loop;
      el.classList.toggle("active", c.loop);
      el.setAttribute("aria-pressed", String(c.loop));
      toast(c.loop ? "Loop enabled" : "Loop disabled");
      break;
    case "member":
      return selectNode(n);
    case "track":
      return trackSelected(c.nodes[n]);
    case "clear-track":
      return trackSelected(null);
    case "root":
      return selectNode(-1);
    case "parent":
      return selectNode(c.node.parent?.k ?? -1);
    case "all-members":
      c.pane = "segments";
      c.list = "children";
      c.view = "artifact";
      right(true);
      return visual();
    case "list-type":
      c.list = key;
      c.childQ = "";
      c.listStart = 0;
      return refreshAside();
    case "side-page":
      c.listStart = n;
      $("#sideRows").innerHTML = sideRows(c);
      $("#sideRows").scrollTop = 0;
      $(".explorerList")?.scrollIntoView({ block: "start" });
      break;
    case "scope": {
      const s = c.scopes[n],
        at = s.at + (el.dataset.col != null ? `&col=${el.dataset.col}` : "");
      return visitAnchor(c.r, c.r.h, at, { recorded: true, pane: "segments" });
    }
    case "scope-page":
      c.scopeStart = n;
      return visual();
    case "doc-page":
      c.docStart = n;
      c.span = null;
      c.cell = null;
      c.at = "";
      return visual();
    case "col-page":
      c.colStart = n;
      c.cell = null;
      c.column = null;
      c.at = "";
      return visual();
    case "member-page":
      c.memberStart = n;
      $("#fileRows").innerHTML = archiveRows(c);
      $("#fileRows").scrollTop = 0;
      break;
    case "type-member":
      c.group = c.group === key ? null : key;
      c.memberStart = 0;
      return visual();
    case "reset-members":
      c.group = null;
      c.memberQuery = "";
      c.memberStart = 0;
      return visual();
    case "block":
      if (collapsible()) dismiss();
      return selectBlock(n);
    case "column":
      return sheet(null, n);
    case "row":
      if (collapsible()) dismiss();
      return sheet(n, null);
    case "cell":
      return sheet(n, Number(el.dataset.col));
    case "show-span":
    case "raw-text":
      if (!c.dataFile || (c.span && c.span[0] >= c.dataFile.size)) return storeDialog();
      if (collapsible()) dismiss();
      c.view = "artifact";
      c.rawText = true;
      c.rawStart = Math.max(0, (c.span?.[0] || 0) - 80);
      return visual();
    case "raw-page":
      c.span = null;
      changed();
      return sourceWindow(n);
    case "read-view":
      c.rawText = false;
      return visual();
    case "next-text":
    case "first-text":
      c.readFrom = id === "next-text" ? c.reading.until : 0;
      c.docStart = 0;
      c.span = null;
      return visual(true);
    case "hex-page":
      c.hex = n;
      return visual();
    case "yaml-wrap":
      c.yamlWrap = !c.yamlWrap;
      $(".sourceCode").classList.toggle("wrapped", c.yamlWrap);
      el.classList.toggle("active", c.yamlWrap);
      el.setAttribute("aria-pressed", String(c.yamlWrap));
      $(".yamlrow mark")?.scrollIntoView({ block: "nearest" });
      break;
    case "yaml-page":
      c.yamlStart = n;
      c.yamlMatch = -1;
      return visual();
    case "yaml-find": {
      const q = $("#yaml-search").value;
      if (!q) return;
      const dir = Number(el.dataset.dir) || 1;
      let index =
        dir > 0
          ? c.yamlText.indexOf(q, q === c.yamlQ ? c.yamlMatch + 1 : 0)
          : c.yamlText.lastIndexOf(q, c.yamlMatch > 0 ? c.yamlMatch - 1 : c.yamlText.length);
      if (index < 0) index = dir > 0 ? c.yamlText.indexOf(q) : c.yamlText.lastIndexOf(q);
      if (index < 0) {
        toast("No match in this record");
        return;
      }
      c.yamlQ = q;
      c.yamlMatch = index;
      c.yamlStart = Math.max(0, index - 2500);
      await visual();
      $("#yaml-search")?.focus({ preventScroll: true });
      break;
    }
  }
}
async function dropped(dt) {
  const files = [...dt.files];
  let handle;
  if (dt.items?.length === 1 && typeof dt.items[0].getAsFileSystemHandle === "function") handle = await dt.items[0].getAsFileSystemHandle();
  if (handle?.kind === "directory") {
    const holder = new Folder(handle);
    let type;
    if (["records", "corpus"].includes(handle.name)) type = "records";
    else {
      try {
        await holder.get("athenaeum.yaml");
        type = "records";
      } catch {}
    }
    return attachFolder(holder, type);
  }
  if (files.length === 0) return;
  for (const f of files) await attachOne(f);
}
function events() {
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-do]");
    if (!b || (!b.closest("#menu") && !["filter", "sort", "more", "address-menu"].includes(b.dataset.do))) hideMenu();
    if (!b || b.disabled) return;
    if (b.closest("#menu")) hideMenu();
    if (
      ["filter", "sort", "more", "address-menu"].includes(b.dataset.do) &&
      $("#menu").dataset.anchor === b.dataset.do &&
      !$("#menu").hidden
    ) {
      hideMenu();
      return;
    }
    if (["filter", "sort", "more", "address-menu"].includes(b.dataset.do)) $("#menu").dataset.anchor = b.dataset.do;
    if (!["block"].includes(b.dataset.do)) ev.preventDefault();
    act(b.dataset.do, b).catch(fail);
  });
  // Keep the field the user clicked focused after a committed coordinate rebuilds the inspector.
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const active = document.activeElement,
        next = ev.target.closest(".measure")?.querySelector("input");
      if (next && active !== next && active?.matches("[data-field]")) {
        const key = next.dataset.field;
        requestAnimationFrame(() => {
          if (!next.isConnected) {
            const fresh = $(`[data-field="${key}"]`);
            fresh?.focus();
            fresh?.select();
          }
        });
      }
    },
    true,
  );
  document.addEventListener("change", (ev) => {
    const b = ev.target;
    if (b.matches("[data-field]")) return editField(b);
    if (b.id === "pageInput") return setPage(Number(b.value)).catch(fail);
    if (b.id === "seg-size") {
      c.granularity = b.value;
      c.span = null;
      c.docStart = 0;
      c.listStart = 0;
      return visual(true).catch(fail);
    }
    if (b.type !== "file") return;
    const picks = [...b.files];
    b.value = "";
    if (!picks.length) return;
    (async () => {
      if (b.id === "pick-folder") return attachFolder(Folder.files(picks), folderRequest);
      if (b.id === "pick-record" && picks.length > 1) {
        let added = 0,
          skipped = 0;
        for (const file of picks)
          try {
            await shelf.acceptRecord(file);
            added++;
          } catch {
            skipped++;
          }
        closeDialog();
        await lib.apply();
        toast(`${added} records opened · ${skipped} skipped`);
        return;
      }
      await attachOne(picks[0]);
    })().catch(fail);
  });
  document.addEventListener("input", (ev) => {
    const b = ev.target;
    if (b.id === "within") {
      c.childQ = b.value;
      c.listStart = 0;
      $("#sideRows").innerHTML = sideRows(c);
    }
    if (b.id === "member-search") {
      c.memberQuery = b.value;
      c.memberStart = 0;
      $("#fileRows").innerHTML = archiveRows(c);
      $("#fileRows").scrollTop = 0;
    }
    if (b.id === "yaml-search") {
      c.yamlQ = b.value;
      c.yamlMatch = -1;
    }
  });
  document.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (ev.target.id === "addressForm") {
      const s = $("#goto").value.trim();
      closeDialog();
      goAddress(s).catch(fail);
    }
  });
  $("#dialog").addEventListener("click", (ev) => {
    if (ev.target === $("#dialog")) {
      const r = ev.target.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) closeDialog();
    }
  });
  window.addEventListener("resize", () => {
    hideMenu();
    if (!collapsible()) dismiss();
  });
  window.addEventListener("keydown", (ev) => {
    const b = ev.target;
    if (ev.defaultPrevented) return;
    if (ev.key === "Escape") {
      if ($("#dialog").open) {
        closeDialog();
        return;
      }
      if (!$("#menu").hidden) {
        hideMenu();
        return;
      }
      if (c?.drawing) {
        c.drawing = false;
        changed();
        return;
      }
      dismiss();
      mobilePanel().remove("expanded");
      return;
    }
    if ($("#dialog").open) return;
    if (!$("#menu").hidden && ["ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) {
      const choices = $$("#menu button:not(:disabled)"),
        pos = choices.indexOf(b);
      const i =
        ev.key === "Home"
          ? 0
          : ev.key === "End"
            ? choices.length - 1
            : ev.key === "ArrowDown"
              ? (pos + 1) % choices.length
              : pos > 0
                ? pos - 1
                : choices.length - 1;
      ev.preventDefault();
      choices[i]?.focus();
      return;
    }
    const editing = b.matches("input,textarea,select,[contenteditable]");
    if (((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") || (!editing && ev.key === "/")) {
      ev.preventDefault();
      dismiss();
      mobilePanel().remove("noLeft", "expanded");
      if (isSmall()) mobilePanel().add("drawerLeft");
      $("#find").focus();
      $("#find").select();
      return;
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (editing) {
      if (b.matches("[data-field]") && ev.key === "Tab") {
        const all = $$("#details [data-field]"),
          next = all[all.indexOf(b) + (ev.shiftKey ? -1 : 1)];
        if (next) {
          ev.preventDefault();
          const key = next.dataset.field;
          b.blur();
          const target = $(`#details [data-field="${key}"]`);
          target?.focus();
          target?.select();
          return;
        }
      }
      if (ev.key === "Enter") {
        if (b.id === "yaml-search") act("yaml-find", { dataset: { dir: ev.shiftKey ? "-1" : "1" } }).catch(fail);
        else if (b.matches("[data-field],#pageInput")) b.blur();
      }
      return;
    }
    if (!c) return;
    const k = ev.key.toLowerCase();
    if (k === "enter" && b.matches(".piece")) return b.click();
    if (k === " " && b.matches("button") && b.dataset.do !== "play") return;
    let doThis = null;
    if (k === "arrowdown" || k === "arrowup") {
      ev.preventDefault();
      lib.move(k === "arrowdown" ? 1 : -1);
      return;
    }
    if (["1", "2", "3"].includes(k)) {
      const tab = $$("[data-view]")[Number(k) - 1];
      tab.click();
      return;
    }
    if (k === "?") doThis = "help";
    if (k === "f") doThis = "expand";
    if (k === "r" && $("#spatial")) doThis = "draw";
    if ($("#timeline")) {
      if (k === " " && c.canPlay) doThis = "play";
      if (k === "i") doThis = "mark-in";
      if (k === "o") doThis = "mark-out";
      if (["arrowleft", "arrowright"].includes(k)) {
        ev.preventDefault();
        seek(c, c.now + (k === "arrowleft" ? -1 : 1) * (ev.shiftKey ? 5 : 1));
        return;
      }
    }
    if (doThis) {
      ev.preventDefault();
      act(doThis, b).catch(fail);
    }
  });
  if (shelf.live) {
    window.addEventListener("dragover", (ev) => ev.preventDefault());
    window.addEventListener("drop", (ev) => {
      ev.preventDefault();
      toast("Run ath serve in the other instance and paste its link.");
    });
    return;
  }
  let dragDepth = 0;
  window.addEventListener("dragenter", (ev) => {
    if ([...ev.dataTransfer.types].includes("Files")) {
      ev.preventDefault();
      if (++dragDepth === 1) $("#drop").hidden = false;
    }
  });
  window.addEventListener("dragover", (ev) => ev.preventDefault());
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $("#drop").hidden = true;
  });
  window.addEventListener("drop", (ev) => {
    ev.preventDefault();
    $("#drop").hidden = true;
    dragDepth = 0;
    dropped(ev.dataTransfer).catch(fail);
  });
}
let syncing = false;
async function refreshLive(manual = false, reopen = false) {
  if (!shelf?.live || syncing || (!manual && (document.hidden || task))) return;
  syncing = true;
  shelf.checking = manual;
  if (manual) connectFooter();
  try {
    const wasOffline = shelf.offline;
    const oldId = serial,
      prior = c?.r,
      oldStore = prior?.s;
    const updated = await shelf.changes(manual);
    shelf.offline = false;
    if (updated) {
      if (!shelf.records.length) {
        location.reload();
        return;
      }
      await lib.apply(true);
    }
    if (oldId === serial && prior && (updated || reopen || wasOffline || (manual && c.issue))) {
      const next = shelf.byId.get(prior.h);
      if (!next) {
        back = back.filter((x) => shelf.byId.has(x.h));
        forward = forward.filter((x) => shelf.byId.has(x.h));
        await open(lib.hits[0] || shelf.overview[0], { restore: true });
      } else if (next !== prior || oldStore !== next.s || reopen || wasOffline || c.issue) {
        if (reopen) shelf.overrides.delete(prior.h);
        await restore(current(), true);
      } else lib.active(next);
    }
    if (updated || manual || wasOffline)
      toast(
        updated
          ? `Catalogue updated · ${fmt(shelf.records.length)} records`
          : wasOffline
            ? `Reconnected to ${shelf.instance}`
            : reopen
              ? "Record reloaded"
              : "Instance is up to date",
      );
  } catch (err) {
    if (!shelf.offline || manual) toast(err.message, true);
    shelf.offline = true;
  } finally {
    shelf.checking = false;
    syncing = false;
    connectFooter();
  }
}
function watch() {
  const poll = () => refreshLive();
  setInterval(poll, 20000);
  document.addEventListener("visibilitychange", poll);
  window.addEventListener("focus", poll);
  document.addEventListener(
    "error",
    (ev) => {
      const el = ev.target;
      if (el?.id === "still") el.hidden = true;
      if (el?.matches?.(".leadImage img")) el.parentElement.hidden = true;
      if (el?.matches?.(".thumb img")) {
        const parent = el.parentElement;
        parent.classList.remove("pictured");
        parent.innerHTML = svg(parent.classList.contains("video") ? "play" : parent.classList.contains("web") ? "link" : "record", 19);
      }
    },
    true,
  );
}
async function boot() {
  initIcons();
  if ($("#u-index")) shelf = new Shelf();
  else {
    const addr = session(location.href);
    if (!addr) return welcome();
    $("#boot").innerHTML = '<span class="loader"></span>Reading the instance catalogue…';
    shelf = await LiveShelf.connect(addr);
    if (!shelf.records.length) {
      welcome(
        shelf.skipped ? "The instance has no readable records." : "The instance is connected and has no records yet.",
        shelf.instances,
      );
      setInterval(async () => {
        try {
          if (!document.hidden && (await shelf.changes()) && shelf.records.length) location.reload();
        } catch {}
      }, 20000);
      return;
    }
    watch();
  }
  if (!shelf.records.length) throw Error("The catalogue is empty.");
  connectFooter();
  lib = new Library(
    shelf,
    (r) => open(r).catch(fail),
    (s) => goAddress(s).catch(fail),
  );
  await lib.apply();
  events();
  $("#app").classList.remove("boot");
  $("#boot").hidden = true;
  const first = shelf.records.find((x) => x.clip || x.featured) || (shelf.live ? lib.hits.find((r) => r.s) : null) || lib.hits[0];
  await open(first);
  if (shelf.skipped) toast(`${fmt(shelf.skipped)} unreadable records skipped.`, true);
  document.documentElement.dataset.ready = "yes";
}
boot().catch((err) => {
  if (!$("#u-index")) return welcome(err.message, shelf?.instances);
  const b = $("#boot");
  b.hidden = false;
  b.textContent = `Unable to open this catalogue. ${err.message}`;
  document.documentElement.dataset.ready = "error";
});
