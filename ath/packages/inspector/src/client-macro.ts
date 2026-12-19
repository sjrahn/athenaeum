// Bun macros run at compile time. Build the browser target in a child, since macros can't re-enter the bundler.
// Compiled ath needs neither Bun, a source checkout, nor a directory of UI assets at runtime.
import { resolve } from "node:path";

export function bundle(): string {
  const built = Bun.spawnSync([process.execPath, "--no-install", "packages/inspector/build.ts"], {
    cwd: resolve(import.meta.dir, "../../.."),
    maxBuffer: 16 * 1024 * 1024,
  });
  if (built.exitCode) throw new Error(`Could not build the inspector.\n${built.stderr.toString()}`);
  const html = built.stdout.toString();
  if (!html.startsWith("<!doctype html>") || !html.trimEnd().endsWith("</html>")) throw Error("Incomplete inspector client.");
  return html;
}
