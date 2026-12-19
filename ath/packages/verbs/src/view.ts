// view.ts — what a verb sees of an artifact: its record across the chain, its format and class, its shape by
// classification (§11.5), and its tree — derived from the parse through the shape on a structured artifact (§11.7),
// stored on a rendered one (§8.4), proposed from the shape and the hints on a rendered one that has none (§11.7.5) —
// and its chrome by the declared rules (§8.4.6).

import type { Resolved } from "@ath/custody";
import { canonicalAt } from "@ath/engine/address/address.ts";
import { type Format, formatOf, intrinsicsOf } from "@ath/engine/formats/index.ts";
import { allPages } from "@ath/engine/formats/pdf/words.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { type ContainerRef, containersIndex, type Instance, recordView } from "@ath/engine/instance/instance.ts";
import type { RecordDoc, Scope } from "@ath/engine/record/document.ts";
import { selectorFamily, selectParse } from "@ath/engine/select/select.ts";
import { type ChromeRun, chromeOf, type DScope, deriveTree, positional } from "@ath/engine/structure/derive.ts";
import { type Classification, classify } from "@ath/engine/vocab/classify.ts";
import { all, type LoadedVocabulary, loadVocabulary, refinesChain } from "@ath/engine/vocab/load.ts";
import { effectiveRules } from "@ath/engine/vocab/rules.ts";

type J = Record<string, unknown>;

export interface View {
  hash: string;
  record: RecordDoc | null;
  holder: Instance | null;
  intrinsics: J;
  mime: string;
  format: Format;
  shape: Classification;
  /** `derived` on a structured artifact; `stored` once a rendered record is formed; `proposed` from the shape before. */
  tree: { kind: "derived" | "stored" | "proposed" | "none"; scopes: (DScope | Scope)[] };
  chrome: ChromeRun[];
}

export interface Viewer {
  vocab: LoadedVocabulary;
  containers: Map<string, ContainerRef[]>;
  view(hash: string): Promise<View>;
  shapeOf(hash: string): Promise<string | null>;
}

export function viewer(inst: Instance, resolve: (h: string) => Promise<Resolved>, projection?: { hash: string; intrinsics: J }): Viewer {
  const vocab = loadVocabulary(inst);
  const v = vocab.vocab;
  // Fully addressed reads already have a projection. A global route lookup is
  // needed only if a matching shape actually consults the containing artifact.
  const containers = () => containersIndex(inst);
  const bytesMemo = new Map<string, Promise<Uint8Array | null>>();
  const bytes = (h: string) => {
    let p = bytesMemo.get(h);
    if (!p) {
      p = resolve(h).then(
        (r) => r.bytes,
        () => null,
      );
      bytesMemo.clear(); // at most the current artifact, never the entire traversal
      bytesMemo.set(h, p);
      void p.then((bytes) => {
        if (bytes && bytes.length > 8 * 1024 * 1024 && bytesMemo.get(h) === p) bytesMemo.delete(h);
      });
    }
    return p;
  };
  const shapes = new Map<string, Promise<Classification>>();
  const intrinsicsMemo = new Map<string, Promise<J>>();
  const intrinsicsFor = (h: string): Promise<J> => {
    let p = intrinsicsMemo.get(h);
    if (!p) {
      p = (async () => {
        if (projection?.hash === h) return projection.intrinsics;
        const r = recordView(inst, h)?.record.intrinsics;
        if (r) return r;
        const b = await bytes(h);
        if (!b) return { mime: "application/octet-stream" };
        return (await intrinsicsOf(b, sniffMime(b, containers().get(h)?.[0]?.path.split("/").pop()))).value;
      })();
      intrinsicsMemo.clear();
      intrinsicsMemo.set(h, p);
    }
    return p;
  };
  const classOf = (h: string): Promise<Classification> => {
    let p = shapes.get(h);
    if (!p) {
      p = (async () => {
        const rec = recordView(inst, h)?.record ?? null;
        const intr = await intrinsicsFor(h);
        return classify(
          v,
          {
            mime: String(intr.mime),
            intrinsics: intr,
            origins: rec?.origins ?? [],
            get within() {
              return containers().get(h) ?? [];
            },
            bytes: () => bytes(h),
            shapeOf: async (c) => (await classOf(c)).shape,
          },
          rec?.shape,
        );
      })();
      shapes.set(h, p);
    }
    return p;
  };
  return {
    vocab,
    get containers() {
      return containers();
    },
    shapeOf: async (h) => (await classOf(h)).shape,
    async view(hash) {
      const rv = recordView(inst, hash);
      const intrinsics = await intrinsicsFor(hash);
      const mime = String(intrinsics.mime);
      const format = formatOf(mime);
      const shape = await classOf(hash);
      const record = rv?.record ?? null;
      let tree: View["tree"] = { kind: "none", scopes: [] };
      let chrome: ChromeRun[] = [];
      const rules = [
        ...(shape.shape ? refinesChain(v, "shapes", shape.shape).flatMap((s) => all(v.shapes.get(s), "chrome") as J[]) : []),
        ...(record?.chrome ?? []),
      ];
      const needsTree = shape.shape && (format.class === "structured" || (format.class === "rendered" && !record?.scopes));
      const roster = selectorFamily(mime) === "container";
      const b = !roster && (rules.length || needsTree) ? await bytes(hash) : null;
      const parse = selectParse(b, mime, (intrinsics.constituents as { path: string }[] | undefined) ?? []);
      if (format.class === "structured" && shape.shape && (b || roster))
        tree = { kind: "derived", scopes: deriveTree(v, shape.shape, mime, b, parse, intrinsics) };
      else if (record?.scopes) tree = { kind: "stored", scopes: record.scopes };
      else if (format.class === "rendered" && shape.shape && (b || roster)) {
        const proposed = deriveTree(v, shape.shape, mime, b, parse, intrinsics);
        if (proposed.length) tree = { kind: "proposed", scopes: proposed };
      }
      if (rules.length && (b || roster))
        chrome = chromeOf(rules, parse, b && mime === "application/pdf" && rules.some((r) => r.repeats) ? await allPages(b) : null);
      return { hash, record, holder: rv?.holder ?? null, intrinsics, mime, format, shape, tree, chrome };
    },
  };
}

/** The MIME selects the default argument. Explicit bindings keep their pinned operation. */
export function surfaceDefault(format: Format, mime: string): string | null {
  if (format.class !== "structured") return null;
  const op = format.ops[0];
  if (!op) return null;
  if (mime === "text/tab-separated-values") return `${op} tab`;
  if (mime === "application/x-ndjson") return `${op} lines`;
  return op;
}

/** Resolution and evidence must see the same selected node under a structured scope. */
export function structuredSurface(v: Viewer, view: View, at: string) {
  let node: DScope | undefined;
  if (view.tree.kind === "derived") {
    for (const { scope } of positional(view.tree.scopes as DScope[])) {
      if (canonicalAt(scope.at) === at) {
        node = scope;
        break;
      }
    }
  }
  return {
    node,
    readsAt: node?.reads?.at ?? null,
    op: (node ? effectiveRules(v.vocab.vocab, node.form, [], view.shape.shape).surface : null) ?? surfaceDefault(view.format, view.mime),
  };
}
