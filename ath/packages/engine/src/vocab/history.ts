// A pass pins a vocabulary, never a copy of it (§11.8). A disposable copy of the canonical preimage covers
// uncommitted authoring. Recover committed pins from local Git, checking each preimage against the pin.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseLines } from "@ath/kit/canonical.ts";
import { writeAtomic } from "@ath/kit/fs.ts";
import { short } from "@ath/kit/hash.ts";
import type { HostPaths } from "@ath/kit/xdg.ts";
import { parseConfig } from "../instance/config.ts";
import type { Instance } from "../instance/instance.ts";
import { DIR, emptyVocabulary, pin, pinText, SIDE, type Side, VOCABS, type Vocabulary } from "./terms.ts";

const CACHE_LIMIT = 8 * 1024 * 1024;
const valid = (p: string) => /^b3:[0-9a-f]{16}$/.test(p);
const cachePath = (h: HostPaths, side: Side, p: string) => join(h.cache, "vocab", side, p.slice(3));

export async function rememberVocabulary(h: HostPaths, v: Vocabulary, side: Side) {
  const text = pinText(v, side);
  const p = await short(text);
  try {
    const dest = cachePath(h, side, p);
    if (Buffer.byteLength(text) <= CACHE_LIMIT) {
      try {
        if (readFileSync(dest, "utf8") === text) return p;
      } catch {
        /* first use */
      }
      writeAtomic(dest, text, 0o600);
    }
  } catch {
    /* Git and the pin remain authoritative when the cache is read-only. */
  }
  return p;
}

function decode(s: string, side: Side) {
  const v = emptyVocabulary();
  let current: string | undefined;
  for (const row of s.split("\n")) {
    if (!row) continue;
    if (row.startsWith("{")) {
      if (!current) throw new Error("missing term path");
      const k = VOCABS.find((k) => current!.startsWith(`${DIR[k]}/`))!;
      v[k].get(current.slice(DIR[k].length + 1, -6))!.push(...parseLines(row, current));
    } else {
      const k = VOCABS.find((k) => SIDE[k] === side && row.startsWith(`${DIR[k]}/`) && row.endsWith(".jsonl"));
      if (!k) throw new Error("bad term path");
      const name = row.slice(DIR[k].length + 1, -6);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error("bad term name");
      v[k].set(name, []);
      current = row;
    }
  }
  if (pinText(v, side) !== s) throw new Error("noncanonical preimage");
  return v;
}

function git(root: string, argv: string[], input?: string) {
  const r = Bun.spawnSync(["git", "-C", root, "--no-pager", ...argv], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    stdin: input === undefined ? "ignore" : Buffer.from(input),
    stderr: "ignore",
    stdout: "pipe",
    maxBuffer: CACHE_LIMIT,
    timeout: 5000,
  });
  if (r.exitCode !== 0 || r.stdout.length > CACHE_LIMIT) throw new Error("no local history");
  return r.stdout;
}

const paths = (side: Side) => ["athenaeum.yaml", ...VOCABS.filter((k) => SIDE[k] === side).map((k) => DIR[k])];
/** Only read the historical version of the currently configured chain. Do not follow arbitrary old paths,
 * check out files, consult a network, or read artifacts. Each layer uses the commit its child named. */
function layer(i: Instance, at: string, side: Side): Vocabulary {
  if (!/^[0-9a-f]{40,64}$/.test(at)) throw new Error("bad commit");
  const root = i.repository ?? i.root;
  const files = git(root, ["ls-tree", "-rz", at, "--", ...paths(side)])
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const match = /^100[0-7]{3} blob ([a-f0-9]+)\t([^\t\n]+)$/.exec(line);
      if (!match) throw new Error("unsupported tree entry");
      return { id: match[1]!, path: match[2]! };
    });
  const data = git(root, ["cat-file", "--batch"], files.map((f) => `${f.id}\n`).join(""));
  let pos = 0;
  const bodies = new Map<string, string>();
  for (const file of files) {
    const end = data.indexOf(10, pos);
    if (end < 0) throw new Error("incomplete Git entry");
    const [id, kind, length] = data.subarray(pos, end).toString().split(" ");
    const n = Number(length);
    if (id !== file.id || kind !== "blob" || !Number.isSafeInteger(n) || n < 0 || data[end + 1 + n] !== 10)
      throw new Error("invalid Git entry");
    bodies.set(file.path, data.subarray(end + 1, end + 1 + n).toString());
    pos = end + n + 2;
  }
  const cfg = parseConfig(bodies.get("athenaeum.yaml") ?? "", "historical vocabulary");
  if (cfg.id !== i.config.id) throw new Error("different instance");
  let v = emptyVocabulary();
  if (cfg.extends) {
    if (!i.base || resolve(root, cfg.extends.path) !== (i.base.repository ?? i.base.root)) throw new Error("different base");
    v = layer(i.base, cfg.extends.commit, side);
  }
  for (const [file, body] of bodies) {
    for (const k of VOCABS) {
      if (SIDE[k] !== side || !file.startsWith(`${DIR[k]}/`) || !file.endsWith(".jsonl")) continue;
      const name = file.slice(DIR[k].length + 1, -6);
      if (name.includes("/")) continue;
      v[k].set(name, [...(v[k].get(name) ?? []), ...parseLines(body, file)]);
    }
  }
  return v;
}

export function vocabularyHistory(i: Instance, h: HostPaths, side: Side) {
  const found = new Map<string, Vocabulary | null>();
  let history: string[] | undefined;
  let bytes = 0;
  return async (p: string): Promise<Vocabulary | null> => {
    if (!valid(p)) return null;
    if (found.has(p)) return found.get(p) ?? null;
    try {
      const s = readFileSync(cachePath(h, side, p), "utf8");
      if (Buffer.byteLength(s) <= CACHE_LIMIT && (await short(s)) === p) {
        const v = decode(s, side);
        found.set(p, v);
        return v;
      }
    } catch {
      /* no usable preimage */
    }
    if (!history) {
      try {
        history = git(i.repository ?? i.root, ["log", "-64", "--format=%H", i.commit ?? "HEAD", "--", ...paths(side)])
          .toString()
          .trim()
          .split("\n")
          .filter(Boolean);
      } catch {
        history = [];
      }
    }
    while (history.length && bytes < CACHE_LIMIT) {
      const at = history.shift()!;
      try {
        const v = layer(i, at, side);
        const id = await pin(v, side);
        bytes += Buffer.byteLength(pinText(v, side));
        found.set(id, v);
        if (id === p) return v;
      } catch {
        /* incomplete or older schemas are not evidence of freshness */
      }
    }
    found.set(p, null);
    return null;
  };
}
