// Brand tab on the admin page: edit name, theme colours, palette, typography and logo.
import { parseAse } from "./ase.js";
import { $, api, applyBrandChrome, cmykToRgb, contrastText, esc, fetchBrand, hexToRgb, parseCmyk, parseRgb, rgbToCmyk, rgbToHex, toast, withBrand } from "./common.js";

const THEME_FIELDS = [
  ["primary", "Primary", "Buttons and highlights"],
  ["secondary", "Secondary", "Accents and the gradient end"],
  ["ink", "Background", "Page background"],
  ["paper", "Text", "Main text colour"],
];
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

let token = "";
let saved = null; // brand as last loaded/saved
let draft = null; // brand being edited
let dirty = false;

export async function initBrandEditor(adminToken) {
  token = adminToken;
  saved = await fetchBrand();
  draft = structuredClone(saved);
  // Colours loaded from the server already have their CMYK set: treat it as manual.
  draft.colours.forEach((c) => (c._cmykAuto = !c.cmyk));
  applyBrandChrome(saved, "Admin");
  render();
  wire();
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  for (const el of document.querySelectorAll("#brand-form [data-path]")) el.value = get(draft, el.dataset.path) ?? "";
  $("#b-logo").src = saved.logoUrl;

  $("#b-theme").innerHTML = THEME_FIELDS.map(
    ([key, label, hint]) => `<div class="theme-field">
      <input type="color" id="t-${key}-pick" data-theme="${key}" value="${esc(draft.theme[key].toLowerCase())}" aria-label="${label} colour picker">
      <div class="field">
        <label for="t-${key}">${label}</label>
        <input class="input mono" id="t-${key}" data-theme-hex="${key}" value="${esc(draft.theme[key])}" maxlength="7" spellcheck="false">
        <small class="hint">${hint}</small>
      </div>
    </div>`
  ).join("");

  renderColours();
  renderTypes();
  setDirty(dirty);
  livePreview();
}

function renderColours() {
  $("#b-colours").innerHTML = draft.colours
    .map(
      (c, i) => `<div class="palette-row" data-i="${i}">
        <input type="color" data-c="pick" value="${esc((hexToRgb(c.hex) ? c.hex : "#000000").toLowerCase())}" aria-label="Colour ${i + 1} picker">
        <input class="input" data-c="name" value="${esc(c.name)}" placeholder="Name" aria-label="Colour ${i + 1} name" maxlength="60">
        <input class="input" data-c="role" value="${esc(c.role)}" placeholder="Primary" aria-label="Colour ${i + 1} role" maxlength="40">
        <input class="input mono" data-c="hex" value="${esc(c.hex)}" placeholder="#000000" aria-label="Colour ${i + 1} HEX" maxlength="7" spellcheck="false">
        <div class="chan-group" role="group" aria-label="Colour ${i + 1} RGB">${channels(c.rgb, "rgb", i)}</div>
        <div class="cmyk-cell">
          <div class="chan-group" role="group" aria-label="Colour ${i + 1} CMYK">${channels(c.cmyk, "cmyk", i)}</div>
          <button type="button" class="icon-btn" data-act="cmyk" title="Recalculate CMYK from RGB" aria-label="Recalculate CMYK for colour ${i + 1}">↻</button>
        </div>
        <input class="input" data-c="pantone" value="${esc(c.pantone)}" placeholder="e.g. 1655 C" aria-label="Colour ${i + 1} Pantone" maxlength="60">
        <div class="row-actions">
          <button type="button" class="icon-btn" data-act="up" aria-label="Move colour ${i + 1} up" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="icon-btn" data-act="down" aria-label="Move colour ${i + 1} down" ${i === draft.colours.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="icon-btn danger" data-act="remove" aria-label="Remove colour ${i + 1}">✕</button>
        </div>
      </div>`
    )
    .join("");
}

// RGB and CMYK are edited as one box per channel (tab between them); the brand keeps them as "R G B" / "C M Y K".
const CHANNELS = { rgb: ["R", "G", "B"], cmyk: ["C", "M", "Y", "K"] };

