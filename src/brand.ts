import type { Env } from "./types";

/** Everything an admin can edit on the Brand tab. Stored as JSON in settings('brand'). */
export interface Brand {
  name: string;
  tagline: string;
  headline: string; // hero line on the library page
  highlight: string; // part of the headline drawn in the brand gradient
  theme: {
    primary: string; // buttons, highlights
    secondary: string; // accents, gradient end
    ink: string; // page background
    paper: string; // main text
    fontDisplay: string; // CSS font-family names, e.g. industry
    fontBody: string;
  };
  colours: Colour[];
  typography: TypeStyle[];
  logo: { key: string; type: string; version: number } | null; // R2 object, null = bundled placeholder
  updatedAt?: string;
}

interface Colour {
  name: string;
  role: string;
  hex: string;
  rgb: string;
  cmyk: string;
  pantone: string;
}

interface TypeStyle {
  role: string;
  family: string;
  label: string;
  weight: number;
  weights: string;
  sample: string;
}

export const DEFAULT_BRAND: Brand = {
  name: "Spark The Launch",
  tagline: "Every logo, film, graphic and template in one place.",
  headline: "The launch kit.",
  highlight: "launch kit",
  theme: {
    primary: "#FF5A1F",
    secondary: "#FFC23D",
    ink: "#0E0F13",
    paper: "#F5F3EE",
    fontDisplay: "industry",
    fontBody: "industry",
  },
  colours: [
    { name: "Launch Orange", role: "Primary", hex: "#FF5A1F", rgb: "255 90 31", cmyk: "0 75 95 0", pantone: "TBC" },
    { name: "Spark Yellow", role: "Secondary", hex: "#FFC23D", rgb: "255 194 61", cmyk: "0 25 85 0", pantone: "TBC" },
    { name: "Night Ink", role: "Neutral", hex: "#0E0F13", rgb: "14 15 19", cmyk: "70 60 50 90", pantone: "TBC" },
    { name: "Paper", role: "Neutral", hex: "#F5F3EE", rgb: "245 243 238", cmyk: "3 3 6 0", pantone: "TBC" },
  ],
  typography: [
    { role: "Display", family: "industry", label: "Industry Black", weight: 800, weights: "800 Black", sample: "Ready for lift-off." },
    { role: "Headings", family: "industry", label: "Industry Bold / Demi", weight: 700, weights: "700 Bold · 600 Demi", sample: "Launch day, every day." },
    { role: "Body", family: "industry", label: "Industry Book", weight: 400, weights: "400 Book · 500 Medium", sample: "Clear, confident copy that gets out of the way." },
  ],
  logo: null,
};

/* ------------------------------------------------------------------ */
/* Several brands: a row in `brands` (id, tab order) + settings('brand:<id>') */
/* ------------------------------------------------------------------ */

export const BRAND_ID = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export interface BrandSummary {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  logoUrl: string;
  assets: number;
}

/** Every brand in tab order, with the bits a tab needs. */
export async function listBrands(env: Env): Promise<BrandSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT b.id, s.value,
       (SELECT COUNT(*) FROM assets a WHERE a.brand = b.id AND a.status = 'ready') AS assets
     FROM brands b LEFT JOIN settings s ON s.key = 'brand:' || b.id
     ORDER BY b.position, b.created_at`
  ).all<{ id: string; value: string | null; assets: number }>();
  return results.map((r) => {
    const b = parseBrand(r.value);
    return { id: r.id, name: b.name, primary: b.theme.primary, secondary: b.theme.secondary, logoUrl: logoUrl(r.id, b), assets: r.assets };
  });
}

/** The brand id to use: the one asked for if it exists, otherwise the first brand. */
export async function resolveBrandId(env: Env, wanted?: string | null): Promise<string> {
  const w = (wanted ?? "").toLowerCase();
  if (w && BRAND_ID.test(w)) {
    const hit = await env.DB.prepare(`SELECT id FROM brands WHERE id = ?`).bind(w).first<{ id: string }>();
    if (hit) return hit.id;
  }
  const first = await env.DB.prepare(`SELECT id FROM brands ORDER BY position, created_at LIMIT 1`).first<{ id: string }>();
  return first?.id ?? "spark-the-launch";
}

export const logoUrl = (id: string, b: Brand) => `/api/brand/logo?brand=${id}&v=${b.logo?.version ?? 0}`;

function parseBrand(value: string | null | undefined, updatedAt?: string): Brand {
  if (!value) return DEFAULT_BRAND;
  try {
    const v = JSON.parse(value);
    return { ...DEFAULT_BRAND, ...v, theme: { ...DEFAULT_BRAND.theme, ...(v.theme ?? {}) }, updatedAt };
  } catch {
    return DEFAULT_BRAND;
  }
}

export async function loadBrand(env: Env, id: string): Promise<Brand> {
  const row = await env.DB.prepare(`SELECT value, updated_at FROM settings WHERE key = ?`)
    .bind(`brand:${id}`)
    .first<{ value: string; updated_at: string }>();
  return parseBrand(row?.value, row?.updated_at);
}

export async function saveBrand(env: Env, id: string, brand: Brand): Promise<void> {
  const { updatedAt: _, ...stored } = brand;
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(`brand:${id}`, JSON.stringify(stored))
    .run();
}

/** A URL-safe id from a brand name: "aHO Let's Go" → "aho-lets-go". */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

/** A starter brand: the name in the headline, no colours or type yet, the default theme until it's edited. */
export function newBrand(name: string): Brand {
  return { ...DEFAULT_BRAND, name, headline: name, highlight: "", tagline: "", colours: [], typography: [], logo: null };
}

/* ------------------------------------------------------------------ */
/* Validation: everything here ends up in CSS or HTML, so be strict.   */
/* ------------------------------------------------------------------ */

const HEX = /^#[0-9a-f]{6}$/i;
const FONT = /^[A-Za-z0-9 _-]{1,60}$/;

export class BrandError extends Error {}

function str(v: unknown, max: number, field: string, required = false): string {
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  if (required && !s) throw new BrandError(`${field} is required`);
  if (s.length > max) throw new BrandError(`${field} must be ${max} characters or fewer`);
  return s;
}

function hex(v: unknown, field: string): string {
  const s = str(v, 7, field, true);
  if (!HEX.test(s)) throw new BrandError(`${field} must be a colour like #FF5A1F`);
  return s.toUpperCase();
}

