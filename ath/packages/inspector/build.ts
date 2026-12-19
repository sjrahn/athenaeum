// Build only generic, single-file UI assets. This module never opens an instance.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const web = join(import.meta.dir, "web");
const read = (path: string) => readFileSync(path, "utf8");
const built = await Bun.build({
  entrypoints: [join(web, "app.js")],
  target: "browser",
  format: "iife",
  minify: true,
  metafile: true,
  // The PDF loader is given its wasm bytes directly. It never resolves a URL relative to the served document.
  define: { "import.meta.url": JSON.stringify("file:///pdfium.wasm") },
  plugins: [
    {
      name: "inspector",
      setup(build) {
        build.onResolve({ filter: /^\.\/pdfium-bytes\.ts$/ }, () => ({ path: join(web, "pdfium-bytes.js") }));
      },
    },
  ],
});
if (!built.success || built.outputs.length !== 1 || !built.metafile) throw Error("Expected a self-contained inspector script.");

// Collect licenses from the actual bundle, including transitive dependencies and nested versions.
const deps = new Map<string, string>();
for (const file of Object.keys(built.metafile.inputs)) {
  const path = resolve(file);
  if (!path.includes("/node_modules/")) continue;
  const [name, sub] = path.split("/node_modules/").at(-1)!.split("/");
  const home = `${path.slice(0, path.lastIndexOf("/node_modules/"))}/node_modules/${name!.startsWith("@") ? `${name}/${sub}` : name}`;
  if (deps.has(home) || !existsSync(join(home, "package.json"))) continue;
  const pkg = JSON.parse(read(join(home, "package.json")));
  const files = readdirSync(home)
    .filter((x) => /^licen[cs]e|^copying/i.test(x))
    .sort();
  if (!files.length) throw Error(`Missing license for ${pkg.name}`);
  deps.set(home, `${pkg.name}@${pkg.version}\n${files.map((f) => read(join(home, f))).join("\n")}`);
}
if (!deps.size) throw Error("Missing inspector dependency information.");
const pdfium = Bun.resolveSync("@embedpdf/pdfium/pdfium.wasm", import.meta.dir);
const vendor = (name: string) => read(join(import.meta.dir, "vendor", `LICENSE.${name}`));
const credits = [
  `Athenaeum\n${read(resolve(import.meta.dir, "../../../LICENSE"))}`,
  `fflate 0.8.2\n${vendor("fflate")}`,
  `Zstandard decoder (distributed with Three.js)\n${vendor("zstd")}\n${vendor("three")}`,
  ...[...deps.values()].sort(),
].join("\n");
const asset = (name: string, contents: Buffer) =>
  `<script type="application/x-athenaeum" id="u-${name}">${contents.toString("base64")}</script>\n`;
const script = (await built.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script").replace(/\r\n?/g, "\n");
const hash = createHash("sha256").update(script).digest("base64");
const page = read(join(web, "shell.html"))
  .replace("@@HASH@@", hash)
  .replace("/*@@STYLE@@*/", () => read(join(web, "style.css")))
  .replace("/*@@PROGRAM@@*/", () => script)
  .replace("@@ASSETS@@", () => asset("pdf", gzipSync(readFileSync(pdfium), { level: 9 })) + asset("licenses", Buffer.from(credits)));
process.stdout.write(page);
