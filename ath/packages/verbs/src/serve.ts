// serve.ts — §16. Every read verb at GET /v1/<verb>, with the same envelope as --json. A fresh read for each call.
// The local inspector uses a separate unguessable path. Neither public discovery nor the command result carries it.
import { defineContract, type FlagSpec, z } from "@ath/contracts";
import { checkInspector, createInspector } from "@ath/inspector";
import { defineCommand } from "@ath/kit/define.ts";
import { AthError } from "@ath/kit/errors.ts";
import { httpStatus, invoke } from "@ath/kit/invoke.ts";
import type { Registry } from "@ath/kit/registry.ts";
import type { Caller } from "@ath/kit/types.ts";
import { hostPaths } from "@ath/kit/xdg.ts";

const READER: Caller = {
  profile: "reader",
  kind: "script",
  session: null,
  basis: ["served over HTTP: read-only"],
  actor: null,
  tty: false,
};

/** A request's query as an args object, typed by the verb's argv: numbers and booleans as they are declared, a
 * repeated flag or a variadic positional as a list. */
function argsFrom(registry: Registry, verb: string, q: URLSearchParams): Record<string, unknown> {
  const def = registry.resolve([verb])?.def;
  if (!def) return {};
  const flags = (def.contract.argv.flags ?? {}) as Record<string, FlagSpec>;
  const variadic = new Set((def.contract.argv.positionals ?? []).filter((p) => p.variadic).map((p) => p.name));
  const out: Record<string, unknown> = {};
  for (const key of new Set(q.keys())) {
    const vals = q.getAll(key);
    const f = flags[key];
    if (f?.type === "number") out[key] = Number(vals[0]);
    else if (f?.type === "boolean") out[key] = vals[0] !== "false" && vals[0] !== "0";
    else if (f?.repeat || variadic.has(key)) out[key] = vals;
    else out[key] = vals[0];
  }
  return out;
}

const LOOPBACK = "127.0.0.1";
interface Options {
  registry: Registry;
  root: string;
  env: Record<string, string | undefined>;
  cwd: string;
  port: number;
  hostname: string;
  inspectorOnly?: boolean;
}

export interface Served {
  url: string;
  inspectorUrl?: string;
  stop(): void;
}

/** The same router is used by a real listener and the transport-independent tests. */
export function routes(o: Options) {
  if (o.inspectorOnly && o.hostname !== LOOPBACK) throw new AthError("USAGE", "The inspector requires --host 127.0.0.1.");
  const browser = o.hostname === LOOPBACK ? createInspector({ root: o.root, host: hostPaths(o.env) }) : undefined;
  return {
    prefix: browser?.prefix,
    close: () => browser?.close(),
    async fetch(req: Request, port: number) {
      const url = new URL(req.url);
      if (browser && url.pathname.startsWith(browser.prefix)) return browser.fetch(req, port);
      if (o.inspectorOnly) return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "Unknown address." } }, { status: 404 });
      if (req.method !== "GET" && req.method !== "HEAD")
        return Response.json({ ok: false, error: { code: "DENIED", message: "a served instance is read-only" } }, { status: 405 });
      if (url.pathname === "/" || url.pathname === "/v1") {
        const verbs = o.registry
          .list()
          .filter((d) => d.meta.tier === "read" && d.contract.key !== "serve")
          .map((d) => ({ verb: d.contract.key, path: `/v1/${d.contract.key}`, summary: d.meta.summary }));
        return Response.json({ instance: o.root, verbs });
      }
      const m = /^\/v1\/([a-z][a-z0-9-]*)$/.exec(url.pathname);
      if (!m || m[1] === "serve")
        return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "Unknown address." } }, { status: 404 });
      const { envelope } = await invoke({
        registry: o.registry,
        verb: m[1]!,
        args: argsFrom(o.registry, m[1]!, url.searchParams),
        caller: READER,
        root: o.root,
        env: o.env,
        cwd: o.cwd,
        history: false,
        via: "over HTTP",
      });
      return new Response(`${JSON.stringify(envelope)}\n`, {
        status: httpStatus(envelope),
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" },
      });
    },
  };
}

