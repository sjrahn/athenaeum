// A pipe adapter for WebKit tests in environments that have no TCP listener.
// The HTML, origin checks, routes, parsers and payloads are the actual deployed ones.
import { createInterface } from "node:readline";
import { buildRegistry } from "@ath/cli/main.ts";
import { routes } from "@ath/verbs/serve.ts";
import { fixtureEnv } from "./env.ts";

const [client, ...args] = process.argv.slice(2);
if (!client || !args.length || args.length % 2) throw Error("Pass the client and instance/host pairs");
// The test WebView has fixed URLs. Map each one to its own local server session.
const sessions = new Map<string, ReturnType<typeof routes>>();
while (args.length) {
  const root = args.shift()!;
  const token = String(9 - sessions.size).repeat(32);
  sessions.set(
    token,
    routes({ registry: buildRegistry(), root, cwd: root, hostname: "127.0.0.1", port: 8840, env: fixtureEnv(args.shift()!) }),
  );
}
const line = createInterface({ input: process.stdin, crlfDelay: Infinity });
function write(data: Buffer) {
  return new Promise<void>((resolve, reject) => process.stdout.write(data, (err) => (err ? reject(err) : resolve())));
}
try {
  for await (const raw of line) {
    const { url, method, headers } = JSON.parse(raw);
    const host = "127.0.0.1:8840";
    const path = new URL(url);
    const app = sessions.get(path.pathname.split("/")[1] ?? "");
    if (!app?.prefix || path.host !== host) {
      await write(Buffer.from('{"status":404,"len":0,"headers":{}}\n'));
      continue;
    }
    path.pathname = app.prefix + path.pathname.slice(34);
    const req = new Request(path.href, { method, headers: { ...headers, Host: host } });
    const res = await app.fetch(req, 8840);
    if (Number(res.headers.get("content-length")) > 32 * 1024 * 1024 && req.method !== "HEAD") {
      await res.body?.cancel();
      await write(Buffer.from('{"status":413,"len":0,"headers":{}}\n'));
      continue;
    }
    const data = Buffer.from(await res.arrayBuffer());
    await write(Buffer.from(`${JSON.stringify({ status: res.status, headers: Object.fromEntries(res.headers), len: data.length })}\n`));
    await write(data);
  }
} finally {
  for (const app of sessions.values()) app.close();
}
