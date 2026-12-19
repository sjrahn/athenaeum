// artifacts.ts — reaching an artifact's bytes from a verb: custody's resolution (§18.8) over every store the chain
// declares that this host reaches — the local store, the other managed stores by declared cost, observed trees, the
// constituent route, then the bases' stores — trying a store only where the index believes it holds the hash, with
// the engine handing it the containers of a hash and the extraction of a constituent; and the host's bindings
// (`host.yaml`, §5.6) for the hints that consult the host.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CustodyIndex,
  type Opened,
  type Readable,
  type ResolveDeps,
  type Resolved,
  resolveHash,
  resolveSource,
  type Site,
  type Tree,
} from "@ath/custody";
import { type Format, formatOf, intrinsicsOf, Parses } from "@ath/engine/formats/index.ts";
import { mboxMemberTo } from "@ath/engine/formats/mail/window.ts";
import type { AudioSelection, Recogniser } from "@ath/engine/formats/media/hints.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { zipMemberTo } from "@ath/engine/formats/zip/roster.ts";
import { containersIndex, type Instance, recordView } from "@ath/engine/instance/instance.ts";
import { readingOp } from "@ath/engine/pass/reading-check.ts";
import { AthError } from "@ath/kit/errors.ts";
import { type ByteSource, oneBuffer } from "@ath/kit/fs.ts";
import { readAll } from "@ath/kit/source.ts";
import type { KitCtx } from "@ath/kit/types.ts";
import { renderMedia } from "./media-render.ts";
import { openSites } from "./sites.ts";

/** A site as a route: the local store always looked in; another only where the index believes it holds the hash; an
 * observed tree by the paths the index has for the hash. */
function readable(site: Site, index: CustodyIndex): Readable | null {
  const d = site.driver;
  if (!d) return null;
  const { id, name, tags } = site.decl;
  const held = (h: string) => index.copies(h).some((c) => c.store === id && c.state !== "missing");
  if (d.root && site.decl.role === "observed") {
    const root = d.root;
    return {
      id,
      name,
      tags,
      paths(t, h) {
        return t === "artifacts" ? index.observed({ store: id, hash: h }).map((o) => join(root, o.path)) : [];
      },
      async get(t, h) {
        if (t !== "artifacts") return null;
        for (const o of index.observed({ store: id, hash: h })) {
          const p = join(root, o.path);
          if (existsSync(p)) return new Uint8Array(readFileSync(p));
        }
        return null;
      },
    };
  }
  return {
    id,
    name,
    tags,
    ...(d.pathOf
      ? {
          paths(t: Tree, h: string) {
            if (!tags.includes("local") && !held(h)) return [];
            const p = d.pathOf!(t, h);
            return p ? [p] : [];
          },
        }
      : {}),
    ...(d.stream
      ? {
          stream: (t: Tree, h: string, sink: Parameters<NonNullable<typeof d.stream>>[2], signal?: AbortSignal) =>
            tags.includes("local") || held(h) ? d.stream!(t, h, sink, signal) : Promise.resolve(false),
        }
      : {}),
    get: (t, h) => (tags.includes("local") || held(h) ? d.get(t, h) : Promise.resolve(null)),
  };
}

export function resolver(
  ctx: KitCtx,
  inst: Instance,
  index: CustodyIndex,
  supplied?: ReadonlyMap<string, { container: string; path: string }>,
): {
  deps: ResolveDeps;
  open: (hash: string, tree?: Tree, signal?: AbortSignal) => Promise<Opened>;
  resolve: (hash: string, tree?: Tree, avoid?: string) => Promise<Resolved>;
  locate: (hash: string, tree: Tree, avoid?: string) => string | null;
  sites: Site[];
} {
  let catalog: ReturnType<typeof containersIndex> | undefined;
  const containers = () => (catalog ??= containersIndex(inst));
  const { sites } = openSites(ctx, inst, index);
  const rank = (s: Site) => (s.decl.role === "observed" ? 1 : 0);
  const order = (xs: Site[]) => xs.sort((a, b) => rank(a) - rank(b) || a.decl.cost - b.decl.cost || (a.decl.name < b.decl.name ? -1 : 1));
  const own = new Set([undefined, inst.config.name]);
  const routes = (xs: Site[]) =>
    order(xs)
      .map((s) => readable(s, index))
      .filter((r): r is Readable => r !== null);
  const before = routes(sites.filter((s) => own.has(s.decl.instance)));
  // the same routes in the same order, as files on this host: a store's own copy where the index believes it holds one
  const fileRoutes = [...order(sites.filter((s) => own.has(s.decl.instance))), ...order(sites.filter((s) => !own.has(s.decl.instance)))];
  const locate = (h: string, tree: Tree, avoid?: string): string | null => {
    for (const s of fileRoutes) {
      if (s.decl.id === avoid || !s.driver?.pathOf) continue;
      const always = s.decl.tags.includes("local") || s.decl.role === "observed";
      if (!always && !index.copies(h).some((c) => c.store === s.decl.id && c.state !== "missing")) continue;
      const p = s.driver.pathOf(tree, h);
      if (p) return p;
    }
    return null;
  };
  const later = routes(sites.filter((s) => !own.has(s.decl.instance)));
  const deps: ResolveDeps = {
    stores: before,
    later,
    *containersOf(h) {
      // An explicit path already supplies a verified parent route. Defer the global lookup
      // until this route fails so a single member need not load the rest of the library.
      const preferred = supplied?.get(h);
      if (preferred) yield preferred;
      for (const c of containers().get(h) ?? []) {
        if (preferred?.container !== c.container || preferred.path !== c.path) yield c;
      }
    },
    async extractTo(source, hash, path, sink) {
      const mime = recordView(inst, hash)?.record.intrinsics?.mime;
      const format = formatOf(
        typeof mime === "string"
          ? mime
          : sniffMime(source.read(0, Math.min(source.size, 65536)), containers().get(hash)?.[0]?.path.split("/").pop()),
      );
      if (format.name === "mbox") return mboxMemberTo(source, path, sink);
      if (["zip", "epub", "ooxml"].includes(format.name)) return zipMemberTo(source, path, sink);
      if (format.name === "media" && format.fromSource) {
        const tracks = await format.fromSource(source, typeof mime === "string" ? mime : "video/mp4");
        if (tracks) {
          const track = tracks.constituents?.find((x) => x.path === path);
          if (!track) return false;
          if (track.stream) track.stream(sink);
          else sink(track.read());
          return true;
        }
      }
      const b = await deps.extract(readAll(source), hash, path);
      if (!b) return false;
      sink(b);
      return true;
    },
    async extract(bytes, hash, path) {
      // a container that is itself an asset of another, with no record of its own, is the format its name sniffs as
      const recorded = recordView(inst, hash)?.record.intrinsics?.mime;
      const mime = typeof recorded === "string" ? recorded : sniffMime(bytes, containers().get(hash)?.[0]?.path.split("/").pop());
      const c = ((await formatOf(mime).intrinsics(bytes, mime)).constituents ?? []).find((x) => x.path === path);
      return c ? c.read() : null;
    },
    index,
  };
  return {
    deps,
    sites,
    locate,
    open: (h, tree = "artifacts", signal) => resolveSource(h, deps, tree, signal),
    resolve: (h, tree = "artifacts", avoid) =>
      resolveHash(
        h,
        avoid ? { ...deps, stores: deps.stores.filter((s) => s.id !== avoid), later: later.filter((s) => s.id !== avoid) } : deps,
        tree,
      ),
  };
}

