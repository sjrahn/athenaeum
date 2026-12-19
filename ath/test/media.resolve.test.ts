import { expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildRegistry } from "@ath/cli/main.ts";
import { parseAddress } from "@ath/engine/address/address.ts";
import { regionProblem } from "@ath/engine/address/anchor.ts";
import { intrinsicsOf, intrinsicsOfFile } from "@ath/engine/formats/index.ts";
import { mediaFromSource } from "@ath/engine/formats/media/media.ts";
import { bindEntry, entryState, type Target } from "@ath/engine/graph/binding.ts";
import { oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { invoke } from "@ath/kit/invoke.ts";
import { mediaPlan } from "@ath/verbs/media-render.ts";
import { measureTimeline } from "@ath/verbs/media-timing.ts";
import { ath, scratch, TESTDATA } from "./harness.ts";

const recording = {
  mime: "video/mp4",
  duration: 2,
  constituents: [
    { path: "0", intrinsics: { type: "video", duration: 2 } },
    { path: "1", intrinsics: { type: "audio", duration: 1 } },
  ],
};
const region = (s: string) => parseAddress(s).regions[0]!;
test("a media anchor selects existing tracks, non-empty time ranges and visible boxes", () => {
  for (const at of ["path=0&t=0,2", "t=0,1", "path=1&t=0,1", "t=1,2&bbox=0,0,0.5,1"])
    expect(regionProblem(recording, region(at))).toBeNull();
  for (const at of ["path=2", "path=1&t=0,1.5", "path=1&t=0,1&bbox=0,0,1,1", "t=0,2.1", "t=1,1", "bbox=0,0,0.5,0.5", "row=0", "bytes=0,1"])
    expect(regionProblem(recording, region(at))).toBeTruthy();
  expect(regionProblem({ mime: "audio/mpeg" }, region("t=0,1&bbox=0,0,1,1"))).toBeTruthy();
  expect(regionProblem({ mime: "text/plain" }, region("t=0,1"))).toBeTruthy();
  expect(() => parseAddress("t=1,2&bbox=0,0,0,1")).toThrow();
  expect(() => parseAddress(`t=1,${"9".repeat(350)}`)).toThrow();
  expect(() =>
    mediaPlan({ ...recording, constituents: [...recording.constituents, { path: "2", intrinsics: { type: "audio" } }] }, region("t=0,1")),
  ).toThrow("multiple audio");
});

test("a single filter graph keeps the audio and video timestamps serialized, including reversed track order", () => {
  const plan = mediaPlan({ ...recording, constituents: [...recording.constituents].reverse() }, region("t=0,1"));
  expect(plan.args.slice(0, 3)).toEqual(["-filter_complex_threads", "1", "-filter_complex"]);
  expect(plan.args[3]).toMatch(/\[0:0\]trim=.*showinfo=.*\[video\];\[0:1\].*ashowinfo,.*\[audio\]/);
  expect(plan.args.slice(4, 8)).toEqual(["-map", "[audio]", "-map", "[video]"]);
});

test("an observed sound is an inference and cannot carry a quote, authority or fabricated transcript", async () => {
  const target: Target = {
    hash: "a".repeat(64),
    at: "t=0,1",
    kind: "rendered",
    reading: null,
    fields: null,
    intrinsics: recording,
    surfaceOp: null,
    surface: async () => null,
  };
  const good = { anchor: `ath://${target.hash}?t=0,1`, binding: "observed", mode: "inferred" as const, reason: "two distinct tones" };
  expect(await bindEntry(good, target)).toEqual({ entry: good });
  for (const e of [
    { ...good, quote: "tone" },
    { ...good, standing: "authoritative" },
    { ...good, reason: " " },
    { ...good, mode: "stated" as const },
    { ...good, prefix: "x" },
  ]) {
    expect(await bindEntry(e, target)).toHaveProperty("problem");
    expect((await entryState(e, target, false)).state).toBe("flagged");
  }
  expect(await bindEntry({ ...good, binding: null, quote: "words" }, target)).toHaveProperty("problem");
  expect(await bindEntry(good, { ...target, aspect: "text" })).toHaveProperty("problem");
  expect((await entryState(good, target, true)).state).toBe("held");
});

test("local resolve renders bounded, inspectable clips. No metadata-only request or remote read writes a file", async () => {
  const dir = scratch();
  const root = join(dir, "reference");
  const env = { ATH_ACTOR: "reader-a" };
  const file = join(dir, "clip.mp4");
  const bytes = readFileSync(join(TESTDATA, "synthetic/countdown.mp4"));
  writeFileSync(file, bytes);
  const h = await blake3Hex(bytes);
  const cmd = async (...args: string[]) => ath(["--json", "--root", root, ...args], { env, cwd: dir });
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  expect((await cmd("ingest", file)).code).toBe(0);
  for (const [at, expected] of [
    ["t=0.5,1.5", ["video", "audio"]],
    ["path=1&t=0.5,1.5", ["audio"]],
    ["t=0.5,1.5&bbox=0,0,0.5,0.5", ["video"]],
  ] as const) {
    const out = join(dir, expected[0] === "audio" ? "out.wav" : "out.mp4");
    const got = await cmd("resolve", `ath://${h}?${at}`, "--out", out);
    expect(got.code, got.stdout).toBe(0);
    const info = (
      got.json() as { data: { render: { blake3: string; bytes: number; start: number; end: number; tracks: { type: string }[] } } }
    ).data.render;
    expect(info.tracks.map((x) => x.type)).toEqual([...expected]);
    expect([info.start, info.end]).toEqual([0.5, 1.5]);
    expect(info.blake3).toBe(await blake3Hex(readFileSync(out)));
    expect(info.blake3).not.toBe(h);
    expect(statSync(out).mode & 0o077).toBe(0);
    const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration,width,height", "-of", "json", out]);
    const streams = JSON.parse(probe.stdout.toString()).streams as {
      codec_type: string;
      duration: string;
      width?: number;
      height?: number;
    }[];
    expect(streams.map((x) => x.codec_type)).toEqual([...expected]);
    for (const x of streams) expect(Math.abs(Number(x.duration) - 1)).toBeLessThan(0.05);
    if (at.includes("bbox")) expect([streams[0]?.width, streams[0]?.height]).toEqual([160, 120]);
  }
  const check = await cmd("resolve", `ath://${h}?t=0.515,1.055`, "--out", join(dir, "aligned.mp4"));
  expect(check.code, check.stdout).toBe(0);
  const { timing } = (check.json() as { data: { render: { timing: ReturnType<typeof measureTimeline> } } }).data.render;
  expect(timing.video!.source.clock).toEqual([1, 12800]);
  expect(timing.video!.source.pts[0]).toBe(6656);
  expect(timing.video!.source.pts.at(-1)).toBe(13312);
  expect(timing.video!.source.pts.length).toBe(timing.video!.clip.pts.length);
  expect(timing.audio!.source).toEqual({ clock: [1, 44100], spans: [[22712, 46526]] });
  const dest = join(dir, "untouched");
  writeFileSync(dest, "safe");
  for (const at of ["path=999", "path=1&bytes=0,1", "t=5,7", "path=1&t=0,1&bbox=0,0,1,1", "t=0,0.5;t=1,1.5"]) {
    expect((await cmd("resolve", `${h}?${at}`, "--out", dest)).code).not.toBe(0);
  }
  const request = await invoke({
    registry: buildRegistry(),
    verb: "resolve",
    args: { anchor: h, out: dest },
    caller: { actor: null, tty: false, profile: "reader", kind: "script", session: null, basis: [] },
    root,
    env: process.env,
    cwd: dir,
    history: false,
    via: "over HTTP",
  });
  expect(request.envelope.ok).toBe(false);
  expect(readFileSync(dest, "utf8")).toBe("safe");
});

test("by-offset ISO movie reads yield the same facts, hashes and track bytes even with a 64-bit payload box", async () => {
  for (const [name, mime] of [
    ["countdown.mp4", "video/mp4"],
    ["subtitled.mp4", "video/mp4"],
    ["synthetic-audio.m4a", "audio/mp4"],
    ["harbour-clip.mov", "video/quicktime"],
  ] as const) {
    const file = join(TESTDATA, "synthetic", name);
    const bytes = readFileSync(file);
    const direct = await intrinsicsOf(bytes, mime);
    const offset = await intrinsicsOfFile(file, bytes.length, mime);
    expect(offset?.value).toEqual(direct.value);
    for (const [i, part] of offset!.constituents.entries()) {
      expect(part.read()).toEqual(direct.constituents[i]!.read());
      expect(await blake3Hex(part.read())).toBe(part.blake3);
    }
  }
  const virtualSize = 2 ** 33 + 16;
  const first = Buffer.alloc(32);
  first.writeUInt32BE(16, 0);
  first.write("ftyp", 4);
  first.writeUInt32BE(1, 16);
  first.write("mdat", 20);
  first.writeBigUInt64BE(BigInt(virtualSize - 16), 24);
  const file = {
    size: virtualSize,
    read: (offset: number, length: number) => {
      expect(length).toBeLessThanOrEqual(16);
      return first.subarray(offset, offset + length);
    },
  };
  expect((await mediaFromSource(file))?.facts).toEqual({});
  first.writeBigUInt64BE(BigInt(virtualSize), 24);
  await expect(mediaFromSource(file)).rejects.toThrow("invalid box size");
});

test("the presentation map keeps gaps and variable frame spacing, refuses unknown or repeated frames", () => {
  const video = (n: number, pts: number) => `[Parsed_showinfo_1 @ 0xabc] n: ${n} pts: ${pts} pts_time:0 fmt:yuv420p s:90x60 i:P`;
  const audio = (n: number, pts: number) => `[Parsed_ashowinfo_1 @ 0xabc] n:${n} pts:${pts} pts_time:0 rate:1000 nb_samples:20`;
  const log = [
    "[Parsed_showinfo_1 @ 0xabc] config in time_base: 1/1000, frame_rate: 1/0",
    video(0, 14),
    video(1, 54),
    video(2, 128),
    audio(0, 10),
    audio(1, 30),
    audio(2, 110),
  ].join("\n");
  const probe = {
    streams: [
      { codec_type: "video", time_base: "1/1000", width: 45, height: 30 },
      { codec_type: "audio", time_base: "1/1000", sample_rate: "1000" },
    ],
    frames: [...[4, 44, 118].map((pts) => ({ media_type: "video", pts })), { media_type: "audio", pts: 0, nb_samples: 64 }],
  };
  const plan = { start: 0.01, end: 0.15, tracks: [{ type: "video" }, { type: "audio" }] };
  const box = [0.5, 0, 0.5, 0.5];
  const timing = measureTimeline(log, probe, plan, box);
  expect(timing.video!.source.pts).toEqual([14, 54, 128]);
  expect(timing.video!.clip.pts).toEqual([4, 44, 118]);
  expect(timing.video!.cropPixels).toEqual([45, 0, 45, 30]);
  expect(timing.audio!.source.spans).toEqual([
    [10, 50],
    [110, 130],
  ]);
  expect(timing.audio!.exactSampleCount).toBe(false);
  for (const bad of [
    "diagnostic",
    log.replace(video(1, 54), video(1, 14)),
    log.replace(video(2, 128), ""),
    log.replace(audio(1, 30), audio(1, 24)),
  ])
    expect(() => measureTimeline(bad, probe, plan, box)).toThrow("timeline");
});

test("whole tracks export verified samples under their parent address, never the movie or an unrelated copy", async () => {
  const dir = scratch();
  const root = join(dir, "library");
  const env = { ATH_ACTOR: "reader-a" };
  const clip = join(TESTDATA, "synthetic/countdown.mp4");
  const bytes = readFileSync(clip);
  const hash = await blake3Hex(bytes);
  const expected = await intrinsicsOf(bytes, "video/mp4");
  const run = (...args: string[]) => ath(["--json", "--root", root, ...args], { env, cwd: dir });
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  expect((await run("ingest", clip)).code).toBe(0);
  const output = join(dir, "track.raw");
  const prior = oneBuffer.most;
  oneBuffer.most = bytes.length - 1;
  try {
    for (const item of expected.constituents) {
      const anchor = `ath://${hash}?path=${item.path}`;
      const result = await run("--profile", "reader", "resolve", anchor, "--trace", "--out", output);
      expect(result.code, result.stdout).toBe(0);
      const actual = readFileSync(output);
      expect(await blake3Hex(actual)).toBe(item.blake3);
      expect(actual.equals(item.read())).toBe(true);
      expect(statSync(output).mode & 0o077).toBe(0);
      expect(result.json()).toMatchObject({
        data: { anchor, artifact: hash, part: { path: item.path, blake3: item.blake3, bytes: actual.length } },
      });
    }
  } finally {
    oneBuffer.most = prior;
  }
  const [first, second] = expected.constituents;
  // A stale member digest must fail even when the other track can supply those bytes.
  const record = join(root, "corpus/records", hash.slice(0, 2), `${hash}.yaml`);
  const before = readFileSync(record, "utf8");
  writeFileSync(record, before.replace(first!.blake3, second!.blake3));
  writeFileSync(output, "keep");
  const bad = await run("resolve", `ath://${hash}?path=${first!.path}`, "--out", output);
  expect(bad.code).not.toBe(0);
  expect(readFileSync(output, "utf8")).toBe("keep");
});

test("byte ranges inside a MIME part use that part's decoded bytes with bounds checked before writing", async () => {
  const dir = scratch();
  const root = join(dir, "library");
  const env = { ATH_ACTOR: "reader-a" };
  const email = join(TESTDATA, "synthetic/synthetic-message.eml");
  const hash = await blake3Hex(readFileSync(email));
  const run = (...args: string[]) => ath(["--json", "--root", root, ...args], { env, cwd: dir });
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  expect((await run("ingest", email)).code).toBe(0);
  const output = join(dir, "body.txt");
  const anchor = `ath://${hash}?path=1`;
  const result = await run("resolve", `${anchor}&bytes=0,27`, "--out", output);
  expect(result.code, result.stdout).toBe(0);
  expect(readFileSync(output, "utf8")).toBe("This is the reply-text body");
  for (const more of ["&bytes=0,99999", "&page=1", "&bytes=0,27&col=1"]) {
    const bad = await run("resolve", anchor + more, "--out", output);
    expect(bad.code).not.toBe(0);
    expect(readFileSync(output, "utf8")).toBe("This is the reply-text body");
  }
});
