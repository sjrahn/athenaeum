// A challenge names a claim and the evidence as it stood when the author challenged it (§14.2.2).
// A pass id, signature, ordering or second copy of the very same entry does not change that content.
import { byCodePoint, canonicalJson, type JsonObject } from "@ath/kit/canonical.ts";
import { AthError } from "@ath/kit/errors.ts";
import { short } from "@ath/kit/hash.ts";
import type { Instance } from "../instance/instance.ts";
import { claimKey, entityView, type Held, isEntityName, type Line } from "./entity.ts";

export function challengeTarget(subject: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as JsonObject;
  if (typeof v.pred !== "string" || !v.pred || v.pred === "pass" || v.pred === "is" || !("val" in v)) return null;
  if (v.of !== undefined && typeof v.of !== "string") return null;
  const entity = typeof v.of === "string" ? v.of.replace(/^ath:\/\//, "") : subject;
  if (!isEntityName(entity)) return null;
  const identity = claimKey(v as Line);
  return { entity, identity, key: `${entity}\u0000${identity}`, content: v.content };
}

export async function claimContent(lines: readonly Held[]) {
  const unique = new Set<string>();
  for (const { line } of lines) for (const e of line.ev ?? []) unique.add(canonicalJson(e));
  const first = lines[0]!.line;
  return short({ pred: first.pred, val: first.val, qual: first.qual ?? null, ev: [...unique].sort(byCodePoint).map((x) => JSON.parse(x)) });
}

export async function pinChallenge(inst: Instance, subject: string, line: JsonObject, signing = false) {
  if (line?.pred !== "challenges") return;
  const t = challengeTarget(subject, line.val);
  if (!t) throw new AthError("CONFLICT", "a challenge must identify an existing claim");
  const lines = (entityView(inst, t.entity) ?? []).filter((h) => claimKey(h.line) === t.identity);
  if (!lines.length) throw new AthError("CONFLICT", "challenge target is absent");
  const content = await claimContent(lines);
  if (t.content !== content && (signing || t.content !== undefined))
    throw new AthError("CONFLICT", "the challenge target changed or its content hash is missing; review the current evidence");
  if (!signing) line.val = { ...(line.val as JsonObject), content };
}
