// Imported only when opening an inspector, so other commands skip the UI build when running from source.
import { bundle } from "./client-macro.ts" with { type: "macro" };

export const html = Buffer.from(bundle());
