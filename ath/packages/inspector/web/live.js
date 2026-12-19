import { fmt, htmlMime, itemKey } from "./catalog.js";
import { balanced, hash, Shelf } from "./shelf.js";
import { $, action, e, showDialog, svg } from "./ui.js";

const sessionPath = /^\/[0-9a-f]{32}\/$/;
export function session(url) {
  try {
    const u = new URL(url);
    if (
      u.protocol !== "http:" ||
      u.hostname !== "127.0.0.1" ||
      u.username ||
      u.password ||
      u.hash ||
      !sessionPath.test(u.pathname) ||
      (u.search && !/^\?instance=\d+$/.test(u.search))
    )
      return null;
    return u;
  } catch {
    return null;
  }
}
function urlControl() {
  return '<form id="connectionForm"><label for="sessionUrl">Local session link</label><div class="linkInput"><input type="url" required autocomplete="off" spellcheck="false" id="sessionUrl" placeholder="http://127.0.0.1:…/…/"><button type="submit" class="control primary">Connect</button></div><p id="urlProblem" role="alert" hidden></p></form>';
}
function wireLink() {
  $("#connectionForm").onsubmit = (event) => {
    event.preventDefault();
    const target = session($("#sessionUrl").value.trim());
    if (!target) {
      $("#urlProblem").textContent = "Paste the complete local link printed by ath serve.";
      $("#urlProblem").hidden = false;
      return;
    }
    location.assign(target.href);
  };
}
export function welcome(message = "", instances = []) {
  const boot = $("#boot");
  boot.hidden = false;
  boot.className = "gateway";
  const canRetry = session(location.href);
  boot.innerHTML =
    '<section class="connection">' +
    '<div class="connectionBrand">' +
    $(".brand svg").outerHTML +
    "Athenaeum</div>" +
    '<div class="gatewayBody"><div class="signalLine"><i></i>Instance browser</div><h1>' +
    (message ? "Check your connection" : "Open an instance") +
    "</h1>" +
    (message ? `<p role="alert">${e(message)}</p>` : "") +
    (canRetry
      ? '<div class="row wrapRow"><button id="recheck" class="control primary">' +
        svg("refresh", 16) +
        "Try again</button>" +
        instances.map((x) => `<a class="control" href="?instance=${x.id}">${e(x.name)}</a>`).join("") +
        "</div>"
      : "") +
    "<p>Run <strong>ath serve --open</strong> in your instance directory. Keep the terminal open while browsing.</p>" +
    '<div class="linkSection"><p>Already running a session? Paste the private link from its Terminal window.</p>' +
    urlControl() +
    "</div></div>" +
    '<div class="gatewayFoot">' +
    svg("drive", 16) +
    "Read-only access on this computer</div></section>";
  if (canRetry) $("#recheck").onclick = () => location.reload();
  wireLink();
  document.documentElement.dataset.ready = "connect";
}

