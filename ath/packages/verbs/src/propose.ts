// propose.ts — `ath propose <subject> [<at>]` (spec §19.5): the hints at an address — the text each hint op of the
// artifact's format guesses there, with its units (§10.6) — and the tree the artifact's shape would mint (§11.7.5),
// each scope with the hint text at its address, for a reader to stage, correct and sign. Nothing proposed is
// derived, stored or cited unsigned.
import { defineContract, z } from "@ath/contracts";
import type { Opened } from "@ath/custody";
import { contains, parseAddress } from "@ath/engine/address/address.ts";
import { regionProblem } from "@ath/engine/address/anchor.ts";
import { formatOf, type Hint, hintAt, intrinsicsOf, intrinsicsOfSource, Parses } from "@ath/engine/formats/index.ts";
import { recogniseSelection, subtitleHint } from "@ath/engine/formats/media/hints.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { containersIndex, holdings, recordView, resolvePrefix } from "@ath/engine/instance/instance.ts";
import { type DScope, positional } from "@ath/engine/structure/derive.ts";
import { defineCommand } from "@ath/kit/define.ts";
import { AthError } from "@ath/kit/errors.ts";
import { readAll } from "@ath/kit/source.ts";
import { hostRecogniser, resolver, selectSourceSpeech } from "./artifacts.ts";
import { custodyIndex, instanceOf } from "./context.ts";
import { viewer } from "./view.ts";

export const proposeCommand = defineCommand({
  meta: { summary: "the hints at an address: the text a hint op guesses there, with its units", tier: "read", mutating: false },
  contract: defineContract({
    key: "propose",
    args: z.object({ subject: z.string(), at: z.string().default("whole") }),
    argv: {
      positionals: [
        { name: "subject", required: true },
        { name: "at", help: "an intrinsic address (default whole)" },
      ],
    },
    data: z.object({
      hash: z.string(),
      at: z.string(),
      shape: z.string().nullable(),
      hints: z.array(z.object({ op: z.string(), text: z.string(), units: z.array(z.object({ text: z.string(), at: z.string() })) })),
      tree: z.array(
        z.object({
          position: z.string(),
          form: z.union([z.string(), z.array(z.string())]),
          at: z.string(),
          fields: z.record(z.string(), z.unknown()),
          hint: z.string().nullable(),
        }),
      ),
    }),
  }),
  async run(ctx, a) {
    const inst = instanceOf(ctx);
    const hash =
      /^[0-9a-f]{64}$/.test(a.subject) && recordView(inst, a.subject)
        ? a.subject
        : resolvePrefix(a.subject, new Set([...holdings(inst).keys(), ...containersIndex(inst).keys()]));
    const regions = parseAddress(a.at).regions;
    const index = custodyIndex(ctx);
    let opened: Opened | undefined;
    try {
      const res = resolver(ctx, inst, index);
      let intr = recordView(inst, hash)?.record.intrinsics;
      if (!intr) {
        opened = await res.open(hash);
        const { source } = opened;
        const name = containersIndex(inst).get(hash)?.[0]?.path.split("/").pop();
        const detected = sniffMime(source.read(0, Math.min(source.size, 65536)), name);
        if (formatOf(detected).class !== "rendered") throw new AthError("USAGE", `${detected} gives no reading hints`);
        intr = ((await intrinsicsOfSource(source, detected)) ?? (await intrinsicsOf(readAll(source), detected))).value;
      }
      const mime = String(intr.mime);
      const format = formatOf(mime);
      if (format.class !== "rendered")
        throw new AthError("USAGE", `${mime} is ${format.class ?? "unregistered"}: its parse is its reading, and nothing is proposed`);
      for (const r of regions) {
        const issue = regionProblem(intr, r);
        if (issue) throw new AthError("USAGE", issue);
      }
      opened ??= await res.open(hash);
      const { source } = opened;
      const view = await viewer(inst, res.resolve, { hash, intrinsics: intr }).view(hash);
      if (format.name === "media") {
        const hints: ({ op: string } & Hint)[] = [];
        // Each invocation has its own host binding. Validate every region before the
        // first disclosure, and never let a crop trigger speech or subtitle access.
        const client = regions.every((r) => !r.bbox && (r.whole || r.t)) ? hostRecogniser(ctx) : null;
        if (client) {
          const selections = [];
          for (const region of regions) selections.push(await selectSourceSpeech(source, intr, region));
          if (selections.every(Boolean)) {
            const replies: Hint[] = [];
            for (const [i, region] of regions.entries()) {
              const h = await recogniseSelection(client, region, selections[i]!);
              if (!h) break;
              replies.push(h);
            }
            if (replies.length === regions.length)
              hints.push({ op: "audio.speech@1", text: replies.map((h) => h.text).join("\n"), units: replies.flatMap((h) => h.units) });
          }
        }
        const tracks = (intr.constituents ?? []) as { intrinsics?: { type?: string } }[];
        if (tracks.some((t) => t.intrinsics?.type === "subtitle" || t.intrinsics?.type === "text")) {
          const h = subtitleHint(source, regions);
          if (h) hints.push({ op: "media.subtitles@1", ...h });
        }
        const tree = [];
        if (view.tree.kind === "proposed") {
          for (const { scope, path } of positional(view.tree.scopes as DScope[])) {
            if (!contains(a.at, scope.at)) continue;
            // Only reuse hints within this call's selection. Do not invoke a
            // recogniser again for an unrequested track or an enclosing scope.
            const text = hints
              .flatMap((h) => h.units)
              .filter((u) => contains(scope.at, u.at))
              .map((u) => u.text);
            tree.push({ position: path.join("/"), form: scope.form, at: scope.at, fields: scope.fields, hint: text.join("\n") || null });
          }
        }
        return { data: { hash, at: a.at, shape: view.shape.shape, hints, tree } };
      }
      const parses = new Parses(readAll(source));
      const hints = [];
      for (const op of format.ops) {
        const h = await hintAt(parses, op, regions);
        if (h) hints.push({ op, ...h });
      }
      const tree = [];
      if (view.tree.kind === "proposed")
        for (const { scope, path } of positional(view.tree.scopes as DScope[])) {
          const h = format.ops[0] ? await hintAt(parses, format.ops[0], parseAddress(scope.at).regions) : null;
          tree.push({ position: path.join("/"), form: scope.form, at: scope.at, fields: scope.fields, hint: h?.text ?? null });
        }
      return { data: { hash, at: a.at, shape: view.shape.shape, hints, tree } };
    } finally {
      opened?.source.close();
      index.close();
    }
  },
  text(d, io) {
    for (const h of d.hints) io.out(`── ${h.op} at ${d.at}\n${h.text}\n`);
    if (!d.hints.length) io.out(`no hint at ${d.at}\n`);
    if (d.tree.length) io.out(`── the tree ${d.shape} would mint\n`);
    for (const s of d.tree)
      io.out(
        `${"  ".repeat(s.position.split("/").length - 1)}${s.position} ${[s.form].flat().join(",")} ${s.at}  ${(s.hint ?? "").split("\n")[0]!.slice(0, 60)}\n`,
      );
  },
});
