// Keep the filter's presentation timestamps and the decoded viewing copy on separate clocks.
// A sample being decoded is not evidence that a reviewer looked at it.
import { z } from "@ath/contracts";
import { AthError } from "@ath/kit/errors.ts";

const tick = z.number().int().safe();
const clock = z.tuple([tick.positive(), tick.positive()]);
const grid = z.tuple([tick.positive(), tick.positive()]);
const frames = z.object({ clock, pts: z.array(tick), grid });
const samples = z.object({ clock, spans: z.array(z.tuple([tick, tick])) });
export const timingSchema = z.object({
  origin: z.literal("presentation-start"),
  orientation: z.literal("stored"),
  video: z
    .object({
      source: frames,
      clip: frames,
      cropPixels: z.tuple([tick, tick, tick, tick]).optional(),
    })
    .optional(),
  audio: z.object({ source: samples, clip: samples, exactSampleCount: z.boolean() }).optional(),
});
type Timing = z.input<typeof timingSchema>;
type Frame = { media_type: string; pts: number; nb_samples?: number };
type Stream = { codec_type: string; time_base: string; sample_rate?: string; width?: number; height?: number };
type Probe = { streams: Stream[]; frames: Frame[] };
type Clock = [number, number];
type Span = [number, number];

function requireTiming(ok: unknown): asserts ok {
  if (!ok) throw new AthError("EXTERNAL", "the selected tracks did not yield an unambiguous presentation timeline");
}
function asClock(s: string): Clock {
  const [a, b] = s.split("/").map(Number);
  requireTiming(a && b && a > 0 && b > 0 && Number.isSafeInteger(a) && Number.isSafeInteger(b));
  return [a, b];
}
function positions(pts: number[]) {
  requireTiming(pts.length);
  for (const [i, n] of pts.entries()) requireTiming(Number.isSafeInteger(n) && (!i || pts[i - 1]! < n));
  return pts;
}
function intervals(rows: Span[]) {
  requireTiming(rows.length);
  const spans: Span[] = [];
  let count = 0;
  for (const [pts, n] of rows) {
    const last = spans.at(-1);
    requireTiming(Number.isSafeInteger(pts) && Number.isSafeInteger(n) && n > 0 && (!last || pts >= last[1]));
    if (last && last[1] === pts) last[1] += n;
    else spans.push([pts, pts + n]);
    count += n;
  }
  return { spans, count };
}
export function measureTimeline(
  log: string,
  probe: Probe,
  plan: { start: number; end: number; tracks: { type: string }[] },
  bbox?: readonly number[],
): Timing {
  const result: Timing = { origin: "presentation-start", orientation: "stored" };
  requireTiming(probe.streams?.length === plan.tracks.length && Array.isArray(probe.frames));
  for (const track of plan.tracks) {
    const stream = probe.streams.find((s) => s.codec_type === track.type);
    requireTiming(stream);
    const out = probe.frames.filter((f) => f.media_type === track.type);
    const time = asClock(stream.time_base);
    const lines = log.split(/\r?\n/);
    if (track.type === "video") {
      const configs = lines.map((s) => /^\[Parsed_showinfo_\d+ @ [^\]]+\] config in time_base: (\d+\/\d+)/.exec(s)).filter(Boolean);
      requireTiming(configs.length === 1);
      const base = asClock(configs[0]![1]!);
      const matches = lines
        .map((s) => /^\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*(\d+) pts:\s*(-?\d+)\s.*?\bs:(\d+)x(\d+)\b/.exec(s))
        .filter(Boolean);
      requireTiming(matches.length === out.length && matches.length > 0);
      const w = Number(matches[0]![3]),
        h = Number(matches[0]![4]);
      const pts = positions(
        matches.map((m, i) => {
          requireTiming(Number(m![1]) === i && Number(m![3]) === w && Number(m![4]) === h);
          const stamp = Number(m![2]),
            t = (stamp * base[0]) / base[1];
          requireTiming(t >= plan.start && t < plan.end);
          return stamp;
        }),
      );
      const width = stream.width,
        height = stream.height;
      requireTiming(width && height);
      const video: NonNullable<Timing["video"]> = {
        source: { clock: base, pts, grid: [w, h] },
        clip: { clock: time, pts: positions(out.map((f) => f.pts)), grid: [width, height] },
      };
      if (bbox) {
        const x = Math.floor(w * bbox[0]!),
          y = Math.floor(h * bbox[1]!);
        requireTiming(width === Math.ceil(w * bbox[2]!) && height === Math.ceil(h * bbox[3]!) && x + width <= w && y + height <= h);
        video.cropPixels = [x, y, width, height];
      } else requireTiming(width === w && height === h);
      result.video = video;
    } else if (track.type === "audio") {
      const matches = lines
        .map((s) => /^\[Parsed_ashowinfo_\d+ @ [^\]]+\] n:\s*(\d+) pts:\s*(-?\d+)\s.*?\brate:(\d+) nb_samples:(\d+)/.exec(s))
        .filter(Boolean);
      requireTiming(matches.length);
      const hz = Number(matches[0]![3]);
      requireTiming(hz > 0 && time[0] === 1 && time[1] === Number(stream.sample_rate));
      const source = intervals(
        matches.map((m, i) => {
          requireTiming(Number(m![1]) === i && Number(m![3]) === hz);
          return [Number(m![2]), Number(m![4])];
        }),
      );
      // Audio trimming has sample precision. Preserve holes and report encoder padding independently.
      for (const [a, b] of source.spans) requireTiming(a >= plan.start * hz - 1 && b <= plan.end * hz + 1);
      const clip = intervals(out.map((f) => [f.pts, Number(f.nb_samples)]));
      result.audio = {
        source: { clock: [1, hz], spans: source.spans },
        clip: { clock: time, spans: clip.spans },
        exactSampleCount: hz === time[1] && source.count === clip.count,
      };
    } else requireTiming(false);
  }
  return timingSchema.parse(result);
}
