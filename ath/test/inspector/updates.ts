// Change only a throwaway fixture from the test process. The same open WebKit window must follow it.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { emitRecord } from "@ath/engine/record/document.ts";
import { blake3Hex } from "@ath/kit/hash.ts";

const [client, webview] = process.argv.slice(2);
if (!client || !webview) throw Error("Missing test inputs.");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ath-change-")));
const root = join(tmp, "fresh"),
  store = join(tmp, "store"),
  test = join(tmp, "changes.json");
const save = (path: string, value: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
};
const identity = "id: 1c9d2ef4-8dc3-4f40-bc8d-4735bb476fc5\nrole: managed\n";
const record = async (name: string, bytes: string) => {
  const h = await blake3Hex(Buffer.from(bytes));
  const p = join(root, "corpus/records", h.slice(0, 2), `${h}.yaml`);
  save(
    p,
    emitRecord({
      intrinsics: { mime: "text/plain", bytes: Buffer.byteLength(bytes) },
      receipts: [{ actor: "test", received: "2026-02-02T09:00:00Z", name }],
    }),
  );
  save(join(store, "artifacts", h.slice(0, 2), h), bytes);
  return p;
};
try {
  save(join(root, "athenaeum.yaml"), "name: changing\nid: adde55ed-1ee4-4883-87b2-ec4aa742f0b5\n");
  save(join(root, "stores/beta.yaml"), `${identity}driver: local\n`);
  save(join(store, "store.yaml"), identity);
  save(join(tmp, "config/athenaeum/access.yaml"), `${identity.split("\n")[0]!.slice(4)}:\n  path: ${JSON.stringify(store)}\n`);
  const first = await record("initial.txt", "a fresh synthetic file\n");
  const steps = [
    {
      js: `window.q=s=>document.querySelector(s);window.rows=()=>document.querySelectorAll('.librow').length;window.live=()=>q('.libfoot .icon').click();window.title=()=>q('#mast h1')?.textContent;window.addr=()=>q('.addressValue')?.title;Object.defineProperty(document,'hidden',{value:false,configurable:true});q('.piece')?.click();window.savedRange=addr();rows()===1&&title()==='initial.txt'&&savedRange.includes('bytes=')?'stage-add':'fail bootstrap'`,
      barrier: true,
      wait: 3.65,
    },
    { js: `window.dispatchEvent(new Event('focus'));''`, wait: 0.45 },
    { js: `rows()===2&&title()==='initial.txt'&&savedRange===addr()?'stage-edit':'fail discovery'`, barrier: true },
    { js: `live();''`, wait: 0.4 },
    {
      js: `rows()===2&&title()==='modified.txt'&&addr()===savedRange?'stage-unmount':'fail edited selection'`,
      barrier: true,
    },
    { js: `live();''`, wait: 0.37 },
    { js: `q('[data-view=yaml]').click();''`, wait: 0.16 },
    {
      js: `q('.sourceCode')?.innerText.includes('modified.txt')&&q('#footer').innerText.includes('Live record')?'stage-return':'fail offline record'`,
      barrier: true,
    },
    { js: `live();''`, wait: 0.38 },
    { js: `q('[data-view=artifact]').click();''`, wait: 0.23 },
    {
      js: `q('#footer').innerText.includes('Verified')&&addr()===savedRange?'stage-delete':'fail restored original'`,
      barrier: true,
    },
    { js: `live();''`, wait: 0.4 },
    { js: `rows()===1&&title()==='new.txt'&&q('#footer').innerText.includes('Verified')?'done':'fail removal'` },
  ];
  writeFileSync(test, JSON.stringify(steps));
  const proc = Bun.spawn([webview, client, test, "1280", "850", process.execPath, join(import.meta.dir, "stdio.ts"), root, tmp], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, TMPDIR: tmp, HOME: tmp },
  });
  const timer = setTimeout(() => proc.kill(9), 29000);
  try {
    const stream = createInterface({ input: Readable.fromWeb(proc.stdout as Parameters<typeof Readable.fromWeb>[0]) });
    let n = 0;
    for await (const line of stream) {
      switch (line) {
        case "stage-add":
          await record("new.txt", "second synthetic file\n");
          break;
        case "stage-edit":
          await record("modified.txt", "a fresh synthetic file\n");
          break;
        case "stage-unmount":
          renameSync(store, `${store}-offline`);
          break;
        case "stage-return":
          renameSync(`${store}-offline`, store);
          break;
        case "stage-delete":
          rmSync(first);
          break;
        case "done":
          break;
        default:
          throw Error(line);
      }
      n++;
      if (line !== "done") {
        proc.stdin.write("\n");
        await proc.stdin.flush();
      }
    }
    assert.equal(await proc.exited, 0);
    assert.equal(n, 6);
    console.log("WebKit live updates · 6 / 6");
  } finally {
    clearTimeout(timer);
    if (proc.exitCode === null) proc.kill(9);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
