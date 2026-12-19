// Exercise the registry through ingest, actual nested extraction and timed rendering.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { intrinsicsOf, intrinsicsOfFile } from "@ath/engine/formats/index.ts";
import { sniffMime } from "@ath/engine/formats/sniff.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { ath, scratch } from "./harness.ts";

function ffmpeg(...args: string[]) {
  const cmd = Bun.spawnSync(["ffmpeg", "-v", "error", "-nostdin", ...args]);
  expect(cmd.exitCode, cmd.stderr.toString()).toBe(0);
  return cmd.stdout;
}

async function create() {
  const dir = scratch();
  const root = join(dir, "demo");
  const env = { ATH_ACTOR: "fixture-operator" };
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const run = async (...args: string[]) => {
    const response = await ath(["--json", "--root", root, ...args], { env, cwd: dir });
    expect(response.code, response.stdout).toBe(0);
    return response.json() as {
      data: {
        mime: string;
        artifact: string;
        render: { tracks: { path: string; type: string }[]; blake3: string; timing: unknown };
        stale: unknown[];
      };
    };
  };
  return { dir, run };
}
function clip(file: string, expected: string) {
  const probe = Bun.spawnSync([
    "ffprobe",
    "-v",
    "error",
    "-protocol_whitelist",
    "file",
    "-show_entries",
    "stream=codec_type,width,height:format=duration",
    "-of",
    "json",
    file,
  ]);
  expect(probe.exitCode, probe.stderr.toString()).toBe(0);
  const { streams, format } = JSON.parse(probe.stdout.toString());
  expect(streams.map((s: { codec_type: string }) => s.codec_type)).toEqual([expected]);
  expect(Math.abs(+format.duration - 1)).toBeLessThan(0.1);
  return streams[0];
}

test("a WebM in a saved page keeps both packet hashes and renders only the requested stream", async () => {
  const { dir, run } = await create();
  const movie = join(dir, "source.webm");
  ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=96x64:rate=20:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:v",
    "libvpx",
    "-deadline",
    "realtime",
    "-threads",
    "1",
    "-c:a",
    "libopus",
    movie,
  );
  const bytes = readFileSync(movie);
  const h = await blake3Hex(bytes);
  const mime = sniffMime(bytes, "attachment.dat");
  expect(mime).toBe("video/webm");
  const p = await intrinsicsOf(bytes, mime);
  expect((await intrinsicsOfFile(movie, bytes.length, mime))?.value).toEqual(p.value);
  expect(p.constituents.map((c) => [c.path, c.intrinsics?.codec])).toEqual([
    ["0", "vp8"],
    ["1", "opus"],
  ]);
  expect(p.constituents[0]!.intrinsics).toMatchObject({ width: 96, height: 64, frame_rate: "20/1" });
  expect(p.constituents[1]!.intrinsics).toMatchObject({ channels: 1, sample_rate: 48000 });
  const doc = join(dir, "fixture.html");
  writeFileSync(doc, `<!doctype html><video src="data:video/webm;base64,${bytes.toString("base64")}"></video>`);
  await run("ingest", doc);
  const output = join(dir, "selection");
  for (const [index, type] of [
    ["0", "video"],
    ["1", "audio"],
  ] as const) {
    const frames = ffmpeg("-protocol_whitelist", "file", "-i", movie, "-map", `0:${index}`, "-c", "copy", "-f", "data", "-");
    const part = p.constituents[Number(index)]!;
    expect(part.blake3).toBe(await blake3Hex(frames));
    const anchor = `ath://${h}?path=${index}`;
    const raw = await run("--profile", "reader", "resolve", anchor, "--out", output);
    expect(raw.data.artifact).toBe(h);
    expect(readFileSync(output).equals(frames)).toBe(true);
    const result = await run("resolve", `${anchor}&t=0.5,1.5${index === "0" ? "&bbox=0,0,0.5,1" : ""}`, "--out", output);
    expect(result.data.render.tracks).toEqual([{ path: index, type }]);
    expect(result.data.render.blake3).toBe(await blake3Hex(readFileSync(output)));
    expect(result.data.render.timing).toBeDefined();
    const seen = clip(output, type);
    if (type === "video") expect([seen.width, seen.height]).toEqual([48, 64]);
  }
  expect((await run("sweep")).data.stale).toEqual([]);
}, 30000);

test("verified PCM, Vorbis, FLAC and Core Audio sources render independently of file names", async () => {
  const { dir, run } = await create();
  const output = join(dir, "out");
  for (const [format, encoder, mime, codec] of [
    ["wav", "pcm_s16le", "audio/wav", "pcm"],
    ["ogg", "vorbis", "audio/ogg", "vorbis"],
    ["flac", "flac", "audio/flac", "flac"],
    ["caf", "pcm_s16be", "audio/x-caf", "pcm"],
  ] as const) {
    const file = join(dir, `${format}.bin`);
    ffmpeg(
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=330:sample_rate=24000:duration=2",
      "-ac",
      "2",
      "-c:a",
      encoder,
      "-strict",
      "experimental",
      "-f",
      format,
      file,
    );
    const data = readFileSync(file);
    expect(sniffMime(data, "audio.mp4")).toBe(mime);
    const a = await intrinsicsOf(data, mime);
    expect((await intrinsicsOfFile(file, data.length, mime))?.value).toEqual(a.value);
    expect(a.value).toMatchObject({ mime, codec, channels: 2, sample_rate: 24000 });
    expect(Math.abs(Number(a.value.duration) - 2)).toBeLessThan(0.01);
    await run("ingest", file);
    const resolved = await run("resolve", `ath://${await blake3Hex(data)}?t=0.25,1.25`, "--out", output);
    expect(resolved.data.mime).toBe(mime);
    expect(resolved.data.render.timing).toBeDefined();
    clip(output, "audio");
  }
  expect((await run("sweep")).data.stale).toEqual([]);
}, 30000);