/** A recogniser receives PCM from exactly one audio track. A gap, ambiguous track or
 * unmeasured boundary needs review and yields no hint. Clip times map back in sample ticks. */
export const selectSpeech: AudioSelection = async (bytes, r) => {
  if (r.bbox || (!r.whole && !r.t)) return null;
  const mime = sniffMime(bytes);
  if (formatOf(mime).name !== "media") return null;
  const intr = (await intrinsicsOf(bytes, mime)).value;
  return selectSourceSpeech(bytes, intr, r);
};

export async function selectSourceSpeech(
  bytes: ByteSource | Uint8Array,
  intr: Record<string, unknown>,
  r: Parameters<AudioSelection>[1],
): ReturnType<AudioSelection> {
  if (r.bbox || (!r.whole && !r.t)) return null;
  const mime = String(intr.mime);
  if (formatOf(mime).name !== "media") return null;
  const indexed = (intr.constituents ?? []) as { path: string; intrinsics?: { type?: string; duration?: number } }[];
  const audio = indexed.filter((t) => t.intrinsics?.type === "audio" && (r.path === undefined || r.path === t.path));
  if (indexed.length && audio.length !== 1) return null;
  if (!indexed.length && (!mime.startsWith("audio/") || r.path !== undefined)) return null;
  const path = audio[0]?.path;
  const t = r.t ?? [0, Number(audio[0]?.intrinsics?.duration ?? intr.duration)];
  if (!t.every(Number.isFinite) || t[0] < 0 || t[1] <= t[0]) return null;
  const clip = await renderMedia(bytes, intr, { t, ...(path === undefined ? {} : { path }) });
  const timing = clip.info.timing.audio;
  if (!timing?.exactSampleCount || timing.source.spans.length !== 1 || timing.clip.spans.length !== 1 || !clip.bytes) return null;
  const [first, last] = timing.source.spans[0]!;
  const hz = timing.source.clock[1];
  if (first / hz < t[0] || last / hz > t[1]) return null;
  return { bytes: clip.bytes, mime: clip.info.mime, origin: first / hz, end: last / hz };
}

/** Bind what `host.yaml` names: `speech: {command: [argv…]}`, a recogniser that reads the recording on stdin and
 * prints the regions it heard as JSON, `[{"start": s, "end": e, "text": "…"}]`. */
export function hostRecogniser(ctx: KitCtx): Recogniser | null {
  const p = join(ctx.host.config, "host.yaml");
  if (!existsSync(p)) {
    return null;
  }
  let doc: { speech?: { command?: unknown } } | null;
  try {
    doc = Bun.YAML.parse(readFileSync(p, "utf8")) as typeof doc;
  } catch (e) {
    throw new AthError("CONFIG", `${p}: ${(e as Error).message}`);
  }
  const argv = doc?.speech?.command;
  if (argv === undefined) {
    return null;
  }
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string") || !argv.length)
    throw new AthError("CONFIG", `${p}: speech.command is a list of strings`);
  return async (bytes) => {
    const r = Bun.spawnSync(argv as string[], { stdin: new Blob([bytes as unknown as ArrayBuffer]), stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new AthError("EXTERNAL", `the recogniser exited ${r.exitCode}`);
    let out: unknown;
    try {
      out = JSON.parse(r.stdout.toString());
    } catch {
      throw new AthError("EXTERNAL", "the recogniser returned an invalid response");
    }
    if (!Array.isArray(out)) throw new AthError("EXTERNAL", "the recogniser printed no list of regions");
    return out;
  };
}

// Verify custody even for an image or movie which needs no text parser. Do not allocate
// its entire byte string to sign it, or let an unavailable advisory stand in for a check.
export async function verifiedReadingSource(res: Pick<ReturnType<typeof resolver>, "open">, hash: string, format: Format) {
  const { source } = await res.open(hash);
  try {
    if (!readingOp(format) || source.size > oneBuffer.most) return null;
    return new Parses(readAll(source));
  } finally {
    source.close();
  }
}
