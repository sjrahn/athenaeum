import { group, groups, label, lower, note } from "./catalog.js";
import { delay } from "./shelf.js";
import { $, $$, action, attr, closeDialog, count, e, empty, numeric, showDialog, svg, toast } from "./ui.js";

const orders = {
  overview: "Overview",
  newest: "Newest first",
  oldest: "Oldest first",
  title: "Title A–Z",
  size: "Largest first",
  parts: "Most members",
};
const sorters = {
  newest: (a, b) => b.when.localeCompare(a.when),
  oldest: (a, b) => a.when.localeCompare(b.when),
  title: (a, b) => a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" }),
  size: (a, b) => b.b - a.b,
  parts: (a, b) => b.count - a.count,
};
export function showMenu(el, html) {
  const menu = $("#menu");
  if (!el) return;
  menu.innerHTML = html;
  menu.hidden = false;
  const r = el.getBoundingClientRect(),
    w = menu.offsetWidth,
    h = menu.offsetHeight;
  menu.style.left = `${numeric(r.left, 8, innerWidth - w - 8)}px`;
  menu.style.top = `${r.bottom + h + 12 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - h - 6)}px`;
}
export function hideMenu() {
  $("#menu").hidden = true;
}
export function option(act, title, icon, k = "", sel = false, after = "", extra = "") {
  return (
    '<button data-do="' +
    act +
    '" ' +
    attr(k) +
    ' role="menuitem" ' +
    extra +
    ">" +
    svg(icon, 16) +
    "<span>" +
    e(title) +
    '</span><span class="spacer"></span>' +
    after +
    (sel ? svg("check", 15, "accent") : "") +
    "</button>"
  );
}
const ficon = (m) => (m === "application/pdf" ? "document" : group(m));
export function mini(r, src, deferred = false) {
  const cl = group(r.m);
  return (
    '<span class="thumb ' +
    cl +
    " " +
    (src ? "pictured" : "") +
    '">' +
    (src
      ? '<img draggable="false" alt="" ' +
        (deferred ? "data-thumb" : "src") +
        '="' +
        src +
        '">' +
        (cl === "video" ? `<i>${svg("play", 9)}</i>` : "")
      : svg(ficon(r.m), 21)) +
    "</span>"
  );
}
export class Library {
  constructor(shelf, onOpen, onAddress) {
    this.s = shelf;
    this.selected = null;
    this.hits = [];
    this.pins = new Set();
    this.saved = new Set();
    this.order = "overview";
    this.type = "all";
    this.specific = {};
    this.findMembers = false;
    this.findText = false;
    this.onOpen = onOpen;
    this.onAddress = onAddress;
    this.box = $("#results");
    if (shelf.live && typeof IntersectionObserver !== "undefined") {
      this.visible = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const el = entry.target;
            if (!entry.isIntersecting || !el.isConnected || !el.dataset.thumb) continue;
            this.visible.unobserve(el);
            el.src = el.dataset.thumb;
            el.removeAttribute("data-thumb");
          }
        },
        { root: this.box, rootMargin: "84px 0px" },
      );
    }
    this.search = $("#find");
    this.run = 0;
    this.search.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.apply(), this.s.live && (this.findText || this.findMembers) ? 210 : 65);
    });
    this.search.onkeydown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        if (this.search.value) this.clearSearch();
        else this.search.blur();
        return;
      }
      if (["ArrowDown", "ArrowUp"].includes(ev.key)) {
        ev.preventDefault();
        this.move(ev.key === "ArrowDown" ? 1 : -1);
        this.box.focus();
        return;
      }
      if (ev.key === "Enter") {
        clearTimeout(this.timer);
        const q = this.search.value.trim();
        if (/^(?:ath:\/\/|b3:)?[a-f0-9]{8,64}(\?.+)?$/i.test(q)) {
          this.apply();
          onAddress(q);
          return;
        }
        this.apply().then(() => {
          if (this.hits[0]) onOpen(this.hits[0]);
        });
      }
    };
    this.box.onscroll = () => {
      if (this.box.scrollHeight - this.box.scrollTop - this.box.clientHeight < 160) this.more();
    };
  }
  primaryLabel() {
    return this.type === "all"
      ? "All artifacts"
      : this.type === "pins"
        ? "Bookmarks"
        : this.type === "saved"
          ? "Selections"
          : groups[this.type];
  }
  clearSearch() {
    this.search.value = "";
    this.apply();
  }
  reset() {
    this.search.value = "";
    this.type = "all";
    this.specific = {};
    this.findMembers = false;
    this.findText = false;
    this.apply();
  }
  active(r) {
    this.selected = r;
    for (const el of $$(".librow.selected", this.box)) {
      el.classList.remove("selected");
      el.setAttribute("aria-selected", "false");
    }
    const row = $(`#record-${r.index}`, this.box);
    if (row) {
      row.classList.add("selected");
      row.setAttribute("aria-selected", "true");
      this.box.setAttribute("aria-activedescendant", row.id);
    }
    this.pinButton();
  }
  pinButton() {
    const saved = this.pins.has(this.selected?.h),
      b = $("#pin");
    b.classList.toggle("saved", saved);
    b.setAttribute("aria-pressed", String(saved));
    b.title = saved ? "Remove bookmark" : "Bookmark artifact";
    b.setAttribute("aria-label", b.title);
  }
  pin() {
    const on = this.pins.has(this.selected.h);
    if (on) this.pins.delete(this.selected.h);
    else this.pins.add(this.selected.h);
    this.pinButton();
    this.apply(true);
    toast(on ? "Bookmark removed" : "Bookmarked for this session");
  }
  typeMenu(el) {
    const map = new Map();
    for (const r of this.s.records) map.set(r.group, (map.get(r.group) || 0) + 1);
    const item = (t, title, ico, n) => option("choose-type", title, ico, t, this.type === t, count(n));
    showMenu(
      el,
      item("all", "All artifacts", "books", this.s.records.length) +
        item("pins", "Bookmarks", "bookmark", this.pins.size) +
        item("saved", "With selections", "cut", this.saved.size) +
        "<hr>" +
        Object.entries(groups)
          .filter(([key]) => map.has(key))
          .map(([key, title]) => item(key, title, key, map.get(key)))
          .join(""),
    );
  }
  orderMenu(el) {
    showMenu(
      el,
      "<h4>Sort by</h4>" +
        Object.entries(orders)
          .map(([k, label]) => option("choose-sort", label, k === "overview" ? "grid" : "sort", k, k === this.order))
          .join(""),
    );
  }
  filterDialog() {
    const unique = (k) => [...new Set(this.s.records.map((r) => r[k]).filter(Boolean))].sort();
    const selector = (id, name, list) =>
      '<label class="formField"><span>' +
      name +
      '</span><select id="f-' +
      id +
      '"><option value="">All</option>' +
      list.map((k) => `<option value="${e(k)}" ${this.specific[id] === k ? "selected" : ""}>${e(k)}</option>`).join("") +
      "</select></label>";
    showDialog(
      "Filter library",
      '<div class="filterForm">' +
        selector("m", "Media type", unique("m")) +
        selector("s", "Store", Object.keys(this.s.stores)) +
        selector("stage", "Record stage", unique("stage")) +
        '<label class="checkLabel"><input type="checkbox" id="f-child" ' +
        (this.specific.child ? "checked" : "") +
        "> Has nested files or tracks</label>" +
        '<label class="checkLabel"><input type="checkbox" id="f-text" ' +
        (this.findText ? "checked" : "") +
        (this.s.live ? "> Search readings and text in record scopes</label>" : "> Search saved text, web excerpts and PDF pages</label>") +
        '<label class="checkLabel"><input type="checkbox" id="f-find" ' +
        (this.findMembers ? "checked" : "") +
        "> Also search nested names and paths</label>" +
        (this.s.live
          ? '<p class="explain">Search runs on the local instance. It uses published records and member names.</p></div>'
          : '<p class="explain">Extended search indexes the snapshot in this tab. The first search can take a few seconds.</p></div>') +
        '<div class="modalActions">' +
        action("clear-filters", "Clear filters", null) +
        action("apply-filters", "Apply filters", "check", "", "control primary") +
        "</div>",
    );
  }
  choose(action, target) {
    switch (action) {
      case "clear-search":
        this.clearSearch();
        this.search.focus();
        return true;
      case "reset-library":
        this.reset();
        return true;
      case "filter":
        this.typeMenu(target);
        return true;
      case "sort":
        this.orderMenu(target);
        return true;
      case "filters":
        this.filterDialog();
        return true;
      case "choose-type":
        this.type = target.dataset.idx;
        if (this.type === "pins" || this.type === "saved") {
          this.search.value = "";
          this.specific = {};
        }
        this.apply();
        return true;
      case "choose-sort":
        this.order = target.dataset.idx;
        this.apply();
        return true;
      case "clear-filters":
        this.specific = {};
        this.findMembers = false;
        this.findText = false;
        closeDialog();
        this.apply();
        return true;
      case "apply-filters":
        this.specific = {};
        for (const k of ["s", "m", "stage"]) if ($(`#f-${k}`).value) this.specific[k] = $(`#f-${k}`).value;
        if ($("#f-child").checked) this.specific.child = true;
        this.findMembers = $("#f-find").checked;
        this.findText = $("#f-text").checked;
        closeDialog();
        this.apply();
        return true;
      case "unfilter":
        delete this.specific[target.dataset.idx];
        if (target.dataset.idx === "nested") this.findMembers = false;
        if (target.dataset.idx === "content") this.findText = false;
        this.apply();
        return true;
      case "pin":
        this.pin();
        return true;
    }
    return false;
  }
  async apply(keep = false) {
    const run = ++this.run,
      query = this.search.value.trim(),
      term = lower(query),
      tokens = term.split(/\s+/).filter(Boolean);
    const isAddress = /^(?:ath:\/\/|b3:)?[a-f0-9]{8,64}(\?.+)?$/i.test(query);
    const pref = isAddress ? term.replace(/^(ath:\/\/|b3:)/, "").split("?")[0] : "";
    $(".search kbd").hidden = !!query;
    $(".search .icon").hidden = !query;
    const pill = (key, v) =>
      `<button data-do="unfilter" ${attr(key)} class="pill"><span class="ell">${e(v)}</span>${svg("x", 12)}</button>`;
    const pills =
      Object.entries(this.specific)
        .map(([k, v]) => pill(k, k === "child" ? "With members" : k === "m" ? label(v) : v))
        .join("") +
      (this.findMembers ? pill("nested", "In members") : "") +
      (this.findText ? pill("content", "In text") : "");
    $("#scopePills").innerHTML = pills;
    $("#scopePills").hidden = !pills;
    $("#filters").classList.toggle("active", !!pills);
    $("#sorter").title = `Sort · ${orders[this.order]}`;
    const type = this.type;
    const allowed = (r) =>
      type === "all" || r.group === type || (type === "pins" && this.pins.has(r.h)) || (type === "saved" && this.saved.has(r.h));
    const selected = (r) =>
      Object.entries(this.specific).every(([k, v]) => (k === "child" ? r.count > 0 : k === "s" ? r.sources?.includes(v) : v === r[k]));
    const choices = this.s.overview.filter((r) => allowed(r) && selected(r));
    const pending = tokens.length && (this.findMembers || this.findText) && !isAddress;
    const hits = choices.filter((r) => (isAddress ? r.h.startsWith(pref) : tokens.every((w) => r.key.includes(w))));
    this.childHits = new Map();
    this.matches = new Map();
    if (isAddress)
      try {
        const e = await this.s.owner(pref);
        if (e && allowed(e.item) && selected(e.item) && !hits.includes(e.item)) hits.push(e.item);
      } catch {}
    if (pending && this.s.live) {
      this.box.setAttribute("aria-busy", "true");
      $("#filterTitle").innerHTML = '<span class="loader"></span> Searching…';
      try {
        const matches = await this.s.search(query, this.findMembers, this.findText);
        if (run !== this.run) return;
        const found = new Set(hits),
          extras = new Set();
        for (const [h, kind, token] of matches) {
          if (kind === "children") this.childHits.set(h, token);
          else this.matches.set(h, { kind, token });
          extras.add(h);
        }
        hits.push(...choices.filter((r) => !found.has(r) && extras.has(r.h)));
      } catch (err) {
        if (run === this.run) toast(err.message, true);
      }
    } else if (pending) {
      this.box.setAttribute("aria-busy", "true");
      $("#filterTitle").innerHTML = '<span class="loader"></span> Searching…';
      const found = new Set(hits),
        matches = new Set();
      let start = performance.now(),
        processed = 0;
      // Visit compressed YAML chunks once in their physical order. Keep the result order independent.
      const toIndex = choices.filter((r) => !found.has(r)).sort((a, b) => a.index - b.index);
      for (const r of toIndex) {
        if (run !== this.run) return;
        processed++;
        const need = tokens.filter((t) => !r.key.includes(t));
        let matched = false;
        if (this.findText && (r.sample || r.m === "application/pdf")) {
          const { kind, lines } = this.s.searchText(r);
          const i = lines.findIndex((x) => need.every((t) => x.includes(t)));
          if (i !== -1) {
            this.matches.set(r.h, { kind, i, token: lines[i].includes(term) ? term : need[0] });
            matched = true;
          }
        }
        if (!matched && this.findMembers && r.count) {
          const x = await this.s.pathsFor(r);
          if (need.every((t) => x.includes(t))) {
            matched = true;
            this.childHits.set(r.h, x.includes(term) ? term : need[0]);
          }
        }
        if (matched) matches.add(r);
        if (performance.now() - start > 30) {
          if (run !== this.run) return;
          $("#filterTitle").innerHTML = `<span class="loader"></span> Searching ${Math.floor((100 * processed) / toIndex.length)}%`;
          await delay();
          start = performance.now();
        }
      }
      hits.push(...choices.filter((r) => matches.has(r)));
    }
    if (run !== this.run) return;
    if (sorters[this.order]) hits.sort(sorters[this.order]);
    const old = this.box.scrollTop,
      prev = this.next || 0;
    this.hits = hits;
    this.next = 0;
    this.visible?.disconnect();
    this.box.innerHTML = "";
    this.box.setAttribute("aria-busy", "false");
    $("#filterTitle").innerHTML = `<b>${e(this.primaryLabel())}</b>${count(hits.length)}${svg("down", 15)}`;
    if (!keep) this.box.scrollTop = 0;
    if (!hits.length) {
      this.box.innerHTML = empty(
        query ? "No matches" : type === "pins" ? "No bookmarks" : type === "saved" ? "No saved selections" : "No matching artifacts",
        query
          ? "Try a shorter title or clear a filter."
          : type === "pins"
            ? "Use the bookmark icon to keep an artifact here during this session."
            : type === "saved"
              ? "Save a selection with the bookmark beside its source address."
              : "Clear filters to browse everything.",
        action("reset-library", "Show all artifacts", "books"),
        query ? "search" : "bookmark",
      );
    } else {
      this.more(keep ? Math.max(50, prev) : 50);
      if (keep) this.box.scrollTop = old;
    }
    if (this.selected) this.active(this.selected);
  }
  more(limit = 55) {
    if (this.next >= this.hits.length) return;
    const rows = this.hits.slice(this.next, this.next + limit);
    this.next += rows.length;
    const html = rows
      .map((r) => {
        const active = r === this.selected;
        const found = this.matches?.get(r.h);
        const extra = this.childHits.has(r.h)
          ? "Member match"
          : found
            ? found.kind === "pages"
              ? `Page ${found.i + 1}`
              : "Text match"
            : note(r);
        return (
          '<button role="option" id="record-' +
          r.index +
          '" class="librow' +
          (active ? " selected" : "") +
          '" aria-selected="' +
          active +
          '" data-do="open" ' +
          attr(r.index) +
          ' tabindex="-1" title="' +
          e(r.title) +
          '">' +
          mini(r, this.s.thumb(r), !!this.visible) +
          '<span class="libcopy"><span class="libname">' +
          e(r.title) +
          '</span><span class="subline">' +
          (this.pins.has(r.h) ? svg("bookmark", 11, "accent") : "") +
          "<span>" +
          e(label(r.m)) +
          '</span><i></i><span class="ell">' +
          e(extra) +
          "</span></span></span></button>"
        );
      })
      .join("");
    this.box.insertAdjacentHTML("beforeend", html);
    if (this.visible) for (const el of $$("img[data-thumb]", this.box)) this.visible.observe(el);
  }
  move(n) {
    const pos = this.hits.indexOf(this.selected),
      id = numeric(pos === -1 ? 0 : pos + n, 0, this.hits.length - 1);
    const r = this.hits[id];
    if (!r) return;
    if (id >= this.next) this.more(id - this.next + 32);
    const b = $(`#record-${r.index}`);
    b?.scrollIntoView({ block: "nearest" });
    this.onOpen(r);
  }
}
