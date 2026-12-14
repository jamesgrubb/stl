// WebMCP: exposes the library to AI agents running in the browser.
// The public library page gets read-only tools; the signed-in admin page also gets tools
// that edit the brand and asset details. Each tool calls the same API the pages use, so the
// server's validation and the admin token apply.
//
// WebMCP is a draft (W3C Web Machine Learning CG). Drafts have exposed it as
// document.modelContext and as navigator.modelContext, so both are checked.

import { api, brandId, cmykToRgb, fetchBrand, hexToRgb, parseCmyk, parseRgb, rgbToCmyk, rgbToHex, withBrand } from "./common.js";

const CATEGORY_IDS = ["logos", "icons", "imagery", "video", "social", "templates", "typography", "guidelines", "other"];
const KINDS = ["image", "vector", "video", "audio", "document", "font", "archive", "design", "other"];
const HEX_PATTERN = "^#?[0-9A-Fa-f]{6}$";
const MAX_SVG_CHARS = 1_000_000;

export function modelContext() {
  const mc = globalThis.document?.modelContext ?? globalThis.navigator?.modelContext;
  return mc && typeof mc.registerTool === "function" ? mc : null;
}

const registered = new AbortController();

async function register(tools) {
  const mc = modelContext();
  if (!mc) return 0;
  let n = 0;
  for (const tool of tools) {
    try {
      await mc.registerTool(tool, { signal: registered.signal });
      n++;
    } catch (e) {
      console.warn(`WebMCP: could not register ${tool.name}`, e);
    }
  }
  return n;
}

/** Withdraw every tool this page registered (e.g. on sign-out). */
export function unregisterAll() {
  registered.abort();
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (message) => ({ content: [{ type: "text", text: message }], isError: true });

/** Wrap execute so thrown errors come back as tool errors, not crashes. */
function tool(def) {
  const run = def.execute;
  return {
    ...def,
    async execute(input = {}, client) {
      try {
        return await run(input ?? {}, client);
      } catch (e) {
        return fail(e?.message || String(e));
      }
    },
  };
}

/** Ask the person before a destructive change, through the agent client if it supports it. */
async function confirmWithUser(client, message) {
  if (client?.requestUserInteraction) return client.requestUserInteraction(async () => window.confirm(message));
  return window.confirm(message);
}

/* ------------------------------------------------------------------ */
/* Shared read-only tools                                              */
/* ------------------------------------------------------------------ */

const getBrandTool = tool({
  name: "get_brand",
  title: "Get brand settings",
  description:
    "Get the brand's (the brand whose tab is open on this page) name, tagline, headline, site theme colours and fonts, colour palette (each colour with name, role, HEX, RGB, CMYK and Pantone) and typography styles.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  async execute() {
    const { updatedAt, logoUrl, logo, ...brand } = await fetchBrand();
    return ok({ ...brand, logoUrl: new URL(logoUrl, location.origin).href, updatedAt });
  },
});

