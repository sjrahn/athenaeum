// Derive outstanding review from the live extents of each signed pass. A pass in a base
// is compared with that base's own vocabulary, never with an extension's additions.
import type { HostPaths } from "@ath/kit/xdg.ts";
import { chain, type Instance, ownRecord, ownRecords } from "../instance/instance.ts";
import { answers } from "../pass/coverage.ts";
import { entityChanges, recordChanges } from "../vocab/affected.ts";
import { vocabularyHistory } from "../vocab/history.ts";
import { loadVocabulary } from "../vocab/load.ts";
import { pin, type Vocabulary } from "../vocab/terms.ts";
import type { DemandItem } from "./demand.ts";
import type { Held } from "./entity.ts";
import type { Selections } from "./relevance.ts";

export async function reviewDemand(
  inst: Instance,
  host: HostPaths,
  local: Vocabulary,
  entities: Map<string, Held[]>,
  distrust: ReadonlySet<string>,
  selections?: Selections,
) {
  const items: DemandItem[] = [];
  for (const owner of chain(inst)) {
    const v = owner === inst ? local : loadVocabulary(owner).vocab;
    const graph = await pin(v, "graph");
    const corpus = await pin(v, "corpus");
    const previousGraph = vocabularyHistory(owner, host, "graph");
    const previousCorpus = vocabularyHistory(owner, host, "corpus");
    const review = (subject: string, id: string, changed: string[] | null) => {
      const reason = distrust.has(`${subject}#${id}`)
        ? "distrusted pass"
        : changed === null
          ? "previous vocabulary unavailable"
          : changed.length
            ? `changed ${changed.join(", ")}`
            : null;
      if (!reason) return;
      items.push({ kind: "re-run", subject, detail: id, reason, ...(owner !== inst ? { instance: owner.config.name } : {}) });
    };
    for (const hash of ownRecords(owner)) {
      const r = ownRecord(owner, hash);
      if (r) selections?.record(hash, r);
      if (!r?.passes) continue;
      for (const [id, regions] of answers(r)) {
        const p = r.passes[id]!;
        if (!regions.length) continue;
        if (p.vocab === corpus) {
          review(hash, id, []);
          continue;
        }
        const prev = await previousCorpus(p.vocab);
        review(hash, id, prev ? recordChanges(prev, v, r, regions) : null);
      }
    }
    for (const [name, held] of entities) {
      const lines = held.filter((h) => h.instance === owner.config.name).map((h) => h.line);
      const active = new Set(lines.map((l) => l.pass));
      for (const line of lines) {
        if (line.pred !== "pass") continue;
        const p = line.val as { id: string; vocab: string };
        if (!active.has(p.id)) continue;
        if (p.vocab === graph) {
          review(name, p.id, []);
          continue;
        }
        const prev = await previousGraph(p.vocab);
        review(name, p.id, prev ? entityChanges(prev, v, lines, p.id) : null);
      }
    }
  }
  return items;
}
