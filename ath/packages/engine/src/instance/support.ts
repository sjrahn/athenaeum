// The readers an instance needs (§19.2.2). Check both sides of a pin change before replacing the configuration.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AthError } from "@ath/kit/errors.ts";
import { writeAtomic } from "@ath/kit/fs.ts";
import type { HostPaths } from "@ath/kit/xdg.ts";
import { formatOf, intrinsicsOp, parseIntrinsicsOp } from "../formats/index.ts";
import { vocabularyCheck } from "../vocab/check.ts";
import { loadVocabulary } from "../vocab/load.ts";
import { chain, type Instance, ownRecord, ownRecords, recordPath } from "./instance.ts";
import { cacheRoutes } from "./routes.ts";

export function intrinsicsProblem(op: unknown, mime: string): string | null {
  const have = parseIntrinsicsOp(op);
  if (!have) return "`op` is not an intrinsics op";
  const target = intrinsicsOp(formatOf(mime));
  const tool = parseIntrinsicsOp(target)!;
  // Bytes is the earlier fallback for any format. Its own version must still be readable.
  if (have.name !== tool.name && have.name !== "bytes") return `written by ${op}, which this tool does not register for ${mime}`;
  const available = have.name === "bytes" ? intrinsicsOp(formatOf("")) : target;
  if (have.version > parseIntrinsicsOp(available)!.version) return `written by ${op}, newer than this tool's ${available}`;
  return null;
}

const label = (i: Instance) => i.config.name + (i.commit ? `@${i.commit}` : "");
type Header = { stamp: string; op: string; mime: string };

// Large archives must not parse the entire corpus on every single address lookup. Keep just the op and MIME
// in the host's disposable cache. Check the current file identity, size and both clocks on every hit. Re-evaluate
// the available reader every time, even when the host executable changed and the projection stayed the same.
function headers(file: string): Record<string, Header> {
  try {
    const d = JSON.parse(readFileSync(file, "utf8"));
    if (d && typeof d === "object" && !Array.isArray(d)) return d;
  } catch {
    /* empty or discarded cache */
  }
  return {};
}

export function requireSupport(inst: Instance, host: HostPaths, full = false) {
  const findings: { instance: string; what: string; detail: string }[] = [];
  const names = chain(inst).map(label).join(" → ");
  const problems = vocabularyCheck(loadVocabulary(inst), inst.config.name).filter((x) => x.problem.startsWith("surface:"));
  if (problems.length) throw new AthError("CONFIG", `${names}: ${problems.map((f) => `${f.vocab}/${f.term}: ${f.problem}`).join("\n")}`);
  for (const x of chain(inst)) {
    const hashes = ownRecords(x);
    const file = join(host.cache, "reader-ops", x.config.id, `${x.commit ?? "top"}.json`);
    const cache = hashes.length > 256;
    const saved = cache && !full ? headers(file) : {};
    const next: Record<string, Header> = {};
    let changed = false;
    for (const hash of hashes) {
      const path = recordPath(x, hash);
      let h = saved[hash];
      let stamp = "";
      if (cache) {
        const s = statSync(path, { bigint: true, throwIfNoEntry: false });
        if (s?.isFile()) stamp = [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join("/");
      }
      if (!stamp || !h || h.stamp !== stamp || typeof h.op !== "string" || typeof h.mime !== "string") {
        let r: ReturnType<typeof ownRecord>;
        try {
          r = ownRecord(x, hash);
        } catch (err) {
          // A syntax error is reported by the record reader and by instance check. It does not identify
          // a newer interpretation. Keep unrelated recovery reads possible and never cache the error.
          if (!(err instanceof AthError)) throw err;
          findings.push({ instance: label(x), what: "record", detail: err.message });
          continue;
        }
        if (!r?.intrinsics) continue;
        h = { stamp, op: String(r.intrinsics.op), mime: String(r.intrinsics.mime) };
        changed = true;
      }
      const issue = intrinsicsProblem(h.op, h.mime);
      if (issue) throw new AthError("CONFIG", `this tool cannot serve the chain: ${label(x)}: ${hash}: ${issue}`);
      if (stamp) next[hash] = h;
    }
    if (cache && !x.base && Object.keys(next).length === hashes.length)
      cacheRoutes(x, join(host.cache, "containers-v1", x.config.id), next);
    if (cache && (changed || Object.keys(saved).length !== Object.keys(next).length)) {
      try {
        writeAtomic(file, JSON.stringify(next), 0o600);
      } catch {
        /* a read-only or full cache never prevents a verified read */
      }
    }
  }
  return findings;
}
