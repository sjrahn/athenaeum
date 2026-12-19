import { emitRecord, loadRecord, parseInput } from "@ath/engine/record/document.ts";
import { createBLAKE3 } from "hash-wasm";
import { gunzipSync } from "../vendor/fflate.module.js";
import { describe, itemKey, lower, walk } from "./catalog.js";
export const read64 = (s) => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const bytes = atob(s),
    out = new Uint8Array(bytes.length);
  for (let j = 0; j < bytes.length; j++) out[j] = bytes.charCodeAt(j);
  return out;
};
export const source = (k) => document.getElementById(`u-${k}`)?.textContent || "";
export const bytes = (k) => read64(source(k));
export const data = (k) => JSON.parse(new TextDecoder().decode(gunzipSync(bytes(k))));
export const delay = () => new Promise((r) => setTimeout(r, 0));
const digits = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const fetcher = () => createBLAKE3();
export async function hash(value) {
  const h = await fetcher();
  return h.init().update(value).digest("hex");
}
export async function checkFile(file, expected, signal, progress) {
  const digest = (await fetcher()).init();
  const stride = 4 * 1024 * 1024;
  for (let p = 0; p < file.size; p += stride) {
    signal?.throwIfAborted?.();
    if (signal?.aborted) throw Error("Stopped");
    digest.update(new Uint8Array(await file.slice(p, p + stride).arrayBuffer()));
    progress?.(Math.min(p + stride, file.size), file.size);
  }
  const value = digest.digest("hex");
  if (expected && value !== expected) throw Error("The BLAKE3 digest differs from the record. The file was not opened.");
  return value;
}
function item(r, n) {
  r.index = n;
  r.key = itemKey(r);
  return r;
}
function touch(cache, k, v, limit) {
  cache.delete(k);
  cache.set(k, v);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return v;
}
export const openDoc = (doc) => emitRecord(doc);
const groupNames = ["video", "web", "image", "document", "archive", "data", "web", "document", "audio", "other"];
export function balanced(records) {
  const lists = {};
  const out = [];
  for (const r of records) {
    lists[r.group] ??= [];
    lists[r.group].push(r);
  }
  for (const list of Object.values(lists))
    list.sort((a, b) => score(b) - score(a) || b.when.localeCompare(a.when) || a.h.localeCompare(b.h));
  function score(r) {
    return r.clip || r.featured
      ? 1e8
      : (r.cover !== undefined ? 200 : 0) +
          (r.media ? 50 : 0) +
          (r.m === "text/markdown" ? 32 : 0) +
          (r.d && r.b > 1e8 ? 6 : 0) +
          (r.count > 0 && r.count < 180 ? 1 : 0) +
          (r.pages > 1 ? 12 : 0) +
          (r.origins > 1 ? 2 : 0);
  }
  const pos = {};
  while (out.length < records.length) {
    const n = out.length;
    for (const g of groupNames) {
      const i = pos[g] || 0;
      if (lists[g]?.[i]) {
        out.push(lists[g][i]);
        pos[g] = i + 1;
      }
    }
    if (out.length === n) break;
  }
  return out;
}
export class Shelf {
  constructor(index = data("index")) {
    Object.assign(this, index);
    this.byId = new Map(this.records.map((r, i) => [r.h, item(r, i)]));
    this.pages = new Map();
    this.thumbs = new Map();
    this.extra = new Map();
    this.roots = new Map();
    this.attached = new Map();
    this.overrides = new Map();
    this.joinedRecords = null;
    this.indexed = new Map();
    this.paths = new Map();
    this.newOwners = new Map();
    this.overview = balanced(this.records);
  }
  dictionary() {
    this.table ??= bytes("hashes");
    return this.table;
  }
  hashAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.dict) throw Error("Missing member digest");
    const t = this.dictionary();
    let s = "";
    for (let p = i * 36; p < i * 36 + 32; p++) s += digits[t[p]];
    return s;
  }
  owner(prefix) {
    const extras = [...this.newOwners.keys()].filter((key) => key.startsWith(prefix));
    if (extras.length > 1) throw Error("Several members match. Use a longer digest.");
    const additional = extras[0] ? { item: this.newOwners.get(extras[0]), hash: extras[0] } : null;
    let a = 0,
      b = this.dict;
    while (a < b) {
      const i = (a + b) >>> 1;
      if (this.hashAt(i) < prefix) a = i + 1;
      else b = i;
    }
    if (a >= this.dict || !this.hashAt(a).startsWith(prefix)) return additional;
    if (additional && additional.hash !== this.hashAt(a)) throw Error("Several members match. Use a longer digest.");
    if (prefix.length < 64 && a + 1 < this.dict && this.hashAt(a + 1).startsWith(prefix))
      throw Error("Several members match. Use a longer digest.");
    if (additional) return additional;
    const t = this.dictionary(),
      p = a * 36 + 32;
    return { item: this.records[t[p] + 256 * t[p + 1] + 65536 * t[p + 2] + 16777216 * t[p + 3]], hash: this.hashAt(a) };
  }
  doc(r, expand = true) {
    if (this.overrides.has(r.h)) return this.overrides.get(r.h).doc;
    const page = this.pages.get(r.page) || data(`r${r.page}`);
    const rec = page[r.pos];
    if (!rec) throw Error("This record is missing from the catalogue.");
    if (expand && typeof rec.intrinsics?.constituents?.[0]?.blake3 === "number") {
      walk(rec.intrinsics.constituents, (c) => {
        c.blake3 = this.hashAt(c.blake3);
      });
    }
    touch(this.pages, r.page, page, 4);
    return rec;
  }
  raw(r) {
    return this.overrides.get(r.h)?.raw ?? emitRecord(this.doc(r));
  }
  async verifiedYaml(r) {
    const text = this.raw(r);
    if (r.sum && (await hash(text)) !== r.sum) throw Error("This YAML does not match the source. Connect the records folder again.");
    return text;
  }
  sample(r) {
    if (!r) return {};
    if (this.extra.has(r.h)) return this.extra.get(r.h);
    const t = r.sample ? data(`t${r.index}`) : {};
    if (r.media) Object.assign(t, data(`m${r.index}`));
    return touch(this.extra, r.h, t, 5);
  }
  image(key) {
    return `data:image/webp;base64,${source(key)}`;
  }
  thumb(r) {
    return r?.media && r.group !== "audio" ? this.image(`i${r.index}`) : r?.cover != null ? this.image(`a${r.cover}`) : "";
  }
  original(r) {
    if (this.attached.has(r.h)) return this.attached.get(r.h);
    if (r.bundled) return new Blob([bytes(`b${r.index}`)], { type: r.m });
    if (r.complete) return new Blob([read64(this.sample(r).raw)], { type: r.m });
    return null;
  }
  async attachFile(file, expected = null, signal, progress) {
    if (!file) throw Error("Choose an original file.");
    const h = await checkFile(file, expected, signal, progress);
    if (!this.byId.has(h) && !(await this.owner(h)) && !expected) throw Error("The digest is not present in this catalogue.");
    this.attached.set(h, file);
    return h;
  }
  async fromStore(r) {
    if (this.attached.has(r.h)) return { file: this.attached.get(r.h), verified: true, origin: "Opened file" };
    const errors = [];
    for (const [key, handle] of this.roots) {
      try {
        const file = await handle.artifact(r.h);
        if (file.size !== r.b) throw Error("The selected copy has a different size.");
        return { file, verified: false, origin: key };
      } catch (err) {
        if (err.name !== "NotFoundError") errors.push(err);
      }
    }
    if (errors.length) throw errors[0];
    const file = this.original(r);
    if (file) return { file, verified: false, origin: "Embedded original" };
    return null;
  }
  async connectStore(folder, requested) {
    const id = await folder.identity();
    const known = Object.entries(this.stores).find(([, s]) => s.id === id)?.[0];
    if (requested && known !== requested) throw Error("This folder does not match the chosen store.");
    if (!known) throw Error("That store does not belong to this catalogue.");
    const test = this.records.find((r) => r.sources?.includes(known));
    if (test) {
      const single = await folder.artifact(test.h);
      if (single.size !== test.b) throw Error("The selected store has a different file size.");
    }
    this.roots.set(known, folder);
    return known;
  }
  async acceptRecord(file, onlyNew = false) {
    const h = /^([a-f0-9]{64})\.yaml$/i.exec(file.name)?.[1]?.toLowerCase();
    if (!h || file.size > 55 * 1024 * 1024)
      throw Error("Choose a record named with its 64-character digest and .yaml extension (up to 55 MiB).");
    const prior = this.byId.get(h);
    if (onlyNew && prior) return prior;
    const raw = await file.text(),
      sum = await hash(raw);
    if (prior?.sum === sum) return prior;
    const doc = loadRecord(raw, "Dropped record");
    if (
      !doc.intrinsics ||
      typeof doc.intrinsics.mime !== "string" ||
      !Number.isSafeInteger(doc.intrinsics.bytes) ||
      doc.intrinsics.bytes < 0
    )
      throw Error("The selected record lacks a standalone artifact description.");
    if (prior && (prior.b !== doc.intrinsics.bytes || prior.m !== doc.intrinsics.mime))
      throw Error("The artifact size or format differs from the catalogue.");
    if (emitRecord(doc) !== raw) throw Error("This is not canonical Athenaeum YAML.");
    const scalar = (k, check) => {
      if (doc.intrinsics[k] != null && !check(doc.intrinsics[k])) throw Error(`Invalid intrinsic ${k}`);
    };
    for (const k of ["page_count", "width", "height", "rows", "columns"])
      scalar(k, (n) => Number.isSafeInteger(n) && n >= 0 && (k !== "page_count" || (n > 0 && n <= 100000)));
    scalar("duration", (n) => Number.isFinite(n) && n >= 0);
    walk(doc.intrinsics.constituents, (c) => {
      if (
        typeof c.path !== "string" ||
        !c.path ||
        typeof c.blake3 !== "string" ||
        !/^[a-f0-9]{64}$/.test(c.blake3) ||
        !["asset", "part"].includes(c.kind)
      )
        throw Error("Invalid constituent");
    });
    const current = item(Object.assign(prior || {}, describe(h, doc), { sum, live: true }), prior?.index ?? this.records.length);
    this.overrides.set(h, { doc, raw });
    this.indexed.delete(h);
    this.paths.delete(h);
    for (const [hash, r] of this.newOwners) if (r === current) this.newOwners.delete(hash);
    walk(doc.intrinsics.constituents, (c) => this.newOwners.set(c.blake3, current));
    if (!prior) {
      this.records.push(current);
      this.byId.set(h, current);
      this.overview.unshift(current);
    }
    return current;
  }
  async reload(r) {
    if (!this.joinedRecords) return r;
    const file = await this.joinedRecords.yaml(r.h, this.shard);
    return this.acceptRecord(file);
  }
  // The full byte digests are in a binary dictionary. The additional filename index is
  // computed on demand, never written to a record, and evicted when a changed YAML is opened.
  searchText(r) {
    if (this.indexed.has(r.h)) return this.indexed.get(r.h);
    const t = this.sample(r);
    let lines = [],
      kind = "";
    if (t.pages?.length) {
      kind = "pages";
      lines = t.pages;
    } else if (t.blocks?.length) {
      kind = "blocks";
      lines = t.blocks.map((b) => b[3]);
    } else if (t.raw) {
      kind = "text";
      lines = [new TextDecoder().decode(read64(t.raw))];
    } else if (t.mail) {
      kind = "children";
      lines = t.mail.map((x) => x.join(" "));
    }
    const entry = { kind, lines: lines.map(lower) };
    this.indexed.set(r.h, entry);
    return entry;
  }
  async pathsFor(r) {
    if (this.paths.has(r.h)) return this.paths.get(r.h);
    const rec = this.doc(r, false),
      keys = new Set();
    walk(rec.intrinsics.constituents, (c) => {
      if (!/^\d+(-\d+)?$/.test(c.path)) keys.add(lower(c.path));
      for (const x of [c.mime, c.filename, c.mediatype, c.intrinsics?.type, c.message_id]) if (x) keys.add(lower(x));
    });
    const term = [...keys].join("\n");
    this.paths.set(r.h, term);
    return term;
  }
  disconnect() {
    this.roots.clear();
    this.attached.clear();
    this.joinedRecords = null;
  }
}

