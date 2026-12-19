import { expect, test } from "bun:test";
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ResolveDeps, resolveSource } from "@ath/custody";
import { textEncoding, textEncodingOf } from "@ath/engine/formats/format.ts";
import { bytesSource, oneBuffer } from "@ath/kit/fs.ts";
import { blake3Hex } from "@ath/kit/hash.ts";
import { openVerifiedFile, readAll, spoolVerified, writeRange } from "@ath/kit/source.ts";
import { ath, scratch } from "./harness.ts";

const content = Buffer.from("matches up to this point!");
const unexpected = async (): Promise<never> => {
  throw new Error("unexpected whole-buffer read");
};
const spools = () =>
  readdirSync(tmpdir())
    .filter((s) => s.startsWith("ath-verified-"))
    .sort();

test("a corrupt suffix beyond a requested range disqualifies that copy and resolution falls through", async () => {
  const root = scratch(),
    first = join(root, "bad"),
    second = join(root, "good");
  const hash = await blake3Hex(content);
  writeFileSync(first, content.toString().replace("!", "?"));
  writeFileSync(second, content);
  const deps: ResolveDeps = {
    stores: [first, second].map((path) => ({ id: path, name: path, tags: [], paths: () => [path], get: unexpected })),
    containersOf: () => [],
    extract: unexpected,
  };
  const { source, trace } = await resolveSource(hash, deps);
  try {
    expect(trace.store?.id).toBe(second);
    expect(Buffer.from(source.read(0, 6)).toString()).toBe("matche");
    expect(() => source.read(-1, 1)).toThrow("outside");
    expect(() => source.read(1, source.size)).toThrow("outside");
    expect(() => source.read(1.5, 1)).toThrow("outside");
    writeFileSync(second, content.toString().replace("!", "?"));
    utimesSync(second, 123, 123);
    expect(() => source.read(0, 1)).toThrow("changed");
  } finally {
    source.close();
    source.close();
  }
  expect(() => source.read(0, 1)).toThrow("closed");
  await expect(resolveSource(hash, deps)).rejects.toThrow("does not verify");
});

test("exact file export uses bounded reads and preserves existing output on a failed later chunk", async () => {
  const folder = scratch(),
    original = join(folder, "in"),
    out = join(folder, "out");
  const data = Buffer.alloc(2 * 1024 * 1024 + 1, 0x63);
  data[data.length - 1] = 0x64;
  writeFileSync(original, data);
  const controller = new AbortController();
  const source = await openVerifiedFile(original, await blake3Hex(data), controller.signal);
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 10;
    expect(() => readAll(source)).toThrow("one buffer");
    writeRange(out, source);
    expect(readFileSync(out).equals(data)).toBe(true);
    writeRange(out, source, data.length - 2, data.length);
    expect(readFileSync(out, "utf8")).toBe("cd");
    const fail = {
      size: data.length,
      read(at: number, n: number) {
        if (at > 0) throw new Error("interrupted");
        return source.read(at, n);
      },
    };
    expect(() => writeRange(out, fail)).toThrow("interrupted");
    expect(() => writeRange(out, source, 2, 1)).toThrow("outside");
    expect(readFileSync(out, "utf8")).toBe("cd");
    expect(readdirSync(folder).sort()).toEqual(["in", "out"]);
    controller.abort(new Error("cancelled"));
    expect(() => source.read(0, 2)).toThrow("cancelled");
  } finally {
    source.close();
    oneBuffer.most = old;
  }
});

