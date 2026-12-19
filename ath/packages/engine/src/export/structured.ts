// §15.1. Work over the source's actual offsets. Equal text elsewhere in the
// document, overlapping units and Markdown escapes cannot change the count.
import { AthError } from "@ath/kit/errors.ts";
import type { ByteSource } from "@ath/kit/fs.ts";
import { contains, parseAddress } from "../address/address.ts";
import type { Scope } from "../record/document.ts";
import { type DScope, positional } from "../structure/derive.ts";
import { effectiveRules } from "../vocab/rules.ts";
import type { Vocabulary } from "../vocab/terms.ts";

type Run = { at: string };
type Span = [number, number];

/** A sheet's physical row includes its terminator. A route into another artifact
 * contributes no text to this one. Character counts exclude a leading BOM. */
export function characterRemainder(
  source: ByteSource,
  encoding: string,
  tree: readonly DScope[],
  chrome: readonly Run[],
): [number, number] {
  const intervals: Span[] = [];
  const collect = (at: string) => {
    for (const r of parseAddress(at).regions) {
      if (r.path !== undefined) continue;
      if (r.whole) {
        intervals.push([0, source.size]);
        continue;
      }
      if (r.bytes) intervals.push([r.bytes[0], r.bytes[1]]);
    }
  };
  for (const { scope } of positional(tree)) {
    if (scope.sourceRange) intervals.push([...scope.sourceRange]);
    else collect(scope.at);
  }
  for (const run of chrome) collect(run.at);
  intervals.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const spans: Span[] = [];
  for (const [a, b] of intervals) {
    if (a < 0 || b > source.size || b < a) throw new AthError("CONFLICT", "scope lies outside the source");
    const prev = spans.at(-1);
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else spans.push([a, b]);
  }
  let start = 0,
    total = 0,
    left = 0;
  let block: Uint8Array = new Uint8Array();
  let base = 0;
  const count = (end: number, covered: boolean) => {
    if (start === end) return;
    const decoder = new TextDecoder(encoding as ConstructorParameters<typeof TextDecoder>[0], { fatal: true, ignoreBOM: start !== 0 });
    while (start < end) {
      if (start >= base + block.length) {
        base = start;
        block = source.read(start, Math.min(1024 * 1024, source.size - start));
        if (!block.length) throw new AthError("CONFLICT", "short read while counting source characters");
      }
      const next = Math.min(base + block.length, end);
      const bytes = block.subarray(start - base, next - base);
      const text = decoder.decode(bytes, { stream: next < end });
      // JS string length counts UTF-16 units. A supplementary code point has two.
      let n = text.length;
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff) n--;
      total += n;
      if (!covered) left += n;
      start = next;
    }
  };
  for (const [a, b] of spans) {
    count(a, false);
    count(b, true);
  }
  count(source.size, false);
  return [left, total];
}

/** The proxy can render a derived tree without manufacturing a signed reading.
 * A selected reading uses its own surface, never the enclosing object's text. */
export function renderedStructure(v: Vocabulary, tree: readonly DScope[], chrome: readonly Run[]): Scope[] {
  const walk = (s: DScope): Scope[] => {
    if (chrome.some((c) => contains(c.at, s.at))) return [];
    const rule = effectiveRules(v, s.form);
    const out: Scope = { ...s.fields, form: s.form, at: s.at };
    const aspect = s.reads?.aspect ?? rule.reads;
    if (!chrome.some((c) => contains(c.at, s.reads?.at ?? s.at))) {
      const body = s.reads?.text ?? s.text;
      if (s.cells) out.cells = s.cells;
      else if (aspect === "tex") out.tex = body;
      else if (aspect !== "none") out.text = body;
    }
    if (s.scopes.length) out.scopes = s.scopes.flatMap(walk);
    return [out];
  };
  return tree.flatMap(walk);
}