function channels(value, field, i) {
  const parts = splitNums(value);
  const max = field === "rgb" ? 255 : 100;
  return CHANNELS[field]
    .map(
      (ch, k) => `<label class="chan"><span aria-hidden="true">${ch}</span><input class="input mono" data-c="${field}" data-ch="${k}" value="${esc(parts[k] ?? "")}" inputmode="decimal" maxlength="24" placeholder="${field === "rgb" ? "0" : k === 3 ? "100" : "0"}" aria-label="Colour ${i + 1} ${ch} (0–${max})" spellcheck="false"></label>`
    )
    .join("");
}

function splitNums(v) {
  return String(v ?? "").match(/\d+(?:\.\d+)?/g) ?? [];
}

function readGroup(row, field) {
  return [...row.querySelectorAll(`[data-c="${field}"]`)].map((x) => x.value.trim()).filter(Boolean).join(" ");
}

function writeGroup(row, field, value) {
  const parts = splitNums(value);
  row.querySelectorAll(`[data-c="${field}"]`).forEach((x, k) => (x.value = parts[k] ?? ""));
}

function renderTypes() {
  $("#b-types").innerHTML = draft.typography
    .map(
      (t, i) => `<div class="type-row" data-i="${i}">
        <div class="type-fields">
          <div class="field"><label>Role</label><input class="input" data-t="role" value="${esc(t.role)}" maxlength="40"></div>
          <div class="field"><label>Label</label><input class="input" data-t="label" value="${esc(t.label)}" placeholder="Industry Black" maxlength="80"></div>
          <div class="field"><label>Font (CSS name)</label><input class="input mono" data-t="family" value="${esc(t.family)}" maxlength="60" spellcheck="false"></div>
          <div class="field"><label>Weight</label><select class="input" data-t="weight">${WEIGHTS.map((w) => `<option ${w === Number(t.weight) ? "selected" : ""}>${w}</option>`).join("")}</select></div>
          <div class="field"><label>Weights note</label><input class="input" data-t="weights" value="${esc(t.weights)}" placeholder="800 Black" maxlength="80"></div>
          <div class="field wide"><label>Sample text</label><input class="input" data-t="sample" value="${esc(t.sample)}" maxlength="160"></div>
        </div>
        <div class="type-preview" style="${typeStyle(t)}">${esc(t.sample || "Sample")}</div>
        <div class="row-actions">
          <button type="button" class="icon-btn" data-act="up" aria-label="Move type style ${i + 1} up" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="icon-btn" data-act="down" aria-label="Move type style ${i + 1} down" ${i === draft.typography.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="icon-btn danger" data-act="remove" aria-label="Remove type style ${i + 1}">✕</button>
        </div>
      </div>`
    )
    .join("");
}

function typeStyle(t) {
  const fam = /^[A-Za-z0-9 _-]+$/.test(t.family) ? t.family : "inherit";
  return `font-family:'${fam}', var(--font-body);font-weight:${Number(t.weight) || 400}`;
}

