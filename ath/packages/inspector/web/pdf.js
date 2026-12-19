// Both the optional local file and the rendered text map use the reader's PDF coordinates.
import { openPdf } from "@ath/engine/formats/pdf/pdfium.ts";
import { linesInBox, pageWords, wordsText } from "@ath/engine/formats/pdf/words.ts";
import { attr, e, numeric } from "./ui.js";
export async function pdfPage(file, page, canvas, scale) {
  if (file.size > 90 * 1024 * 1024) throw Error("Use a native reader for PDFs larger than 90 MiB.");
  const data = new Uint8Array(await file.arrayBuffer());
  const d = await openPdf(data),
    { m, doc, pages: count } = d;
  try {
    let layer = null;
    try {
      layer = arrange(pageWords(d, page - 1));
    } catch {}
    const p = m.FPDF_LoadPage(doc, page - 1);
    if (!p) throw Error("This page is unavailable.");
    try {
      const x = m.FPDF_GetPageWidthF(p),
        y = m.FPDF_GetPageHeightF(p);
      const z = Math.min(scale || 2.2, 3600 / Math.max(x, y));
      const w = Math.max(1, Math.round(x * z)),
        h = Math.max(1, Math.round(y * z));
      const bmp = m.FPDFBitmap_Create(w, h, 0);
      if (!bmp) throw Error("PDF canvas allocation failed.");
      try {
        m.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
        m.FPDF_RenderPageBitmap(bmp, p, 0, 0, w, h, 0, 17);
        const start = m.FPDFBitmap_GetBuffer(bmp),
          stride = m.FPDFBitmap_GetStride(bmp),
          pixels = m.pdfium.HEAPU8;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        const image = ctx.createImageData(w, h),
          rgba = image.data;
        for (let row = 0, k = 0; row < h; row++) {
          for (let j = 0, offset = start + stride * row; j < w; j++, offset += 4) {
            rgba[k++] = pixels[offset + 2];
            rgba[k++] = pixels[offset + 1];
            rgba[k++] = pixels[offset];
            rgba[k++] = 255;
          }
        }
        ctx.putImageData(image, 0, 0);
        return { count, width: x, height: y, layer };
      } finally {
        m.FPDFBitmap_Destroy(bmp);
      }
    } finally {
      m.FPDF_ClosePage(p);
    }
  } finally {
    d.close();
  }
}

const full = [0, 0, 1, 1];
function region(x, y, r, b) {
  const q = (k) => Math.round(numeric(k, 0, 1) * 10000) / 10000;
  const a = q(x),
    z = q(y);
  if (a >= q(r) || z >= q(b)) return null;
  return [a, z, q(q(r) - a), q(q(b) - z)];
}
function arrange(input) {
  const words = [];
  for (const token of input.words) {
    const [x, y, w, h] = token.bbox,
      box = region(x, y, x + w, y + h);
    if (box && token.text.trim()) words.push({ text: token.text, bbox: box });
  }
  if (!words.length) return null;
  const lines = linesInBox(words, full)
    .map((row) => {
      let x = 1,
        y = 1,
        r = 0,
        b = 0;
      for (const {
        bbox: [u, v, w, h],
      } of row) {
        x = Math.min(x, u);
        y = Math.min(y, v);
        r = Math.max(r, u + w);
        b = Math.max(b, v + h);
      }
      return { text: wordsText(row), bbox: region(x, y, r, b) };
    })
    .filter((x) => x.bbox);
  return { ratio: input.width_pt / input.height_pt, words, lines };
}
export function layoutOf(sample, page) {
  const tuple = sample.geometry?.[page - 1];
  if (!tuple) return null;
  const [width_pt, height_pt, tokens] = tuple;
  return arrange({
    width_pt,
    height_pt,
    words: tokens.map(([x, y, w, h, text]) => ({ text, bbox: [x / 10000, y / 10000, w / 10000, h / 10000] })),
  });
}
export function pdfHint(c) {
  if (!c.box || !c.layout) return "";
  return linesInBox(c.layout.words, c.box).map(wordsText).join("\n");
}
// A text-only reconstruction for later PDF pages in the offline file. Never presented as a raster of the original.
export function textMap(canvas, layer) {
  const ratio = layer.ratio;
  canvas.width = Math.max(1, Math.round(Math.min(1900, 2450 * ratio)));
  canvas.height = Math.max(1, Math.round(canvas.width / ratio));
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#242923";
  ctx.font = '48px -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif';
  ctx.textBaseline = "alphabetic";
  for (const {
    bbox: [a, b, u, v],
    text,
  } of layer.words) {
    const r = ctx.measureText(text),
      dy = r.actualBoundingBoxAscent || 36,
      high = dy + (r.actualBoundingBoxDescent || 0);
    ctx.setTransform((w * u) / Math.max(1, r.width), 0, 0, (h * v) / Math.max(1, high), a * w, b * h);
    ctx.fillText(text, 0, dy);
  }
  ctx.resetTransform();
}
export function spots(c, el) {
  if (!el || !c.layout) return;
  const kind = c.list === "words" ? "words" : "lines";
  if (el.dataset.kind === kind) return;
  el.dataset.kind = kind;
  const items = c.layout[kind];
  el.innerHTML = items
    .slice(0, 4500)
    .map(
      ({ text, bbox: [x, y, w, h] }, i) =>
        '<button tabindex="-1" data-do="pdf-unit" ' +
        attr(i) +
        ' data-layer="' +
        kind +
        '" title="' +
        e(text.slice(0, 260)) +
        '" style="left:' +
        100 * x +
        "%;top:" +
        100 * y +
        "%;width:" +
        100 * w +
        "%;height:" +
        100 * h +
        '%"></button>',
    )
    .join("");
}
