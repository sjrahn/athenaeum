import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openIndex } from "@ath/custody";
import { acquireLocks, claimIndexWriter } from "@ath/kit/locks.ts";
import { scratch } from "./harness.ts";

test("a second process cannot steal a long-running writer, and a crash hands the lock back", async () => {
  const state = scratch();
  const body = `import {acquireLocks} from ${JSON.stringify(join(import.meta.dir, "../packages/kit/src/locks.ts"))};
    const held=acquireLocks(()=>${JSON.stringify(state)},["repository","index"],new Date(0));
    console.log("ready");
    process.stdin.resume();
    setInterval(()=>{},1000);`;
  const child = Bun.spawn([process.execPath, "-e", body], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  try {
    const { value } = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(value).trim()).toBe("ready");
    expect(() => claimIndexWriter(state)).toThrow(/index lock is held/);
    const file = join(state, "locks", "repository.lock");
    const marker = readFileSync(file, "utf8");
    expect(() => acquireLocks(() => state, ["repository"], new Date())).toThrow(/repository lock is held/);
    expect(readFileSync(file, "utf8")).toBe(marker);
  } finally {
    child.kill(9);
    await child.exited;
  }
  const both = acquireLocks(() => state, ["index", "repository"], new Date());
  both.release();
  expect(existsSync(join(state, "locks", "index.lock"))).toBe(false);
  expect(existsSync(join(state, "locks", "repository.lock"))).toBe(false);
});

test("a failed attempt drops prior locks. Stopping drains the last borrower and refuses new ones", () => {
  const state = scratch();
  const writer = claimIndexWriter(state);
  expect(() => acquireLocks(() => state, ["repository", "index"], new Date())).toThrow("index lock");
  const repo = acquireLocks(() => state, ["repository"], new Date());
  repo.release();
  expect(() => writer.enter(join(state, "other"))).toThrow("index lock");
  const first = writer.enter(state);
  expect(() => writer.enter(state)).toThrow("index lock");
  writer.release();
  expect(() => claimIndexWriter(state)).toThrow("index lock");
  first.release();
  const next = claimIndexWriter(state);
  writer.release();
  first.release();
  expect(() => writer.enter(state)).toThrow("index lock");
  expect(() => claimIndexWriter(state)).toThrow("index lock");
  next.release();
});

test("a live legacy writer keeps priority beyond its old deadline", () => {
  const state = scratch();
  mkdirSync(join(state, "locks"));
  const file = join(state, "locks", "index.lock");
  const body = JSON.stringify({ pid: process.pid, until: new Date(0).toISOString() });
  writeFileSync(file, body);
  expect(() => claimIndexWriter(state)).toThrow("index lock");
  expect(readFileSync(file, "utf8")).toBe(body);
});

test("the custody schema is created under the writer lock, a normal re-open writes nothing", () => {
  const state = scratch();
  const path = join(state, "index.sqlite");
  const writer = claimIndexWriter(state);
  const local = () => acquireLocks(() => state, ["index"], new Date());
  try {
    expect(() => openIndex(path, local)).toThrow("index lock");
    expect(existsSync(path)).toBe(false);
    const db = openIndex(path, () => writer.enter(state));
    db.close();
    const read = openIndex(path, local);
    expect(read.db.query("SELECT total_changes() AS n").get()).toEqual({ n: 0 });
    read.close();
  } finally {
    writer.release();
  }
});
