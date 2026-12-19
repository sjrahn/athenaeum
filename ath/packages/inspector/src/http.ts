// Loopback-only browser routes. The session URL is a capability, disclosed only to the local caller.
import { Catalogue, type Location, Problem } from "./catalog.ts";
import { Previews } from "./previews.ts";
import { original, Sources } from "./sources.ts";

function reply(req: Request, body: Uint8Array | string, type: string, status = 200) {
  let data: Uint8Array<ArrayBuffer> = typeof body === "string" ? Buffer.from(body) : new Uint8Array(body);
  const headers = new Headers({ "Content-Type": type, Vary: "Accept-Encoding" });
  if (data.byteLength > 8192 && /json|html|text/.test(type) && /(?:^|,\s*)gzip(?:,|$)/.test(req.headers.get("accept-encoding") ?? "")) {
    headers.set("Content-Encoding", "gzip");
    data = Bun.gzipSync(data, { level: 2 });
  }
  headers.set("Content-Length", String(data.byteLength));
  return new Response(req.method === "HEAD" ? null : data, { headers, status });
}
const json = (req: Request, value: unknown, status = 200) => reply(req, JSON.stringify(value), "application/json; charset=utf-8", status);
function secure(res: Response) {
  const h = res.headers;
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Cross-Origin-Resource-Policy", "same-origin");
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Referrer-Policy", "no-referrer");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (!h.has("Content-Security-Policy")) h.set("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (!h.has("Cache-Control")) h.set("Cache-Control", "private, no-store");
  return res;
}
export function inspector(
  targets: Location[],
  html: Uint8Array | (() => Promise<Uint8Array>),
  secret = crypto.randomUUID().replaceAll("-", ""),
) {
  if (!/^[a-f0-9]{32}$/.test(secret) || !targets.length) throw Error("Invalid inspector session.");
  const readers = targets.map((t) => {
    const catalog = new Catalogue(t),
      sources = new Sources(catalog),
      previews = new Previews(sources);
    return { catalog, sources, previews };
  });
  const prefix = `/${secret}/`;
  const unknown = () => {
    throw new Problem(404, "Unknown inspector address.");
  };
  async function route(req: Request, port: number): Promise<Response> {
    const u = new URL(req.url);
    const host = port === 80 ? "127.0.0.1" : `127.0.0.1:${port}`;
    if (req.headers.get("host") !== host || u.origin !== `http://${host}` || !u.pathname.startsWith(prefix)) return unknown();
    if (req.method !== "GET" && req.method !== "HEAD") {
      const res = json(req, { error: "The inspector is read-only." }, 405);
      res.headers.set("Allow", "GET, HEAD");
      return res;
    }
    const path = u.pathname.slice(prefix.length);
    const origin = req.headers.get("origin"),
      site = req.headers.get("sec-fetch-site");
    const opening = !path && req.headers.get("sec-fetch-mode") === "navigate";
    if (!opening && ((origin && origin !== u.origin) || (site && site !== "none" && site !== "same-origin")))
      throw new Problem(403, "Open the local inspector directly.");
    if (!path) return reply(req, typeof html === "function" ? await html() : html, "text/html; charset=utf-8");
    if (path === "api/v1/instances") {
      for (const { catalog } of readers) if (catalog.settingsChanged()) await catalog.refresh();
      return json(
        req,
        readers.map(({ catalog }, id) => ({ id, name: catalog.name })),
      );
    }
    const m = /^api\/v1\/(0|[1-9]\d{0,4})\/([a-z]+)(?:\/([0-9a-f]{8,64}))?(?:\/(\d+(?:\.\d+)*))?$/.exec(path);
    if (!m || !readers[+m[1]!]) return unknown();
    const { catalog, sources, previews } = readers[+m[1]!]!,
      op = m[2]!,
      h = m[3];
    if (m[4] && (op !== "original" || m[4].length > 320)) return unknown();
    if (op === "catalog" && !h) {
      await catalog.refresh();
      if (u.searchParams.get("since") === catalog.revision) return new Response(null, { status: 204 });
      return json(req, catalog.list());
    }
    if (!catalog.revision || op === "owner" || op === "search" || catalog.settingsChanged()) await catalog.refresh();
    if (op === "owner" && h) return json(req, catalog.owner(h));
    if (op === "search" && !h)
      return json(
        req,
        catalog.search(u.searchParams.get("q") || "", u.searchParams.get("names") === "1", u.searchParams.get("readings") === "1"),
      );
    if (h?.length !== 64) return unknown();
    if (op === "record") {
      const { doc, combined, sum } = catalog.record(h);
      return json(req, { doc, combined, sum });
    }
    if (op === "yaml") {
      const res = reply(req, catalog.yaml(h), "text/plain; charset=utf-8");
      res.headers.set("Content-Disposition", `attachment; filename="${h}.yaml"`);
      return res;
    }
    if (op === "original") {
      const indices = m[4]?.split(".").map(Number) ?? [];
      const lease = await sources.acquire(h, indices, req.signal);
      try {
        if (u.searchParams.has("digest") && u.searchParams.get("digest") !== lease.hash)
          throw new Problem(409, "The member address has changed. Refresh the instance.");
        return original(req, lease, u.searchParams.get("download") === "1");
      } catch (err) {
        lease.release();
        throw err;
      }
    }
    if (op === "thumb" || op === "poster" || op === "timeline") {
      const data = await previews.fetch(h, op);
      return reply(req, data, op === "timeline" ? "application/json" : "image/jpeg");
    }
    return unknown();
  }
  return {
    prefix,
    readers,
    async fetch(req: Request, port: number) {
      try {
        return secure(await route(req, port));
      } catch (err) {
        const problem =
          err instanceof Problem
            ? err
            : req.signal.aborted
              ? new Problem(499, "Request cancelled.")
              : new Problem(500, "Unable to read this instance. Check its configuration and records.");
        return secure(json(req, { error: problem.message }, problem.status));
      }
    },
    close() {
      for (const { sources } of readers) sources.close();
    },
  };
}
