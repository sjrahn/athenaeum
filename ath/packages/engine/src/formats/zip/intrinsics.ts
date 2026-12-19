// intrinsics.ts — what an archive and an Office package define about themselves (spec §10.3). A zip: every file
// entry an asset at its entry name. An OOXML package (docx, xlsx, pptx): every entry under a `media/` or
// `embeddings/` directory an asset; every other package part a part, with its content type from
// `[Content_Types].xml` and its size.

import { type ByteSource, bytesSource } from "@ath/kit/fs.ts";
import { DomUtils, parseDocument } from "htmlparser2";
import type { Constituent, IntrinsicsResult } from "../format.ts";
import { packageMetadata, zipEntriesOf } from "./roster.ts";

export const zipIntrinsics = (bytes: Uint8Array): Promise<IntrinsicsResult> => zipIntrinsicsOf(bytesSource(bytes));

/** A zip read by offset: in memory, or from its file when one buffer does not hold it. */
export async function zipIntrinsicsOf(src: ByteSource): Promise<IntrinsicsResult> {
  const entries = await zipEntriesOf(src);
  return {
    facts: {},
    constituents: entries.map((e) => ({
      path: e.path,
      blake3: e.blake3,
      kind: "asset",
      read: e.read,
      open: e.open,
      head: e.head,
      size: e.size,
      name: e.path.split("/").pop(),
    })),
  };
}

/** An OOXML package's content types: part name → type, by override, else by extension default. */
function contentTypes(xml: string): (path: string) => string | undefined {
  const doc = parseDocument(xml, { xmlMode: true });
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (const e of DomUtils.findAll((x) => x.name === "Default", doc.children))
    defaults.set((e.attribs.Extension ?? "").toLowerCase(), e.attribs.ContentType ?? "");
  for (const e of DomUtils.findAll((x) => x.name === "Override", doc.children))
    overrides.set((e.attribs.PartName ?? "").replace(/^\//, ""), e.attribs.ContentType ?? "");
  return (p) => overrides.get(p) ?? defaults.get(p.split(".").pop()?.toLowerCase() ?? "");
}

export async function ooxmlIntrinsics(bytes: Uint8Array): Promise<IntrinsicsResult> {
  return ooxmlFromSource(bytesSource(bytes));
}

export async function ooxmlFromSource(source: ByteSource): Promise<IntrinsicsResult> {
  const entries = await zipEntriesOf(source);
  const ct = entries.find((e) => e.path === "[Content_Types].xml");
  const typeOf = ct ? contentTypes(new TextDecoder().decode(packageMetadata(ct))) : () => undefined;
  const constituents: Constituent[] = entries.map((e) => {
    const asset = /(^|\/)(media|embeddings)\//.test(e.path);
    const c: Constituent = {
      path: e.path,
      blake3: e.blake3,
      kind: asset ? "asset" : "part",
      read: e.read,
      open: e.open,
      head: e.head,
      size: e.size,
      name: e.path.split("/").pop(),
    };
    if (!asset) {
      const mime = typeOf(e.path);
      c.intrinsics = { ...(mime ? { mime } : {}), bytes: e.size };
    }
    return c;
  });
  return { facts: {}, constituents };
}
