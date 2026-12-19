// The searchable parts of a holding. Limit origin fields to the label, producing tool
// and filenames. Never follow a URI or open an original to answer a metadata query.
import { AthError } from "@ath/kit/errors.ts";
import type { RecordDoc } from "../record/document.ts";
import { stageOf } from "../record/stage.ts";
import { type Instance, recordView } from "./instance.ts";
import { visitShards } from "./routes.ts";

type Summary = {
  mime: string | null;
  stage: string | null;
  receipts: number;
  origins: number;
  labels: [string, string][];
};

function summarize(r: RecordDoc): Summary {
  const labels: [string, string][] = [];
  const label = (key: string, value: unknown) => {
    if (typeof value === "string" && value.length) labels.push([key, value]);
  };
  const filename = (value: unknown) => {
    if (typeof value === "string") label("name", value.split(/[/\\]/).pop());
  };
  label("title", r.intrinsics?.title);
  for (const receipt of r.receipts ?? []) filename(receipt.name);
  for (const origin of r.origins ?? []) {
    label("origin", origin.origin);
    label("producer", (origin.producer as { tool?: unknown } | undefined)?.tool);
    const source = origin.source as { filename?: unknown; path?: unknown } | undefined;
    filename(source?.filename);
    filename(source?.path);
  }
  return {
    mime: typeof r.intrinsics?.mime === "string" ? r.intrinsics.mime : null,
    stage: stageOf(r),
    receipts: r.receipts?.length ?? 0,
    origins: r.origins?.length ?? 0,
    labels,
  };
}

function valid(row: unknown) {
  const r = row as Summary;
  return (
    r &&
    (r.mime === null || typeof r.mime === "string") &&
    (r.stage === null || typeof r.stage === "string") &&
    Number.isSafeInteger(r.receipts) &&
    Number.isSafeInteger(r.origins) &&
    Array.isArray(r.labels) &&
    r.labels.every((l) => Array.isArray(l) && l.length === 2 && l.every((v) => typeof v === "string"))
  );
}

export function catalog(i: Instance, hashes: string[], accept: (hash: string, row: Summary) => void) {
  visitShards(
    i,
    hashes,
    "holdings-v1",
    valid,
    (h) => {
      const r = recordView(i, h);
      if (!r) throw new AthError("CONFLICT", "a record changed during the lookup");
      return summarize(r.record);
    },
    accept,
  );
}

/** Compare literal text irrespective of case or decomposed filenames on disk. */
export const fold = (text: string) => text.normalize("NFC").toLowerCase().normalize("NFC");
