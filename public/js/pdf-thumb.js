// Pictures of Illustrator (.ai) and PDF files, for thumbnails.
//
// 1. Render the first page with pdf.js (Apache-2.0, served from /vendor/pdfjs and loaded only when needed).
//    Illustrator saves a PDF copy inside .ai files unless "Create PDF Compatible File" was turned off.
//    The page is drawn on a transparent background, so artwork keeps its transparency.
// 2. Failing that, use the small thumbnail Illustrator writes into the file's XMP metadata (xmpGImg:image).
// Returns { canvas, source: "pdf" | "xmp" } or null.

let lib = null;
async function pdfjs() {
  if (!lib) {
    lib = await import("/vendor/pdfjs/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
  }
  return lib;
}

/** source: { data: Uint8Array } for a local file, or { url } for a stored one (fetched in parts with Range). */
export async function pdfThumb(source, { maxSize = 1200, xmpBytes } = {}) {
  try {
    const canvas = await renderFirstPage(source, maxSize);
    if (canvas) return { canvas, source: "pdf" };
  } catch (e) {
    console.info("pdf.js could not draw this file:", e?.message);
  }
  const bytes = xmpBytes ?? source.data;
  const canvas = bytes ? await xmpThumbnail(bytes) : null;
  return canvas ? { canvas, source: "xmp" } : null;
}

async function renderFirstPage(source, maxSize) {
  const { getDocument } = await pdfjs();
  const task = getDocument({
    ...(source.url ? { url: source.url, httpHeaders: source.headers, disableAutoFetch: true, disableStream: true } : { data: source.data.slice() }),
    isEvalSupported: false,
    enableXfa: false,
    stopAtErrors: false,
  });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(8, maxSize / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, background: "rgba(0,0,0,0)" }).promise;
    return canvas;
  } finally {
    task.destroy();
  }
}

/** Illustrator's XMP thumbnail: a base64 JPEG (≈256 px) in <xmpGImg:image>. */
async function xmpThumbnail(bytes) {
  const text = latin1(bytes.subarray(0, Math.min(bytes.length, 8 * 1024 * 1024)));
  const m = /<xmpGImg:image>([\s\S]*?)<\/xmpGImg:image>/.exec(text) ?? /xmpGImg:image="([^"]+)"/.exec(text);
  if (!m) return null;
  const b64 = m[1].replace(/&#xA;|&#10;|\s/g, "");
  try {
    const jpeg = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d").drawImage(bmp, 0, 0);
    bmp.close();
    return canvas;
  } catch {
    return null;
  }
}

function latin1(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
