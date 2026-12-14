import { registerLibraryTools } from "./webmcp.js";
import { $, api, applyBrandChrome, brandId, brandReady, checkedAdminToken, clearAdminToken, contrastText, copy, esc, fetchBrand, fmtBytes, fmtDate, fmtDuration, formatName, formatTitle, getAdminToken, headlineHtml, icon, isInlineImage, KIND_LABELS, MODE_LABELS, MODE_SHORT, previewHtml, toast, USE_ON, watermarkHtml, renderBrandTabs, withBrand } from "./common.js";

const state = {
  q: "",
  category: "",
  kind: "",
  format: "",
  mode: "",
  tag: "",
  on: "", // light | dark: assets made for that background (plus "any")
  sort: "newest",
  page: 1,
  bg: "checker", // preview background; follows the Light bg / Dark bg filter
  view: "library",
  asset: "",
};
let meta = null;
let assets = [];
let pages = 1;
let reqSeq = 0;

/* ---------- URL <-> state ---------- */
function readUrl() {
  const p = new URLSearchParams(location.search);
  for (const k of ["q", "category", "kind", "format", "mode", "tag", "on", "sort", "asset"]) state[k] = p.get(k) ?? (k === "sort" ? "newest" : "");
  if (!["light", "dark"].includes(state.on)) state.on = "";
  state.bg = state.on || "checker";
  state.view = p.get("view") === "brand" ? "brand" : "library";
  // A colour link: /?green-dark (or ?colour=green-dark) opens the brand page at that colour.
  state.colour = p.get("colour") || [...p.keys()].find((k) => p.get(k) === "" && !URL_KEYS.has(k) && /^[a-z0-9-]{1,60}$/.test(k)) || "";
  if (state.colour) state.view = "brand";
}
const URL_KEYS = new Set(["brand", "view", "q", "category", "kind", "format", "mode", "tag", "on", "sort", "asset", "colour", "edit", "pick"]);
let firstBrand = "";

/** The short link for a colour: /?green-dark, with the brand only when another brand's colour has that name first. */
// Every brand's colours, loaded once, so a link can be worked out (and copied) straight away on click.
let allColours = null;
const loadAllColours = () =>
  (allColours ??= brandReady.then(({ brands }) =>
    Promise.all(brands.map((b) => api(`/api/brand?brand=${encodeURIComponent(b.id)}`).then((x) => [b.id, colourSlugs(x.colours)], () => [b.id, []])))
  ));
let colourIndex = [];
function colourLink(slug) {
  // Before every brand's colours have loaded, assume the first brand's links are short (they always are).
  const first = colourIndex.length ? colourIndex.find(([, slugs]) => slugs.includes(slug))?.[0] : brandId() === firstBrand ? brandId() : "";
  // Short when this brand is the first with that colour name (which is where a link without a brand goes).
  return `${location.origin}/?${first === brandId() ? "" : `brand=${brandId()}&`}${slug}`;
}
function writeUrl(push = false) {
  if (state.view === "brand" && state.colour) {
    const url = `${location.pathname}?${brandId() && brandId() !== firstBrand ? `brand=${brandId()}&` : ""}${state.colour}`;
    return history[push ? "pushState" : "replaceState"](null, "", url);
  }
  const p = new URLSearchParams();
  if (brandId()) p.set("brand", brandId());
  if (state.view === "brand") p.set("view", "brand");
  for (const k of ["q", "category", "kind", "format", "mode", "tag", "on", "asset"]) if (state[k]) p.set(k, state[k]);
  if (state.sort !== "newest") p.set("sort", state.sort);
  const url = `${location.pathname}${p.size ? "?" + p : ""}`;
  history[push ? "pushState" : "replaceState"](null, "", url);
}

