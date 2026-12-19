// Opt-in transport double for hosts that cannot bind. Never loaded by the normal test suite.
// The real handlers, clients, jobs, locks and HTTP serialization run. Neither kernel transport
// nor socket permissions are tested by this mode. Missing endpoints refuse all traffic.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import "./setup.ts";

type Handler = (req: Request) => Promise<Response> | Response;
const endpoints = new Map<string, Handler>();
let token = 38000;
function listen({ unix, hostname, fetch: handler }: { unix?: string; hostname?: string; fetch: Handler }) {
  const port = token++;
  const key = unix ?? `http://${hostname}:${port}`;
  if (endpoints.has(key)) throw new Error("fixture address in use");
  if (unix) {
    if (!resolve(unix).startsWith(resolve(tmpdir()) + sep)) throw new Error("endpoint outside fixture");
    // Existence is part of client discovery. The real daemon removes this marker on stop.
    writeFileSync(unix, "", { flag: "wx", mode: 0o600 });
  }
  endpoints.set(key, handler);
  return {
    hostname,
    port,
    stop: () => {
      endpoints.delete(key);
    },
  };
}
async function request(input: string | Request | URL, options: RequestInit & { unix?: string } = {}) {
  const req = input instanceof Request ? new Request(input, options) : new Request(input.toString(), options);
  const key = options.unix ?? new URL(req.url).origin;
  const handler = endpoints.get(key);
  if (!handler) throw new TypeError("no in-process endpoint");
  req.signal.throwIfAborted();
  return handler(req);
}
Object.assign(Bun, { serve: listen });
Object.assign(globalThis, { fetch: request });
console.error("TEST TRANSPORT: in process only. Run bun run check on a socket-capable host.");
