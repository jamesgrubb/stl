// Shared helpers for the library and admin pages.

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function fmtDuration(s) {
  if (!s && s !== 0) return "";
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60).toString().padStart(2, "0");
  return `${m}:${sec}`;
}

export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export async function api(path, { method = "GET", body, token, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload = body;
  if (body && !(body instanceof Blob) && typeof body !== "string") {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(path, { method, headers: h, body: payload });
  const data = res.headers.get("Content-Type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error(data?.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// RGB assets are for screens, CMYK ones for print: the library calls them that, with the colour mode alongside.
export const MODE_LABELS = { rgb: "Screen (RGB)", cmyk: "Print (CMYK)", gray: "Greyscale", mixed: "Mixed RGB + CMYK" };
export const MODE_SHORT = { rgb: "Screen", cmyk: "Print", gray: "Grey", mixed: "RGB+CMYK" };

export const KIND_LABELS = {
  image: "Images",
  vector: "Vectors",
  video: "Video",
  audio: "Audio",
  document: "Documents",
  font: "Fonts",
  archive: "Archives",
  design: "Design files",
  other: "Other",
};

const ICONS = {
  search: '<path d="m21 21-4.3-4.3M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  download: '<path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16"/>',
  link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  type: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  open: '<path d="M14 3h7v7M21 3l-9 9M19 14v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

export function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ICONS.file}</svg>`;
}

const KIND_ICON = { video: "film", audio: "music", font: "type", archive: "box" };

/** True if the browser can show this asset's original file directly in an <img>. */
export function isInlineImage(a) {
  return a.kind === "vector" ? a.extension === "svg" : a.kind === "image" && /^(png|jpe?g|webp|gif|avif)$/.test(a.extension);
}

/** "Pending approval" across a preview, for assets not signed off yet. */
export const watermarkHtml = (a) =>
  a?.pending ? `<span class="watermark" aria-label="Pending approval" role="img"><span>Pending approval</span></span>` : "";

/** Small preview (card / table). */
export function previewHtml(a, { bg = "checker" } = {}) {
  const src = a.thumbUrl || (isInlineImage(a) && (a.kind === "vector" || a.sizeBytes < 2_000_000) ? a.url : null);
  const cls = ["preview", a.kind === "video" ? "dark" : src ? bg : ""].join(" ");
  const inner = src
    ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`
    : `<span class="fileicon">${icon(KIND_ICON[a.kind] ?? "file", 36)}${esc(a.extension ? formatName(a.extension) : a.kind)}</span>`;
  const play = a.kind === "video" ? `<span class="play">${icon("play", 14)}</span>` : "";
  return `<div class="${cls}">${inner}${play}${watermarkHtml(a)}</div>`;
}

/* ---------- Light artwork on the transparency checkerboard ---------- */
// A white or very light logo with a transparent background disappears on the light checkerboard.
// When such a preview loads, its checkerboard switches to the dark one (.on-dark). Light/Dark choices are untouched.

const toneCache = new Map(); // image URL -> true (light artwork) | false

export function isLightArtwork(img) {
  const n = 48;
  const scale = Math.min(1, n / Math.max(img.naturalWidth || n, img.naturalHeight || n));
  const w = Math.max(1, Math.round((img.naturalWidth || n) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || n) * scale));
  const ctx = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let opaque = 0, light = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 32) continue;
    opaque++;
    const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    if (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]) > 0.6) light++; // contrast with white under ~1.6:1
  }
  const pixels = d.length / 4;
  // Needs real transparency (otherwise it brings its own background) and mostly light ink.
  return opaque > 0 && opaque < pixels * 0.97 && light / opaque >= 0.8;
}

/* ---------- Which background an asset is for ---------- */

export const USE_ON = { light: "Light backgrounds", dark: "Dark backgrounds", any: "Any background" };
export const USE_ON_SHORT = { light: "Light bg", dark: "Dark bg", any: "Any bg" };

/** Guess from the file name (same rules as the server's guessUseOn). "" when it can't tell. */
export function guessUseOn(fileName) {
  const n = String(fileName).toLowerCase().replace(/[\s\-_.@]/g, "");
  if (/background|pattern|texture|photo|stars/.test(n)) return "any";
  if (/white|ondark|reverse|negative|knockout/.test(n)) return "dark";
  if (/onlight|black|positive/.test(n)) return "light";
  return "";
}

