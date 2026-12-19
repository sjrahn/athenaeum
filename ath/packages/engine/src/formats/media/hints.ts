// hints.ts — the hints over a recording (spec §10.6.2). `media.subtitles@1`: candidate regions `t=a,b` with the text of
// an embedded subtitle track (3GPP timed text, WebVTT samples). `audio.speech@1`: candidate regions with the speech a
// recogniser bound on the host heard (§5.6 `host.yaml`); with none bound, there is no hint. Neither is bound or stored.
import { type ByteSource, bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { formatAddress, type Region } from "../../address/address.ts";
import { type Hint, registerOp, type Unit } from "../ops.ts";
import { sniffMime } from "../sniff.ts";
import { type Box, boxes, child, children, str4, top, u16, u32, u64, version } from "./bmff.ts";
import { movieIndex } from "./media.ts";

/** A recogniser the host binds: given the bytes and their mime, the regions it heard speech in. */
export type Recogniser = (bytes: Uint8Array, mime: string) => Promise<{ start: number; end: number; text: string }[]>;
export type AudioSelection = (
  bytes: Uint8Array,
  region: Region,
) => Promise<{ bytes: Uint8Array; mime: string; origin: number; end: number } | null>;
let speech: { recognise: Recogniser; select?: AudioSelection } | null = null;
export const bindRecogniser = (recognise: Recogniser | null, select?: AudioSelection) => {
  speech = recognise ? { recognise, ...(select ? { select } : {}) } : null;
};

const sec = (x: number) => Math.round(x * 1000) / 1000;

/** Read selected cue packets only. Offsets are relative to the original file even
 * when the in-memory box table contains only moov. */
function subtitleUnits(b: Uint8Array, source: ByteSource, regions: readonly Region[]): Unit[] {
  const moov = top(b, "moov");
  if (!moov) return [];
  const out: Unit[] = [];
  for (const trak of children(b, moov, "trak")) {
    const mdia = child(b, trak, "mdia");
    const hdlr = child(b, mdia, "hdlr");
    const mdhd = child(b, mdia, "mdhd");
    const stbl = child(b, child(b, mdia, "minf"), "stbl");
    if (!hdlr || !mdhd || !stbl || !["text", "sbtl", "subt"].includes(str4(b, hdlr.body + 8))) continue;
    const scale = version(b, mdhd) === 1 ? u32(b, mdhd.body + 20) : u32(b, mdhd.body + 12);
    const stsd = child(b, stbl, "stsd");
    const fourcc = stsd ? (boxes(b, stsd.body + 8, stsd.end)[0]?.type ?? "") : "";
    const stts = child(b, stbl, "stts");
    const stsz = child(b, stbl, "stsz");
    const stsc = child(b, stbl, "stsc");
    const stco = child(b, stbl, "stco") ?? child(b, stbl, "co64");
    if (!stts || !stsz || !stsc || !stco || !scale) continue;
    if (!["tx3g", "text", "wvtt"].includes(fourcc)) continue;
    const fixed = u32(b, stsz.body + 4);
    const count = u32(b, stsz.body + 8);
    const total = u32(b, stts.body + 4);
    if (
      stts.body + 8 + 8 * total > stts.end ||
      stsz.body + 12 + (fixed ? 0 : 4 * count) > stsz.end ||
      stsc.body + 8 + 12 * u32(b, stsc.body + 4) > stsc.end ||
      stco.body + 8 + (stco.type === "co64" ? 8 : 4) * u32(b, stco.body + 4) > stco.end ||
      (fixed && count * fixed > source.size)
    )
      return [];
    let deltaRun = 0;
    let left = 0;
    let d = 0;
    const size = (i: number) => (fixed ? fixed : u32(b, stsz.body + 12 + 4 * i));
    const runs: { first: number; per: number }[] = [];
    for (let i = 0, n = u32(b, stsc.body + 4); i < n; i++)
      runs.push({ first: u32(b, stsc.body + 8 + 12 * i), per: u32(b, stsc.body + 12 + 12 * i) });
    let s = 0;
    let t = 0;
    let run = -1;
    for (let c = 1, chunks = u32(b, stco.body + 4); c <= chunks && s < count; c++) {
      while (run + 1 < runs.length && runs[run + 1]!.first <= c) run++;
      const per = runs[run]?.per ?? 0;
      let off = stco.type === "co64" ? u64(b, stco.body + 8 + 8 * (c - 1)) : u32(b, stco.body + 8 + 4 * (c - 1));
      for (let k = 0; k < per && s < count; k++, s++) {
        if (!left) {
          if (deltaRun >= total) return [];
          left = u32(b, stts.body + 8 + 8 * deltaRun);
          d = u32(b, stts.body + 12 + 8 * deltaRun++);
          if (!left || left > count - s) return [];
        }
        left--;
        const n = size(s);
        if (!Number.isSafeInteger(off) || off + n > source.size || !Number.isSafeInteger(t + d)) return [];
        const first = t / scale;
        const last = (t + d) / scale;
        if (n && sec(last) > sec(first) && regions.some((r) => r.whole || (r.t && first >= r.t[0] && last <= r.t[1]))) {
          if (n > oneBuffer.most) return [];
          const sample = source.read(off, n);
          if (sample.length !== n) return [];
          let text = "";
          if (fourcc === "wvtt") {
            const payl = boxes(sample, 0, n).flatMap((cue) => (cue.type === "vttc" ? [child(sample, cue as Box, "payl")] : []));
            text = payl.map((p) => (p ? new TextDecoder().decode(sample.subarray(p.body, p.end)) : "")).join("\n");
          } else {
            if (n < 2 || u16(sample, 0) > n - 2) return [];
            text = new TextDecoder().decode(sample.subarray(2, 2 + u16(sample, 0)));
          }
          if (text.trim()) out.push({ text, at: `t=${sec(first)},${sec(last)}` });
        }
        off += n;
        t += d;
      }
    }
  }
  return out;
}

export function subtitleHint(source: ByteSource, regions: readonly Region[]): Hint | null {
  if (!regions.length || regions.some((r) => r.bbox || r.path !== undefined || (!r.whole && !r.t))) return null;
  const index = movieIndex(source);
  if (!index) return null;
  const cues = subtitleUnits(index, source, regions);
  const units: Unit[] = [];
  for (const r of regions) {
    const selected = cues.filter((u) => {
      if (!r.t) return true;
      const [a, b] = u.at.slice(2).split(",").map(Number) as [number, number];
      return a >= r.t[0] && b <= r.t[1];
    });
    if (!selected.length) return null;
    units.push(...selected);
  }
  return { text: units.map((u) => u.text).join("\n"), units };
}

registerOp<ByteSource>({
  name: "media.subtitles@1",
  kind: "hint",
  family: "media",
  parse: (bytes) => bytesSource(bytes),
  hint: (source, r) => subtitleHint(source, [r]),
});

registerOp<{ bytes: Uint8Array }>({
  name: "audio.speech@1",
  kind: "hint",
  // A decoded subtitle list has a different shape from the input to a speech recogniser.
  family: "speech",
  parse: (bytes) => ({ bytes }),
  hint: async (d, r) => {
    const bound = speech;
    if (!bound || r.bbox || (!r.whole && !r.t)) return null;
    // A recogniser cannot widen a bounded request. Only the host's trusted local renderer
    // sees source bytes. Without a selector an interval cannot be served.
    const selection = bound.select
      ? await bound.select(d.bytes, r)
      : r.whole
        ? { bytes: d.bytes, mime: sniffMime(d.bytes), origin: 0, end: Infinity }
        : null;
    return recogniseSelection(bound.recognise, r, selection);
  },
});

/** Speech proposals always use the reader's measured window. A malformed result
 * cannot establish a transcript or coverage, even if some rows look plausible. */
export async function recogniseSelection(
  recognise: Recogniser,
  r: Region,
  selection: Awaited<ReturnType<AudioSelection>>,
): Promise<Hint | null> {
  if (r.bbox || (!r.whole && !r.t) || !selection?.mime || !selection.bytes.length) return null;
  if (!Number.isFinite(selection.origin) || selection.origin < 0 || !(selection.origin < selection.end)) return null;
  if (r.t && (selection.origin < r.t[0] || selection.end > r.t[1])) return null;
  const heard = await recognise(selection.bytes, selection.mime);
  if (!Array.isArray(heard)) return null;
  const units: Unit[] = [];
  for (const h of heard) {
    if (
      !h ||
      typeof h.text !== "string" ||
      !h.text.trim() ||
      !Number.isFinite(h.start) ||
      !Number.isFinite(h.end) ||
      h.start < 0 ||
      h.end <= h.start ||
      selection.origin + h.end > selection.end
    )
      return null;
    units.push({
      text: h.text,
      at: formatAddress({
        regions: [{ ...(r.path === undefined ? {} : { path: r.path }), t: [selection.origin + h.start, selection.origin + h.end] }],
      }),
    });
  }
  return units.length ? { text: units.map((u) => u.text).join("\n"), units } : null;
}
