// Pulls the preview image out of an EPS file, for thumbnails.
//
// Browsers can't render PostScript, but most EPS files carry a ready-made picture of themselves:
//  - "DOS EPS" (Illustrator, Photoshop, InDesign on Windows and Mac): a binary header pointing at a TIFF preview.
//  - EPSI: a small hex bitmap between %%BeginPreview and %%EndPreview.
// read(offset, length) returns a Uint8Array, so this works on a local File or a file on the server (Range requests).
// Returns { canvas, source: "tiff" | "epsi" } or null when the file has no preview we can read.

export async function epsPreview(read, size) {
  const head = await read(0, 32);
  if (head[0] === 0xc5 && head[1] === 0xd0 && head[2] === 0xd3 && head[3] === 0xc6) {
    const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const tiffAt = v.getUint32(20, true);
    const tiffLen = v.getUint32(24, true);
    if (tiffAt && tiffLen) {
      const canvas = decodeTiff(await read(tiffAt, tiffLen));
      if (canvas) return { canvas, source: "tiff" };
    }
    // No TIFF (Windows metafile previews aren't supported): look for EPSI in the PostScript part.
    const psAt = v.getUint32(4, true);
    const psLen = v.getUint32(8, true);
    const canvas = epsi(await read(psAt, Math.min(psLen, 8 * 1024 * 1024)));
    return canvas ? { canvas, source: "epsi" } : null;
  }
  const canvas = epsi(await read(0, Math.min(size ?? Infinity, 8 * 1024 * 1024)));
  return canvas ? { canvas, source: "epsi" } : null;
}

/* ---------- EPSI: %%BeginPreview: width height depth lines ---------- */

function epsi(bytes) {
  const text = latin1(bytes);
  const m = /%%BeginPreview:\s*(\d+)\s+(\d+)\s+(\d+)\s+\d+\s*[\r\n]([\s\S]*?)%%EndPreview/.exec(text);
  if (!m) return null;
  const [w, h, depth] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!w || !h || w * h > 40e6 || ![1, 2, 4, 8].includes(depth)) return null;
  const hex = m[4].replace(/[%\s]/g, "");
  const rowBytes = Math.ceil((w * depth) / 8);
  const max = (1 << depth) - 1;
  const { canvas, img } = blank(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bit = x * depth;
      const i = y * rowBytes + (bit >> 3);
      const byte = parseInt(hex.substr(i * 2, 2), 16) || 0;
      const val = (byte >> (8 - depth - (bit & 7))) & max;
      const g = 255 - Math.round((val / max) * 255); // EPSI: 0 is white, the maximum is black
      setPx(img, (y * w + x) * 4, g, g, g, 255);
    }
  }
  canvas.getContext("2d").putImageData(img, 0, 0);
  return canvas;
}

/* ---------- TIFF (baseline, plus LZW and PackBits) ---------- */