/** Preview theme edits on this page before saving. */
function livePreview() {
  const r = document.documentElement.style;
  const t = draft.theme;
  if (hexToRgb(t.primary)) r.setProperty("--brand-primary", t.primary);
  if (hexToRgb(t.secondary)) r.setProperty("--brand-secondary", t.secondary);
  if (hexToRgb(t.ink)) r.setProperty("--brand-ink", t.ink);
  if (hexToRgb(t.paper)) r.setProperty("--brand-paper", t.paper);
  if (hexToRgb(t.primary)) r.setProperty("--brand-primary-ink", contrastText(t.primary));
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

function wire() {
  const form = $("#brand-form");

  form.addEventListener("input", (e) => {
    const el = e.target;
    if (el.dataset.path) set(draft, el.dataset.path, el.value);
    else if (el.dataset.theme) {
      draft.theme[el.dataset.theme] = el.value.toUpperCase();
      $(`#t-${el.dataset.theme}`).value = draft.theme[el.dataset.theme];
      livePreview();
    } else if (el.dataset.themeHex) {
      const key = el.dataset.themeHex;
      const v = normHex(el.value);
      draft.theme[key] = v ?? el.value;
      if (v) $(`#t-${key}-pick`).value = v.toLowerCase();
      livePreview();
    } else if (el.dataset.c) editColour(el);
    else if (el.dataset.t) editType(el);
    else return;
    setDirty(true);
  });

  // Tidy HEX fields when leaving them (#ff5a1f → #FF5A1F).
  form.addEventListener("focusout", (e) => {
    const el = e.target;
    if ((el.dataset.c === "hex" || el.dataset.themeHex) && normHex(el.value)) el.value = normHex(el.value);
  });

  form.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const colourRow = b.closest(".palette-row");
    const typeRow = b.closest(".type-row");
    const list = colourRow ? draft.colours : draft.typography;
    const i = Number((colourRow ?? typeRow).dataset.i);
    if (b.dataset.act === "cmyk") {
      const c = draft.colours[i];
      const rgb = parseRgb(c.rgb) ?? hexToRgb(c.hex);
      if (!rgb) return toast("Enter a HEX or RGB value first");
      c.cmyk = rgbToCmyk(rgb).join(" ");
      c._cmykAuto = true;
      writeGroup(colourRow, "cmyk", c.cmyk);
    } else if (b.dataset.act === "remove") {
      list.splice(i, 1);
    } else {
      const j = b.dataset.act === "up" ? i - 1 : i + 1;
      [list[i], list[j]] = [list[j], list[i]];
    }
    if (b.dataset.act !== "cmyk") colourRow ? renderColours() : renderTypes();
    setDirty(true);
  });

  $("#b-import-ase").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) importAse(file);
  });

  $("#b-add-colour").addEventListener("click", () => {
    draft.colours.push({ name: "", role: "", hex: "#000000", rgb: "0 0 0", cmyk: "0 0 0 100", pantone: "", _cmykAuto: true });
    renderColours();
    setDirty(true);
    $("#b-colours .palette-row:last-child [data-c=name]").focus();
  });

  $("#b-add-type").addEventListener("click", () => {
    draft.typography.push({ role: "", label: "", family: draft.theme.fontBody, weight: 400, weights: "", sample: "The quick brown fox jumps over the lazy dog." });
    renderTypes();
    setDirty(true);
    $("#b-types .type-row:last-child [data-t=role]").focus();
  });

  $("#b-discard").addEventListener("click", () => {
    draft = structuredClone(saved);
    draft.colours.forEach((c) => (c._cmykAuto = !c.cmyk));
    dirty = false;
    render();
    $("#b-status").textContent = "Changes discarded";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    await save();
  });

  $("#b-logo-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const type = file.type || (file.name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "");
    try {
      const res = await api(withBrand("/api/admin/brand/logo"), { method: "PUT", token, body: file, headers: { "Content-Type": type } });
      saved.logoUrl = res.logoUrl;
      $("#b-logo").src = res.logoUrl;
      applyBrandChrome(saved, "Admin");
      toast("Logo updated");
    } catch (err) {
      toast(err.message);
    }
  });

  $("#b-logo-reset").addEventListener("click", async () => {
    if (!confirm("Remove the uploaded logo and show the placeholder?")) return;
    const res = await api(withBrand("/api/admin/brand/logo"), { method: "DELETE", token });
    saved.logoUrl = res.logoUrl;
    $("#b-logo").src = res.logoUrl;
    applyBrandChrome(saved, "Admin");
    toast("Logo reset");
  });

  window.addEventListener("beforeunload", (e) => {
    if (dirty) e.preventDefault();
  });
}