/** Guess from the picture: no transparency → it brings its own background; light ink → dark; otherwise light. */
export function useOnFromImage(img) {
  const n = 48;
  const scale = Math.min(1, n / Math.max(img.naturalWidth || n, img.naturalHeight || n));
  const w = Math.max(1, Math.round((img.naturalWidth || n) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || n) * scale));
  const ctx = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let opaque = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] >= 32) opaque++;
  if (!opaque) return "";
  if (opaque >= (d.length / 4) * 0.97) return "any";
  return isLightArtwork(img) ? "dark" : "light";
}

function checkTone(img) {
  const box = img.closest(".preview");
  if (!box || !img.naturalWidth) return;
  let light = toneCache.get(img.src);
  if (light === undefined) {
    try {
      light = isLightArtwork(img);
    } catch {
      light = false; // e.g. a cross-origin image the canvas can't read
    }
    toneCache.set(img.src, light);
  }
  box.classList.toggle("on-dark", light);
}

document.addEventListener("load", (e) => e.target instanceof HTMLImageElement && checkTone(e.target), true);
// Images that finished loading before this ran (or came from cache) don't fire "load" again.
new MutationObserver(() => document.querySelectorAll(".preview img").forEach((img) => img.complete && checkTone(img))).observe(document.documentElement, { childList: true, subtree: true });