export class Folder {
  constructor(handle) {
    this.handle = handle;
    this.name = handle.name;
    this.map = null;
  }
  static files(files) {
    if (!files.length) throw Error("Empty folder.");
    const root = files[0].webkitRelativePath?.split("/")[0];
    if (!root) throw Error("Use the folder picker for a complete store.");
    const inst = new Folder({ name: root });
    inst.map = new Map();
    for (const file of files) {
      const path = file.webkitRelativePath.split("/").slice(1).join("/");
      if (
        path === "store.yaml" ||
        path === "athenaeum.yaml" ||
        /^(?:artifacts\/[a-f0-9]{2}\/[a-f0-9]{64}|(?:(?:corpus\/)?records\/)?[a-f0-9]{1,8}\/[a-f0-9]{64}\.yaml)$/.test(path)
      )
        inst.map.set(path, file);
    }
    return inst;
  }
  async get(path) {
    if (this.map) {
      const file = this.map.get(path);
      if (!file) throw new DOMException("File not in this folder", "NotFoundError");
      return file;
    }
    const dirs = path.split("/"),
      name = dirs.pop();
    let dir = this.handle;
    for (const segment of dirs) dir = await dir.getDirectoryHandle(segment);
    return (await dir.getFileHandle(name)).getFile();
  }
  async identity() {
    let f;
    try {
      f = await this.get("store.yaml");
    } catch {
      throw Error("Choose the folder containing store.yaml and artifacts.");
    }
    if (f.size > 100000) throw Error("Unexpected store identity file.");
    const doc = parseInput(await f.text());
    if (!doc?.id || doc.role !== "managed") throw Error("This folder does not identify a managed store.");
    return doc.id;
  }
  artifact(h) {
    return this.get(`artifacts/${h.slice(0, 2)}/${h}`);
  }
  yaml(h, shard) {
    return this.get(
      `${(this.name === "records" ? "" : this.name === "corpus" ? "records/" : "corpus/records/") + h.slice(0, shard)}/${h}.yaml`,
    );
  }
  async *newFiles(shard, known) {
    if (this.map) {
      for (const f of this.map.values()) if (/^[a-f0-9]{64}\.yaml$/.test(f.name) && !known.has(f.name.slice(0, -5))) yield f;
      return;
    }
    let root = this.handle;
    if (root.name !== "records") {
      if (root.name !== "corpus") root = await root.getDirectoryHandle("corpus");
      root = await root.getDirectoryHandle("records");
    }
    for await (const [prefix, dir] of root.entries()) {
      if (dir.kind !== "directory" || prefix.length !== shard || !/^[a-f0-9]+$/.test(prefix)) continue;
      for await (const [name, handle] of dir.entries())
        if (handle.kind === "file" && /^[a-f0-9]{64}\.yaml$/.test(name) && name.startsWith(prefix) && !known.has(name.slice(0, -5)))
          yield await handle.getFile();
    }
  }
}
