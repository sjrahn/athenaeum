// Assemble a browser corpus only from the public tooling regression kit.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { intrinsicsOf } from "@ath/engine/formats/index.ts";
import { emitRecord } from "@ath/engine/record/document.ts";
import { blake3Hex } from "@ath/kit/hash.ts";

const [dist, out] = process.argv.slice(2);
if (!dist || !out) throw Error("Missing test inputs.");
const temp = join(out, "examples"),
  test = join(dist, "testdata"),
  sample = join(temp, "sample"),
  store = join(temp, "store");
if (existsSync(temp)) throw Error("Choose a fresh directory.");
const save = (path: string, text: string | Uint8Array) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
save(join(sample, "athenaeum.yaml"), "id: baa4bd24-e7ca-47a0-b7f8-d1c068df18b7\nname: fixture-library\nshard: {records: 2}\n");
const identity = "id: 365572ec-779a-41e1-8640-421ba26f77fc\nrole: managed\n";
save(join(sample, "stores/fixture.yaml"), `${identity}driver: local\n`);
save(join(store, "store.yaml"), identity);
save(join(temp, "config/athenaeum/access.yaml"), `365572ec-779a-41e1-8640-421ba26f77fc:\n  path: ${JSON.stringify(store)}\n`);
const list = Bun.YAML.parse(readFileSync(join(test, "exemplars.yaml"), "utf8")) as { file: string; mime: string; blake3: string }[];
let n = 0,
  formed = 0;
for (const { file, mime, blake3: h } of list) {
  const b = readFileSync(join(test, file.includes("/") ? "" : "synthetic", file));
  if ((await blake3Hex(b)) !== h) throw Error("Bad synthetic source");
  save(join(store, "artifacts", h.slice(0, 2), h), b);
  const target = join(sample, "corpus/records", h.slice(0, 2), `${h}.yaml`);
  const intrinsics = (await intrinsicsOf(b, mime)).value;
  let raw = emitRecord({
    intrinsics,
    receipts: [{ actor: "fixture", received: "2026-03-20T09:00:00Z", name: basename(file) }],
    origins: [
      {
        producer: "Sample",
        source: {
          filename: basename(file),
          note: "<img src='https://example.invalid' onerror='window.unsafe=1'> & </script>",
        },
      },
    ],
  });
  for (const which of ["reference", "household"]) {
    const real = join(out, "pair", which, "corpus/records", h.slice(0, 2), `${h}.yaml`);
    if (existsSync(real) && readFileSync(real, "utf8").includes("intrinsics:")) {
      raw = readFileSync(real, "utf8");
      formed++;
      break;
    }
  }
  save(target, raw);
  n++;
}
console.log("Fixture inputs", n, "seed records", formed);
