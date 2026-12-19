// Shared by the exporter and the optional, session-only local reader.
export const groups = {
  web: "Web pages",
  document: "Documents",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  archive: "Archives",
  data: "Data",
  other: "Other",
};
export const structured = new Set([
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/x-ndjson",
  "application/yaml",
  "text/vcard",
  "text/markdown",
  "text/plain",
  "application/mbox",
  "application/zip",
]);
export const tableMime = (m) => m === "text/tab-separated-values" || m === "text/csv";
export const textMime = (m) => /^text\/|^application\/(x-ndjson|json|javascript|yaml|xml|p21|xhtml\+xml)$/.test(m);
export const htmlMime = (m) => /^(text\/html|application\/xhtml\+xml)$/.test(m);
export const zipMime = (m) => m === "application/zip" || /(\+zip|officedocument|opendocument)/.test(m);
export const movie = (m) => /^(audio|video)\//.test(m);
export const imageMime = (m) => /^image\//.test(m);
export const raster = (m) => /^image\/(png|apng|jpe?g|bmp|gif|webp|avif|heic|heif|tiff|x-icon)$/i.test(m);
export const labels = {
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "application/x-ndjson": "NDJSON",
  "text/tab-separated-values": "TSV",
  "application/x-openzim": "ZIM",
  "application/x-osm+pbf": "OSM",
  "application/epub+zip": "EPUB",
  "text/markdown": "MD",
  "text/plain": "TXT",
  "image/jpeg": "JPEG",
  "video/quicktime": "MOV",
  "message/rfc822": "EML",
  "application/octet-stream": "BIN",
  "image/svg+xml": "SVG",
  "text/javascript": "JS",
  "audio/mpeg": "MP3",
};
export function label(m) {
  return labels[m] || (m?.split("/").pop() || "File").toUpperCase().slice(0, 12);
}
const ext = {
  htm: "text/html",
  html: "text/html",
  xhtml: "application/xhtml+xml",
  md: "text/markdown",
  txt: "text/plain",
  log: "text/plain",
  yaml: "application/yaml",
  yml: "application/yaml",
  json: "application/json",
  jsonl: "application/x-ndjson",
  ndjson: "application/x-ndjson",
  xml: "application/xml",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  js: "text/javascript",
  eml: "message/rfc822",
  vcf: "text/vcard",
  webm: "video/webm",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mp4: "video/mp4",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  avif: "image/avif",
  webp: "image/webp",
  svg: "image/svg+xml",
  tif: "image/tiff",
  heic: "image/heic",
  zip: "application/zip",
  mbox: "application/mbox",
  epub: "application/epub+zip",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
export const basename = (s) =>
  String(s ?? "")
    .split(/[\\/]/)
    .pop();
export function group(m) {
  if (htmlMime(m)) return "web";
  if (imageMime(m)) return "image";
  if (movie(m)) return m.split("/")[0];
  if (/\/(mbox|zip|x-openzim|gzip|x-tar|x-7z-compressed)$/.test(m)) return "archive";
  if (tableMime(m) || /json|yaml|spreadsheet|x-osm|p21|xml$|javascript/.test(m)) return "data";
  if (textMime(m) || /pdf|epub|officedocument|opendocument|rfc822/.test(m)) return "document";
  return "other";
}
export function inferMime(c, parentMime = "") {
  const track = c.intrinsics?.type;
  return (
    c.mime ||
    c.mediatype ||
    c.intrinsics?.mime ||
    (parentMime === "application/mbox" ? "message/rfc822" : null) ||
    (movie(parentMime) && track ? `${track}/track` : "") ||
    ext[
      basename(c.filename || c.path)
        .split(".")
        .pop()
        ?.toLowerCase()
    ] ||
    "application/octet-stream"
  );
}
export const clean = (v = "", cap = 380) =>
  typeof v === "string"
    ? v
        .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069\s]+/gu, " ")
        .trim()
        .slice(0, cap)
    : "";
const intelligible = (s) =>
  s && !/^[\da-f-]{28,}([.]\w+)?$/i.test(s) && !/^(\d{18,}|undefined|null|untitled|microsoft word|document\d*)$/i.test(s);
