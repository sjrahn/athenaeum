// Optional, on-demand display derivatives. No preview bytes, audio or search indexes saved to the instance.

import { withTransferFile } from "@ath/kit/source.ts";
import { article, htmlSkeleton, leadIllustration } from "../web/article.js";
import { htmlMime, movie, raster } from "../web/catalog.js";
import { type ListedMember, localPath, Problem } from "./catalog.ts";
import { Limit, type Sources } from "./sources.ts";

const MiB = 1024 * 1024;
const demuxers =
  "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,mp3,aac,flac,avi,mpeg,mpegts,mpjpeg,mjpeg,jpeg_pipe,png_pipe,webp_pipe,tiff_pipe,bmp_pipe,gif,apng,heif";
async function run(args: string[], max = 4 * MiB, timeout = 16000): Promise<Buffer> {
  const p = Bun.spawn(args, {
    stdout: "pipe",
    stdin: "ignore",
    stderr: "ignore",
    env: { PATH: process.env.PATH, LANG: "C", TMPDIR: process.env.TMPDIR },
  });
  const timer = setTimeout(() => p.kill(9), timeout);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of p.stdout) {
      size += chunk.length;
      if (size > max) throw Error("Preview too large");
      chunks.push(chunk);
    }
    if ((await p.exited) !== 0 || !size) throw Error("No display preview");
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    if (p.exitCode === null) p.kill();
  }
}
function input(path: string, at: number) {
  return [
    "-threads",
    "1",
    "-protocol_whitelist",
    "file,pipe",
    "-format_whitelist",
    demuxers,
    ...(at > 0 ? ["-ss", String(at)] : []),
    "-i",
    path,
  ];
}
const ff = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", "1", "-filter_complex_threads", "1"];
const jpeg = [
  "-map_metadata",
  "-1",
  "-an",
  "-sn",
  "-frames:v",
  "1",
  "-threads",
  "1",
  "-pix_fmt",
  "yuvj420p",
  "-c:v",
  "mjpeg",
  "-q:v",
  "4",
  "-f",
  "image2pipe",
  "pipe:1",
];
async function poster(p: string, m: string, d: number, tiny: boolean) {
  const n = tiny ? 144 : 1260;
  if (m === "application/pdf")
    return run(["pdftoppm", "-f", "1", "-l", "1", "-cropbox", "-singlefile", "-scale-to", String(n), "-jpeg", p]);
  const frame = (at: number) =>
    run([
      ...ff,
      ...input(p, at),
      "-map",
      "0:v:0",
      "-vf",
      `scale=${n}:${n}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1`,
      ...jpeg,
    ]);
  return d > 0 ? frame(d * 0.05).catch(() => frame(0)) : frame(0);
}
async function film(p: string, d: number) {
  const frames = Array.from({ length: 10 }, (_, i) => +Math.max(0, Math.min((d * (i + 0.5)) / 10, d - 0.09)).toFixed(5));
  const args = frames.flatMap((t) => input(p, t));
  const streams = frames.map((_, i) => `[${i}:v:0]scale=208:-2,setsar=1,setpts=PTS-STARTPTS[f${i}]`).join(";");
  const join = `${frames.map((_, i) => `[f${i}]`).join("")}hstack=inputs=${frames.length}[strip]`;
  const data = await run([...ff, ...args, "-filter_complex", `${streams};${join}`, "-map", "[strip]", ...jpeg]);
  return { strip: data.toString("base64"), stripType: "jpeg", frames, wholeFrames: true, posterAt: frames[0] };
}
async function waveform(p: string, d: number) {
  if (d > 3 * 3600) return [];
  const bytes = await run(
    [...ff, ...input(p, 0), "-map", "0:a:0", "-vn", "-sn", "-ac", "1", "-ar", "1600", "-f", "s16le", "pipe:1"],
    36 * MiB,
    30000,
  );
  const bins = new Array(460).fill(0);
  let peak = 1;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const amp = Math.abs(bytes.readInt16LE(i)),
      k = Math.floor((i * bins.length) / bytes.length);
    if (amp > bins[k]) bins[k] = amp;
    if (amp > peak) peak = amp;
  }
  return bins.map((n) => Math.round(255 * (n / peak) ** 0.65));
}

export class Previews {
  private jobs = new Limit(2, 36);
  private cache = new Map<string, Promise<Buffer>>();
  constructor(private sources: Sources) {}
  async fetch(h: string, kind: "thumb" | "poster" | "timeline") {
    const cat = this.sources.cat;
    const { card: r } = cat.current(h).row;
    if (!r.s || !cat.stores.some((s) => localPath(s, h)?.bytes === r.b)) throw new Problem(404, "No preview source.");
    const key = `${cat.revision}/${kind}/${h}`;
    let result = this.cache.get(key);
    if (result) {
      this.cache.delete(key);
      this.cache.set(key, result);
      return result;
    }
    result = this.jobs.run(async () => {
      try {
        const tiny = kind === "thumb";
        if (kind === "timeline" && (!movie(r.m) || !(r.d > 0))) throw Error();
        if (tiny && r.b > 96 * MiB) throw Error();
        const chain: number[] = [];
        if (tiny && htmlMime(r.m)) {
          if (r.b > 12 * MiB) throw Error();
          const source = await this.sources.acquire(h);
          try {
            const i = cat.record(h).doc.intrinsics!;
            const visible = await htmlSkeleton((a: number, b: number) => source.src.read(a, b - a), source.src.size, i, 4 * MiB);
            const page = article(visible, i, 3000);
            const pick = leadIllustration(page.pictures, (i.constituents as ListedMember[]) ?? []);
            if (!pick) throw Error();
            chain.push(pick[4]);
          } finally {
            source.release();
          }
        } else if (!movie(r.m) && !raster(r.m) && r.m !== "application/pdf") throw Error();
        const lease = await this.sources.acquire(h, chain);
        try {
          const derive = async (p: string) => {
            if (kind !== "timeline") return poster(p, lease.mime, r.d || 0, tiny);
            const data = r.group === "video" ? await film(p, r.d).catch(() => ({})) : {};
            const peaks = await waveform(p, r.d).catch(() => []);
            return Buffer.from(JSON.stringify({ ...data, peaks }));
          };
          // The reader checks the pinned descriptor before and after the decoding operation.
          lease.src.read(0, 0);
          const store = cat.stores.find((s) => s.name === lease.origin);
          const file = !chain.length && store ? localPath(store, h) : undefined;
          if (!file && !chain.length && lease.backing.hash === h) throw Error();
          const data = file ? await derive(file.path) : await withTransferFile(lease.src, derive);
          lease.src.read(0, 0);
          return data;
        } finally {
          lease.release();
        }
      } catch {
        throw new Problem(404, "Display preview unavailable.");
      }
    });
    this.cache.set(key, result);
    if (this.cache.size > 96) this.cache.delete(this.cache.keys().next().value!);
    result.catch(() => this.cache.delete(key));
    return result;
  }
}
