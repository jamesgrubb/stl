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

export async function loadBrand(env: Env): Promise<Brand> {
  const row = await env.DB.prepare(`SELECT value, updated_at FROM settings WHERE key = 'brand'`).first<{ value: string; updated_at: string }>();
  if (!row) return DEFAULT_BRAND;
  try {
    return { ...DEFAULT_BRAND, ...JSON.parse(row.value), updatedAt: row.updated_at };
  } catch {
    return DEFAULT_BRAND;
  }
}

export async function saveBrand(env: Env, brand: Brand): Promise<void> {
  const { updatedAt: _, ...stored } = brand;
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('brand', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(stored))
    .run();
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

/** Placeholder mark, served until a logo is uploaded on the Brand tab. */
export const DEFAULT_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="Logo">
<defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#FF5A1F"/><stop offset="1" stop-color="#FFC23D"/></linearGradient></defs>
<path fill="url(#g)" d="M16 1.5l3.4 9.2 9.1 3.3-9.1 3.4L16 30.5l-3.4-13.1-9.1-3.4 9.1-3.3z"/>
</svg>`;