const searchAssetsTool = tool({
  name: "search_assets",
  title: "Search brand assets",
  description:
    "Search the asset library of the brand whose tab is open (logos, icons, imagery, video, templates and more). Returns titles, categories, tags, file type, size and download links.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Words to match in titles, descriptions, file names and tags" },
      category: { type: "string", enum: CATEGORY_IDS },
      kind: { type: "string", enum: KINDS, description: "File kind" },
      format: { type: "string", description: "File extension, e.g. png, svg, eps, ai, pdf" },
      colorMode: { type: "string", enum: ["rgb", "cmyk", "gray", "mixed"], description: "Colour mode detected from the file (or set by an admin): rgb = for screens, cmyk = for print" },
      background: { type: "string", enum: ["light", "dark"], description: "Only assets made for this background (plus ones that bring their own)" },
      tag: { type: "string", description: "A tag, or several separated by commas: assets must have all of them" },
      limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    },
  },
  annotations: { readOnlyHint: true },
  async execute({ query, category, kind, format, colorMode, background, tag, limit = 20 }) {
    const p = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, limit))) });
    if (query) p.set("q", query);
    if (category) p.set("category", category);
    if (kind) p.set("kind", kind);
    if (format) p.set("format", String(format).replace(/^\./, "").toLowerCase());
    if (colorMode) p.set("mode", colorMode);
    if (background) p.set("on", background);
    if (tag) p.set("tag", tag);
    const data = await api(withBrand(`/api/assets?${p}`));
    const abs = (u) => (u ? new URL(u, location.origin).href : null);
    return ok({
      total: data.total,
      assets: data.assets.map((a) => ({
        id: a.id,
        title: a.title,
        description: a.description,
        category: a.category,
        kind: a.kind,
        format: a.extension,
        colorMode: a.colorMode,
        useOn: a.useOn,
        fileName: a.fileName,
        sizeBytes: a.sizeBytes,
        width: a.width,
        height: a.height,
        durationSeconds: a.durationSeconds,
        tags: a.tags,
        url: abs(a.url),
        ...(a.pending ? { pending: true, downloadUrl: null, note: "Pending approval: not downloadable until approved." } : { downloadUrl: abs(a.downloadUrl) }),
      })),
    });
  },
});

/** Library page: read-only tools only. Returns how many were registered (0 if unsupported). */
export function registerLibraryTools() {
  return register([getBrandTool, searchAssetsTool]);
}

/* ------------------------------------------------------------------ */
/* Admin tools                                                         */
/* ------------------------------------------------------------------ */

/**
 * Signed-in admin page: read tools plus tools that change the brand and assets.
 * hooks.isDirty() → true if the Brand tab has unsaved edits (tools refuse rather than overwrite them).
 * hooks.onBrandChange() / hooks.onAssetsChange() → refresh the page after a tool changes something.
 */