export function toast(msg) {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

export async function copy(text, msg = "Copied") {
  await navigator.clipboard.writeText(text);
  toast(msg);
}

/* ---------- Brand ---------- */

// Several brands share the library. The current one comes from ?brand= or the last one viewed (brand-boot.js
// reads it before the styles load); brandReady checks it against the list and falls back to the first brand.
export const brandId = () => window.STL_BRAND || "";

function setBrandId(id) {
  window.STL_BRAND = id;
  try {
    localStorage.setItem("stlBrand", id);
  } catch {}
}

/** The URL with ?brand=<current brand> added. */
export function withBrand(url, id = brandId()) {
  if (!id) return url;
  const u = new URL(url, location.origin);
  u.searchParams.set("brand", id);
  return u.pathname + u.search + u.hash;
}

/** Resolves to { id, brands } once the current brand is known. Await it before calling brand-scoped APIs. */
export const brandReady = api("/api/brands").then(({ brands }) => {
  const id = brands.some((b) => b.id === brandId()) ? brandId() : brands[0]?.id ?? "";
  setBrandId(id);
  return { id, brands };
});

export const fetchBrand = async () => {
  await brandReady;
  return api(withBrand("/api/brand"));
};

/**
 * Brand tabs in #brand-tabs. hrefFor(id) gives each tab's link (a full page load, so the theme changes too);
 * canLeave() may return false to stay put (e.g. while files upload).
 */
export async function renderBrandTabs({ hrefFor = (id) => `?brand=${id}`, canLeave = () => true } = {}) {
  const nav = document.getElementById("brand-tabs");
  if (!nav) return;
  const { id, brands } = await brandReady;
  nav.hidden = brands.length < 2;
  nav.innerHTML = brands
    .map(
      (b) => `<a href="${esc(hrefFor(b.id))}" data-brand-tab="${esc(b.id)}" ${b.id === id ? `aria-current="page"` : ""} style="--tab-colour:${esc(b.primary)}">
        <img src="${esc(b.logoUrl)}" alt=""><span>${esc(b.name)}</span><small>${b.assets}</small></a>`
    )
    .join("");
  nav.onclick = (e) => {
    const a = e.target.closest("[data-brand-tab]");
    if (!a) return;
    if (a.dataset.brandTab === id || !canLeave()) return e.preventDefault();
    a.href = hrefFor(a.dataset.brandTab); // worked out now: the page may have changed view since the tabs were drawn
    setBrandId(a.dataset.brandTab);
  };
  nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Put the brand name and logo into the header and tab title. */
export function applyBrandChrome(brand, pageTitle = "Brand Library") {
  document.querySelectorAll("[data-brand-name]").forEach((el) => (el.textContent = brand.name));
  document.querySelectorAll("[data-brand-logo]").forEach((el) => (el.src = brand.logoUrl));
  document.querySelector('link[rel="icon"]')?.setAttribute("href", brand.logoUrl);
  document.title = `${brand.name} — ${pageTitle}`;
}

/* ---------- File format names ---------- */
// "AI" now reads as artificial intelligence, so app formats are named by their app.
const FORMAT_APPS = {
  ai: ["Illustrator", "Adobe Illustrator"],
  psd: ["Photoshop", "Adobe Photoshop"],
  psb: ["Photoshop", "Adobe Photoshop (large document)"],
  indd: ["InDesign", "Adobe InDesign"],
  idml: ["InDesign (IDML)", "Adobe InDesign Markup"],
  aep: ["After Effects", "Adobe After Effects"],
  prproj: ["Premiere Pro", "Adobe Premiere Pro"],
  xd: ["Adobe XD", "Adobe XD"],
  fig: ["Figma", "Figma"],
  sketch: ["Sketch", "Sketch"],
  key: ["Keynote", "Apple Keynote"],
  pptx: ["PowerPoint", "Microsoft PowerPoint"],
  docx: ["Word", "Microsoft Word"],
  xlsx: ["Excel", "Microsoft Excel"],
};
/** Short name for a file format: "Illustrator" for .ai, "EPS" for .eps. */
export const formatName = (ext) => FORMAT_APPS[(ext ?? "").toLowerCase()]?.[0] ?? (ext ?? "").toUpperCase();
/** Full name for tooltips: "Adobe Illustrator file (.ai)". */
export const formatTitle = (ext) => {
  const e = (ext ?? "").toLowerCase();
  return FORMAT_APPS[e] ? `${FORMAT_APPS[e][1]} file (.${e})` : `${e.toUpperCase()} file`;
};

/** Headline HTML with the highlighted words wrapped in the gradient span. */
export function headlineHtml(headline, highlight) {
  const i = highlight ? headline.indexOf(highlight) : -1;
  if (i === -1) return esc(headline);
  return `${esc(headline.slice(0, i))}<span class="glow">${esc(highlight)}</span>${esc(headline.slice(i + highlight.length))}`;
}

/* ---------- Colour conversion ---------- */

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Parse "255 90 31", "255,90,31" or "rgb(255, 90, 31)". */
export function parseRgb(s) {
  const parts = String(s).match(/\d{1,3}/g);
  if (!parts || parts.length !== 3) return null;
  const v = parts.map(Number);
  return v.every((n) => n <= 255) ? v : null;
}

/** Straight RGB→CMYK conversion. A starting point only: print CMYK comes from the brand guidelines. */
export function rgbToCmyk([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const k = 1 - Math.max(R, G, B);
  if (k >= 1) return [0, 0, 0, 100];
  const c = (1 - R - k) / (1 - k);
  const m = (1 - G - k) / (1 - k);
  const y = (1 - B - k) / (1 - k);
  return [c, m, y, k].map((v) => Math.round(v * 100));
}

/** Parse "86 31 48 7", "86,31,48,7" or "C86 M31 Y48 K7" (percentages). */
export function parseCmyk(s) {
  const parts = String(s).match(/\d{1,3}(\.\d+)?/g);
  if (!parts || parts.length !== 4) return null;
  const v = parts.map(Number);
  return v.every((n) => n <= 100) ? v : null;
}

/** Straight CMYK→RGB, for showing a print colour on screen when no screen value was given. */
export function cmykToRgb([c, m, y, k]) {
  return [c, m, y].map((v) => Math.round(255 * (1 - v / 100) * (1 - k / 100)));
}

/** Near-black or white: whichever has the higher WCAG contrast ratio against the colour. */
export function contrastText(hex) {
  const rgb = hexToRgb(hex) ?? [0, 0, 0];
  const lin = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  return (L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? "#111111" : "#FFFFFF";
}

/* ---------- Admin sign-in (shared by every tab on this site) ---------- */

const TOKEN_KEY = "stlAdminToken";

export function getAdminToken() {
  // Earlier versions kept the token per tab; carry it over once.
  const legacy = sessionStorage.getItem("adminToken");
  if (legacy) {
    localStorage.setItem(TOKEN_KEY, legacy);
    sessionStorage.removeItem("adminToken");
  }
  return localStorage.getItem(TOKEN_KEY) || "";
}

export const setAdminToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearAdminToken = () => localStorage.removeItem(TOKEN_KEY);

/** The stored token if the server still accepts it, else "" (and forget it). */
export async function checkedAdminToken() {
  const t = getAdminToken();
  if (!t) return "";
  try {
    await api("/api/admin/check", { token: t });
    return t;
  } catch (e) {
    if (e.status === 401) clearAdminToken();
    return "";
  }
}
