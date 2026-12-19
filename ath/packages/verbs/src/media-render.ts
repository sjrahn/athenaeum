// A rendering for a reader, never an intrinsics op, hint, transcript or new source.
// Keep decoding local. The renderer sees only custody-verified bytes and the selected tracks.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "@ath/contracts";
import type { Region } from "@ath/engine/address/address.ts";
import { regionProblem } from "@ath/engine/address/anchor.ts";
import { AthError } from "@ath/kit/errors.ts";
import type { ByteSource } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { writeRange } from "@ath/kit/source.ts";

type Intrinsics = Record<string, unknown>;
type Track = { path: string; intrinsics?: { type?: string } };

export const renderInfo = z.object({
  mime: z.enum(["audio/wav", "video/mp4"]),
  tracks: z.array(z.object({ path: z.string(), type: z.enum(["audio", "video"]) })),
  start: z.number(),
  end: z.number(),
  renderer: z.string(),
  blake3: z.string(),
  bytes: z.number(),
});

export function mediaPlan(intrinsics: Intrinsics, r: Region) {
  const problem = regionProblem(intrinsics, r);
  if (problem) throw new AthError("USAGE", problem);
  if (!r.t) throw new AthError("USAGE", "select a time interval for a media rendering");
  const listed = (intrinsics.constituents ?? []) as Track[];
  const tracks: z.input<typeof renderInfo>["tracks"] = [];
  if (listed.length) {
    for (const part of listed) {
      if (r.path !== undefined && r.path !== part.path) continue;
      const type = part.intrinsics?.type;
      if (type !== "audio" && type !== "video") continue;
      if (r.bbox && type !== "video") continue;
      if (!/^\d+$/.test(part.path)) throw new AthError("CONFLICT", "expected a numeric track index");
      if (tracks.some((x) => x.type === type)) throw new AthError("USAGE", `multiple ${type} tracks: select one with path=N`);
      tracks.push({ path: part.path, type });
    }
  } else if (["audio/mp4", "video/mp4", "video/quicktime", "video/3gpp"].includes(String(intrinsics.mime))) {
    throw new AthError("CONFLICT", "the recording has no indexed tracks");
  } else if (/^(audio|video)\//.test(String(intrinsics.mime))) {
    tracks.push({ path: "0", type: String(intrinsics.mime).startsWith("audio/") ? "audio" : "video" });
  }
  if (!tracks.length) throw new AthError("USAGE", "no audio or video track at this address");
  const video = tracks.some((t) => t.type === "video");
  const [start, end] = r.t;
  const args = [
    "-ss",
    String(start),
    "-t",
    String(end - start),
    ...tracks.flatMap((t) => ["-map", `0:${t.path}`]),
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-sn",
    "-dn",
  ];
  if (r.bbox) {
    const [x, y, w, h] = r.bbox;
    // Crop in the stored pixel grid. A box selects video only, never the soundtrack.
    args.push("-vf", `format=yuv444p,crop=w=ceil(iw*${w}):h=ceil(ih*${h}):x=floor(iw*${x}):y=floor(ih*${y}):exact=1`);
  }
  if (video) args.push("-c:v", "libx264", "-crf", "12", "-fps_mode", "passthrough", "-movflags", "+faststart");
  if (tracks.some((t) => t.type === "audio")) args.push("-c:a", video ? "aac" : "pcm_s16le");
  return { start, end, tracks, video, args };
}

function run(tool: string, args: string[]): string {
  const r = spawnSync(tool, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0)
    throw new AthError(
      "EXTERNAL",
      `${tool} could not render the selected interval (${r.error?.message ?? r.status}). Check the local FFmpeg installation and the selected tracks.`,
    );
  return r.stdout;
}

export async function renderMedia(bytes: Uint8Array | ByteSource, intrinsics: Intrinsics, r: Region) {
  const { args, tracks, start, end, video } = mediaPlan(intrinsics, r);
  const dir = mkdtempSync(join(tmpdir(), "ath-render-"));
  try {
    const source = join(dir, "source");
    const dest = join(dir, video ? "clip.mp4" : "clip.wav");
    if (bytes instanceof Uint8Array) writeFileSync(source, bytes, { mode: 0o600 });
    else writeRange(source, bytes);
    const renderer = run("ffmpeg", ["-version"]).split("\n")[0]!;
    run("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-protocol_whitelist",
      "file",
      "-format_whitelist",
      "mov,mp3,aac,ogg,ivf,h264,hevc,wav,matroska,webm,flac",
      "-noautorotate",
      "-i",
      source,
      ...args,
      dest,
    ]);
    const probe = JSON.parse(
      run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,nb_read_packets", "-count_packets", "-of", "json", dest]),
    ) as { streams: { codec_type: string; nb_read_packets?: string }[] };
    if (
      probe.streams.length !== tracks.length ||
      !tracks.every((t) => probe.streams.some((x) => x.codec_type === t.type && Number(x.nb_read_packets) > 0))
    )
      throw new AthError("EXTERNAL", "the selected interval did not produce every requested stream");
    const rendered = readFileSync(dest);
    const info: z.input<typeof renderInfo> = {
      renderer,
      start,
      end,
      tracks,
      mime: video ? "video/mp4" : "audio/wav",
      blake3: await blake3Hex(rendered),
      bytes: rendered.length,
    };
    return { bytes: rendered, info };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