export function registerAdminTools(token, hooks) {
  const putBrand = async (mutate) => {
    if (hooks.isDirty()) throw new Error("The Brand tab has unsaved edits. Ask the person to save or discard them, then try again.");
    const { updatedAt, logoUrl, ...brand } = await fetchBrand();
    const summary = mutate(brand);
    await api(withBrand("/api/admin/brand"), { method: "PUT", token, body: brand });
    await hooks.onBrandChange();
    return summary;
  };

  const findColour = (brand, name) => {
    const i = brand.colours.findIndex((c) => c.name.toLowerCase() === String(name).trim().toLowerCase());
    if (i === -1) throw new Error(`No colour named "${name}". Colours: ${brand.colours.map((c) => c.name).join(", ") || "none"}.`);
    return i;
  };

  const findType = (brand, role) => {
    const i = brand.typography.findIndex((t) => t.role.toLowerCase() === String(role).trim().toLowerCase());
    if (i === -1) throw new Error(`No type style with role "${role}". Roles: ${brand.typography.map((t) => t.role).join(", ") || "none"}.`);
    return i;
  };

  const colourProps = {
    hex: { type: "string", pattern: HEX_PATTERN, description: "Colour as HEX, e.g. #FF5A1F" },
    rgb: { type: "string", description: 'RGB, e.g. "255 90 31". Used when hex is not given.' },
    role: { type: "string", description: "e.g. Primary, Secondary, Accent, Neutral" },
    cmyk: { type: "string", description: 'Print CMYK from the brand guidelines, e.g. "0 75 95 0". Calculated from RGB if omitted.' },
    pantone: { type: "string", description: 'e.g. "1655 C"' },
  };

  const tools = [
    getBrandTool,
    searchAssetsTool,

    tool({
      name: "update_brand_identity",
      title: "Update brand name and headline",
      description: "Change the brand name, tagline, library headline, or the words in the headline drawn in the brand gradient. Omit fields to keep them.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: 80 },
          tagline: { type: "string", maxLength: 200 },
          headline: { type: "string", maxLength: 120 },
          highlight: { type: "string", maxLength: 120, description: "Part of the headline to highlight; must appear in the headline" },
        },
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            for (const k of ["name", "tagline", "headline", "highlight"]) if (input[k] !== undefined) b[k] = input[k];
            return { saved: true, name: b.name, tagline: b.tagline, headline: b.headline, highlight: b.highlight };
          })
        );
      },
    }),

    tool({
      name: "set_site_colours",
      title: "Set site theme colours and fonts",
      description:
        "Set the colours and fonts the library site itself uses: primary (buttons, highlights), secondary (accents), background, text, and the headline and body font CSS names. Omit fields to keep them. Fonts must be in the site's Adobe Fonts kit (currently only 'industry').",
      inputSchema: {
        type: "object",
        properties: {
          primary: { type: "string", pattern: HEX_PATTERN },
          secondary: { type: "string", pattern: HEX_PATTERN },
          background: { type: "string", pattern: HEX_PATTERN },
          text: { type: "string", pattern: HEX_PATTERN },
          fontDisplay: { type: "string" },
          fontBody: { type: "string" },
        },
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            const map = { primary: "primary", secondary: "secondary", background: "ink", text: "paper", fontDisplay: "fontDisplay", fontBody: "fontBody" };
            for (const [k, key] of Object.entries(map)) if (input[k] !== undefined) b.theme[key] = key.startsWith("font") ? input[k] : normHex(input[k]);
            return { saved: true, theme: b.theme };
          })
        );
      },
    }),

    tool({
      name: "add_brand_colour",
      title: "Add a brand colour",
      description:
        "Add a colour to the brand palette shown on Brand basics. Give hex, rgb or cmyk; the missing values are filled in. Calculated CMYK is only approximate: pass the print value from the guidelines when known.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", maxLength: 60 }, ...colourProps, position: { type: "integer", minimum: 1, description: "1-based place in the palette; default last" } },
        required: ["name"],
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            if (b.colours.some((c) => c.name.toLowerCase() === input.name.trim().toLowerCase())) throw new Error(`A colour named "${input.name}" already exists. Use update_brand_colour.`);
            const colour = buildColour({ name: input.name.trim(), role: "", pantone: "" }, input);
            const at = input.position ? Math.min(b.colours.length, input.position - 1) : b.colours.length;
            b.colours.splice(at, 0, colour);
            return { saved: true, added: colour, palette: b.colours.map((c) => c.name) };
          })
        );
      },
    }),

    tool({
      name: "update_brand_colour",
      title: "Update a brand colour",
      description: "Change a palette colour, found by its current name. Changing hex or rgb updates the other and recalculates CMYK unless cmyk is also given.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", description: "Current colour name" }, newName: { type: "string", maxLength: 60 }, ...colourProps },
        required: ["name"],
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            const i = findColour(b, input.name);
            const c = buildColour({ ...b.colours[i] }, input, { keepCmyk: input.hex === undefined && input.rgb === undefined });
            if (input.newName) c.name = input.newName.trim();
            b.colours[i] = c;
            return { saved: true, colour: c };
          })
        );
      },
    }),

    tool({
      name: "remove_brand_colour",
      title: "Remove a brand colour",
      description: "Remove a colour from the palette, found by name. The person is asked to confirm.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      async execute({ name }, client) {
        const brand = await fetchBrand();
        findColour(brand, name);
        if (!(await confirmWithUser(client, `Remove the colour "${name}" from the brand palette?`))) return fail("The person declined.");
        return ok(await putBrand((b) => (b.colours.splice(findColour(b, name), 1), { saved: true, palette: b.colours.map((c) => c.name) })));
      },
    }),

    tool({
      name: "add_type_style",
      title: "Add a typography style",
      description: "Add a type specimen to Brand basics. family is the CSS font name and must be in the site's Adobe Fonts kit (currently 'industry').",
      inputSchema: {
        type: "object",
        properties: {
          role: { type: "string", description: "e.g. Display, Headings, Body, Caption" },
          family: { type: "string", default: "industry" },
          label: { type: "string", description: "e.g. Industry Black" },
          weight: { type: "integer", enum: [100, 200, 300, 400, 500, 600, 700, 800, 900] },
          weights: { type: "string", description: 'Note of weights to use, e.g. "700 Bold · 600 Demi"' },
          sample: { type: "string" },
        },
        required: ["role"],
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            const t = { role: input.role, family: input.family ?? b.theme.fontBody, label: input.label ?? "", weight: input.weight ?? 400, weights: input.weights ?? "", sample: input.sample ?? "The quick brown fox jumps over the lazy dog." };
            b.typography.push(t);
            return { saved: true, added: t };
          })
        );
      },
    }),

    tool({
      name: "update_type_style",
      title: "Update a typography style",
      description: "Change a type specimen, found by its role. Omit fields to keep them.",
      inputSchema: {
        type: "object",
        properties: {
          role: { type: "string", description: "Current role" },
          newRole: { type: "string" },
          family: { type: "string" },
          label: { type: "string" },
          weight: { type: "integer", enum: [100, 200, 300, 400, 500, 600, 700, 800, 900] },
          weights: { type: "string" },
          sample: { type: "string" },
        },
        required: ["role"],
      },
      async execute(input) {
        return ok(
          await putBrand((b) => {
            const t = b.typography[findType(b, input.role)];
            for (const k of ["family", "label", "weight", "weights", "sample"]) if (input[k] !== undefined) t[k] = input[k];
            if (input.newRole) t.role = input.newRole;
            return { saved: true, style: t };
          })
        );
      },
    }),

    tool({
      name: "remove_type_style",
      title: "Remove a typography style",
      description: "Remove a type specimen, found by its role. The person is asked to confirm.",
      inputSchema: { type: "object", properties: { role: { type: "string" } }, required: ["role"] },
      async execute({ role }, client) {
        findType(await fetchBrand(), role);
        if (!(await confirmWithUser(client, `Remove the "${role}" type style?`))) return fail("The person declined.");
        return ok(await putBrand((b) => (b.typography.splice(findType(b, role), 1), { saved: true, roles: b.typography.map((t) => t.role) })));
      },
    }),

    tool({
      name: "set_logo_svg",
      title: "Set the brand logo from SVG",
      description: "Replace the logo in the site header and browser tab with the given SVG markup. Square artwork works best.",
      inputSchema: { type: "object", properties: { svg: { type: "string", description: "Complete <svg>…</svg> markup" } }, required: ["svg"] },
      async execute({ svg }) {
        const blob = svgBlob(svg);
        const res = await api(withBrand("/api/admin/brand/logo"), { method: "PUT", token, body: blob, headers: { "Content-Type": "image/svg+xml" } });
        await hooks.onBrandChange();
        return ok({ saved: true, logoUrl: new URL(res.logoUrl, location.origin).href });
      },
    }),

    tool({
      name: "add_svg_asset",
      title: "Add an SVG to the library",
      description: "Create a new SVG asset in the library (e.g. a logo variant, icon or pattern) from SVG markup.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", maxLength: 200 },
          svg: { type: "string", description: "Complete <svg>…</svg> markup" },
          category: { type: "string", enum: CATEGORY_IDS },
          tags: { type: "array", items: { type: "string" } },
          description: { type: "string", maxLength: 4000, description: "Usage notes" },
          fileName: { type: "string", description: "Optional file name ending in .svg" },
        },
        required: ["title", "svg"],
      },
      async execute(input) {
        const blob = svgBlob(input.svg);
        const fileName = (input.fileName || input.title).replace(/\.svg$/i, "").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() + ".svg";
        const dims = svgDims(input.svg);
        const init = await api("/api/admin/uploads", {
          method: "POST",
          token,
          body: { fileName, mimeType: "image/svg+xml", size: blob.size, title: input.title, description: input.description ?? "", category: input.category, tags: input.tags ?? [], brand: brandId(), ...dims },
        });
        try {
          const part = await api(`/api/admin/uploads/${init.id}/parts/1`, { method: "PUT", token, body: blob });
          const asset = await api(`/api/admin/uploads/${init.id}/complete`, { method: "POST", token, body: { parts: [part] } });
          await hooks.onAssetsChange();
          return ok({ saved: true, id: asset.id, title: asset.title, category: asset.category, url: new URL(asset.url, location.origin).href });
        } catch (e) {
          await api(`/api/admin/uploads/${init.id}`, { method: "DELETE", token }).catch(() => {});
          throw e;
        }
      },
    }),

    tool({
      name: "update_asset",
      title: "Update an asset's details",
      description: "Change an asset's title, description, category, tags, colour mode, the background it's made for, or (for a layout, category layouts) the assets it uses (useOn: light, dark, any = brings its own background, or an empty string for not set). Find the id with search_assets. tags replaces the whole tag list. colorMode \"auto\" detects it again from the file.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string", maxLength: 200 },
          description: { type: "string", maxLength: 4000 },
          category: { type: "string", enum: CATEGORY_IDS },
          tags: { type: "array", items: { type: "string" } },
          colorMode: { type: "string", enum: ["rgb", "cmyk", "gray", "mixed", "auto", ""] },
          useOn: { type: "string", enum: ["light", "dark", "any", ""] },
          uses: { type: "array", items: { type: "string" }, description: "Layouts only: ids of the assets this layout is built from, in order. Replaces the whole list." },
        },
        required: ["id"],
      },
      async execute({ id, ...changes }) {
        const asset = await api(`/api/admin/assets/${encodeURIComponent(id)}`, { method: "PATCH", token, body: changes });
        await hooks.onAssetsChange();
        return ok({ saved: true, id: asset.id, title: asset.title, category: asset.category, tags: asset.tags, description: asset.description, colorMode: asset.colorMode, useOn: asset.useOn });
      },
    }),
  ];

  return register(tools);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function normHex(v) {
  const s = String(v ?? "").trim().replace(/^#?/, "#").toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(s)) throw new Error(`"${v}" is not a HEX colour like #FF5A1F`);
  return s;
}

/** Fill a palette colour from hex or rgb input, keeping HEX/RGB in step and CMYK sensible. */
function buildColour(base, input, { keepCmyk = false } = {}) {
  const c = { ...base };
  for (const k of ["role", "pantone"]) if (input[k] !== undefined) c[k] = input[k];
  let rgb = null;
  if (input.hex !== undefined) rgb = hexToRgb(normHex(input.hex));
  else if (input.rgb !== undefined) {
    rgb = parseRgb(input.rgb);
    if (!rgb) throw new Error(`"${input.rgb}" is not an RGB value like "255 90 31"`);
  }
  if (!rgb && input.cmyk !== undefined && (!c.hex || c.hex.toUpperCase() === "#000000")) {
    // Only CMYK given for a colour with no screen value: derive one.
    const cmyk = parseCmyk(input.cmyk);
    if (!cmyk) throw new Error(`"${input.cmyk}" is not a CMYK value like "0 75 95 0"`);
    rgb = cmykToRgb(cmyk);
  }
  if (rgb) {
    c.hex = rgbToHex(rgb);
    c.rgb = rgb.join(" ");
  }
  if (!c.hex) throw new Error("Give the colour as hex, rgb or cmyk");
  if (input.cmyk !== undefined) c.cmyk = input.cmyk;
  else if (!keepCmyk || !c.cmyk) c.cmyk = rgbToCmyk(hexToRgb(c.hex)).join(" ");
  return c;
}

function svgBlob(svg) {
  const text = String(svg ?? "").trim();
  if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text) || !/<\/svg>\s*$/i.test(text)) throw new Error("svg must be complete <svg>…</svg> markup");
  if (text.length > MAX_SVG_CHARS) throw new Error("svg is too large (1 MB max)");
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  if (doc.querySelector("parsererror")) throw new Error("svg is not well-formed XML");
  return new Blob([text], { type: "image/svg+xml" });
}

function svgDims(text) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  const vb = (doc.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  const width = Math.round(parseFloat(doc.getAttribute("width")) || vb[2]) || undefined;
  const height = Math.round(parseFloat(doc.getAttribute("height")) || vb[3]) || undefined;
  return { width, height };
}