const stamp = (s) => (typeof s === "string" && /^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10) : "");
export function describe(h, doc, stage = "", lead = "") {
  const i = doc.intrinsics || {},
    origins = doc.origins || [],
    receipts = doc.receipts || [],
    m = i.mime || "application/octet-stream";
  const sources = origins.map((o) => o.source || {}),
    filename = basename(receipts[0]?.name),
    named = sources.find((v) => v.ytdlp_title);
  const title =
    [i.title, named?.ytdlp_title, i.info?.Title, lead, filename, ...sources.flatMap((o) => [o.filename, basename(o.path)])]
      .map((s) => clean(s))
      .find(intelligible) || `${label(m)} · ${h.slice(0, 12)}`;
  const terms = [
    ...receipts.map((r) => r.name),
    ...sources.flatMap((o) => [o.filename, o.uri, o.path, o.host, o.ytdlp_uploader]),
    ...origins.map((o) => (typeof o.producer === "string" ? o.producer : o.producer?.name)),
    i.author,
    i.info?.Author,
    i.title,
    doc.shape,
  ]
    .map((v) => clean(v, 300))
    .filter((v) => v && v !== title && v !== filename && !v.includes(h));
  const hint = [...new Set(terms)].join(" ").slice(0, 800);
  const sourceDate =
    sources
      .flatMap((o) => [o.captured_at, o.shared_at, o.authored_at, o.source_modified])
      .map(stamp)
      .find(Boolean) || "";
  const received = stamp(receipts[0]?.received);
  const when = sourceDate || origins.map((o) => stamp(o.observed)).find(Boolean) || received;
  let count = 0;
  walk(i.constituents, () => {
    count++;
  });
  const id = Object.keys(doc.passes || {})
    .sort((a, b) => +a.slice(1) - +b.slice(1))
    .at(-1);
  const attests = doc.passes?.[id]?.attests || [];
  const state =
    stage ||
    (structured.has(m)
      ? "structured"
      : doc.scopes?.length && attests.includes("structure")
        ? "formed"
        : attests.includes("readings")
          ? "transcribed"
          : doc.readings || doc.scopes
            ? "read"
            : "unread");
  return {
    h,
    m,
    b: i.bytes || 0,
    title,
    filename,
    when,
    hint,
    stage: state,
    group: group(m),
    count,
    receipts: receipts.length,
    origins: origins.length,
    pages: i.page_count,
    w: i.width,
    v: i.height,
    d: i.duration,
    rows: i.rows,
  };
}
export function walk(list, fn, depth = 0) {
  if (!list) return;
  if (depth > 48) throw Error("The container tree exceeds the inspector’s depth limit.");
  for (let j = 0; j < list.length; j++) {
    const c = list[j];
    fn(c, j, depth);
    if (c.constituents?.length) walk(c.constituents, fn, depth + 1);
  }
}
export function shortTime(n, precise = false) {
  if (!Number.isFinite(n)) return "—";
  const ms = Math.round(n * 1000),
    s = Math.floor(ms / 1000);
  const zz = (n) => String(n).padStart(2, "0");
  return (
    (s >= 3600 ? `${Math.floor(s / 3600)}:` : "") +
    zz(Math.floor(s / 60) % 60) +
    ":" +
    zz(s % 60) +
    (precise ? `.${String(ms % 1000).padStart(3, "0")}` : "")
  );
}
const f = new Intl.NumberFormat("en-US");
export const fmt = (n) => f.format(n);
export function size(n) {
  if (typeof n !== "number") return "Unknown size";
  let i = 0;
  while (n >= 1000 && i < 4) {
    n /= 1000;
    i++;
  }
  return `${i === 0 || n >= 100 ? n.toFixed(0) : n.toFixed(1).replace(/\.0$/, "")} ${["B", "KB", "MB", "GB", "TB"][i]}`;
}
export function note(item) {
  if (item.d) return shortTime(item.d);
  if (item.pages) return `${fmt(item.pages)} page${item.pages === 1 ? "" : "s"}`;
  if (item.w && item.v) return `${item.w} × ${item.v}`;
  if (item.rows) return `${fmt(item.rows)} rows`;
  if (item.count) return `${fmt(item.count)} item${item.count === 1 ? "" : "s"}`;
  return size(item.b);
}
export function itemKey(r) {
  return [r.title, r.h, r.m, label(r.m), r.hint, r.lead, r.filename, r.when, r.s, r.stage]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .normalize("NFKC");
}
export const lower = (s) => String(s).toLowerCase().normalize("NFKC").trim();