export function liveFooter(shelf) {
  const button = $("#connect"),
    refresh = $(".libfoot .icon");
  button.title = "Instance and connections";
  button.innerHTML =
    '<span class="driveIcon">' +
    svg("drive", 19) +
    '<i class="' +
    (shelf.offline ? "" : "ok") +
    '"></i></span>' +
    '<span class="shrink"><strong class="ell">' +
    e(shelf.instance) +
    "</strong><small>" +
    (shelf.offline ? "Disconnected · Retry" : shelf.checking ? "Checking for changes…" : `Live · ${fmt(shelf.records.length)} records`) +
    "</small></span>";
  refresh.dataset.do = "live-refresh";
  refresh.title = "Refresh instance";
  refresh.setAttribute("aria-label", refresh.title);
  refresh.disabled = !!shelf.checking;
  refresh.innerHTML = svg("refresh", 17);
}
export function connections(shelf) {
  const stores = Object.entries(shelf.stores)
    .map(
      ([name, x]) =>
        '<div class="storeStatus"><span class="signal ' +
        (x.online ? "ok" : "") +
        '"></span><strong class="ell">' +
        e(name) +
        "</strong><span>" +
        e(x.online ? "Connected" : x.reason) +
        "</span></div>",
    )
    .join("");
  showDialog(
    "Instance connection",
    '<div class="instances">' +
      shelf.instances
        .map(
          (i) =>
            '<button data-do="instance" data-idx="' +
            i.id +
            '" class="instanceRow' +
            (i.id === shelf.id ? " selected" : "") +
            '">' +
            svg("books", 17) +
            "<strong>" +
            e(i.name) +
            '</strong><span class="spacer"></span>' +
            (i.id === shelf.id
              ? e(shelf.offline ? "Disconnected" : "Live") + svg(shelf.offline ? "refresh" : "check", 15)
              : `Switch ${svg("next", 15)}`) +
            "</button>",
        )
        .join("") +
      '</div><p class="explain">The instance supplies records and locates originals. The browser checks for changes while this tab is visible. Switching sessions clears temporary marks.</p>' +
      "<h3>Stores</h3>" +
      (stores || "<p>No local store connections.</p>") +
      '<p class="explain">' +
      fmt(shelf.records.length) +
      " records · " +
      fmt(shelf.placements) +
      " nested entries" +
      (shelf.skipped ? ` · ${fmt(shelf.skipped)} unreadable records` : "") +
      "</p>" +
      '<div class="modalActions">' +
      action("live-refresh", "Refresh instance", "refresh") +
      "</div>" +
      '<div class="linkSection"><p>To switch to another running session, paste its private link.</p>' +
      urlControl() +
      "</div>",
  );
  wireLink();
}
async function get(url, init = {}) {
  let res;
  try {
    res = await fetch(url, { cache: "no-store", credentials: "omit", redirect: "error", ...init });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw Error("Cannot reach the instance. Check that ath serve is still running.");
  }
  if (res.ok) return res;
  let details;
  try {
    details = (await res.json()).error;
  } catch {}
  const error = Error(
    details ||
      (res.status === 409
        ? "The original failed verification or the record changed. Refresh the instance."
        : res.status === 404
          ? "The original is unavailable. Check the connected stores."
          : "Unable to read this item from the instance."),
  );
  error.status = res.status;
  throw error;
}
const readJSON = async (url, options) => (await get(url, options)).json();

// Keep the interface used by byte-based readers without downloading a whole video or archive.
// Coalesce the many small adjacent reads produced by captures with inline data URLs.
export class RemoteFile {
  constructor(url, size, type, digest, start = 0, end = size, cache = {}) {
    Object.assign(this, { url, total: size, type, digest, start, end, cache });
    this.size = end - start;
    this.downloadURL = `${url + (url.includes("?") ? "&" : "?")}download=1`;
  }
  slice(a = 0, b = this.size, type = this.type) {
    const offset = (n) => this.start + Math.min(this.size, Math.max(0, n < 0 ? this.size + n : n));
    return new RemoteFile(this.url, this.total, type, this.digest, offset(a), Math.max(offset(a), offset(b)), this.cache);
  }
  async verify(signal) {
    const res = await get(this.url, { method: "HEAD", signal });
    if (res.headers.get("x-athenaeum-digest") !== this.digest || Number(res.headers.get("content-length")) !== this.total)
      throw Error("The instance returned an unexpected file.");
    return decodeURIComponent(res.headers.get("x-athenaeum-source") || "");
  }
  async arrayBuffer() {
    if (!this.size) return new ArrayBuffer(0);
    const { cache, start, end, total } = this;
    if (cache.chunk && start >= cache.start && end <= cache.end) return cache.chunk.slice(start - cache.start, end - cache.start);
    const tail = this.size <= 262144 ? Math.min(total, Math.max(end, start + 524288)) : end;
    const res = await get(this.url, { headers: { Range: `bytes=${start}-${tail - 1}` } });
    if (
      res.status !== 206 ||
      res.headers.get("content-range") !== `bytes ${start}-${tail - 1}/${total}` ||
      res.headers.get("x-athenaeum-digest") !== this.digest
    )
      throw Error("The instance returned a different byte range.");
    const chunk = await res.arrayBuffer();
    if (chunk.byteLength !== tail - start) throw Error("The source range was interrupted.");
    if (chunk.byteLength <= 8388608) Object.assign(cache, { start, end: tail, chunk });
    return end === tail ? chunk : chunk.slice(0, this.size);
  }
}