function editColour(el) {
  const row = el.closest(".palette-row");
  const c = draft.colours[Number(row.dataset.i)];
  const field = el.dataset.c;
  const fill = (rgb, { hex = true } = {}) => {
    if (hex) {
      c.hex = rgbToHex(rgb);
      row.querySelector('[data-c="hex"]').value = c.hex;
    }
    row.querySelector('[data-c="pick"]').value = rgbToHex(rgb).toLowerCase();
    if (field !== "rgb") {
      c.rgb = rgb.join(" ");
      writeGroup(row, "rgb", c.rgb);
    }
    if (c._cmykAuto || !c.cmyk) {
      c.cmyk = rgbToCmyk(rgb).join(" ");
      c._cmykAuto = true;
      writeGroup(row, "cmyk", c.cmyk);
    }
  };

  // Pasting "86 31 48 7" into one channel box spreads it across the boxes from there on.
  if (el.dataset.ch != null) {
    const parts = splitNums(el.value);
    if (parts.length > 1) {
      const boxes = [...row.querySelectorAll(`[data-c="${field}"]`)];
      const start = Number(el.dataset.ch);
      parts.slice(0, boxes.length - start).forEach((p, k) => (boxes[start + k].value = p));
      boxes[Math.min(boxes.length - 1, start + parts.length - 1)].focus();
    }
  }
  const value = el.dataset.ch != null ? readGroup(row, field) : el.value;

  if (["pick", "hex", "rgb"].includes(field)) c._hexFromCmyk = false;
  if (field === "pick") fill(hexToRgb(el.value));
  else if (field === "hex") {
    c.hex = el.value.trim();
    const v = normHex(el.value);
    if (v) {
      c.hex = v;
      fill(hexToRgb(v), { hex: false });
    }
  } else if (field === "rgb") {
    c.rgb = value;
    const rgb = parseRgb(value);
    if (rgb) fill(rgb);
  } else {
    c[field] = value;
    if (field === "cmyk") {
      c._cmykAuto = false;
      // A colour with no screen value yet (new, or still the default black) takes HEX/RGB from its CMYK.
      const cmyk = parseCmyk(value);
      if (cmyk && (c._hexFromCmyk || isUnsetBlack(c))) {
        const rgb = cmykToRgb(cmyk);
        c.hex = rgbToHex(rgb);
        c.rgb = rgb.join(" ");
        c._hexFromCmyk = true;
        row.querySelector('[data-c="hex"]').value = c.hex;
        writeGroup(row, "rgb", c.rgb);
        row.querySelector('[data-c="pick"]').value = c.hex.toLowerCase();
      }
    }
  }
}

// Merge an .ase file into the draft palette. Nothing is saved until Save is pressed.
async function importAse(file) {
  let swatches;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error("That file is over 2 MB; swatch files are usually a few KB");
    swatches = parseAse(await file.arrayBuffer());
  } catch (err) {
    return toast(err.message || "Couldn't read that .ase file");
  }
  if (!swatches.length) return toast("No colours found in that file");

  // Our own export (and many others) holds each colour twice, as "Name (CMYK)" and "Name (RGB)": pair them up.
  const byName = new Map();
  for (const sw of swatches) {
    const name = sw.name.replace(/\s*\((cmyk|rgb)\)$/i, "").slice(0, 60) || "Untitled";
    const key = name.toLowerCase();
    const entry = byName.get(key) ?? { name, rgb: null, rgbFromCmyk: false, cmyk: null, pantone: "" };
    if (sw.cmyk) {
      entry.cmyk = sw.cmyk;
      if (!entry.rgb) (entry.rgb = sw.rgb), (entry.rgbFromCmyk = true);
    } else if (!entry.rgb || entry.rgbFromCmyk) (entry.rgb = sw.rgb), (entry.rgbFromCmyk = false);
    if (sw.spot && /pantone|\b\d{3,4}\s?[CUM]\b/i.test(sw.name)) entry.pantone = sw.name.replace(/^pantone\s*/i, "").slice(0, 60);
    byName.set(key, entry);
  }

  let added = 0, updated = 0, skipped = 0;
  for (const e of byName.values()) {
    let c = draft.colours.find((x) => x.name.trim().toLowerCase() === e.name.toLowerCase());
    if (!c) {
      if (draft.colours.length >= 24) {
        skipped++;
        continue;
      }
      c = { name: e.name, role: "", hex: "#000000", rgb: "", cmyk: "", pantone: "" };
      draft.colours.push(c);
      added++;
    } else updated++;
    // An existing colour keeps its own HEX/RGB when the file only has a CMYK version of it.
    if (c.rgb === "" || !e.rgbFromCmyk || c._hexFromCmyk) {
      c.hex = rgbToHex(e.rgb);
      c.rgb = e.rgb.join(" ");
      c._hexFromCmyk = e.rgbFromCmyk;
    }
    if (e.cmyk) (c.cmyk = e.cmyk.join(" ")), (c._cmykAuto = false);
    else if (!c.cmyk || c._cmykAuto) (c.cmyk = rgbToCmyk(e.rgb).join(" ")), (c._cmykAuto = true);
    if (e.pantone) c.pantone = e.pantone;
  }
  renderColours();
  setDirty(true);
  livePreview();
  toast(
    `Imported ${added + updated} colour${added + updated === 1 ? "" : "s"}: ${added} added, ${updated} updated` +
      (skipped ? `, ${skipped} skipped (24 max)` : "") +
      ". Check them, then Save."
  );
}

