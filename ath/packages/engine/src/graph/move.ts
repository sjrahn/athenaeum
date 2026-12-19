// §7.8. Suggestions are private verification results. Only a subsequent pass can bind new evidence.
import { canonicalAt, formatAddress, parseAddress } from "../address/address.ts";
import type { RecordDoc } from "../record/document.ts";
import { scopesOf } from "../record/tree.ts";
import { bindEntry, type Locate } from "./binding.ts";
import type { Statuses } from "./status.ts";

export interface Suggestion {
  anchor: string;
  basis: "revision" | "recapture";
}

export async function suggestMoves(
  st: Statuses,
  locate: Locate,
  recordOf: (h: string) => RecordDoc | undefined,
  trusted: (hash: string, at: string) => boolean,
) {
  const groups = new Map<string, Set<string>>();
  for (const claim of st.claims) {
    if (
      claim.pred !== "manifests" ||
      typeof claim.val !== "string" ||
      !/^ath:\/\/[a-f0-9]{64}$/.test(claim.val) ||
      !claim.entries.some(({ state }) => state.state === "bound") ||
      ["disputed", "refuted", "conflicting"].includes(st.status.get(claim.key) ?? "")
    )
      continue;
    const group = groups.get(claim.entity) ?? new Set<string>();
    group.add(claim.val.slice(6));
    groups.set(claim.entity, group);
  }
  const peers = new Map<string, Set<string>>();
  for (const hashes of groups.values())
    for (const a of hashes)
      for (const b of hashes) {
        if (a === b) continue;
        if (!peers.has(a)) peers.set(a, new Set());
        peers.get(a)!.add(b);
      }
  for (const c of st.claims)
    for (const { entry, state } of c.entries) {
      if (state.state !== "held" || state.distrusted || !entry.quote || !entry.binding?.startsWith("b3:")) continue;
      const from = await locate(entry.anchor);
      if ("problem" in from || from.kind !== "rendered") continue;
      const doc = recordOf(from.hash);
      const candidates: Suggestion[] = [];
      if (doc && !state.rebind) {
        const readings = [
          ...Object.entries(doc.readings ?? {}),
          ...[...scopesOf(doc.scopes)].map(({ scope }) => [scope.at, scope] as const),
        ];
        for (const [raw, reading] of readings) {
          const at = canonicalAt(raw);
          if (at === from.at) continue;
          const trial = await bindEntry(entry, { ...from, at, reading });
          if ("problem" in trial || trial.entry.binding !== entry.binding || !trusted(from.hash, at)) continue;
          const address = parseAddress(at);
          if (from.col !== undefined) {
            const last = address.regions.at(-1)!;
            if (last.row === undefined && last.bbox === undefined) continue;
            last.col = from.col;
          }
          if (from.aspect) address.aspect = from.aspect;
          candidates.push({ anchor: `ath://${from.hash}?${formatAddress(address)}`, basis: "revision" });
        }
      }
      for (const other of peers.get(from.hash) ?? []) {
        const anchor = entry.anchor.replace(/^ath:\/\/[a-f0-9]{64}/, `ath://${other}`);
        const alt = await locate(anchor);
        if ("problem" in alt || alt.hash !== other || alt.at !== from.at || alt.kind !== "rendered" || !trusted(other, alt.at)) continue;
        if ("entry" in (await bindEntry({ ...entry, anchor }, alt))) candidates.push({ anchor, basis: "recapture" });
      }
      if (candidates.length) state.suggestions = candidates.sort((a, b) => (a.anchor < b.anchor ? -1 : a.anchor > b.anchor ? 1 : 0));
    }
}
