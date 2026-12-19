// The video is a synthetic stand-in. These judgments exist only in this isolated test.
import { expect, test } from "bun:test";
import { copyFileSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { blake3Hex } from "@ath/kit/hash.ts";
import { ath, scratch, TESTDATA } from "./harness.ts";

type Row = { pred: string; val: unknown; qual?: { at: string }; status: string; challenge?: string; entries: { state: string }[] };
test("separate appearances, content-bound correction and recovery after the original returns", async () => {
  const home = scratch(),
    root = join(home, "instance"),
    data = join(home, "data");
  const run = (cmd: string[], actor = "author", admin = false) =>
    ath(admin ? cmd : ["--json", ...cmd], {
      cwd: home,
      env: {
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_DATA_HOME: data,
        XDG_STATE_HOME: join(home, "state"),
        XDG_CACHE_HOME: join(home, "cache"),
        ATH_ACTOR: actor,
        ATHENAEUM_ROOT: root,
      },
      tty: admin,
      confirm: async () => cmd.slice(0, 2).join(" "),
    });
  async function ok(cmd: string[], actor?: string, admin = false) {
    const r = await run(cmd, actor, admin);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    if (admin) return { id: "", claims: [] as Row[] };
    return (r.json() as { data: { id: string; claims: Row[] } }).data;
  }
  await ok(["instance", "init", root]);
  for (const row of [
    ["kinds", "person", { pred: "owes", val: [] }],
    ["properties", "appears-in", { pred: "range", val: "artifact" }],
  ] as const)
    await ok(["vocab", "add", row[0], row[1], JSON.stringify(row[2])], "owner", true);
  const name = "sample-person";
  const file = join(home, "sample.mp4");
  copyFileSync(join(TESTDATA, "synthetic", "countdown.mp4"), file);
  const hash = await blake3Hex(readFileSync(file));
  await ok(["ingest", file]);
  const subject = `ath://${hash}`;
  const at1 = "path=0&t=0,0.5",
    at2 = "path=0&t=1,1.5";
  const observation = (at: string, reason: string) => ({ anchor: `${subject}?${at}`, binding: "observed", mode: "inferred", reason });
  const appearance = (at: string, reason: string) => ({ pred: "appears-in", val: subject, qual: { at }, ev: [observation(at, reason)] });
  async function claim(lines: object[], author = "author", verifier = "reviewer") {
    const { id } = await ok(["pass", "open", name], author);
    for (const line of lines) await ok(["pass", "stage", name, id, "--line", JSON.stringify(line)], author);
    await ok(["pass", "sign", name, id], verifier);
  }
  await claim([{ pred: "is", val: "person" }, appearance(at1, "first scene"), appearance(at2, "second scene")]);
  const statuses = async () => (await ok(["verify"])).claims;
  const status = (rows: Row[], at: string) => rows.find((c) => c.qual?.at === at)?.status;
  expect(status(await statuses(), at1)).toBe("inferred");
  const target = { pred: "appears-in", val: subject, qual: { at: at1 } };
  const challenge = { pred: "challenges", val: target, ev: [observation(at1, "wrong person in this scene")] };
  await claim([challenge], "reviewer", "author");
  const challenged = await statuses();
  expect(status(challenged, at1)).toBe("disputed");
  expect(status(challenged, at2)).toBe("inferred");
  const previous = challenged.find((c) => c.pred === "challenges")!;
  expect(previous.challenge).toBe("current");
  expect((previous.val as { content: string }).content).toMatch(/^b3:[0-9a-f]{16}$/);
  // Repeating exactly the same entry changes no content and does not establish a second source.
  await claim([appearance(at1, "first scene")]);
  expect(status(await statuses(), at1)).toBe("disputed");
  await claim([appearance(at1, "different evidence about this scene")]);
  const fresh = await statuses();
  expect(fresh.find((c) => c.pred === "challenges")!.challenge).toBe("changed");
  expect(status(fresh, at1)).toBe("inferred");
  expect(status(fresh, at2)).toBe("inferred");
  const { id } = await ok(["pass", "open", name]);
  const old = await run(["pass", "stage", name, id, "--line", JSON.stringify({ ...challenge, val: previous.val })]);
  expect(old.code).not.toBe(0);
  const path = join(data, "athenaeum", "artifacts", hash.slice(0, 2), hash);
  renameSync(path, `${path}.away`);
  try {
    const blocked = await run(["verify"]);
    expect(blocked.code).toBe(1);
    const rows = (blocked.json() as { data: { claims: Row[] } }).data.claims;
    expect(rows.every((c) => c.entries.every((e) => e.state === "flagged"))).toBe(true);
    expect(status(rows, at2)).toBe("unsupported");
  } finally {
    renameSync(`${path}.away`, path);
  }
  expect(status(await statuses(), at2)).toBe("inferred");
});