export function startServer(o: Options): Served {
  const app = routes(o);
  let port = o.port;
  try {
    const server = Bun.serve({
      port,
      hostname: o.hostname,
      development: false,
      idleTimeout: 120,
      fetch: (req) => app.fetch(req, port),
    });
    port = server.port!;
    const name = app.prefix ? LOOPBACK : (server.hostname ?? o.hostname);
    const address = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
    const url = `http://${address}:${port}`;
    return {
      url,
      inspectorUrl: app.prefix ? url + app.prefix : undefined,
      stop() {
        server.stop(true);
        app.close();
      },
    };
  } catch (err) {
    app.close();
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") throw new AthError("BUSY", `Port ${port} is in use. Run ath serve --port 0 to choose a free port.`);
    if (code === "EACCES" || code === "EPERM")
      throw new AthError(
        "DENIED",
        `Permission to listen on ${o.hostname} was denied (${code}). Use ath serve --check to test without a listener.`,
      );
    throw err;
  }
}

function openBrowser(url: string, warn: () => void) {
  // No shell interpolation and no fallback to a different host. The printed link stays usable on a headless machine.
  try {
    const command = process.platform === "darwin" ? "open" : "xdg-open";
    const child = Bun.spawn([command, url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    void child.exited.then((code) => {
      if (code !== 0) warn();
    }, warn);
    child.unref();
  } catch {
    warn();
  }
}

function untilStopped() {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  return new Promise<void>((resolve) => {
    const stop = () => {
      for (const signal of signals) process.off(signal, stop);
      resolve();
    };
    for (const signal of signals) process.once(signal, stop);
  });
}

export function serveCommand(registry: Registry) {
  return defineCommand({
    meta: {
      summary: "serve the read-only JSON API and a local browser for records and artifacts",
      tier: "read",
      mutating: false,
      examples: ["ath serve", "ath serve --open", "ath serve --port 0 --inspector-only", "ath serve --check"],
    },
    contract: defineContract({
      key: "serve",
      args: z.object({
        port: z.number().int().min(0).max(65535).default(8641),
        host: z.string().default(LOOPBACK),
        open: z.boolean().default(false),
        inspectorOnly: z.boolean().default(false),
        check: z.boolean().default(false),
      }),
      argv: {
        flags: {
          port: { type: "number", help: "listen on this port (default 8641, 0 picks a free port)" },
          host: { type: "string", help: "listen on 127.0.0.1 (default) or serve only the JSON API on another address" },
          open: { type: "boolean", help: "open the private inspector link in your browser" },
          "inspector-only": { type: "boolean", help: "disable the public JSON routes for this local session" },
          check: { type: "boolean", help: "test the inspector, catalogue and one available local original without listening" },
        },
      },
      data: z.union([
        z.object({ url: z.string() }),
        z.object({ instance: z.string(), records: z.number(), located: z.number(), skipped: z.number(), verifiedRange: z.boolean() }),
      ]),
    }),
    async run(ctx, a) {
      if (!ctx.root) throw new AthError("NOT_FOUND", "No instance to serve. Run in an instance or pass --root PATH.");
      if (a.host !== LOOPBACK && (a.open || a.check || a.inspectorOnly))
        throw new AthError("USAGE", "The inspector requires --host 127.0.0.1.");
      if (a.check) {
        if (a.open) throw new AthError("USAGE", "--check runs without a browser. Omit --open.");
        const data = await checkInspector({ root: ctx.root, host: ctx.host });
        return { data, exitCode: data.skipped ? 1 : 0 };
      }
      const s = startServer({
        registry,
        root: ctx.root,
        env: ctx.env,
        cwd: ctx.cwd,
        port: a.port,
        hostname: a.host,
        inspectorOnly: a.inspectorOnly,
      });
      try {
        if (s.inspectorUrl) ctx.events.emit({ kind: "serve.inspector", level: "info", msg: `Inspector  ${s.inspectorUrl}` });
        if (!a.inspectorOnly) ctx.events.emit({ kind: "serve.listening", level: "info", msg: `JSON API   ${s.url}/v1` });
        ctx.events.emit({ kind: "serve.ready", level: "info", msg: "Press Ctrl+C to stop." });
        if (a.open && s.inspectorUrl)
          openBrowser(s.inspectorUrl, () =>
            ctx.events.emit({ kind: "serve.browser", level: "warn", msg: "Could not launch a browser. Open the inspector link above." }),
          );
        await untilStopped();
      } finally {
        s.stop();
      }
      return { data: { url: s.url } };
    },
    text(data, io) {
      if ("url" in data) io.out(`Stopped ${data.url}\n`);
      else
        io.out(
          `${data.instance} · ${data.records} records · ${data.located} located originals · ${data.skipped} skipped · ${data.verifiedRange ? "verified range OK" : "no local sample"}\n`,
        );
    },
  });
}
