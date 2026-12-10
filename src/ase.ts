// Adobe Swatch Exchange (.ase) writer for the brand palette.
//
// File layout (all big-endian):
//   "ASEF" · version 1.0 (u16 1, u16 0) · block count (u32) · blocks
// Block: type (u16) · data length (u32) · data
//   0xC001 group start: name
//   0x0001 colour:      name · model (4 ASCII chars) · float32 values · colour type (u16)
//   0xC002 group end:   no data
// Names: length in UTF-16 code units including the terminator (u16), then UTF-16BE text, then 0x0000.

import type { Brand } from "./brand";

export type AseModel = "both" | "cmyk" | "rgb";

const GROUP_START = 0xc001;
const COLOUR = 0x0001;
const GROUP_END = 0xc002;
const PROCESS = 2; // "normal" (process) colour; 0 = global, 1 = spot

interface Swatch {
  name: string;
  model: "RGB " | "CMYK";
  values: number[]; // 0–1
}

export function brandAse(brand: Brand, model: AseModel = "both"): Uint8Array<ArrayBuffer> {
  const rgb: Swatch[] = [];
  const cmyk: Swatch[] = [];
  for (const c of brand.colours) {
    const r = parseNumbers(c.rgb, 3, 255) ?? hexToRgb(c.hex);
    if (r) rgb.push({ name: c.name, model: "RGB ", values: r.map((v) => v / 255) });
    const k = parseNumbers(c.cmyk, 4, 100);
    if (k) cmyk.push({ name: c.name, model: "CMYK", values: k.map((v) => v / 100) });
  }

  const groups: [string, Swatch[]][] = [];
  if (model !== "rgb" && cmyk.length) groups.push([`${brand.name} CMYK`, cmyk]);
  if (model !== "cmyk" && rgb.length) groups.push([`${brand.name} RGB`, rgb]);
  // Both groups in one file: suffix names so apps don't merge same-named swatches.
  if (groups.length === 2) for (const [, list] of groups) for (const s of list) s.name = `${s.name} (${s.model.trim()})`;

  const blocks: Uint8Array[] = [];
  for (const [groupName, list] of groups) {
    blocks.push(block(GROUP_START, utf16Name(groupName)));
    for (const s of list) blocks.push(block(COLOUR, colourData(s)));
    blocks.push(block(GROUP_END, new Uint8Array(0)));
  }

  const header = new Uint8Array(12);
  const hv = new DataView(header.buffer);
  header.set([0x41, 0x53, 0x45, 0x46]); // "ASEF"
  hv.setUint16(4, 1);
  hv.setUint16(6, 0);
  hv.setUint32(8, blocks.length);
  return concat([header, ...blocks]);
}

function colourData(s: Swatch): Uint8Array {
  const name = utf16Name(s.name);
  const out = new Uint8Array(name.length + 4 + s.values.length * 4 + 2);
  const v = new DataView(out.buffer);
  out.set(name, 0);
  let o = name.length;
  for (let i = 0; i < 4; i++) out[o + i] = s.model.charCodeAt(i);
  o += 4;
  for (const x of s.values) (v.setFloat32(o, Math.min(1, Math.max(0, x))), (o += 4));
  v.setUint16(o, PROCESS);
  return out;
}

function utf16Name(name: string): Uint8Array {
  const units = [...name.slice(0, 200)].join("");
  const out = new Uint8Array(2 + (units.length + 1) * 2);
  const v = new DataView(out.buffer);
  v.setUint16(0, units.length + 1);
  for (let i = 0; i < units.length; i++) v.setUint16(2 + i * 2, units.charCodeAt(i));
  // trailing 0x0000 terminator is already zero
  return out;
}

function block(type: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + data.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, type);
  v.setUint32(2, data.length);
  out.set(data, 6);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

function parseNumbers(s: string | undefined, count: number, max: number): number[] | null {
  const parts = String(s ?? "").match(/\d+(\.\d+)?/g);
  if (!parts || parts.length !== count) return null;
  const n = parts.map(Number);
  return n.every((x) => x >= 0 && x <= max) ? n : null;
}

function hexToRgb(hex: string): number[] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