/* ---------- Filters ---------- */
function renderFilters() {
  const cats = [{ id: "", label: "All assets", count: meta.totals.n }, ...meta.categories.filter((c) => c.count > 0)];
  $("#categories").innerHTML = cats
    .map((c) => `<button class="filter" data-category="${esc(c.id)}" aria-pressed="${state.category === c.id}">${esc(c.label)}<span class="count">${c.count}</span></button>`)
    .join("");

  const kinds = [{ kind: "", n: meta.totals.n }, ...meta.kinds.sort((a, b) => b.n - a.n)];
  $("#kinds").innerHTML = kinds
    .map((k) => `<button class="filter" data-kind="${esc(k.kind)}" aria-pressed="${state.kind === k.kind}">${esc(k.kind ? KIND_LABELS[k.kind] ?? k.kind : "Any type")}<span class="count">${k.n}</span></button>`)
    .join("");

  const formats = meta.formats ?? [];
  $("#formats-group").hidden = formats.length === 0;
  $("#formats").innerHTML = [{ ext: "", n: meta.totals.n }, ...formats]
    .map((f) => `<button class="filter" data-format="${esc(f.ext)}" aria-pressed="${state.format === f.ext}">${f.ext ? esc(formatName(f.ext) === f.ext.toUpperCase() ? formatName(f.ext) : `${formatName(f.ext)} (.${f.ext})`) : "Any format"}<span class="count">${f.n}</span></button>`)
    .join("");

  // Screen or print: always both choices (with their counts, 0 included); greyscale and mixed only if there are any.
  // No "both" option: click the chosen one again to see everything.
  const found = Object.fromEntries((meta.colourModes ?? []).map((m) => [m.mode, m.n]));
  const modes = ["cmyk", "rgb", "gray", "mixed"] // Print first, then Screen
    .filter((m) => m === "rgb" || m === "cmyk" || found[m] || state.mode === m)
    .map((m) => ({ mode: m, n: found[m] ?? 0 }));
  $("#modes-group").hidden = !Object.keys(found).length && !state.mode;
  $("#modes").innerHTML = modes
    .map(
      (m) => `<button class="filter" data-mode="${esc(m.mode)}" aria-pressed="${state.mode === m.mode}" ${m.n || state.mode === m.mode ? "" : "disabled"}
        title="${state.mode === m.mode ? "Click again to show everything" : `Only ${esc(MODE_LABELS[m.mode])} assets`}">${esc(MODE_LABELS[m.mode])}<span class="count">${m.n}</span></button>`
    )
    .join("");

  $("#tags-group").hidden = meta.tags.length === 0;
  $("#tags").innerHTML = meta.tags
    .map((t) => `<button class="tag" data-tag="${esc(t.tag)}" aria-pressed="${tagList().includes(t.tag)}">#${esc(t.tag)}</button>`)
    .join("");

  $("#stats").textContent = meta.totals.n ? `${meta.totals.n} assets · ${fmtBytes(meta.totals.bytes)}` : "";
}

function modeBadge(a) {
  if (!a.colorMode || a.colorMode === "gray") return a.colorMode === "gray" ? `<span class="badge mode-gray">Grey</span>` : "";
  return `<span class="badge mode-${esc(a.colorMode)}" title="${esc(MODE_LABELS[a.colorMode] ?? a.colorMode)}">${esc(MODE_SHORT[a.colorMode] ?? a.colorMode.toUpperCase())}</span>`;
}

/* ---------- Grid ---------- */
async function load({ append = false } = {}) {
  const seq = ++reqSeq;
  const p = new URLSearchParams({ sort: state.sort, page: String(state.page), limit: "48" });
  for (const k of ["q", "category", "kind", "format", "mode", "tag", "on"]) if (state[k]) p.set(k, state[k]);
  const data = await api(withBrand(`/api/assets?${p}`));
  if (seq !== reqSeq) return; // a newer search started
  assets = append ? [...assets, ...data.assets] : data.assets;
  pages = data.pages;
  $("#result-count").textContent = `${data.total} ${data.total === 1 ? "asset" : "assets"}`;
  renderActiveFilters();
  renderGrid();
  if (!assets.length && activeFilters().length) suggestWiderSearch(seq);
}

/* ---------- Active filters ---------- */
const FILTER_KEYS = ["q", "category", "kind", "format", "mode", "on", "tag"];
// Tags stack (state.tag is "a,b"), so each one is a filter of its own: "tag:a", "tag:b".
const tagList = () => state.tag.split(",").filter(Boolean);
const activeFilters = () => FILTER_KEYS.flatMap((k) => (k === "tag" ? tagList().map((t) => `tag:${t}`) : state[k] ? [k] : []));
const valueOf = (k) => (k.startsWith("tag:") ? k.slice(4) : state[k]);

function filterLabel(k) {
  const v = valueOf(k);
  if (k === "q") return `“${v}”`;
  if (k === "category") return meta?.categories.find((c) => c.id === v)?.label ?? v;
  if (k === "kind") return KIND_LABELS[v] ?? v;
  if (k === "format") return formatName(v);
  if (k === "mode") return MODE_LABELS[v] ?? v;
  if (k === "on") return `For ${USE_ON[v]?.toLowerCase() ?? v}`;
  return `#${v}`;
}

function renderActiveFilters() {
  const keys = activeFilters();
  $("#active-filters").innerHTML = keys.length
    ? keys.map((k) => `<button type="button" class="filter-chip" data-clear="${k}" aria-label="Remove filter ${esc(filterLabel(k))}">${esc(filterLabel(k))}<span aria-hidden="true">×</span></button>`).join("") +
      (keys.length > 1 ? `<button type="button" class="link-small" data-clear-all>Clear all</button>` : "")
    : "";
}

/** Nothing matched: say which single filter to drop, and how many assets that would show. */
async function suggestWiderSearch(seq) {
  const keys = activeFilters();
  const counts = await Promise.all(
    keys.map(async (drop) => {
      const p = new URLSearchParams({ limit: "1" });
      const rest = keys.filter((k) => k !== drop);
      for (const k of rest) if (!k.startsWith("tag:")) p.set(k, state[k]);
      const tags = rest.filter((k) => k.startsWith("tag:")).map(valueOf);
      if (tags.length) p.set("tag", tags.join(","));
      try {
        return [drop, (await api(withBrand(`/api/assets?${p}`))).total];
      } catch {
        return [drop, 0];
      }
    })
  );
  if (seq !== reqSeq) return;
  const options = counts.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const box = $("#grid .empty");
  if (!box) return;
  box.innerHTML = `<strong>Nothing matches ${keys.map((k) => esc(filterLabel(k))).join(" + ")}</strong>
    ${keys.length > 1 ? "These filters combine: an asset has to match all of them." : "Try a different search or clear the filter."}
    <div class="empty-actions">
      ${options.map(([k, n]) => `<button type="button" class="btn small" data-clear="${k}">Remove ${esc(filterLabel(k))} → ${n} ${n === 1 ? "asset" : "assets"}</button>`).join("")}
      <button type="button" class="btn small" data-clear-all>Clear all filters</button>
    </div>`;
}