export class LiveShelf extends Shelf {
  static async connect(url) {
    const instances = await readJSON(new URL("api/v1/instances", url));
    const id = Number(url.searchParams.get("instance") || 0);
    if (!instances.some((s) => s.id === id)) throw Error("This session does not serve the requested instance.");
    const base = new URL(`api/v1/${id}/`, url).href;
    const data = await readJSON(`${base}catalog`);
    return new LiveShelf(data, instances, id, base);
  }
  constructor(data, instances, id, base) {
    super(data);
    Object.assign(this, { live: true, instances, id, base });
    for (const r of this.records) r.online = true;
  }
  async changes(force = false) {
    const res = await get(`${this.base}catalog?since=${this.revision}${force ? "&refresh=1" : ""}`);
    if (res.status === 204) return false;
    const data = await res.json();
    if (data.revision === this.revision) return false;
    const byId = new Map();
    const records = data.records.map((value, i) => {
      const old = this.byId.get(value.h);
      const r = old?.sum === value.sum ? Object.assign(old, value, { s: value.s }) : value;
      r.index = i;
      r.key = itemKey(r);
      r.online = true;
      byId.set(r.h, r);
      return r;
    });
    for (const [h, x] of this.overrides) if (byId.get(h)?.sum !== x.sum) this.overrides.delete(h);
    Object.assign(this, data, { byId, records, overview: balanced(records) });
    return true;
  }
  async ensure(r, signal) {
    const loaded = this.overrides.get(r.h);
    if (loaded?.sum === r.sum) return loaded;
    const entry = await readJSON(`${this.base}record/${r.h}`, { signal });
    if (entry.sum !== r.sum) throw Error("This record changed while opening. Refresh the instance.");
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    r.combined = entry.combined;
    // A large archive can contain hundreds of thousands of members.
    for (const [key] of this.overrides) if ((this.byId.get(key)?.count || 0) > 10000) this.overrides.delete(key);
    this.overrides.set(r.h, entry);
    if (this.overrides.size > 4) this.overrides.delete(this.overrides.keys().next().value);
    return entry;
  }
  doc(r) {
    return this.overrides.get(r.h)?.doc;
  }
  async raw(r) {
    const entry = await this.ensure(r);
    if (entry.raw !== undefined) return entry.raw;
    if (!entry.loading) {
      entry.loading = (async () => {
        const res = await get(`${this.base}yaml/${r.h}`);
        const raw = await res.text();
        if ((await hash(raw)) !== r.sum) throw Error("The YAML changed. Refresh the instance and reopen this record.");
        entry.raw = raw;
        return raw;
      })().finally(() => {
        entry.loading = null;
      });
    }
    return entry.loading;
  }
  verifiedYaml(r) {
    return this.raw(r);
  }
  sample(r) {
    return this.extra.get(r.h) || {};
  }
  image(key) {
    const r = this.records[Number(key.slice(1))];
    return r ? `${this.base}poster/${r.h}` : "";
  }
  thumb(r) {
    return r.s && ((r.media && r.group !== "audio" && r.b <= 96 * 1048576) || (htmlMime(r.m) && r.count && r.b <= 12 * 1048576))
      ? `${this.base}thumb/${r.h}`
      : "";
  }
  async timeline(r) {
    const old = this.extra.get(r.h);
    if (old) return old;
    const value = await readJSON(`${this.base}timeline/${r.h}`);
    this.extra.set(r.h, value);
    if (this.extra.size > 6) this.extra.delete(this.extra.keys().next().value);
    return value;
  }
  async owner(prefix) {
    const item = await readJSON(`${this.base}owner/${prefix}`);
    return item ? { item: this.byId.get(item.owner), hash: item.hash } : null;
  }
  search(q, names, readings) {
    const params = new URLSearchParams({ q, names: names ? "1" : "0", readings: readings ? "1" : "0" });
    return readJSON(`${this.base}search?${params}`);
  }
  memberURL(r, node) {
    const indices = [];
    for (let n = node; n.parent; n = n.parent) indices.unshift(n.idx);
    return `${this.base}original/${r.h}${indices.length ? `/${indices.join(".")}?digest=${node.h}` : ""}`;
  }
  async source(r, node, signal) {
    const url = this.memberURL(r, node),
      member = !!node.parent;
    if (!member && r.s && r.group === "archive" && r.b > 64 * 1048576 && r.count) {
      return { file: new RemoteFile(url, r.b, r.m, r.h), origin: r.s, verified: false };
    }
    const res = await get(url, { method: "HEAD", signal });
    const size = Number(res.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 0 || (!member && size !== r.b) || res.headers.get("x-athenaeum-digest") !== node.h)
      throw Error("The instance returned a different artifact.");
    const origin = decodeURIComponent(res.headers.get("x-athenaeum-source") || "");
    return {
      file: new RemoteFile(url, size, node.m, node.h),
      verified: true,
      origin: member ? "Verified member" : origin,
    };
  }
}
