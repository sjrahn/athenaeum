// Real distribution build against the public regression corpus. Never read a user's checkout or start a listener.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { html } from "@ath/inspector/client.ts";
import { fixtureEnv } from "./env.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ath-inspector-")));
const dist = resolve(import.meta.dir, "../../..");
const browser = process.argv.includes("--webkit");

function run(cmd: string[], env: Record<string, string> = {}) {
  const child = Bun.spawnSync(cmd, {
    cwd: join(dist, "ath"),
    env: { ...process.env, ATHENAEUM_ROOT: undefined, ATH_PROFILE: undefined, TMPDIR: tmp, HOME: tmp, ...fixtureEnv(tmp), ...env },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (!child.success) throw Error(`Inspector check failed (${child.exitCode})`);
}

function script(file: string, ...args: string[]) {
  run([process.execPath, "--no-install", resolve(import.meta.dir, file), ...args]);
}

try {
  const client = join(tmp, "Athenaeum.html");
  writeFileSync(client, html, { mode: 0o600 });
  const examples = join(tmp, "examples");
  const pair = join(tmp, "pair");
  const binary = join(tmp, "ath");
  script(join(dist, "testdata/seed.ts"), pair);
  script("fixtures.ts", dist, tmp);
  run([process.execPath, "build", "--compile", "packages/cli/src/main.ts", "--outfile", binary]);
  for (const [root, host] of [
    [join(examples, "sample"), examples],
    [join(pair, "household"), join(pair, "host")],
  ] as const) {
    run([binary, "--root", root, "--profile", "reader", "serve", "--check"], fixtureEnv(host));
    script("audit.ts", client, root, host);
  }
  if (browser) {
    const web = join(tmp, "web");
    mkdirSync(web);
    script("browser.ts", client, web, examples, pair);
    script("updates.ts", client, join(web, "wk"));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