function clearFilters(keys) {
  for (const k of keys) {
    if (k.startsWith("tag:")) state.tag = tagList().filter((t) => t !== k.slice(4)).join(",");
    else state[k] = "";
  }
  syncControls();
  if (keys.includes("q")) $("#q").value = "";
  state.page = 1;
  writeUrl(true);
  renderFilters();
  load();
}

function renderGrid() {
  const grid = $("#grid");
  if (!assets.length) {
    const filtered = state.q || state.category || state.kind || state.format || state.mode || state.tag;
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><strong>${filtered ? "Nothing matches" : "No assets yet"}</strong>${
      filtered ? "Try a different search or clear the filters." : 'Add the first files from the <a href="/admin.html">upload page</a>.'
    }</div>`;
  } else {
    grid.innerHTML = assets
      .map(
        (a) => `<button class="card" data-id="${esc(a.id)}">
          ${previewHtml(a, { bg: state.on || "checker" })}
          <span class="body">
            <span class="title">${esc(a.title)}</span>
            <span class="meta"><span class="badge ext-${esc(a.extension)}" title="${esc(a.extension ? formatTitle(a.extension) : a.kind)}">${esc(a.extension ? formatName(a.extension) : a.kind)}</span>${modeBadge(a)}${fmtBytes(a.sizeBytes)}${
              a.width ? ` · ${a.width}×${a.height}` : ""
            }${a.durationSeconds ? ` · ${fmtDuration(a.durationSeconds)}` : ""}${a.usesCount ? ` · uses ${a.usesCount}` : ""}</span>
          </span>
        </button>`
      )
      .join("");
  }
  $("#more").hidden = state.page >= pages;
}

/* ---------- Detail drawer ---------- */
function stageHtml(a) {
  const bg = a.kind === "video" ? "dark" : state.bg;
  if (a.kind === "video" && a.pending && !state.isAdmin && a.thumbUrl)
    return `<div class="preview stage dark"><img src="${esc(a.thumbUrl)}" alt="${esc(a.title)}">${watermarkHtml(a)}</div>`;
  if (a.kind === "video")
    return `<div class="preview stage dark"><video src="${esc(a.url)}" controls playsinline preload="metadata" ${a.thumbUrl ? `poster="${esc(a.thumbUrl)}"` : ""}></video>${watermarkHtml(a)}</div>`;
  if (a.kind === "audio") return `<div class="preview stage ${bg}"><audio src="${esc(a.url)}" controls preload="metadata"></audio>${watermarkHtml(a)}</div>`;
  if (isInlineImage(a) || a.thumbUrl)
    return `<div class="preview stage ${bg}" id="stage"><img src="${esc(isInlineImage(a) ? a.url : a.thumbUrl)}" alt="${esc(a.title)}">${watermarkHtml(a)}</div>`;
  return `<div class="stage">${previewHtml(a, { bg })}</div>`;
}

async function openAsset(id, { push = true } = {}) {
  state.bg = state.on || "checker"; // the preview starts on the background the grid is showing
  let a = assets.find((x) => x.id === id);
  if (!a) {
    try {
      a = await api(`/api/assets/${encodeURIComponent(id)}`);
    } catch {
      return closeAsset();
    }
  }
  state.asset = id;
  writeUrl(push);
  const abs = new URL(a.url, location.origin).href;
  $("#drawer-root").innerHTML = `
    <div class="drawer-backdrop" data-close></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <header>
        <span class="badge ext-${esc(a.extension)}" title="${esc(a.extension ? formatTitle(a.extension) : a.kind)}">${esc(a.extension ? formatName(a.extension) : a.kind)}</span>${modeBadge(a)}
        <h2 id="drawer-title">${esc(a.title)}</h2>
        <button class="icon-btn" data-close aria-label="Close">${icon("close", 20)}</button>
      </header>
      ${stageHtml(a)}
      <div class="content">
        ${
          a.pending
            ? `<p class="pending-note">${icon("clock", 18)}<span><strong>Pending approval.</strong> This hasn't been signed off yet, so the original can't be downloaded until it's approved. You can download a watermarked PNG to preview it.</span>${
                state.isAdmin ? `<button type="button" class="btn small" data-approve="${esc(a.id)}">Approve</button>` : ""
              }</p>`
            : ""
        }
        <div class="actions">
          ${
            !a.pending
              ? `<a class="btn primary" href="${esc(a.downloadUrl)}" download title="${esc(formatTitle(a.extension))}">${icon("download")} Download ${esc(formatName(a.extension))} · ${fmtBytes(a.sizeBytes)}</a>`
              : state.isAdmin
                ? `<button type="button" class="btn primary" data-admin-download="${esc(a.id)}" title="Only admins can download it until it's approved">${icon("download")} Download ${esc(formatName(a.extension))} · ${fmtBytes(a.sizeBytes)} (admin)</button>`
                : ""
          }
          ${
            a.pending && (isInlineImage(a) || a.thumbUrl)
              ? `<button type="button" class="btn${state.isAdmin ? "" : " primary"}" data-watermarked="${esc(a.id)}" title="A PNG with “Pending approval” across it. The original opens once it's approved.">${icon("download")} Download watermarked PNG</button>`
              : a.pending && !state.isAdmin
                ? `<button type="button" class="btn primary" disabled title="Downloads open once it's approved">${icon("clock")} Download available after approval</button>`
                : ""
          }
          <button class="btn" data-copy="${esc(abs)}">${icon("link")} Copy link</button>
          ${a.pending ? "" : `<a class="btn" href="${esc(a.url)}" target="_blank" rel="noopener">${icon("open")} Open</a>`}
          ${state.isAdmin ? `<a class="btn" href="/admin.html?edit=${encodeURIComponent(a.id)}">Edit details</a>` : ""}
          ${state.isAdmin && !a.pending ? `<button type="button" class="btn" data-mark-pending="${esc(a.id)}" title="Watermark it in the library until it's approved">Mark pending</button>` : ""}
          ${
            a.kind !== "video" && a.kind !== "audio" && (isInlineImage(a) || a.thumbUrl)
              ? `<div class="seg" role="group" aria-label="Preview background">${["checker", "light", "dark"]
                  .map((b) => `<button type="button" data-stage-bg="${b}" aria-pressed="${state.bg === b}">${b === "checker" ? "Transparent" : b[0].toUpperCase() + b.slice(1)}</button>`)
                  .join("")}</div>`
              : ""
          }
        </div>
        ${a.description ? `<p class="desc">${esc(a.description)}</p>` : ""}
        ${a.tags.length ? `<div class="tags">${a.tags.map((t) => `<a class="tag" href="/?tag=${encodeURIComponent(t)}" data-tag-link="${esc(t)}">#${esc(t)}</a>`).join("")}</div>` : ""}
        <div id="drawer-links"></div>
        <dl class="specs">
          <dt>File</dt><dd>${esc(a.fileName)}</dd>
          <dt>Type</dt><dd>${esc(a.mimeType)}</dd>
          ${a.colorMode ? `<dt>For</dt><dd><a href="/?mode=${a.colorMode}" data-mode-link="${esc(a.colorMode)}">${esc(MODE_LABELS[a.colorMode] ?? a.colorMode)}</a></dd>` : ""}
          <dt>Size</dt><dd>${fmtBytes(a.sizeBytes)}</dd>
          ${a.width ? `<dt>Dimensions</dt><dd>${a.width} × ${a.height} px</dd>` : ""}
          ${a.durationSeconds ? `<dt>Duration</dt><dd>${fmtDuration(a.durationSeconds)}</dd>` : ""}
          <dt>Category</dt><dd>${esc(meta?.categories.find((c) => c.id === a.category)?.label ?? a.category)}</dd>
          ${a.useOn ? `<dt>Use on</dt><dd>${esc(USE_ON[a.useOn] ?? a.useOn)}</dd>` : ""}
          <dt>Added</dt><dd>${fmtDate(a.createdAt)}</dd>
        </dl>
      </div>
    </aside>`;
  $("#drawer-root [data-close]:not(.drawer-backdrop)").focus();
  document.body.style.overflow = "hidden";
  renderLinks(a).catch(() => {});
}

const brandNames = {};
brandReady.then(({ brands }) => brands.forEach((b) => (brandNames[b.id] = b.name)));

/** Layouts: "Uses" (the assets it's built from) and, on any asset, "Used in" (the layouts that use it). */
async function renderLinks(a) {
  const full = a.uses ? a : await api(`/api/assets/${encodeURIComponent(a.id)}`);
  const box = $("#drawer-links");
  if (!box || state.asset !== a.id) return;
  const list = (title, items, hint) =>
    items.length
      ? `<section class="links"><h3>${title} <small>${items.length}</small></h3>${hint ? `<p class="hint">${hint}</p>` : ""}<div class="link-grid">${items
          .map(
            (x) => `<a class="link-card" href="/?asset=${encodeURIComponent(x.id)}" data-open-asset="${esc(x.id)}" title="${esc(x.title)}">
              ${previewHtml(x, { bg: "checker" })}<span>${esc(x.title)}</span><small>${esc(formatName(x.extension))}${x.useOn ? ` · ${esc(USE_ON[x.useOn])}` : ""}${
                x.brand && x.brand !== brandId() ? ` · ${esc(brandNames[x.brand] ?? x.brand)}` : ""
              }</small></a>`
          )
          .join("")}</div></section>`
      : "";
  const from = full.usesFrom
    ? `Linked on the ${esc(formatName(full.usesFrom.extension))} version, <a href="/?asset=${encodeURIComponent(full.usesFrom.id)}" data-open-asset="${esc(full.usesFrom.id)}">${esc(full.usesFrom.title)}</a>.`
    : "Everything this layout is built from. Open one to download it.";
  const empty =
    a.category === "layouts" && !(full.uses ?? []).length
      ? `<section class="links links-empty"><h3>Uses these assets</h3><p class="hint">No assets are linked to this layout yet.</p>${
          state.isAdmin ? `<a class="btn small" href="/admin.html?brand=${encodeURIComponent(a.brand ?? "")}&edit=${encodeURIComponent(a.id)}&pick=1">Link assets</a>` : ""
        }</section>`
      : "";
  box.innerHTML = empty + list("Uses these assets", full.uses ?? [], from) + list("Used in these layouts", full.usedIn ?? [], "");
}

function closeAsset({ push = true } = {}) {
  if (!state.asset && !$("#drawer-root").innerHTML) return;
  $("#drawer-root").querySelector("video")?.pause();
  $("#drawer-root").innerHTML = "";
  document.body.style.overflow = "";
  const id = state.asset;
  state.asset = "";
  if (push) writeUrl(true);
  document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.focus();
}

/* ---------- Approval ---------- */
async function setPending(id, pending, btn) {
  btn.disabled = true;
  try {
    await api(`/api/admin/assets/${encodeURIComponent(id)}`, { method: "PATCH", token: getAdminToken(), body: { pending } });
  } catch (err) {
    btn.disabled = false;
    return toast(err.message || "Couldn't change it");
  }
  toast(pending ? "Marked pending approval" : "Approved");
  const i = assets.findIndex((x) => x.id === id);
  if (i !== -1) assets[i] = { ...assets[i], pending };
  await load();
  openAsset(id, { push: false });
}

/** A PNG of a pending asset with "Pending approval" burned in: the image itself, or its preview for other formats. */
async function watermarkedDownload(id, btn) {
  const a = assets.find((x) => x.id === id) ?? (await api(`/api/assets/${encodeURIComponent(id)}`));
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Making PNG…";
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = isInlineImage(a) ? a.url : a.thumbUrl;
    await img.decode();
    let w = img.naturalWidth || 2000, h = img.naturalHeight || 2000;
    const scale = Math.min(1, 4000 / Math.max(w, h)) * (a.kind === "vector" && Math.max(w, h) < 2000 ? 2000 / Math.max(w, h) : 1);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);
    stampWatermark(ctx, w, h);
    const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    if (!blob) throw new Error("Couldn't make the PNG");
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: `${a.fileName.replace(/\.[^.]+$/, "")}-PENDING-APPROVAL.png` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    toast(err.message || "Couldn't make the PNG");
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

/** Faint repeated "PENDING APPROVAL" over the whole image, plus a solid band through the middle: hard to crop out. */
function stampWatermark(ctx, w, h) {
  const text = "PENDING APPROVAL";
  const diag = Math.hypot(w, h);
  const size = Math.max(14, Math.round(Math.min(w, h) / 9));
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 6);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Tiled, semi-transparent text everywhere.
  const small = Math.round(size * 0.45);
  ctx.font = `800 ${small}px system-ui, sans-serif`;
  const step = ctx.measureText(text).width + small * 2;
  for (let y = -diag / 2; y < diag / 2; y += small * 3.2)
    for (let x = -diag / 2 + ((y / (small * 3.2)) % 2 ? step / 2 : 0); x < diag / 2; x += step) {
      ctx.fillStyle = "rgba(255, 190, 40, .28)";
      ctx.strokeStyle = "rgba(0, 0, 0, .18)";
      ctx.lineWidth = Math.max(1, small / 20);
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    }
  // The main band.
  ctx.font = `800 ${size}px system-ui, sans-serif`;
  ctx.fillStyle = "rgba(255, 190, 40, .9)";
  ctx.fillRect(-diag, -size * 0.75, diag * 2, size * 1.5);
  ctx.fillStyle = "#1a1200";
  ctx.fillText(text, 0, size * 0.05);
  ctx.restore();
}

/** Admins can download a pending asset: fetched with the token (a plain link can't send it), then saved. */
async function adminDownload(id, btn) {
  const a = assets.find((x) => x.id === id) ?? (await api(`/api/assets/${encodeURIComponent(id)}`));
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Downloading…";
  try {
    const res = await fetch(a.downloadUrl, { headers: { Authorization: `Bearer ${getAdminToken()}` } });
    if (!res.ok) throw new Error(res.status === 403 ? "Sign in again to download it" : `Download failed (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    const link = Object.assign(document.createElement("a"), { href: url, download: a.fileName });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

/* ---------- Hero logo ---------- */
/** File name without what differs between versions of one design (matches versionStem on the server). */
const versionStem = (n) =>
  n.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/@\d+(\.\d+)?x/g, "").replace(/\b(cmyk|cymk|rgb|copy)\b/g, "").replace(/[^a-z0-9]+/g, "");

const isDarkColour = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return true;
  const n = parseInt(m[1], 16);
  return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) < 128;
};

/**
 * The brand's primary logo, large, beside the headline: the Logos asset tagged "primary", else the logo best
 * suited to the page background. Shown on the background it's meant for, with a download for each version.
 */
async function renderHeroLogo(brand) {
  const box = $("#hero-logo");
  const id = (await brandReady).id;
  const { assets } = await api(`/api/assets?brand=${encodeURIComponent(id)}&category=logos&limit=100&sort=oldest`);
  const showable = assets.filter((a) => a.thumbUrl || isInlineImage(a));
  const pageOn = isDarkColour(brand.theme?.ink) ? "dark" : "light";
  const score = (a) => (a.useOn === pageOn ? 10 : a.useOn === "any" ? 5 : 0) + (a.kind === "vector" ? 1 : 0);
  const best = (list) => [...list].sort((x, y) => score(y) - score(x))[0];

  // Every logo tagged "primary" (one per design: on-dark and on-light versions count as one, and the one
  // that suits the page wins), else the single logo that suits the page best.
  const primaries = showable.filter((a) => a.tags.includes("primary"));
  let picks;
  if (primaries.length) {
    const groups = new Map();
    for (const a of primaries) {
      const k = versionStem(a.fileName).replace(/on(dark|light)|white|richblack|black|reverse|positive|negative/g, "");
      groups.set(k, [...(groups.get(k) ?? []), a]);
    }
    picks = [...groups.values()].map(best).slice(0, 3);
  } else picks = showable.length ? [best(showable)] : [];

  $(".hero").classList.toggle("has-logo", picks.length === 1);
  $(".hero").classList.toggle("has-logos", picks.length > 1);
  if (!picks.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const order = ["svg", "ai", "eps", "pdf", "png", "jpg", "jpeg", "webp"];
  const rank = (e) => (order.includes(e) ? order.indexOf(e) : 99);
  const shape = (a) => (/landscape|horizontal|wide/i.test(a.fileName) ? "Landscape" : /portrait|stack|vertical/i.test(a.fileName) ? "Portrait" : "");
  const named = picks.map(shape);
  box.innerHTML = picks
    .map((pick, i) => {
      const stem = versionStem(pick.fileName);
      const versions = assets
        .filter((a) => versionStem(a.fileName) === stem && !a.pending)
        .sort((x, y) => rank(x.extension) - rank(y.extension) || x.sizeBytes - y.sizeBytes);
      const src = pick.kind === "vector" && isInlineImage(pick) ? pick.url : pick.thumbUrl || pick.url;
      const bg = pick.useOn === "dark" ? "dark" : pick.useOn === "light" ? "light" : "any";
      // Unnamed shape beside a named landscape one: it's the portrait (stacked) logo.
      const label = named[i] || (picks.length > 1 && named.includes("Landscape") ? "Portrait" : "");
      const title = pick.tags.includes("primary") ? (label ? `Primary logo · ${label}` : "Primary logo") : "Logo";
      return `<div class="hero-logo-item">
        <a class="hero-logo-art ${bg}" href="/?asset=${encodeURIComponent(pick.id)}" data-open-asset="${esc(pick.id)}" title="${esc(pick.title)}">
          <img src="${esc(src)}" alt="${esc(brand.name)} ${esc(label.toLowerCase() || "logo")}${label ? " logo" : ""}">${watermarkHtml(pick)}
        </a>
        <figcaption>
          <span class="hero-logo-label">${esc(title)}${pick.useOn === "dark" ? " · dark backgrounds" : pick.useOn === "light" ? " · light backgrounds" : ""}</span>
          <span class="hero-logo-downloads">${versions
            .map(
              (v) =>
                `<a class="btn small" href="${esc(v.downloadUrl)}" download title="${esc(formatTitle(v.extension))} · ${esc(v.fileName)} · ${fmtBytes(v.sizeBytes)}">${icon("download")} ${esc(
                  formatName(v.extension)
                )}</a>`
            )
            .join("")}</span>
        </figcaption>
      </div>`;
    })
    .join("");
  // Side by side at one height: each panel's width follows its logo's shape.
  box.querySelectorAll(".hero-logo-item").forEach((item) => {
    const img = item.querySelector("img");
    const fit = () => img.naturalWidth && (item.style.flexGrow = String(Math.min(4, Math.max(0.8, img.naturalWidth / img.naturalHeight))));
    img.complete ? fit() : img.addEventListener("load", fit, { once: true });
  });
  box.hidden = false;
}

/* ---------- Brand basics ---------- */
async function renderBrand() {
  const brand = await fetchBrand();
  applyBrandChrome(brand);
  document.querySelectorAll("[data-swatches]").forEach((a) => (a.href = withBrand(`/api/brand/swatches.ase${a.dataset.swatches ? `?model=${a.dataset.swatches}` : ""}`)));
  const empty = brand.colours.length + brand.typography.length === 0;
  $("#brand-empty").hidden = !empty;
  $("#brand-view").classList.toggle("is-empty", empty);
  $("#headline").innerHTML = headlineHtml(brand.headline, brand.highlight);
  $("#tagline").textContent = brand.tagline;
  renderHeroLogo(brand).catch(() => {});
  currentColours = brand.colours;
  loadAllColours().then((list) => (colourIndex = list));
  const slugs = colourSlugs(brand.colours);
  $("#swatches").innerHTML = brand.colours
    .map(
      (c, i) => `<div class="swatch" id="colour-${slugs[i]}" data-colour="${slugs[i]}" tabindex="-1">
        <div class="chip" style="background:${esc(c.hex)};color:${contrastText(c.hex)}">${esc(c.role)}</div>
        <div class="info">
          <span class="swatch-head"><strong>${esc(c.name)}</strong><button type="button" class="swatch-share" data-share-colour="${slugs[i]}" title="Copy a link to this colour (/?${slugs[i]})" aria-label="Copy a link to ${esc(c.name)}">${icon("link", 15)}</button></span>
          ${[["HEX", c.hex], ["RGB", c.rgb], ["CMYK", c.cmyk], ["Pantone", c.pantone]]
            .filter(([, v]) => v)
            .map(([k, v]) => `<span class="code"><span>${k}</span><button data-copy="${esc(v)}" title="Copy ${k}">${esc(v)}</button></span>`)
            .join("")}
        </div>
      </div>`
    )
    .join("");
  $("#typography").innerHTML = brand.typography
    .map(
      (t) => `<div class="type-specimen">
        <span class="label">${esc(t.role)} · ${esc(t.label || t.family)}${t.weights ? ` · ${esc(t.weights)}` : ""}</span>
        <span class="sample" style="font-family:'${esc(t.family)}', var(--font-body);font-weight:${Number(t.weight) || 400}">${esc(t.sample)}</span>
      </div>`
    )
    .join("");
}

let currentColours = [];

/** URL names for colours: "STL Green Dark" → "green-dark" (a short capitals prefix like STL is dropped). Unique per brand. */
function colourSlugs(colours) {
  const seen = new Map();
  return colours.map((c) => {
    const words = String(c.name || c.hex || "colour").split(/[\s_-]+/).filter(Boolean);
    if (words.length > 1 && /^[A-Z0-9&]{2,4}$/.test(words[0])) words.shift();
    let slug = words.join("-").toLowerCase().replace(/[^a-z0-9-]+/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "") || "colour";
    const n = (seen.get(slug) ?? 0) + 1;
    seen.set(slug, n);
    return n > 1 ? `${slug}-${n}` : slug;
  });
}

/** Scroll to the linked colour and highlight it; if this brand hasn't got it, look in the others. */
async function focusColour() {
  if (!state.colour) return;
  const index = await loadAllColours(); // [brandId, slugs] in tab order
  colourIndex = index;
  const has = (id) => index.find(([b]) => b === id)?.[1].includes(state.colour);
  // No brand in the link: the first brand (in tab order) with that colour, so a link means the same for everyone.
  // With a brand: that brand, or else wherever the colour is.
  const linkedBrand = new URLSearchParams(location.search).has("brand");
  const target = linkedBrand && has(brandId()) ? brandId() : index.find(([, slugs]) => slugs.includes(state.colour))?.[0];
  if (!target) {
    toast(`No colour called “${state.colour}”`);
    state.colour = "";
    return writeUrl();
  }
  if (target !== brandId()) return location.replace(`/?brand=${target}&${state.colour}`);
  const el = document.getElementById(`colour-${state.colour}`);
  if (!el) return;
  document.querySelectorAll(".swatch.is-target").forEach((x) => x.classList.remove("is-target"));
  el.classList.add("is-target");
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.focus({ preventScroll: true });
}

function showView() {
  $("#library-view").hidden = state.view !== "library";
  $("#brand-view").hidden = state.view !== "brand";
  $("#search-wrap").hidden = state.view !== "library";
  document.querySelectorAll(".nav a[data-view]").forEach((a) => {
    a.toggleAttribute("aria-current", a.dataset.view === state.view);
    if (a.dataset.view === state.view) a.setAttribute("aria-current", "page");
  });
  // Admin bar: the action for this page comes first and is highlighted.
  document.querySelectorAll("#admin-bar [data-bar-for]").forEach((a) => {
    const here = a.dataset.barFor === state.view;
    a.classList.toggle("is-primary", here);
    a.style.order = here ? "0" : "1";
  });
}

/* ---------- Events ---------- */
function setFilter(key, value) {
  if (key === "mode" && state.mode === value) value = ""; // Screen / Print: click again to clear
  if (key === "tag") {
    // Clicking a tag adds it to the stack; clicking it again takes it off.
    const list = tagList();
    state.tag = (list.includes(value) ? list.filter((t) => t !== value) : [...list, value]).join(",");
  } else state[key] = value;
  state.page = 1;
  writeUrl(true);
  renderFilters();
  load();
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a");
  if (!t) return;
  if (t.dataset.category !== undefined) return setFilter("category", t.dataset.category);
  if (t.dataset.kind !== undefined) return setFilter("kind", t.dataset.kind);
  if (t.dataset.tag !== undefined) return setFilter("tag", t.dataset.tag);
  if (t.dataset.clear) return clearFilters([t.dataset.clear]);
  if (t.hasAttribute("data-clear-all")) return clearFilters(FILTER_KEYS);
  if (t.dataset.format !== undefined) return setFilter("format", t.dataset.format);
  if (t.dataset.mode !== undefined) return setFilter("mode", t.dataset.mode);
  if (t.dataset.modeLink) {
    e.preventDefault();
    closeAsset({ push: false });
    return setFilter("mode", t.dataset.modeLink);
  }
  if (t.dataset.tagLink) {
    e.preventDefault();
    closeAsset({ push: false });
    state.q = ""; // a tag from an asset shows everything with that tag, not just the current search
    $("#q").value = "";
    state.tag = ""; // …and starts a fresh tag stack with it
    return setFilter("tag", t.dataset.tagLink);
  }
  if (t.classList.contains("card")) return openAsset(t.dataset.id);
  if (t.dataset.openAsset) {
    e.preventDefault();
    return openAsset(t.dataset.openAsset);
  }
  if (t.dataset.watermarked) return watermarkedDownload(t.dataset.watermarked, t);
  if (t.dataset.shareColour) {
    state.colour = t.dataset.shareColour;
    writeUrl(true);
    focusColour();
    return copy(colourLink(t.dataset.shareColour), "Link to this colour copied");
  }
  if (t.dataset.adminDownload) return adminDownload(t.dataset.adminDownload, t);
  if (t.dataset.approve || t.dataset.markPending) return setPending(t.dataset.approve || t.dataset.markPending, !t.dataset.approve, t);
  if (t.hasAttribute("data-close")) return closeAsset();
  if (t.dataset.copy) return copy(t.dataset.copy);
  if (t.dataset.bg) return setOn(t.dataset.bg);
  if (t.dataset.stageBg) {
    setBg(t.dataset.stageBg);
    const stage = $("#stage");
    if (stage) stage.className = `preview stage ${state.bg}`;
    document.querySelectorAll("[data-stage-bg]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.stageBg === state.bg));
  }
  if (t.dataset.view) {
    e.preventDefault();
    state.view = t.dataset.view;
    state.colour = "";
    document.querySelectorAll(".swatch.is-target").forEach((x) => x.classList.remove("is-target"));
    writeUrl(true);
    showView();
  }
});

$("#drawer-root").addEventListener("click", (e) => {
  if (e.target.classList.contains("drawer-backdrop")) closeAsset();
});

// Grid toolbar: All / Light bg / Dark bg. Light and Dark filter to assets made for that background
// (and ones that bring their own) and show them on it.
function setOn(bg) {
  state.on = bg === "light" || bg === "dark" ? bg : "";
  state.bg = state.on || "checker";
  state.page = 1;
  syncControls();
  writeUrl(true);
  renderActiveFilters();
  load();
}

// The drawer's Transparent / Light / Dark: just the preview behind that one asset.
function setBg(bg) {
  state.bg = bg;
}

let searchTimer;
$("#q").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value.trim();
    state.page = 1;
    writeUrl();
    load();
  }, 200);
});

