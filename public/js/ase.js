// Reads Adobe Swatch Exchange (.ase) files exported from Illustrator, InDesign, Photoshop and others.
// Returns [{ name, group, model: "RGB"|"CMYK"|"LAB"|"Gray", values, spot, rgb, cmyk }]
// where rgb is [0–255 ×3] (always, converted if needed) and cmyk is [0–100 ×4] only for CMYK swatches.

export function parseAse(buffer) {
  const v = new DataView(buffer);
  if (buffer.byteLength < 12 || String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) !== "ASEF") {
    throw new Error("Not an .ase file (it should start with ASEF)");
  }
  const count = v.getUint32(8);
  const out = [];
  const groups = [];
  let o = 12;
  for (let n = 0; n < count && o + 6 <= buffer.byteLength; n++) {
    const type = v.getUint16(o);
    const len = v.getUint32(o + 2);
    const start = o + 6;
    o = start + len;
    if (o > buffer.byteLength) throw new Error("The .ase file is cut short");
    if (type === 0xc002) {
      groups.pop();
      continue;
    }
    if (type !== 0xc001 && type !== 0x0001) continue;
    let p = start;
    const nameLen = v.getUint16(p);
    p += 2;
    let name = "";
    for (let i = 0; i < nameLen; i++, p += 2) {
      const ch = v.getUint16(p);
      if (ch) name += String.fromCharCode(ch);
    }
    name = name.trim();
    if (type === 0xc001) {
      groups.push(name);
      continue;
    }
    const model = String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3)).trim();
    p += 4;
    const size = { RGB: 3, CMYK: 4, LAB: 3, Gray: 1 }[model];
    if (!size) continue;
    const values = [];
    for (let i = 0; i < size; i++, p += 4) values.push(v.getFloat32(p));
    const spot = p + 2 <= start + len && v.getUint16(p) === 1;
    const sw = { name, group: groups.at(-1) ?? "", model, values, spot, rgb: null, cmyk: null };
    if (model === "RGB") sw.rgb = values.map((x) => clamp(Math.round(x * 255), 255));
    else if (model === "CMYK") {
      sw.cmyk = values.map((x) => clamp(Math.round(x * 100), 100));
      sw.rgb = sw.cmyk.slice(0, 3).map((c) => Math.round(255 * (1 - c / 100) * (1 - sw.cmyk[3] / 100)));
    } else if (model === "Gray") sw.rgb = Array(3).fill(clamp(Math.round(values[0] * 255), 255));
    else sw.rgb = labToRgb(values[0] * 100, values[1], values[2]);
    out.push(sw);
  }
  return out;
}

function clamp(x, max) {
  return Math.min(max, Math.max(0, x));
}

// CIE Lab (D50, as Adobe writes it) → sRGB.
function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t) => (t ** 3 > 0.008856 ? t ** 3 : (116 * t - 16) / 903.3);
  const [X, Y, Z] = [0.9642 * inv(fx), inv(fy), 0.8249 * inv(fz)];
  // Bradford D50 → D65, then XYZ → linear sRGB
  const x = 0.9555766 * X - 0.0230393 * Y + 0.0631636 * Z;
  const y = -0.0282895 * X + 1.0099416 * Y + 0.0210077 * Z;
  const z = 0.0122982 * X - 0.020483 * Y + 1.3299098 * Z;
  const lin = [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.969266 * x + 1.8760108 * y + 0.041556 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z];
  return lin.map((c) => clamp(Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)), 255));
}
