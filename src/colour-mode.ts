// Works out whether a file is RGB, CMYK or greyscale.
//
// Raster formats are read from their headers, which settle it: PNG (never CMYK), JPEG (component
// count), TIFF (PhotometricInterpretation) and PSD (colour mode). For AI, EPS and PDF the
// document's colour mode is not in a fixed place, so a "CMYK"/"RGB" in the file name wins,
// then the Illustrator/EPS comments, then a count of the colour spaces the file uses.

import { extOf } from "./kinds";

export type ColourMode = "rgb" | "cmyk" | "gray" | "mixed";
export const COLOUR_MODES: ColourMode[] = ["rgb", "cmyk", "gray", "mixed"];

/** Byte ranges read from storage: the start of the file and, for PDF-like files, the end. */
export const HEAD_BYTES = 4 * 1024 * 1024;
export const TAIL_BYTES = 1024 * 1024;

type ReadRange = (offset: number, length: number) => Promise<Uint8Array | null>;

export function modeFromFileName(fileName: string): ColourMode | null {
  const base = fileName.replace(/\.[^.]+$/, "");
  if (/(^|[^a-z])cmyk([^a-z]|$)/i.test(base)) return "cmyk";
  if (/(^|[^a-z])(rgb|srgb)([^a-z]|$)/i.test(base)) return "rgb";
  return null;
}

/** Needs the tail of the file as well as the head? */
export function wantsTail(fileName: string, mime: string): boolean {
  return ["pdf", "ai", "eps", "ps"].includes(extOf(fileName)) || mime === "application/pdf";
}

export async function detectColourMode(
  fileName: string,
  mime: string,
  head: Uint8Array,
  tail: Uint8Array | null,
  readRange: ReadRange
): Promise<ColourMode | null> {
  const ext = extOf(fileName);
  const m = mime.toLowerCase();
  const sig = (s: string, at = 0) => s.split("").every((ch, i) => head[at + i] === ch.charCodeAt(0));

  if (sig("\x89PNG")) return png(head);
  if (head[0] === 0xff && head[1] === 0xd8) return jpeg(head);
  if (sig("II*\0") || sig("MM\0*")) return tiff(head, readRange);
  if (sig("8BPS")) return psd(head);
  if (sig("GIF8") || (sig("RIFF") && sig("WEBP", 8)) || (sig("ftyp", 4) && /avif|heic|heif|mif1/.test(latin1(head.subarray(8, 12))))) return "rgb";

  if (ext === "svg" || m === "image/svg+xml") return /device-cmyk\(/i.test(latin1(head)) ? "cmyk" : "rgb";

  if (["pdf", "ai", "eps", "ps"].includes(ext) || m === "application/pdf" || m === "application/postscript" || sig("%PDF") || sig("%!PS") || (head[0] === 0xc5 && head[1] === 0xd0)) {
    return modeFromFileName(fileName) ?? printDocument(head, tail);
  }
  if (m.startsWith("image/")) return modeFromFileName(fileName);
  return null;
}

function png(b: Uint8Array): ColourMode | null {
  // IHDR is always first: colour type at byte 25. 0/4 = grey, 2/6 = RGB, 3 = palette (RGB).
  const t = b[25];
  if (t === 0 || t === 4) return "gray";
  if (t === 2 || t === 3 || t === 6) return "rgb";
  return null;
}

function jpeg(b: Uint8Array): ColourMode | null {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return null;
    const marker = b[o + 1];
    if (marker === 0xff) {
      o++;
      continue;
    }
    const len = (b[o + 2] << 8) | b[o + 3];
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const n = b[o + 9];
      return n === 1 ? "gray" : n === 3 ? "rgb" : n === 4 ? "cmyk" : null;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    o += 2 + len;
  }
  return null;
}

async function tiff(head: Uint8Array, readRange: ReadRange): Promise<ColourMode | null> {
  const le = head[0] === 0x49;
  const u16 = (b: Uint8Array, o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (b: Uint8Array, o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 2 ** 24 : b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
  const ifd = u32(head, 4);
  let buf = head;
  let base = 0;
  if (ifd + 2 > head.length) {
    // Some writers put the first directory at the end of the file.
    const more = await readRange(ifd, 2 + 12 * 200);
    if (!more) return null;
    (buf = more), (base = ifd);
  }
  const at = ifd - base;
  if (at + 2 > buf.length) return null;
  const count = u16(buf, at);
  for (let i = 0; i < count; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > buf.length) break;
    if (u16(buf, e) === 262) {
      const v = u16(buf, e + 8);
      return v === 0 || v === 1 ? "gray" : v === 2 || v === 3 || v === 6 ? "rgb" : v === 5 ? "cmyk" : null;
    }
  }
  return null;
}

function psd(b: Uint8Array): ColourMode | null {
  const mode = (b[24] << 8) | b[25];
  return { 1: "gray", 2: "rgb", 3: "rgb", 4: "cmyk", 8: "gray" }[mode] as ColourMode | undefined ?? null;
}

function printDocument(head: Uint8Array, tail: Uint8Array | null): ColourMode | null {
  const text = latin1(head) + (tail ? latin1(tail) : "");

  // Illustrator (also inside EPS exports): 1 = RGB, 2 = CMYK
  const ai = /%AI9_ColorModel:\s*(\d)/.exec(text);
  if (ai) return ai[1] === "2" ? "cmyk" : ai[1] === "1" ? "rgb" : null;
  // EPS from InDesign, Illustrator and others lists the process inks it uses.
  const proc = /%%DocumentProcessColors:([^\n\r]*)/.exec(text);
  if (proc && /Cyan|Magenta|Yellow/.test(proc[1])) return "cmyk";

  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const cmyk = count(/\/DeviceCMYK\b/g) + count(/\/ICCBased[^>]{0,200}?\/N 4\b/g) + count(/\/N 4\s*\/Alternate\s*\/DeviceCMYK/g) + count(/\bsetcmykcolor\b/g);
  const rgb = count(/\/DeviceRGB\b/g) + count(/\/N 3\s*\/Alternate\s*\/DeviceRGB/g) + count(/\bsetrgbcolor\b/g);
  const gray = count(/\/DeviceGray\b/g);
  // A CMYK output intent means the file was made for print.
  if (/\/OutputIntents/.test(text) && /\/GTS_PDFX/.test(text) && cmyk) return "cmyk";
  if (cmyk && !rgb) return "cmyk";
  if (rgb && !cmyk) return "rgb";
  if (cmyk && rgb) return cmyk >= rgb * 3 ? "cmyk" : rgb >= cmyk * 3 ? "rgb" : "mixed";
  if (gray) return "gray";
  return null;
}

function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
