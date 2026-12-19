// Use the workspace runtime pin for both Linux releases, even on a newer build host.
import { packageManager } from "../package.json";

const arch = process.argv[2];
if (arch !== "x64" && arch !== "arm64") throw new Error("expected x64 or arm64");
const version = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
if (!version) throw new Error("packageManager must pin Bun to a release");
const target = `bun-linux-${arch}-v${version}`;
const suffix = arch === "arm64" ? "-arm64" : "";
for (const [input, name] of [
  ["packages/cli/src/main.ts", "ath"],
  ["packages/scanner/src/cli.ts", "ath-scan"],
] as const) {
  const child = Bun.spawnSync([process.execPath, "build", "--compile", `--target=${target}`, input, "--outfile", `dist/${name}${suffix}`], {
    cwd: `${import.meta.dir}/..`,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (!child.success) process.exit(child.exitCode || 1);
}