function font(v: unknown, field: string): string {
  const s = str(v, 60, field, true);
  if (!FONT.test(s)) throw new BrandError(`${field} may only contain letters, numbers, spaces, - and _`);
  return s;
}

/** Validate an edited brand from the admin page. Keeps the stored logo: that changes via its own route. */
export function validateBrand(input: any, current: Brand): Brand {
  if (!input || typeof input !== "object") throw new BrandError("Expected a JSON object");
  const t = input.theme ?? {};
  const colours = Array.isArray(input.colours) ? input.colours : [];
  const typography = Array.isArray(input.typography) ? input.typography : [];
  if (colours.length > 24) throw new BrandError("Up to 24 colours");
  if (typography.length > 12) throw new BrandError("Up to 12 type styles");

  return {
    name: str(input.name, 80, "Name", true),
    tagline: str(input.tagline, 200, "Tagline"),
    headline: str(input.headline, 120, "Headline", true),
    highlight: str(input.highlight, 120, "Highlighted words"),
    theme: {
      primary: hex(t.primary, "Primary colour"),
      secondary: hex(t.secondary, "Secondary colour"),
      ink: hex(t.ink, "Background colour"),
      paper: hex(t.paper, "Text colour"),
      fontDisplay: font(t.fontDisplay, "Display font"),
      fontBody: font(t.fontBody, "Body font"),
    },
    colours: colours.map((c: any, i: number) => ({
      name: str(c?.name, 60, `Colour ${i + 1} name`, true),
      role: str(c?.role, 40, `Colour ${i + 1} role`),
      hex: hex(c?.hex, `Colour ${i + 1} HEX`),
      rgb: str(c?.rgb, 40, `Colour ${i + 1} RGB`),
      cmyk: str(c?.cmyk, 40, `Colour ${i + 1} CMYK`),
      pantone: str(c?.pantone, 60, `Colour ${i + 1} Pantone`),
    })),
    typography: typography.map((t: any, i: number) => {
      const weight = Number(t?.weight);
      if (!Number.isInteger(weight) || weight < 100 || weight > 900) throw new BrandError(`Type style ${i + 1} weight must be 100–900`);
      return {
        role: str(t?.role, 40, `Type style ${i + 1} role`, true),
        family: font(t?.family, `Type style ${i + 1} font`),
        label: str(t?.label, 80, `Type style ${i + 1} label`),
        weight,
        weights: str(t?.weights, 80, `Type style ${i + 1} weights`),
        sample: str(t?.sample, 160, `Type style ${i + 1} sample`),
      };
    }),
    logo: current.logo,
  };
}

/** Theme tokens as CSS, loaded after theme.css so it overrides the bundled defaults. */
export function brandCss(b: Brand): string {
  const t = b.theme;
  return `:root {
  --brand-primary: ${t.primary};
  --brand-primary-ink: ${contrastInk(t.primary)};
  --brand-secondary: ${t.secondary};
  --brand-ink: ${t.ink};
  --brand-paper: ${t.paper};
  --font-display: "${t.fontDisplay}", "Helvetica Neue", Arial, system-ui, sans-serif;
  --font-body: "${t.fontBody}", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
`;
}

/** Near-black or white: whichever has the higher WCAG contrast ratio against the colour. */
export function contrastInk(hexColour: string): string {
  const n = parseInt(hexColour.slice(1), 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? "#111111" : "#FFFFFF";
}

/** Placeholder mark until a logo is uploaded: the brand's initials on its primary colour. */
export function placeholderLogo(b: Brand): string {
  // "aHO Let's Go" → ALG, "8th International Team Meeting" → ITM, "Rhythm" → Rh
  const words = b.name.replace(/['’]/g, "").replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const main = words.filter((w) => !/^(the|of|and|a|an|for)$/i.test(w) && !/^\d/.test(w));
  const pick = main.length ? main : words;
  const text = (pick.length > 1 ? pick.slice(0, 3).map((w) => w[0].toUpperCase()).join("") : (pick[0] ?? "?").slice(0, 2).replace(/^./, (ch) => ch.toUpperCase())) || "?";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="Logo">
<defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${b.theme.primary}"/><stop offset="1" stop-color="${b.theme.secondary}"/></linearGradient></defs>
<rect width="32" height="32" rx="9" fill="url(#g)"/>
<text x="16" y="21" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${[16, 16, 13, 10][text.length] ?? 10}" fill="${contrastInk(b.theme.primary)}">${text}</text>
</svg>`;
}