test("no incomplete, corrupt or cancelled spool survives and no bytes escape before verification", async () => {
  const before = spools(),
    hash = await blake3Hex(content);
  await expect(
    spoolVerified(hash, async (sink) => {
      sink(content.subarray(0, 2));
      return true;
    }),
  ).rejects.toThrow("does not verify");
  await expect(
    spoolVerified(hash, async (sink) => {
      sink(content);
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect(
    await spoolVerified(hash, async (sink) => {
      sink(content);
      return false;
    }),
  ).toBeNull();
  const controller = new AbortController();
  await expect(
    spoolVerified(
      hash,
      async (sink) => {
        controller.abort(new Error("cancelled"));
        sink(content);
        return true;
      },
      controller.signal,
    ),
  ).rejects.toThrow("cancelled");
  expect(spools()).toEqual(before);
  const src = await spoolVerified(hash, async (sink) => {
    sink(content.subarray(0, 3));
    sink(content.subarray(3));
    return true;
  });
  try {
    expect(Buffer.from(readAll(src!)).equals(content)).toBe(true);
  } finally {
    src?.close();
    src?.close();
  }
  expect(spools()).toEqual(before);
});

test("nested routes close their intermediates and fall through after corrupt extraction", async () => {
  const before = spools(),
    hash = await blake3Hex(content);
  const outer = Buffer.from("container"),
    parent = await blake3Hex(outer);
  const { source, trace } = await resolveSource(hash, {
    stores: [
      {
        id: "a",
        name: "a",
        tags: [],
        get: unexpected,
        stream: async (_, h, sink) => {
          if (h !== parent) return false;
          sink(outer);
          return true;
        },
      },
    ],
    containersOf: (h) => (h === hash ? ["first", "second"].map((path) => ({ container: parent, path })) : []),
    extract: unexpected,
    extractTo: async (src, h, p, sink) => {
      expect(h).toBe(parent);
      expect(Buffer.from(readAll(src)).equals(outer)).toBe(true);
      sink(p === "first" ? content.subarray(1) : content);
      return true;
    },
  });
  try {
    expect(trace.within?.path).toBe("second");
    expect(trace.within?.container.store?.name).toBe("a");
    expect(spools().length).toBe(before.length + 1);
    expect(Buffer.from(readAll(source)).equals(content)).toBe(true);
  } finally {
    source.close();
  }
  expect(spools()).toEqual(before);
});

test("offsets beyond 4 GiB remain exact and large explicit exports never build a full string", async () => {
  const size = 2 ** 32 + 4096;
  const out = join(scratch(), "range");
  const at = size - 12;
  writeRange(
    out,
    {
      size,
      read(pos, n) {
        expect(pos).toBe(at);
        expect(n).toBe(12);
        return Buffer.from("over 4 GiB!!");
      },
    },
    at,
    size,
  );
  expect(readFileSync(out, "utf8")).toBe("over 4 GiB!!");
  const cwd = scratch(),
    root = join(cwd, "archive"),
    env = { ATH_ACTOR: "example" };
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const input = Buffer.from("outside and inside\n".repeat(50));
  writeFileSync(join(cwd, "note.txt"), input);
  expect((await ath(["--root", root, "ingest", "note.txt"], { cwd, env })).code).toBe(0);
  const hash = await blake3Hex(input);
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 32;
    const run = await ath(["--root", root, "--json", "resolve", `ath://${hash}?bytes=0,7`, "--out", out], { cwd, env });
    expect(run.code, run.stdout).toBe(0);
    expect((run.json() as { data: { surface: string } }).data.surface).toBe("outside");
    expect(readFileSync(out, "utf8")).toBe("outside");
    const whole = await ath(["--root", root, "--json", "resolve", `ath://${hash}`, "--out", out], { cwd, env });
    expect(whole.code, whole.stdout).toBe(0);
    expect(readFileSync(out).equals(input)).toBe(true);
  } finally {
    oneBuffer.most = old;
  }
});

test("an oversized standalone page can be ingested and an embedded file reopened by path or by hash", async () => {
  const cwd = scratch(),
    root = join(cwd, "library"),
    env = { ATH_ACTOR: "example" };
  expect((await ath(["instance", "init", root], { env })).code).toBe(0);
  const data = Buffer.alloc(768 * 1024 + 50, 0x83);
  const prefix = '<!doctype html><title>Example — 测试</title><a href="';
  const item = `data:application/octet-stream;base64,${data.toString("base64")}`;
  const html = Buffer.from(`${prefix}${item}">save</a>`);
  const subject = await blake3Hex(html),
    child = await blake3Hex(data);
  const at = Buffer.byteLength(prefix);
  writeFileSync(join(cwd, "large.html"), html);
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 256 * 1024;
    const add = await ath(["--root", root, "--json", "ingest", "large.html"], { cwd, env });
    expect(add.code, add.stdout).toBe(0);
    for (const [i, uri] of [`ath://${subject}?path=${at}-${at + item.length}`, `ath://${child}`].entries()) {
      const dest = join(cwd, `output${i}`);
      const got = await ath(["--root", root, "--json", "resolve", uri, "--out", dest], { cwd, env });
      expect(got.code, got.stdout).toBe(0);
      expect(readFileSync(dest).equals(data)).toBe(true);
    }
    const part = join(cwd, "range.bin");
    const selected = await ath(["--root", root, "--json", "resolve", `ath://${child}?bytes=786400,786412`, "--out", part], { cwd, env });
    expect(selected.code, selected.stdout).toBe(0);
    expect(readFileSync(part).equals(data.subarray(786400, 786412))).toBe(true);
    const invalid = await ath(["--root", root, "--json", "resolve", `ath://${child}?bytes=786400,786999`, "--out", join(cwd, "unused")], {
      cwd,
      env,
    });
    expect(invalid.code).toBe(66);
  } finally {
    oneBuffer.most = old;
  }
});

test("streamed text detection matches the whole file even at split or truncated code points and distinguishes bad I/O", () => {
  const boundary = 256 * 1024;
  for (let i = 0; i <= 4; i++) {
    for (const tail of [Buffer.from("簡🖼ab"), Buffer.from("🖼"), Buffer.from([0xf0, 0x9f, 0x96]), Buffer.from([0xff])]) {
      const content = Buffer.concat([Buffer.alloc(boundary - i, 97), tail]);
      expect(textEncodingOf(bytesSource(content))).toBe(textEncoding(content));
    }
  }
  for (const bytes of [Buffer.from([0xff, 0xfe]), Buffer.from([0xfe, 0xff]), Buffer.from([0xef, 0xbb, 0xbf, 0xff]), Buffer.alloc(0)]) {
    expect(textEncodingOf(bytesSource(bytes))).toBe(textEncoding(bytes));
  }
  expect(() => textEncodingOf({ size: 10, read: () => new Uint8Array() })).toThrow("truncated");
  expect(() =>
    textEncodingOf({
      size: 10,
      read: () => {
        throw new TypeError("detached");
      },
    }),
  ).toThrow("detached");
});