function decodeTiff(b) {
  if (b.length < 8) return null;
  const le = b[0] === 0x49;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => v.getUint16(o, le);
  const u32 = (o) => v.getUint32(o, le);
  if (u16(2) !== 42) return null;

  const ifd = u32(4);
  const tags = {};
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12;
    const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 6: 1, 7: 1, 8: 2, 9: 4 }[type] ?? 4;
    const at = size * count > 4 ? u32(e + 8) : e + 8;
    const get = (k) => (size === 2 ? u16(at + k * 2) : size === 4 ? u32(at + k * 4) : b[at + k]);
    tags[tag] = count === 1 ? get(0) : Array.from({ length: Math.min(count, 1 << 20) }, (_, k) => get(k));
  }
  const arr = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
  const w = tags[256], h = tags[257];
  const bits = arr(tags[258])[0] ?? 1;
  const compression = tags[259] ?? 1;
  const photometric = tags[262] ?? 1;
  const spp = tags[277] ?? 1;
  const rowsPerStrip = tags[278] ?? h;
  const offsets = arr(tags[273]);
  const counts = arr(tags[279]);
  const predictor = tags[317] ?? 1;
  const extra = arr(tags[338]);
  if (!w || !h || w * h > 40e6 || !offsets.length || (tags[284] ?? 1) !== 1) return null;
  if (![1, 4, 8].includes(bits) || ![1, 5, 32773].includes(compression)) return null;

  const rowBytes = Math.ceil((w * spp * bits) / 8);
  const data = new Uint8Array(rowBytes * h);
  let pos = 0;
  offsets.forEach((off, i) => {
    const raw = b.subarray(off, off + (counts[i] ?? b.length - off));
    const expected = Math.min(rowsPerStrip, h - i * rowsPerStrip) * rowBytes;
    const strip = compression === 5 ? lzw(raw, expected) : compression === 32773 ? packBits(raw, expected) : raw;
    data.set(strip.subarray(0, Math.min(expected, data.length - pos)), pos);
    pos += expected;
  });
  if (predictor === 2 && bits === 8) {
    for (let y = 0; y < h; y++) for (let x = spp; x < w * spp; x++) data[y * rowBytes + x] = (data[y * rowBytes + x] + data[y * rowBytes + x - spp]) & 255;
  }

  const palette = arr(tags[320]);
  const hasAlpha = extra.length > 0 && (photometric === 2 ? spp >= 4 : photometric === 5 ? spp >= 5 : spp >= 2);
  const sample = (x, y, s) => {
    const bit = (x * spp + s) * bits;
    const byte = data[y * rowBytes + (bit >> 3)];
    return bits === 8 ? byte : (byte >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
  };
  const scale = 255 / ((1 << bits) - 1);
  const { canvas, img } = blank(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (photometric === 2) {
        setPx(img, o, sample(x, y, 0), sample(x, y, 1), sample(x, y, 2), hasAlpha ? sample(x, y, 3) : 255);
      } else if (photometric === 3 && palette.length) {
        const n = 1 << bits, i = sample(x, y, 0);
        setPx(img, o, palette[i] >> 8, palette[n + i] >> 8, palette[2 * n + i] >> 8, hasAlpha ? sample(x, y, 1) : 255);
      } else if (photometric === 5 && spp >= 4) {
        const [c, m, yy, k] = [0, 1, 2, 3].map((s) => sample(x, y, s) / 255);
        setPx(img, o, 255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - yy) * (1 - k), hasAlpha ? sample(x, y, 4) : 255);
      } else if (photometric === 0 || photometric === 1) {
        let g = sample(x, y, 0) * scale;
        if (photometric === 0) g = 255 - g;
        setPx(img, o, g, g, g, hasAlpha ? sample(x, y, 1) : 255);
      } else return null;
    }
  }
  canvas.getContext("2d").putImageData(img, 0, 0);
  return canvas;
}

function lzw(src, expected) {
  const out = new Uint8Array(expected);
  let o = 0, bitPos = 0, width = 9, prev = null;
  let dict = [];
  const reset = () => {
    dict = Array.from({ length: 258 }, (_, i) => (i < 256 ? Uint8Array.of(i) : null));
    width = 9;
  };
  reset();
  const read = () => {
    let code = 0;
    for (let i = 0; i < width; i++, bitPos++) code = (code << 1) | ((src[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
    return code;
  };
  const write = (s) => {
    const n = Math.min(s.length, expected - o);
    out.set(s.subarray(0, n), o);
    o += n;
  };
  while (bitPos + width <= src.length * 8 && o < expected) {
    const code = read();
    if (code === 257) break;
    if (code === 256) {
      reset();
      prev = null;
      continue;
    }
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (prev) entry = concat(prev, prev[0]);
    else break;
    write(entry);
    if (prev) dict.push(concat(prev, entry[0]));
    prev = entry;
    // TIFF LZW grows the code width one code early.
    if (dict.length + 1 >= 1 << width && width < 12) width++;
  }
  return out;
}

function packBits(src, expected) {
  const out = new Uint8Array(expected);
  let i = 0, o = 0;
  while (i < src.length && o < expected) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) {
      const len = Math.min(n + 1, expected - o);
      out.set(src.subarray(i, i + len), o);
      (i += n + 1), (o += len);
    } else if (n !== -128) {
      const len = Math.min(1 - n, expected - o);
      out.fill(src[i++], o, o + len);
      o += len;
    }
  }
  return out;
}

function concat(a, byte) {
  const r = new Uint8Array(a.length + 1);
  r.set(a);
  r[a.length] = byte;
  return r;
}

function blank(w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return { canvas, img: canvas.getContext("2d").createImageData(w, h) };
}

function setPx(img, o, r, g, b, a) {
  img.data[o] = r;
  img.data[o + 1] = g;
  img.data[o + 2] = b;
  img.data[o + 3] = a;
}

function latin1(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
