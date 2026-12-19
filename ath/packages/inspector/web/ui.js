// Small line icons, optical size 16–20 px. No URL takes its value from captured markup.
const p = {
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  left: "M4 5h16v14H4zM10 5v14",
  right: "M4 5h16v14H4zM14 5v14",
  search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0M16 16l5 5",
  filter: "M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  sort: "M7 4v16m-4-4 4 4 4-4m6 4V4m-4 4 4-4 4 4",
  x: "M6 6l12 12M6 18 18 6",
  more: "M5 12h.2m6.75 0h.2M19 12h.2",
  check: "M4 12l5 5L20 6",
  copy: "M9 9h11v12H9zM5 15H3V3h11v2",
  link: "m10 13 4-4m-3-2 2-2a4.24 4.24 0 0 1 6 6l-3 3m-5 3-1 1a4.24 4.24 0 0 1-6-6l3-3",
  drive: "M5 5h14l3 10v4H2v-4L5 5ZM2 14h20M6 17h.3m3.2 0h.3",
  books: "M4 4v16m4-16v16M12 7v13m3-16 5 15M3 8h6M3 16h6",
  folder: "M3 6a1.5 1.5 0 0 1 1.5-1.5H10l2.5 3H20A1 1 0 0 1 21 9v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z",
  file: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5",
  document: "M6 2.5h9l4.5 5V21H6zM14.5 3v5h4.5M9.5 12.5H16m-6.5 4h5",
  data: "M3 4h18v16H3zM3 9h18M3 14h18M9 9v10M15 9v10",
  web: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18Z",
  image: "M3.5 4h17v16h-17zM4 16l4-4 4 4 4-5 4 4M10 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  video: "M3 6h13v12H3zM16 10l5-3v10l-5-3",
  film: "M3 4h18v16H3zM7 4v16m10-16v16M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10",
  audio: "M3 10v4M7 6v12M11 3v18M15 8v8M19 5v14M22 10v4",
  archive: "M3 4h18v5H3zM4.5 9v11h15V9M10 13h4",
  other: "M5 3h9l5 5v13H5zM14 3v6h5",
  preview: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  record: "M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM4 17h15M8 3v14m3-9h5m-5 4h3",
  code: "M7 7l-5 5 5 5m10-10 5 5-5 5m-3-13-4 16",
  bookmark: "M5.5 3.5h13V21L12 16l-6.5 5Z",
  pin: "m9 3 11 11-4 1-3 3-6-6 3-3Z M10 15l-6 6",
  layers: "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5",
  focus: "M4 10V4h6M14 4h6v6m0 4v6h-6m-4 0H4v-6",
  shrink: "M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4",
  play: "M6 4l14 8-14 8Z",
  pause: "M7 5h3v14H7zm7 0h3v14h-3z",
  sound: "M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14",
  mute: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  loop: "m15 3 4 4-4 4m4-4H8a5 5 0 0 0-5 5m6 9-4-4 4-4m-4 4h11a5 5 0 0 0 5-5",
  crop: "M3 7h13v14m5-4H8V3M12 13l8-9",
  region: "M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M8 9h8v6H8z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  refresh: "M20 5v5h-5m5 0a8 8 0 1 0-.7 6",
  reset: "M4 4v6h6M4 10a8 8 0 1 1 .6 6.5",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9a3 3 0 1 1 5 2q-2 1-2 3m0 3v.1",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 6v6l4 2",
  metadata: "M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h11",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-9v.4",
  cut: "M3 5v14m18-14v14M8 7h8v10H8z",
  segments: "M3 4h18v5H3zM3 14h7v6H3zm11 0h7v6h-7z",
  hash: "M5 8h16M3 16h16M10 4 6 20M18 4l-4 16",
  download: "M12 3v12m-5-5 5 5 5-5M4 14v6h16v-6",
  upload: "M12 16V3M7 8l5-5 5 5M4 14v6h16v-6",
  verify: "M12 2 4 5v7q0 6 8 10 8-4 8-10V5Zm-4 9 3 3 5-5",
  grid: "M3 3h7v7H3zm11 0h7v7h-7ZM3 14h7v7H3zm11 0h7v7h-7Z",
  list: "M4 6h.2m4 0H21M4 12h.2m4 0H21M4 18h.2m4 0H21",
  eyeoff: "m3 3 18 18M9 5a10 10 0 0 1 3 0q6 0 10 7l-3 4M6 7l-4 5q4 7 10 7 3 0 4-1",
  text: "M4 6V4h16v2M12 4v16m-4 0h8",
  go: "M5 12h14M13 6l6 6-6 6",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  wrapLines: "M3 5h18M3 10h13a4 4 0 0 1 0 8h-4m3-3-3 3 3 3M3 17h4",
  keyboard: "M2 5h20v14H2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M7 13h.1m3.9 0h.1m3.9 0h.1M8 16h8",
  enter: "M20 5v10H5m5 5-5-5 5-5",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  selection: "M4 3l6 18 2-8 8-3ZM14 4l2-2m2 5 3-1",
  tree: "M5 4v13h5m-5-9h5M11 5h9v6h-9zm0 10h9v5h-9z",
  locate: "M3 12h18M12 3v18m7-9a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
};
export function svg(name, w = 17, css = "") {
  return (
    '<svg class="ico ' +
    css +
    '" height="' +
    w +
    '" width="' +
    w +
    '" viewBox="0 0 24 24" fill="' +
    (["pause", "play"].includes(name) ? "currentColor" : "none") +
    '" stroke="currentColor" stroke-width="' +
    (name === "more" ? 4 : 1.7) +
    '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    (p[name] || p.file) +
    '"/></svg>'
  );
}
export const e = (s) =>
  String(s ?? "").replace(/[<>&"']/g, (v) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[v]);
export const $ = (s, base = document) => base.querySelector(s);
export const $$ = (s, base = document) => [...base.querySelectorAll(s)];
export function btn(action, icon, title, extra = "", body = "", cls = "icon", w = 17) {
  return (
    '<button type="button" class="' +
    cls +
    '" data-do="' +
    action +
    '" title="' +
    e(title) +
    '" aria-label="' +
    e(title) +
    '" ' +
    extra +
    ">" +
    (icon ? svg(icon, w) : "") +
    body +
    "</button>"
  );
}
export const action = (act, label, ico, attr = "", cls = "control") => btn(act, ico, label, attr, e(label), cls, 16);
export function download(blob, name) {
  const link = document.createElement("a");
  link.href = blob.downloadURL || URL.createObjectURL(blob);
  link.download = name.replace(/[\p{Cc}\\/:*?"<>|\u202a-\u202e]/gu, "_").slice(0, 210);
  link.rel = "noopener";
  link.click();
  if (!blob.downloadURL) setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
let to;
export function toast(label, bad = false) {
  const open = $("#dialog[open] .dialogContent");
  if (open) {
    let m = $("#modalMessage", open);
    if (!m) {
      m = document.createElement("div");
      m.id = "modalMessage";
      m.setAttribute("role", "status");
      open.prepend(m);
    }
    m.className = bad ? "warn" : "";
    m.textContent = label;
    m.scrollIntoView({ block: "center" });
    return;
  }
  const t = $("#toast");
  t.className = bad ? "on warn" : "on";
  t.textContent = label;
  clearTimeout(to);
  to = setTimeout(
    () => {
      t.className = "";
    },
    bad ? 6500 : 2500,
  );
}
export async function clipboard(text, what = "Address") {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {}
  if (!ok) {
    const a = document.createElement("textarea");
    a.className = "clip";
    a.value = text;
    const parent = $("#dialog[open]") || document.body;
    parent.append(a);
    a.focus();
    a.select();
    try {
      ok = document.execCommand("copy");
    } catch {}
    a.remove();
  }
  if (!ok) {
    if (typeof prompt === "function") prompt(`Copy ${what.toLowerCase()}`, text);
    return;
  }
  toast(`${what} copied`);
}
export function mono(k, v) {
  return `<div class="pair"><span>${e(k)}</span><span>${e(v)}</span></div>`;
}
export const numeric = (n, min, max) => Math.max(min, Math.min(max, n));
export function fmtField(k) {
  return k.replace(/[_-]/g, " ").replace(/^./, (v) => v.toUpperCase());
}
export const human = (s) => String(s).replace(/^./, (l) => l.toUpperCase());
export const shortHash = (h) => (h ? `${h.slice(0, 8)}…${h.slice(-6)}` : "");
export const card = (title, children, cls = "") => `<section class="card ${cls}"><h3>${e(title)}</h3>${children}</section>`;
export const count = (n) => `<span class="count">${e(Number(n).toLocaleString("en-US"))}</span>`;
export const empty = (label, text, foot = "", icon = "layers") =>
  `<div class="empty">${svg(icon, 26)}<strong>${e(label)}</strong><p>${e(text)}</p>${foot}</div>`;
export function initIcons() {
  for (const el of $$("[data-icon]")) {
    el.insertAdjacentHTML("afterbegin", svg(el.dataset.icon, Number(el.dataset.w) || 17));
    el.removeAttribute("data-icon");
  }
}
export const attr = (k) => `data-idx="${e(k)}"`;
export function showDialog(title, html) {
  const d = $("#dialog");
  d.innerHTML =
    '<div class="dialogTitle"><h2>' +
    e(title) +
    "</h2>" +
    btn("close-dialog", "x", "Close") +
    '</div><div class="dialogContent">' +
    html +
    "</div>";
  if (!d.open) {
    if (d.showModal) d.showModal();
    else d.setAttribute("open", "");
  }
}
export function closeDialog() {
  const d = $("#dialog");
  d.close?.();
  d.removeAttribute("open");
  d.textContent = "";
}