function editType(el) {
  const row = el.closest(".type-row");
  const t = draft.typography[Number(row.dataset.i)];
  t[el.dataset.t] = el.dataset.t === "weight" ? Number(el.value) : el.value;
  const preview = row.querySelector(".type-preview");
  preview.style.cssText = typeStyle(t);
  preview.textContent = t.sample || "Sample";
}

async function save() {
  const btn = $("#b-save");
  btn.disabled = true;
  $("#b-status").textContent = "Saving…";
  try {
    const body = structuredClone(draft);
    body.colours.forEach((c) => (delete c._cmykAuto, delete c._hexFromCmyk));
    const res = await api(withBrand("/api/admin/brand"), { method: "PUT", token, body });
    saved = { ...res, logoUrl: saved.logoUrl };
    draft = structuredClone(saved);
    draft.colours.forEach((c) => (c._cmykAuto = false));
    dirty = false;
    render();
    applyBrandChrome(saved, "Admin");
    $("#b-status").textContent = "Saved. The library now uses these settings.";
    toast("Brand saved");
  } catch (err) {
    $("#b-status").textContent = err.message;
    btn.disabled = false;
  }
}

function setDirty(v) {
  dirty = v;
  $("#b-save").disabled = !v;
  $("#b-discard").disabled = !v;
  if (v) $("#b-status").textContent = "Unsaved changes";
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Still the placeholder black a new colour starts with, while its CMYK says otherwise. */
function isUnsetBlack(c) {
  return (c.hex || "").toUpperCase() === "#000000" && parseCmyk(c.cmyk)?.[3] !== 100;
}

function normHex(v) {
  let s = String(v).trim().replace(/^#?/, "#");
  if (/^#[0-9a-f]{3}$/i.test(s)) s = "#" + [...s.slice(1)].map((ch) => ch + ch).join("");
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : null;
}

function get(obj, path) {
  return path.split(".").reduce((o, k) => o?.[k], obj);
}

function set(obj, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

/* ------------------------------------------------------------------ */
/* Hooks for WebMCP tools (webmcp.js)                                  */
/* ------------------------------------------------------------------ */

/** True while the Brand tab has edits that are not saved yet. */
export const hasUnsavedBrandChanges = () => dirty;

/** Show settings that were changed elsewhere (e.g. by an agent tool). */
export async function reloadBrand() {
  if (!saved) return;
  saved = await fetchBrand();
  draft = structuredClone(saved);
  draft.colours.forEach((c) => (c._cmykAuto = false));
  dirty = false;
  render();
  applyBrandChrome(saved, "Admin");
}
