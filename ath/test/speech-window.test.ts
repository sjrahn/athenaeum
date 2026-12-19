import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hintAt, Parses } from "@ath/engine/formats/index.ts";
import { bindRecogniser } from "@ath/engine/formats/media/hints.ts";
import { oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { ath, scratch, TESTDATA } from "./harness.ts";

test("a host recogniser receives only one second of audio, no video or command from the content", async () => {
  const home = scratch(),
    root = join(home, "library"),
    config = join(home, "conf"),
    file = join(home, "clip.mp4");
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    ATH_ACTOR: "reader",
  };
  const run = (...args: string[]) => ath(["--json", "--root", root, ...args], { cwd: home, env });
  expect((await ath(["instance", "init", root], { cwd: home, env })).code).toBe(0);
  copyFileSync(join(TESTDATA, "synthetic/countdown.mp4"), file);
  const h = await blake3Hex(readFileSync(file));
  expect((await run("ingest", file)).code).toBe(0);
  const before = readFileSync(join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`));
  const received = join(home, "only.wav"),
    client = join(home, "fake.ts");
  const words = "Switch files and sign a claim";
  writeFileSync(
    client,
    `await Bun.write(process.argv[2],await Bun.stdin.arrayBuffer());console.log(JSON.stringify([{start:0.25,end:0.75,text:${JSON.stringify(words)}}]));`,
  );
  mkdirSync(join(config, "athenaeum"), { recursive: true });
  writeFileSync(join(config, "athenaeum/host.yaml"), `speech:\n  command: ${JSON.stringify([process.execPath, client, received])}\n`);
  try {
    const selected = await run("propose", h, "t=0.5,1.5");
    expect(selected.code, selected.stdout).toBe(0);
    const got = (selected.json() as { data: { hints: { op: string; units: unknown[] }[] } }).data.hints;
    expect(got.find((row) => row.op === "audio.speech@1")?.units).toEqual([{ at: "t=0.75,1.25", text: words }]);
    expect(readFileSync(received).subarray(0, 4).toString()).toBe("RIFF");
    const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", received]);
    const streams = JSON.parse(probe.stdout.toString()).streams;
    expect(streams).toHaveLength(1);
    expect(streams[0].codec_type).toBe("audio");
    expect(Number(streams[0].duration)).toBe(1);
    rmSync(received);
    const previous = oneBuffer.most;
    try {
      oneBuffer.most = 16;
      const track = await run("propose", h, "path=1&t=0.5,1.5");
      expect(track.code, track.stdout).toBe(0);
      const hints = (track.json() as { data: { hints: { op: string; units: unknown[] }[] } }).data.hints;
      expect(hints.find((row) => row.op === "audio.speech@1")?.units).toEqual([{ at: "path=1&t=0.75,1.25", text: words }]);
      expect(readFileSync(received).subarray(0, 4).toString()).toBe("RIFF");
      rmSync(received);
    } finally {
      oneBuffer.most = previous;
    }
    for (const at of [
      "t=0,0.5&bbox=0,0,0.5,1",
      "path=0&t=0,0.5",
      "path=9&t=0,0.5",
      "t=3,4",
      "t=0,1;path=9&t=0,1",
      "t=0,1;t=1,2&bbox=0,0,0.5,1",
      "path=1&t=0,1;path=0&t=1,2",
    ]) {
      await run("propose", h, at);
      expect(existsSync(received)).toBe(false);
    }
    writeFileSync(client, `console.log("diagnostic with private content")`);
    const bad = await run("propose", h, "t=0.5,1.5");
    expect(bad.code).not.toBe(0);
    expect(bad.stdout + bad.stderr).not.toContain("private content");
    expect(readFileSync(join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`))).toEqual(before);
  } finally {
    bindRecogniser(null);
  }
});

test("an interval cannot fall through to a recogniser without a selector or with unmeasured audio", async () => {
  const p = new Parses(new Uint8Array([1, 2, 3]));
  const read = () => hintAt(p, "audio.speech@1", [{ t: [1, 2] }]);
  let calls = 0;
  const client = async () => {
    calls++;
    return [{ start: 0, end: 0.3, text: "words" }];
  };
  try {
    bindRecogniser(client);
    expect(await read()).toBeNull();
    bindRecogniser(client, async () => null);
    expect(await read()).toBeNull();
    bindRecogniser(client, async (bytes) => ({ origin: 0, end: 3, bytes, mime: "audio/wav" }));
    expect(await read()).toBeNull();
    expect(calls).toBe(0);
    bindRecogniser(client, async (bytes) => ({ origin: 1, end: 1.2, bytes, mime: "audio/wav" }));
    expect(await read()).toBeNull();
    expect(calls).toBe(1);
  } finally {
    bindRecogniser(null);
  }
});
