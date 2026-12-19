// resolve.ts — `ath resolve <anchor> [--trace] [--out <file>]` (spec §19.5): the artifact, the surface or the reading at
// an address. A route through a container to an asset canonicalises to the asset's own id (§7.5.2); one into a part
// stays on the container. A region the artifact does not have is refused (§7.4.3). `--trace` reports the route custody
// took (§18.8.2); `--out` writes the bytes at the address — a page or a box of a PDF as a PNG a reader can look at.
import { resolve as resolvePath } from "node:path";
import { defineContract, z } from "@ath/contracts";
import { type Opened, traceLines } from "@ath/custody";
import { formatAddress, parseAddress } from "@ath/engine/address/address.ts";
import { regionProblem } from "@ath/engine/address/anchor.ts";
import { formatOf, intrinsicsOf, intrinsicsOfSource, Parses, surfaceAt } from "@ath/engine/formats/index.ts";
import { renderPage } from "@ath/engine/formats/pdf/render.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { containersIndex, holdings, recordView, resolvePrefix } from "@ath/engine/instance/instance.ts";
import { fieldsOf, readingAt, scopeAt } from "@ath/engine/record/tree.ts";
import { navigation } from "@ath/engine/structure/designate.ts";
import { defineCommand } from "@ath/kit/define.ts";
import { AthError } from "@ath/kit/errors.ts";
import { oneBuffer, writeAtomic } from "@ath/kit/fs.ts";
import { readAll, spoolVerified, writeRange } from "@ath/kit/source.ts";
import { resolver } from "./artifacts.ts";
import { custodyIndex, instanceOf } from "./context.ts";
import { renderInfo, renderMedia } from "./media-render.ts";
import { viewTree } from "./tree.ts";
import { structuredSurface, viewer } from "./view.ts";

const contract = defineContract({
  key: "resolve",
  args: z.object({ anchor: z.string(), trace: z.boolean().default(false), out: z.string().optional() }),
  argv: {
    positionals: [{ name: "anchor", required: true, help: "ath://<hash or prefix>?<at>, or a hash" }],
    flags: {
      trace: { type: "boolean", help: "the route custody took, and every other residence the index knows" },
      out: {
        type: "string",
        metavar: "FILE",
        help: "write one region locally (PDF as PNG, timed audio as WAV, timed video as MP4, parts as their exact bytes)",
      },
    },
  },
  data: z.object({
    anchor: z.string(),
    artifact: z.string(),
    mime: z.string().nullable(),
    class: z.string().nullable(),
    bytes: z.number(),
    cell: z.string().optional(),
    reading: z.record(z.string(), z.unknown()).nullable(),
    scope: z.object({ form: z.union([z.string(), z.array(z.string())]), fields: z.record(z.string(), z.unknown()) }).nullable(),
    surface: z.string().nullable(),
    route: z.array(z.string()).optional(),
    out: z.string().optional(),
    render: renderInfo.optional(),
    part: z.object({ path: z.string(), blake3: z.string(), bytes: z.number() }).optional(),
  }),
});

