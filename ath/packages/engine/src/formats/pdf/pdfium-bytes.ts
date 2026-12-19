// The native CLI embeds the module as a file. The single-file browser supplies the same bytes from its HTML.
import wasmPath from "@embedpdf/pdfium/pdfium.wasm" with { type: "file" };

export const pdfiumBytes = () => Bun.file(wasmPath).arrayBuffer();
