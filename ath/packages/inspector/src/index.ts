// A local browser is another reader of this host's configured instance.
import { AthError } from "@ath/kit/errors.ts";
import type { Location } from "./catalog.ts";
import { inspector } from "./http.ts";

export function createInspector(target: Location) {
  return inspector([target], async () => (await import("./client.ts")).html);
}

/** Exercise the same renderer and read routes without listening or launching a browser. */
export async function checkInspector(target: Location) {
  const app = createInspector(target);
  try {
    const host = "127.0.0.1:8641";
    const request = (path: string, headers: Record<string, string> = {}) =>
      app.fetch(new Request(`http://${host}${app.prefix}${path}`, { headers: { Host: host, ...headers } }), 8641);
    const page = await request("");
    if (!page.ok || !(await page.text()).includes('content="live-v1"'))
      throw new AthError("INTERNAL", "The packaged inspector could not be loaded.");
    const catalogue = await request("api/v1/0/catalog");
    if (!catalogue.ok) throw new AthError("CONFIG", "The inspector could not read the instance catalogue.");
    await catalogue.body?.cancel();
    const { catalog } = app.readers[0]!;
    const { records, skipped } = catalog.list();
    const sample = records.filter((r) => r.s && r.b > 0).sort((a, b) => a.b - b.b)[0];
    if (sample) {
      const range = await request(`api/v1/0/original/${sample.h}`, { Range: "bytes=0-0" });
      if (range.status !== 206 || range.headers.get("x-athenaeum-digest") !== sample.h || (await range.arrayBuffer()).byteLength !== 1)
        throw new AthError("FAILED", "The inspector could not read a verified range from a local original.");
    }
    return {
      instance: catalog.name,
      records: records.length,
      located: records.filter((r) => r.s).length,
      skipped,
      verifiedRange: !!sample,
    };
  } finally {
    app.close();
  }
}