export const resolveCommand = defineCommand({
  meta: {
    summary: "the artifact, the surface or the reading at an address",
    tier: "read",
    mutating: false,
    examples: ["ath resolve 'ath://5e6e497d?page=1&bbox=0.14,0.69,0.09,0.01'"],
  },
  contract,
  async run(ctx, a) {
    if (a.out && ctx.via !== undefined) throw new AthError("DENIED", "--out writes a local file and is available only at the CLI");
    const inst = instanceOf(ctx);
    const m = /^(?:ath:\/\/)?(?:b3:)?([0-9a-f]{8,64})(?:\?(.+))?$/.exec(a.anchor.trim());
    if (!m) throw new AthError("USAGE", `'${a.anchor}' is not an anchor: ath://<hash>?<at>`);
    const requested = m[1]!;
    const catalog = () => containersIndex(inst);
    let hash =
      requested.length === 64 && recordView(inst, requested)
        ? requested
        : resolvePrefix(requested, new Set([...holdings(inst).keys(), ...catalog().keys()]));
    const query = m[2] ?? "whole";
    const index = custodyIndex(ctx);
    let opened: Opened | undefined;
    try {
      const supplied = new Map<string, { container: string; path: string }>();
      const { open, resolve, deps } = resolver(ctx, inst, index, supplied);
      let address: ReturnType<typeof parseAddress>;
      try {
        address = parseAddress(query);
      } catch (e) {
        // Only CLI lookups accept aliases. Stored evidence always has intrinsic coordinates.
        if (!/^\d+(?:\/\d+)*$/.test(query) && (!/^[a-z][a-z0-9_-]*=/.test(query) || /^(?:path|page|row|t|bbox|bytes|col)=/.test(query)))
          throw e;
        const vw = viewer(inst, resolve);
        const view = await vw.view(hash);
        if (view.tree.kind !== "stored" && view.tree.kind !== "derived")
          throw new AthError("NOT_FOUND", "no signed or derived structure for this lookup");
        const matches = navigation(vw.vocab.vocab, viewTree(view)).select(query);
        if (!matches.length) throw new AthError("NOT_FOUND", `no scope answers to ${query}`);
        if (matches.length !== 1) throw new AthError("CONFLICT", `${query} names several scopes. Use tree to select an intrinsic address`);
        address = parseAddress(matches[0]!.at);
      }
      const acquire = async (h: string) => {
        if (opened?.trace.hash !== h) {
          opened?.source.close();
          opened = await open(h);
        }
        return opened;
      };
      const intrinsicsFor = async (h: string): Promise<Record<string, unknown>> => {
        const stored = recordView(inst, h)?.record.intrinsics;
        if (stored) return stored;
        const { source } = await acquire(h);
        const name = (supplied.get(h)?.path ?? catalog().get(h)?.[0]?.path)?.split("/").pop();
        const mime = sniffMime(source.read(0, Math.min(source.size, 65536)), name);
        if (source.size > Math.min(oneBuffer.most, 8 * 1024 * 1024)) {
          // A raw file export needs the verified size and MIME only. An embedded
          // file may have no record and no reader that can parse it in one buffer.
          const region = address.regions[0];
          if (
            a.out &&
            address.regions.length === 1 &&
            (region?.whole || (region?.bytes && region.path === undefined && formatOf(mime).name !== "text")) &&
            !address.aspect
          )
            return { mime, bytes: source.size };
          const result = await intrinsicsOfSource(source, mime);
          if (result) return result.value;
        }
        return (await intrinsicsOf(readAll(source), mime)).value;
      };
      let intr = await intrinsicsFor(hash);
      // a route to an asset canonicalises to the asset's own id; the rest of the address applies in it
      let part: { path: string; blake3: string } | undefined;
      const paths = new Set(address.regions.map((r) => r.path));
      if (paths.size === 1 && [...paths][0] !== undefined) {
        const path = [...paths][0]!;
        const matches =
          (intr.constituents as { path: string; blake3: string; kind: string }[] | undefined)?.filter((x) => x.path === path) ?? [];
        if (matches.length > 1) throw new AthError("CONFLICT", "ambiguous constituent path");
        const c = matches[0];
        if (!c) throw new AthError("NOT_FOUND", `${hash} has no constituent at path ${path}`);
        if (c.kind === "asset") {
          supplied.set(c.blake3, { container: hash, path });
          hash = c.blake3;
          address = {
            regions: address.regions.map(({ path: _p, ...rest }) => (Object.keys(rest).length ? rest : { whole: true as const })),
            ...(address.aspect ? { aspect: address.aspect } : {}),
          };
          intr = await intrinsicsFor(hash);
        } else if (c.kind === "part") part = c;
      } else if (paths.size > 1) throw new AthError("USAGE", "a union routes into one constituent at most");
      for (const r of address.regions) {
        const p = regionProblem(intr, r);
        if (p) throw new AthError("NOT_FOUND", `${hash}: ${p}`);
      }
      const got = await acquire(hash);
      const at = formatAddress({ regions: address.regions });
      const mime = typeof intr.mime === "string" ? intr.mime : null;
      const format = mime ? formatOf(mime) : null;
      const rec = recordView(inst, hash)?.record ?? null;
      const column = format?.class === "rendered" ? /&col=(\d+)$/.exec(at) : null;
      const base = column ? at.slice(0, column.index) : at;
      const scope = rec ? scopeAt(rec, base) : null;
      const reading = rec ? readingAt(rec, base) : null;
      const cell = column ? reading?.cells?.[Number(column[1])] : undefined;
      if (column && cell === undefined) throw new AthError("NOT_FOUND", "no such cell in this reading");
      let surface: string | null = null;
      let scopeInfo = scope ? { form: scope.form, fields: fieldsOf(scope) } : null;
      const ceiling = Math.min(oneBuffer.most, 8 * 1024 * 1024);
      if (format?.class === "structured" && format.ops[0]) {
        // An explicit file export must not also buffer a large artifact as a CLI string.
        if (
          format.name === "text" &&
          typeof intr.encoding === "string" &&
          address.regions.every((r) => r.path === undefined && r.bytes) &&
          address.regions.reduce((total, r) => total + r.bytes![1] - r.bytes![0], 0) <= ceiling
        ) {
          const encoding = intr.encoding as ConstructorParameters<typeof TextDecoder>[0];
          surface = address.regions
            .map((r) => {
              const [start, end] = r.bytes!;
              return new TextDecoder(encoding).decode(got.source.read(start, end - start));
            })
            .join("\n");
        } else if (!a.out || got.source.size <= ceiling) {
          const bytes = readAll(got.source);
          const vw = viewer(inst, (h) => (h === hash ? Promise.resolve({ bytes, trace: got.trace }) : resolve(h)), {
            hash,
            intrinsics: intr,
          });
          const view = await vw.view(hash);
          const base = at.replace(/&col=\d+$/, "");
          const { node, op, readsAt } = structuredSurface(vw, view, base);
          if (node) scopeInfo = { form: node.form, fields: node.fields };
          if (op) surface = await surfaceAt(new Parses(bytes), op, readsAt ? parseAddress(readsAt).regions : address.regions);
        }
      }
      const data: z.input<typeof contract.data> = {
        anchor: `ath://${hash}${at === "whole" && !address.aspect ? "" : `?${at}`}${address.aspect ? `&${address.aspect}` : ""}`,
        artifact: hash,
        mime,
        class: format?.class ?? null,
        bytes: got.source.size,
        reading: reading as Record<string, unknown> | null,
        ...(cell !== undefined ? { cell } : {}),
        scope: scopeInfo,
        surface,
      };
      if (a.trace) data.route = traceLines(got.trace);
      if (a.out) {
        const out = resolvePath(ctx.cwd, a.out);
        if (address.regions.length !== 1) throw new AthError("USAGE", "--out writes one region");
        const r = parseAddress(at).regions[0]!;
        if (r.t) {
          if (format?.name !== "media") throw new AthError("USAGE", "no media renderer for this format");
          const clip = await renderMedia(got.source, intr, r, out);
          data.render = clip.info;
        } else if (r.whole) writeRange(out, got.source);
        else if (r.path === undefined && r.bytes) writeRange(out, got.source, r.bytes[0], r.bytes[1]);
        else if (part && !address.aspect && Object.keys(r).every((axis) => axis === "path" || axis === "bytes")) {
          // Parts remain on the parent. Export only from that verified source. Resolving
          // the listed digest elsewhere could hide an incorrect path or stale projection.
          const selected = part;
          const source = await spoolVerified(selected.blake3, (sink) => deps.extractTo!(got.source, hash, selected.path, sink));
          if (!source) throw new AthError("NOT_FOUND", "cannot read the selected part");
          try {
            const [start, end] = r.bytes ?? [0, source.size];
            if (end > source.size) throw new AthError("NOT_FOUND", "byte range runs past the selected part");
            writeRange(out, source, start, end);
            data.part = { path: selected.path, blake3: selected.blake3, bytes: source.size };
          } finally {
            source.close();
          }
        } else if (mime === "application/pdf" && r.page !== undefined && r.col === undefined) {
          writeAtomic(out, await renderPage(readAll(got.source), r.page, 2, r.bbox), 0o600);
        } else throw new AthError("USAGE", "no byte rendering for this region; use a supported interval, part, span or page");
        data.out = out;
      }
      return { data };
    } finally {
      opened?.source.close();
      index.close();
    }
  },
  text(d, io) {
    io.out(`${d.anchor}\n${d.mime ?? "?"} · ${d.class ?? "unregistered"} · ${d.bytes} bytes\n`);
    if (d.scope)
      io.out(`scope    ${[d.scope.form].flat().join(", ")} ${Object.keys(d.scope.fields).length ? JSON.stringify(d.scope.fields) : ""}\n`);
    if (d.cell !== undefined) io.out(`cell     ${d.cell}\n`);
    else if (d.reading)
      for (const [k, v] of Object.entries(d.reading)) io.out(`${k.padEnd(8)} ${typeof v === "string" ? v : JSON.stringify(v)}\n`);
    if (d.surface !== null) io.out(`surface  ${d.surface}\n`);
    for (const l of d.route ?? []) io.out(`${l}\n`);
    if (d.render) io.out(`rendered ${d.render.mime} · ${d.render.bytes} bytes · ${d.render.blake3}\n`);
    if (d.part) io.out(`part ${JSON.stringify(d.part.path)} · ${d.part.bytes} bytes · ${d.part.blake3}\n`);
    if (d.out) io.out(`wrote ${d.out}\n`);
  },
});