$("#sort").addEventListener("change", (e) => {
  state.sort = e.target.value;
  state.page = 1;
  writeUrl();
  load();
});

$("#more").addEventListener("click", () => {
  state.page++;
  load({ append: true });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.asset) closeAsset();
  if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
    e.preventDefault();
    $("#q").focus();
  }
});

window.addEventListener("popstate", () => {
  readUrl();
  syncControls();
  showView();
  renderFilters();
  load();
  state.asset ? openAsset(state.asset, { push: false }) : closeAsset({ push: false });
});

function syncControls() {
  $("#q").value = state.q;
  $("#sort").value = state.sort;
  document.querySelectorAll("#bg-toggle button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.bg === (state.on || "checker")));
}

/* ---------- Boot ---------- */
$("#search-icon").outerHTML = icon("search", 20);
registerLibraryTools(); // read-only WebMCP tools for AI agents, where the browser supports it
showAdminControls();

/** When signed in (in any tab), show the edit bar and the Edit brand button. */
async function showAdminControls() {
  const signedIn = Boolean(await checkedAdminToken());
  document.querySelectorAll("[data-admin-only]").forEach((el) => (el.hidden = !signedIn));
  document.body.classList.toggle("has-admin-bar", signedIn);
  // Drawer: link each asset to its edit form on the admin page.
  state.isAdmin = signedIn;
}

$("#admin-signout").addEventListener("click", () => {
  clearAdminToken();
  showAdminControls();
});
readUrl();
syncControls();
showView();
firstBrand = (await brandReady).brands[0]?.id ?? "";
const colourWithoutBrand = state.colour && !new URLSearchParams(location.search).has("brand");
if (!colourWithoutBrand) writeUrl(); // put ?brand= in the address bar so the link can be shared
// A tab keeps you on the same page (assets or brand basics) and drops the filters, which belong to the old brand.
renderBrandTabs({ hrefFor: (id) => `/?brand=${id}${state.view === "brand" ? "&view=brand" : ""}` });
renderBrand()
  .then(focusColour)
  .then(() => colourWithoutBrand && state.colour && writeUrl())
  .catch(() => {});
meta = await api(withBrand("/api/meta"));
renderFilters();
await load();
if (state.asset) openAsset(state.asset, { push: false });
