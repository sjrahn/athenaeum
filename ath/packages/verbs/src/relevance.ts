import { z } from "@ath/contracts";
import { entityView, type Held } from "@ath/engine/graph/entity.ts";
import { type Match, Selections } from "@ath/engine/graph/relevance.ts";
import { rulingsOf } from "@ath/engine/graph/rulings.ts";
import { entityNames, type Instance } from "@ath/engine/instance/instance.ts";
import type { RecordDoc } from "@ath/engine/record/document.ts";
import { loadVocabulary } from "@ath/engine/vocab/load.ts";

export const relevanceSchema = z.object({
  ruling: z.string(),
  subject: z.string(),
  why: z.string(),
  scopes: z.array(z.string()).optional(),
});
export const matchText = (m: Match) => `${m.ruling.padEnd(4)} ${m.subject}  ${m.why}${m.scopes ? ` (${m.scopes.join(", ")})` : ""}\n`;
export const reportMatches = (matches: Match[]) => (matches.length ? { relevant: matches } : {});

// An ordinary ingest without a seek needs neither a graph walk nor a vocabulary read.
export function recordRelevance(inst: Instance) {
  const seeks = rulingsOf(inst).filter((r) => r.pred === "seek");
  if (!seeks.length) return () => ({}) as { relevant?: Match[] };
  const entities = new Map<string, Held[]>();
  if (
    seeks.some((r) => {
      const s = r.val.select as { kind?: string; entity?: string } | undefined;
      return s?.kind || s?.entity;
    })
  )
    for (const name of entityNames(inst)) entities.set(name, entityView(inst, name) ?? []);
  const selections = new Selections(loadVocabulary(inst).vocab, entities);
  return (hash: string, record: RecordDoc) => {
    selections.record(hash, record);
    const matches = selections.relevant(hash, seeks);
    selections.records.delete(hash);
    return reportMatches(matches);
  };
}
