import { $, api, brandId, brandReady, clearAdminToken, esc, fmtBytes, fmtDate, formatName, getAdminToken, MODE_LABELS, previewHtml, renderBrandTabs, setAdminToken, toast, guessUseOn, USE_ON, USE_ON_SHORT, useOnFromImage, withBrand } from "./common.js";
import { fingerprint } from "./fingerprint.js";
import { hasUnsavedBrandChanges, initBrandEditor, reloadBrand } from "./brand-editor.js";
import { modelContext, registerAdminTools, unregisterAll } from "./webmcp.js";
import { epsPreview } from "./eps-preview.js";
import { pdfThumb } from "./pdf-thumb.js";
import { loadTags, onTagsChange, savedTags, tagPicker } from "./tag-picker.js";

let defaultTags = null; // tag picker for the whole batch
let editTags = null; // tag picker in the edit dialog

const PARALLEL_PARTS = 4; // chunks in flight per file
const PART_RETRIES = 4;

let token = getAdminToken();
let meta = null;
const queue = []; // { id, file, title, category, tags, status, progress, thumb, dims, assetId, xhrs:Set, cancelled }
let running = false;

/* ------------------------------------------------------------------ */
/* Sign-in                                                             */
/* ------------------------------------------------------------------ */

async function checkToken(t) {
  try {
    await api("/api/admin/check", { token: t });
    return true;
  } catch {
    return false;
  }
}

$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const t = $("#token").value.trim();
  if (await checkToken(t)) {
    token = t;
    setAdminToken(t);
    boot();
  } else {
    $("#login-error").textContent = "That token was not accepted.";
    $("#login-error").hidden = false;
  }
});

$("#sign-out").addEventListener("click", () => {
  unregisterAll();
  clearAdminToken();
  location.reload();
});

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

const dz = $("#dropzone");
dz.addEventListener("click", () => $("#file-input").click());
dz.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), $("#file-input").click()));
dz.addEventListener("dragover", (e) => (e.preventDefault(), dz.classList.add("over")));
dz.addEventListener("dragleave", () => dz.classList.remove("over"));
dz.addEventListener("drop", (e) => {
  e.preventDefault();
  dz.classList.remove("over");
  addFiles(e.dataTransfer.files);
});
$("#file-input").addEventListener("change", (e) => {
  addFiles(e.target.files);
  e.target.value = "";
});
// Keep the tab from navigating away if a file is dropped outside the zone.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

function addFiles(list) {
  const probes = [];
  for (const file of list) {
    if (file.size === 0) continue;
    if (meta && file.size > meta.maxUploadBytes) {
      toast(`${file.name} is over the ${fmtBytes(meta.maxUploadBytes)} limit`);
      continue;
    }
    const item = {
      id: crypto.randomUUID(),
      file,
      title: titleFromName(file.name),
      category: $("#default-category").value,
      tags: defaultTags?.value ?? [],
      useOn: guessUseOn(file.name), // refined from the thumbnail once it loads, unless chosen by hand
      useOnGuessed: true,
      description: "",
      status: "queued",
      progress: 0,
      xhrs: new Set(),
    };
    queue.push(item);
    probes.push(probe(item).then(() => renderItem(item)));
  }
  renderQueue();
  // Files with no picture of their own (e.g. an .ai saved without PDF compatibility) borrow one from a
  // same-named image in this batch: logo_CMYK.ai + logo_RGB.png.
  Promise.all(probes).then(() => queue.forEach((i) => i.status === "queued" && borrowFromBatch(i)));
  checkDuplicates(queue.filter((i) => i.status === "queued" && !i.checked));
}

function titleFromName(n) {
  const b = n.replace(/\.[^.]+$/, "").replace(/[_\-]+/g, " ").trim();
  return b ? b[0].toUpperCase() + b.slice(1) : n;
}

function renderQueue() {
  $("#queue").innerHTML = queue.map((i) => `<div class="qitem" id="q-${i.id}"></div>`).join("");
  queue.forEach(renderItem);
  $("#queue-actions").hidden = queue.length === 0;
  const dupes = queue.filter((i) => i.status === "duplicate").length;
  $("#remove-dupes").hidden = dupes < 2;
  $("#remove-dupes").textContent = `Remove ${dupes} duplicates`;
  $("#start").disabled = running || !queue.some((i) => i.status === "queued" || i.status === "error");
}

function renderItem(item) {
  const el = document.getElementById(`q-${item.id}`);
  if (!el) return;
  const editable = item.status === "queued" || item.status === "error";
  const ext = item.file.name.split(".").pop().toLowerCase();
  const previewSrc = item.thumbUrl || null;
  el.className = `qitem ${item.status === "done" ? "done" : ""} ${item.status === "error" ? "error" : ""}`;
  item.picker?.destroy();
  el.innerHTML = `
    ${
      previewSrc
        ? `<div class="preview checker"><img src="${previewSrc}" alt=""></div>`
        : previewHtml({ kind: "other", extension: ext, sizeBytes: item.file.size }, { bg: "dark" })
    }
    <div>
      <div class="fields">
        <input class="input" aria-label="Title" data-f="title" value="${esc(item.title)}" ${editable ? "" : "disabled"}>
        <select class="input" aria-label="Category" data-f="category" ${editable ? "" : "disabled"}>
          <option value="">Auto-detect</option>
          ${meta.categories.map((c) => `<option value="${c.id}" ${c.id === item.category ? "selected" : ""}>${esc(c.label)}</option>`).join("")}
        </select>
        <div class="q-tags" aria-label="Tags"></div>
        ${useOnControl(item, editable)}
      </div>
      ${dupeHtml(item)}
      <div class="status">
        <span>${esc(item.file.name)} · ${fmtBytes(item.file.size)}${item.dims?.width ? ` · ${item.dims.width}×${item.dims.height}` : ""}</span>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(item.progress * 100)}"><div style="width:${item.progress * 100}%"></div></div>
        <span data-status>${esc(statusText(item))}</span>
      </div>
    </div>
    <div>
      ${
        item.status === "uploading"
          ? `<button class="btn small" data-cancel="${item.id}">Cancel</button>`
          : item.status === "done"
          ? `<a class="btn small" href="/?asset=${item.assetId}">View</a>`
          : `<button class="btn small danger" data-remove="${item.id}">Remove</button>`
      }
    </div>`;
  // No guess from the name: look at the picture.
  const img = el.querySelector(".preview img");
  if (img && editable && !item.useOn) {
    const fromImage = () => {
      if (item.useOn) return;
      try {
        item.useOn = useOnFromImage(img);
      } catch {
        return;
      }
      if (item.useOn) el.querySelector(".use-on").outerHTML = useOnControl(item, true);
    };
    img.complete && img.naturalWidth ? fromImage() : img.addEventListener("load", fromImage, { once: true });
  }
  item.picker = tagPicker(el.querySelector(".q-tags"), { token, value: item.tags, disabled: !editable, placeholder: "Tags…", onChange: (t) => (item.tags = t) });
}

/** Light / Dark / Any background, as one-of-three buttons. A guess is marked until it's confirmed or changed. */
function useOnControl(item, editable) {
  const guessed = item.useOn && item.useOnGuessed;
  return `<div class="seg use-on${guessed ? " guessed" : ""}" role="radiogroup" aria-label="Use on" title="${guessed ? "Guessed from the file. Click to confirm or change." : "Which background this is made for"}">
    ${Object.keys(USE_ON)
      .map((v) => `<button type="button" role="radio" data-use-on="${v}" aria-checked="${item.useOn === v}" aria-pressed="${item.useOn === v}" title="${USE_ON[v]}" ${editable ? "" : "disabled"}>${USE_ON_SHORT[v]}</button>`)
      .join("")}
  </div>`;
}

function statusText(i) {
  if (i.status === "uploading") return `${Math.round(i.progress * 100)}%${i.rate ? ` · ${fmtBytes(i.rate)}/s` : ""}`;
  if (i.status === "done") {
    const r = i.result;
    const bits = [r && meta.categories.find((c) => c.id === r.category)?.label, r?.colorMode && MODE_LABELS[r.colorMode]].filter(Boolean);
    return `Uploaded${bits.length ? " · " + bits.join(" · ") : ""}`;
  }
  if (i.status === "error") return i.error || "Failed";
  if (i.status === "cancelled") return "Cancelled";
  if (i.status === "duplicate") return "Duplicate · won't be uploaded";
  return i.note ? `Ready · ${i.note}` : "Ready";
}

function updateProgress(item) {
  const el = document.getElementById(`q-${item.id}`);
  if (!el) return;
  const bar = el.querySelector(".progress");
  bar.firstElementChild.style.width = `${item.progress * 100}%`;
  bar.setAttribute("aria-valuenow", Math.round(item.progress * 100));
  el.querySelector("[data-status]").textContent = statusText(item);
}

$("#queue").addEventListener("input", (e) => {
  const f = e.target.dataset.f;
  if (!f) return;
  const item = queue.find((i) => `q-${i.id}` === e.target.closest(".qitem").id);
  if (item) item[f] = e.target.value;
});

$("#queue").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.keepDupe) {
    const item = queue.find((i) => i.id === b.dataset.keepDupe);
    if (item) (item.status = "queued"), (item.keptDupe = true), renderItem(item), renderQueue();
    return;
  }
  if (b.dataset.useOn) {
    const item = queue.find((i) => `q-${i.id}` === b.closest(".qitem").id);
    if (!item) return;
    item.useOn = item.useOn === b.dataset.useOn && !item.useOnGuessed ? "" : b.dataset.useOn; // click again to clear
    item.useOnGuessed = false;
    b.closest(".use-on").outerHTML = useOnControl(item, true);
    return;
  }
  if (b.dataset.remove) {
    const idx = queue.findIndex((i) => i.id === b.dataset.remove);
    if (idx > -1) {
      if (queue[idx].thumbUrl) URL.revokeObjectURL(queue[idx].thumbUrl);
      (queue[idx].picker?.destroy(), queue.splice(idx, 1));
    }
    renderQueue();
  }
  if (b.dataset.cancel) {
    const item = queue.find((i) => i.id === b.dataset.cancel);
    if (item) await cancel(item);
  }
});

$("#clear-done").addEventListener("click", () => {
  for (let i = queue.length - 1; i >= 0; i--) if (["done", "cancelled"].includes(queue[i].status)) (queue[i].picker?.destroy(), queue.splice(i, 1));
  renderQueue();
});

$("#start").addEventListener("click", runQueue);
$("#remove-dupes").addEventListener("click", () => {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].status === "duplicate") (queue[i].picker?.destroy(), queue.splice(i, 1));
  renderQueue();
});

window.addEventListener("beforeunload", (e) => {
  if (running) e.preventDefault();
});

/* ------------------------------------------------------------------ */
/* Upload                                                              */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Duplicates: fingerprint each file and look for it in the library    */
/* ------------------------------------------------------------------ */

function checkDuplicates(items) {
  if (!items.length) return;
  const run = (async () => {
    // One at a time: a full fingerprint reads the file into memory.
    for (const item of items) {
      item.checking = true;
      renderItem(item);
      try {
        item.hash = await fingerprint(item.file);
      } catch {
        item.hash = null; // unreadable: fall back to name + size on the server
      }
    }
    let matches = {};
    try {
      matches = (
        await api("/api/admin/assets/duplicates", {
          method: "POST",
          token,
          body: { files: items.map((i) => ({ key: i.id, hash: i.hash, name: i.file.name, size: i.file.size })) },
        })
      ).matches;
    } catch (err) {
      toast(`Couldn't check for duplicates: ${err.message}`);
    }
    for (const item of items) {
      item.checking = false;
      item.dupes = matches[item.id] ?? [];
      // The same file twice in this queue: the later copy is the duplicate.
      // Only copies still to be uploaded count (uploaded ones show up as library matches); library matches win.
      const twin =
        !item.dupes.length &&
        item.hash &&
        queue.find((o) => o !== item && o.hash === item.hash && queue.indexOf(o) < queue.indexOf(item) && ["queued", "uploading", "error"].includes(o.status));
      item.twin = twin ? twin.file.name : null;
      if ((item.dupes.length || item.twin) && item.status === "queued") item.status = "duplicate";
      renderItem(item);
    }
    renderQueue();
  })();
  items.forEach((i) => (i.checked = run));
}

function dupeHtml(item) {
  if (item.checking) return `<div class="dupe checking">Checking for duplicates…</div>`;
  if (item.status !== "duplicate" && !item.keptDupe) return "";
  const certain = item.twin || item.dupes?.some((d) => d.match === "same file");
  const where = item.twin
    ? `the same file as <strong>${esc(item.twin)}</strong> in this upload`
    : item.dupes
        .slice(0, 3)
        .map(
          (d) =>
            `<a href="/?brand=${esc(d.brand)}&asset=${esc(d.id)}" target="_blank" rel="noopener">${esc(d.title)}</a> <small>(${esc(brandList.find((b) => b.id === d.brand)?.name ?? d.brand)}${
              d.match === "same file" ? "" : ", same name and size"
            })</small>`
        )
        .join(", ");
  if (item.keptDupe) return `<div class="dupe kept">Uploading anyway: ${certain ? "identical to" : "looks like"} ${where}</div>`;
  return `<div class="dupe" role="alert"><span>${certain ? "Already in the library" : "Possibly already in the library"}: ${where}</span>
    <button type="button" class="btn small" data-keep-dupe="${item.id}">Upload anyway</button>
    <button type="button" class="btn small danger" data-remove="${item.id}">Remove</button></div>`;
}

async function runQueue() {
  if (running) return;
  running = true;
  renderQueue();
  // Don't start before the duplicate check has had its say.
  await Promise.all(queue.map((i) => i.checked).filter(Boolean));
  for (const item of queue) {
    if (item.status !== "queued" && item.status !== "error") continue;
    try {
      await uploadOne(item);
    } catch (err) {
      if (item.status !== "cancelled") {
        item.status = "error";
        item.error = err.message;
        console.error(err);
        // Drop the half-finished upload so a retry starts clean.
        if (item.assetId) api(`/api/admin/uploads/${item.assetId}`, { method: "DELETE", token }).catch(() => {});
        item.assetId = null;
      }
    }
    renderItem(item);
  }
  running = false;
  renderQueue();
  loadManage();
}

async function uploadOne(item) {
  item.status = "uploading";
  item.cancelled = false;
  item.progress = 0;
  item.error = "";
  renderItem(item);

  const { file } = item;
  const init = await api("/api/admin/uploads", {
    method: "POST",
    token,
    body: {
      fileName: file.name,
      mimeType: file.type,
      size: file.size,
      title: item.title,
      category: item.category || undefined,
      tags: item.tags,
      width: item.dims?.width,
      height: item.dims?.height,
      durationSeconds: item.dims?.duration,
      brand: brandId(),
      useOn: item.useOn || null,
      hash: item.hash || undefined,
      pending: $("#default-pending").checked,
    },
  });
  item.assetId = init.id;

  const loaded = new Map(); // partNumber -> bytes sent
  const parts = [];
  const pending = Array.from({ length: init.partCount }, (_, i) => i + 1);
  const started = performance.now();

  const tick = () => {
    const sent = [...loaded.values()].reduce((a, b) => a + b, 0);
    item.progress = Math.min(0.999, sent / file.size);
    item.rate = sent / ((performance.now() - started) / 1000);
    updateProgress(item);
  };

  async function worker() {
    while (pending.length && !item.cancelled) {
      const n = pending.shift();
      const blob = file.slice((n - 1) * init.partSize, n * init.partSize);
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await putPart(item, `/api/admin/uploads/${init.id}/parts/${n}`, blob, (b) => {
            loaded.set(n, b);
            tick();
          });
          parts.push(res);
          loaded.set(n, blob.size);
          tick();
          break;
        } catch (err) {
          if (item.cancelled || attempt >= PART_RETRIES || err.status === 401 || err.status === 404) throw err;
          loaded.set(n, 0);
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, init.partCount) }, worker));
  if (item.cancelled) throw new Error("Cancelled");

  item.result = await api(`/api/admin/uploads/${init.id}/complete`, { method: "POST", token, body: { parts } });

  if (!item.thumbBlob) await borrowFromLibrary(item);
  if (item.thumbBlob) {
    try {
      await api(`/api/admin/assets/${init.id}/thumbnail`, { method: "PUT", token, body: item.thumbBlob, headers: { "Content-Type": item.thumbBlob.type } });
    } catch (e) {
      console.warn("Thumbnail upload failed", e);
    }
  }
  item.progress = 1;
  item.status = "done";
}

function putPart(item, url, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    item.xhrs.add(xhr);
    xhr.open("PUT", url);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      item.xhrs.delete(xhr);
      if (xhr.status >= 200 && xhr.status < 300) return resolve(JSON.parse(xhr.responseText));
      let msg = `Upload failed (${xhr.status})`;
      try {
        msg = JSON.parse(xhr.responseText).error || msg;
      } catch {}
      const err = new Error(msg);
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => (item.xhrs.delete(xhr), reject(new Error("Network error")));
    xhr.onabort = () => (item.xhrs.delete(xhr), reject(new Error("Cancelled")));
    xhr.send(blob);
  });
}

async function cancel(item) {
  item.cancelled = true;
  item.status = "cancelled";
  item.xhrs.forEach((x) => x.abort());
  if (item.assetId) {
    try {
      await api(`/api/admin/uploads/${item.assetId}`, { method: "DELETE", token });
    } catch {}
  }
  renderItem(item);
}

/* ------------------------------------------------------------------ */
/* Probing: dimensions, duration and a thumbnail, made in the browser  */
/* ------------------------------------------------------------------ */

const THUMB_MAX = 800;
const PDF_LIKE = ["ai", "pdf"];
const MAX_PDF_RENDER = 300 * 1024 * 1024; // larger files get a preview later via Edit → Make preview
const BORROWS = ["ai", "eps", "epsf", "pdf", "psd", "indd", "tif", "tiff"];

/** "Logo_CMYK.ai" and "logo-rgb.png" → "logo": the name without extension, colour-mode words and separators. */
function pairKey(name) {
  return name
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .replace(/(^|[-_ .])(cmyk|rgb|srgb|print|screen|web|digital|hi-?res|lo-?res)(?=$|[-_ .])/g, "$1")
    .replace(/[-_ .]+/g, " ")
    .trim();
}

function borrowFromBatch(item) {
  if (item.thumbBlob || !BORROWS.includes(extOf(item.file.name))) return;
  const key = pairKey(item.file.name);
  const twin = queue.find((o) => o !== item && o.thumbBlob && /^image\/(png|jpeg|webp|svg\+xml)$/.test(o.file.type) && pairKey(o.file.name) === key);
  if (!twin) return;
  item.thumbBlob = twin.thumbBlob;
  item.thumbUrl = URL.createObjectURL(twin.thumbBlob);
  item.note = `Preview borrowed from ${twin.file.name}.`;
  renderItem(item);
}

/** Same idea, against images already in the library. */
async function borrowFromLibrary(item) {
  if (item.thumbBlob || !BORROWS.includes(extOf(item.file.name))) return;
  const key = pairKey(item.file.name);
  try {
    const { assets } = await api(withBrand(`/api/assets?${new URLSearchParams({ q: key.split(" ")[0], kind: "image", limit: "100" })}`));
    const vectors = await api(withBrand(`/api/assets?${new URLSearchParams({ q: key.split(" ")[0], format: "svg", limit: "50" })}`));
    const twin = [...assets, ...vectors.assets].find((a) => pairKey(a.fileName) === key && (a.thumbUrl || /^(png|jpe?g|webp|svg)$/.test(a.extension)));
    if (!twin) return;
    const res = await fetch(twin.thumbUrl ?? twin.url);
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob.type === "image/svg+xml" ? await rasterSvg(blob) : blob);
    item.thumbBlob = await drawThumb(bmp, bmp.width, bmp.height);
    bmp.close();
    item.thumbUrl = URL.createObjectURL(item.thumbBlob);
    item.note = `Preview borrowed from ${twin.fileName}.`;
    renderItem(item);
  } catch (e) {
    console.info("No library twin for", item.file.name, e?.message);
  }
}

async function rasterSvg(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || THUMB_MAX, h = img.naturalHeight || THUMB_MAX;
    const s = THUMB_MAX / Math.max(w, h);
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * s), height: Math.round(h * s) });
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function extOf(name) {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i + 1).toLowerCase();
}
const NO_AI_PREVIEW = "Couldn't draw this file. In Illustrator, save it again with \"Create PDF Compatible File\" ticked, or upload a PNG with the same name.";
const NO_EPS_PREVIEW = "This EPS has no built-in preview, so it shows as a file icon. In Illustrator, save it again with Preview: TIFF (8-bit colour).";

async function probe(item) {
  const f = item.file;
  const ext = f.name.split(".").pop().toLowerCase();
  try {
    if (ext === "svg" || f.type === "image/svg+xml") {
      item.dims = svgDims(await f.text());
      item.thumbUrl = URL.createObjectURL(f);
    } else if (/^image\/(png|jpeg|webp|gif|avif)$/.test(f.type)) {
      const bmp = await createImageBitmap(f);
      item.dims = { width: bmp.width, height: bmp.height };
      item.thumbBlob = await drawThumb(bmp, bmp.width, bmp.height);
      bmp.close();
    } else if (ext === "eps" || ext === "epsf") {
      const p = await epsPreview(async (o, l) => new Uint8Array(await f.slice(o, o + l).arrayBuffer()), f.size);
      if (p) item.thumbBlob = await drawThumb(p.canvas, p.canvas.width, p.canvas.height);
      else item.note = NO_EPS_PREVIEW;
    } else if (PDF_LIKE.includes(ext)) {
      const p = f.size <= MAX_PDF_RENDER ? await pdfThumb({ data: new Uint8Array(await f.arrayBuffer()) }) : null;
      if (p) item.thumbBlob = await drawThumb(p.canvas, p.canvas.width, p.canvas.height);
      if (p?.source === "xmp") item.note = "Preview from the file's small built-in thumbnail.";
      if (!p && ext === "ai") item.note = NO_AI_PREVIEW;
    } else if (f.type.startsWith("video/")) {
      const v = await videoFrame(f);
      item.dims = { width: v.width, height: v.height, duration: v.duration };
      item.thumbBlob = v.thumb;
    }
  } catch (e) {
    console.info("No preview for", f.name, e?.message);
  }
  if (item.thumbBlob) item.thumbUrl = URL.createObjectURL(item.thumbBlob);
}

function svgDims(text) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  const vb = (doc.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  const w = parseFloat(doc.getAttribute("width")) || vb[2];
  const h = parseFloat(doc.getAttribute("height")) || vb[3];
  return w && h ? { width: Math.round(w), height: Math.round(h) } : {};
}

async function drawThumb(source, w, h) {
  const scale = Math.min(1, THUMB_MAX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((res) => canvas.toBlob((b) => res(b), "image/webp", 0.85));
}

function videoFrame(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    const done = (fn, val) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      v.removeAttribute("src");
      v.load();
      fn(val);
    };
    const timer = setTimeout(() => done(reject, new Error("timeout")), 20000);
    v.muted = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.onerror = () => done(reject, new Error("unsupported video"));
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(1, (v.duration || 0) * 0.1);
    };
    v.onseeked = async () => {
      try {
        const thumb = await drawThumb(v, v.videoWidth, v.videoHeight);
        done(resolve, { width: v.videoWidth, height: v.videoHeight, duration: v.duration, thumb });
      } catch (e) {
        done(reject, e);
      }
    };
    v.src = url;
  });
}

/* ------------------------------------------------------------------ */
/* Manage existing assets                                              */
/* ------------------------------------------------------------------ */

let managePage = 1;
let manageAssets = [];
let manageTimer;

/* Tag filter for the manage list */
let manageTags = []; // stacked: an asset must have every one
function renderManageTags() {
  const used = savedTags().filter((t) => t.n > 0 || manageTags.includes(t.tag));
  $("#manage-tags").hidden = used.length === 0;
  $("#manage-tags").innerHTML =
    `<span class="tp-all-label">Filter by tag</span>` +
    [`<button type="button" class="tag" data-mtag="" aria-pressed="${!manageTags.length}">All</button>`, ...used.map((t) => `<button type="button" class="tag" data-mtag="${esc(t.tag)}" aria-pressed="${manageTags.includes(t.tag)}">#${esc(t.tag)} <small>${t.n}</small></button>`)].join("");
}
function setManageTag(tag) {
  manageTags = !tag ? [] : manageTags.includes(tag) ? manageTags.filter((t) => t !== tag) : [...manageTags, tag];
  renderManageTags();
  loadManage();
}
onTagsChange(renderManageTags);
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-mtag]");
  if (b && b.closest("#manage-tags, #manage")) setManageTag(b.dataset.mtag);
});

async function loadManage({ append = false } = {}) {
  if (!append) managePage = 1;
  const q = $("#manage-q").value.trim();
  const p = new URLSearchParams({ page: managePage, limit: 50, sort: "newest" });
  if (q) p.set("q", q);
  if (manageTags.length) p.set("tag", manageTags.join(","));
  const data = await api(withBrand(`/api/assets?${p}`));
  manageTotal = data.total;
  updateDeleteAll();
  manageAssets = append ? [...manageAssets, ...data.assets] : data.assets;
  $("#manage").innerHTML = manageAssets.length
    ? manageAssets
        .map(
          (a) => `<tr>
        <td><div class="thumb">${previewHtml(a, { bg: "checker" })}</div></td>
        <td><a href="/?asset=${a.id}">${esc(a.title)}</a>${a.pending ? ` <span class="badge pending-badge">Pending</span>` : ""}<br><span class="row-tags">${a.tags.map((t) => `<button type="button" class="row-tag" data-mtag="${esc(t)}" aria-pressed="${manageTags.includes(t)}" title="${manageTags.includes(t) ? `Stop filtering by #${esc(t)}` : `Filter by #${esc(t)} too`}">#${esc(t)}</button>`).join("")}</span></td>
        <td>${esc(meta.categories.find((c) => c.id === a.category)?.label ?? a.category)}</td>
        <td><span class="badge">${esc(a.extension || a.kind)}</span>${a.colorMode ? ` <span class="badge mode-${esc(a.colorMode)}">${esc(a.colorMode === "mixed" ? "RGB+CMYK" : a.colorMode === "gray" ? "Grey" : a.colorMode)}</span>` : ""}</td>
        <td class="num">${fmtBytes(a.sizeBytes)}</td>
        <td class="num">${fmtDate(a.createdAt)}</td>
        <td style="white-space:nowrap;text-align:right">
          <button class="btn small" data-pending="${a.id}" aria-pressed="${!!a.pending}" title="${a.pending ? "Approve: remove the watermark" : "Mark as pending approval: watermark it in the library"}">${a.pending ? "Approve" : "Mark pending"}</button>
          <button class="btn small" data-edit="${a.id}">Edit</button>
          <button class="btn small danger" data-delete="${a.id}">Delete</button>
        </td></tr>`
        )
        .join("")
    : `<tr><td colspan="7" style="color:var(--text-muted);padding:24px 10px">No assets yet.</td></tr>`;
  $("#manage-more").hidden = managePage >= data.pages;
}

$("#manage-q").addEventListener("input", () => {
  clearTimeout(manageTimer);
  manageTimer = setTimeout(() => loadManage(), 250);
});
$("#manage-more").addEventListener("click", () => {
  managePage++;
  loadManage({ append: true });
});

$("#manage").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const a = manageAssets.find((x) => x.id === (b.dataset.edit || b.dataset.delete || b.dataset.pending));
  if (!a) return;
  if (b.dataset.pending) {
    b.disabled = true;
    try {
      await api(`/api/admin/assets/${a.id}`, { method: "PATCH", token, body: { pending: !a.pending } });
      toast(a.pending ? `Approved “${a.title}”` : `“${a.title}” marked pending approval`);
      loadManage();
    } catch (err) {
      b.disabled = false;
      toast(err.message || "Couldn't change it");
    }
    return;
  }
  if (b.dataset.delete) {
    if (!confirm(`Delete “${a.title}”? The file is removed from storage and cannot be recovered.`)) return;
    await api(`/api/admin/assets/${a.id}`, { method: "DELETE", token });
    toast("Deleted");
    loadManage();
  }
  if (b.dataset.edit) openEdit(a);
});

/* ------------------------------------------------------------------ */
/* Delete all (or everything the current filter matches)               */
/* ------------------------------------------------------------------ */

let manageTotal = 0;
let deleting = false;
const manageFiltered = () => Boolean($("#manage-q").value.trim() || manageTags.length);
const brandName = () => brandList.find((b) => b.id === brandId())?.name ?? "this brand";

function updateDeleteAll() {
  const btn = $("#delete-all");
  btn.disabled = manageTotal === 0;
  btn.textContent = manageFiltered() ? `Delete these ${manageTotal}` : `Delete all${manageTotal ? ` ${manageTotal}` : ""}`;
}

function manageParams() {
  const p = new URLSearchParams({ sort: "newest" });
  const q = $("#manage-q").value.trim();
  if (q) p.set("q", q);
  if (manageTags.length) p.set("tag", manageTags.join(","));
  return p;
}

$("#delete-all").addEventListener("click", () => {
  const n = manageTotal;
  const what = manageFiltered()
    ? `the <strong>${n}</strong> asset${n === 1 ? "" : "s"} in <strong>${esc(brandName())}</strong> that ${n === 1 ? "matches" : "match"} ${[
        $("#manage-q").value.trim() && `“${esc($("#manage-q").value.trim())}”`,
        ...manageTags.map((t) => `#${esc(t)}`),
      ]
        .filter(Boolean)
        .join(" + ")}`
    : `<strong>all ${n}</strong> asset${n === 1 ? "" : "s"} in <strong>${esc(brandName())}</strong>`;
  $("#da-title").textContent = `Delete ${n} asset${n === 1 ? "" : "s"}?`;
  $("#da-text").innerHTML = `You're about to permanently delete ${what}. Other brands aren't touched.`;
  $("#da-sample").innerHTML =
    manageAssets
      .slice(0, 5)
      .map((a) => `<li>${esc(a.title)} <small>${esc(formatName(a.extension))}</small></li>`)
      .join("") + (n > 5 ? `<li class="more-count">…and ${n - 5} more</li>` : "");
  $("#da-confirm").value = "";
  $("#da-go").disabled = true;
  $("#da-go").textContent = `Delete ${n} asset${n === 1 ? "" : "s"}`;
  $("#da-progress").hidden = true;
  $("#delete-all-dialog").showModal();
  $("#da-confirm").focus();
});

$("#da-confirm").addEventListener("input", () => ($("#da-go").disabled = $("#da-confirm").value.trim() !== "DELETE" || deleting));
$("#da-cancel").addEventListener("click", () => !deleting && $("#delete-all-dialog").close());
$("#delete-all-form").addEventListener("submit", (e) => {
  e.preventDefault(); // Enter in the box: only the Delete button deletes
  if (!$("#da-go").disabled) $("#da-go").click();
});
$("#delete-all-dialog").addEventListener("cancel", (e) => deleting && e.preventDefault()); // no Escape mid-way

$("#da-go").addEventListener("click", async () => {
  if ($("#da-confirm").value.trim() !== "DELETE" || deleting) return;
  deleting = true;
  $("#da-go").disabled = $("#da-cancel").disabled = $("#da-confirm").disabled = true;
  const progress = $("#da-progress");
  progress.hidden = false;
  let done = 0;
  try {
    // Collect every matching id first (the table only shows 50 at a time), then delete in batches.
    progress.textContent = "Finding the assets…";
    const ids = [];
    for (let page = 1; ; page++) {
      const p = manageParams();
      p.set("limit", "100");
      p.set("page", String(page));
      const data = await api(withBrand(`/api/assets?${p}`));
      ids.push(...data.assets.map((a) => a.id));
      if (page >= data.pages) break;
    }
    for (let i = 0; i < ids.length; i += 100) {
      progress.textContent = `Deleting ${Math.min(i + 100, ids.length)} of ${ids.length}…`;
      done += (await api("/api/admin/assets/delete", { method: "POST", token, body: { ids: ids.slice(i, i + 100) } })).deleted;
    }
    toast(`Deleted ${done} asset${done === 1 ? "" : "s"}`);
    $("#delete-all-dialog").close();
  } catch (err) {
    progress.textContent = `Stopped after ${done}: ${err.message}`;
    toast(err.message);
  } finally {
    deleting = false;
    $("#da-cancel").disabled = $("#da-confirm").disabled = false;
    $("#da-confirm").value = "";
    loadManage();
    loadTags(token, { force: true }).catch(() => {});
  }
});

let editing = null;
let openPickerOnLoad = false; // ?pick=1: came from a layout's "Link assets" button
function openEdit(a) {
  editing = a;
  $("#e-title").value = a.title;
  $("#e-category").innerHTML = meta.categories.map((c) => `<option value="${c.id}" ${c.id === a.category ? "selected" : ""}>${esc(c.label)}</option>`).join("");
  editTags.value = a.tags;
  $("#e-mode").value = a.colorMode ?? "";
  $("#e-useon").value = a.useOn ?? "";
  $("#e-pending").checked = !!a.pending;
  $("#e-brand").innerHTML = brandList.map((b) => `<option value="${esc(b.id)}" ${b.id === a.brand ? "selected" : ""}>${esc(b.name)}</option>`).join("");
  $("#e-preview").hidden = !["eps", "epsf", ...PDF_LIKE].includes(a.extension);
  $("#e-make-preview").textContent = `Make preview from the ${formatName(a.extension)} file`;
  $("#e-preview-note").textContent = a.thumbUrl ? "Has a preview." : "No preview yet.";
  $("#e-desc").value = a.description;
  editUses = null;
  renderUses();
  $("#edit-dialog").showModal();
  // The list rows don't carry links: fetch them for this asset.
  api(`/api/assets/${encodeURIComponent(a.id)}`)
    .then((full) => {
      if (editing?.id !== a.id) return;
      // Links shown from another version of this layout aren't this asset's own: start empty.
      editUses = full.usesFrom ? [] : full.uses ?? [];
      editing.uses = editUses.map((x) => x.id);
      renderUses();
      if (openPickerOnLoad) {
        openPickerOnLoad = false;
        $("#e-category").value = "layouts";
        renderUses();
        $("#e-uses-choose").click();
      }
    })
    .catch(() => {});
}

/* Layouts: the assets this one uses */
let editUses = null; // [asset] while the dialog is open; null until loaded
function renderUses() {
  const isLayout = $("#e-category").value === "layouts";
  $("#e-uses-field").hidden = !isLayout && !editUses?.length;
  $("#e-uses-choose").textContent = editUses?.length ? "Add or remove assets…" : "Choose assets…";
  $("#e-uses-choose").disabled = editUses === null;
  $("#e-uses").innerHTML =
    editUses === null
      ? `<li class="hint">Loading…</li>`
      : editUses
          .map(
            (x, i) => `<li data-id="${esc(x.id)}">${previewHtml(x, { bg: "checker" })}<span>${esc(x.title)} <small>${esc(formatName(x.extension))}${x.brand && x.brand !== brandId() ? ` · ${esc(brandList.find((b) => b.id === x.brand)?.name ?? x.brand)}` : ""}</small></span>
              <button type="button" class="icon-btn" data-uses-move="-1" ${i ? "" : "disabled"} aria-label="Move ${esc(x.title)} up">↑</button>
              <button type="button" class="icon-btn danger" data-uses-remove aria-label="Remove ${esc(x.title)}">×</button></li>`
          )
          .join("") || `<li class="hint">None yet. Choose the logos, patterns, photos and fonts it's built from.</li>`;
}
$("#e-category").addEventListener("change", renderUses);
$("#e-uses").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-id]");
  const b = e.target.closest("button");
  if (!li || !b || !editUses) return;
  const i = editUses.findIndex((x) => x.id === li.dataset.id);
  if (b.hasAttribute("data-uses-remove")) editUses.splice(i, 1);
  else if (b.dataset.usesMove && i > 0) [editUses[i - 1], editUses[i]] = [editUses[i], editUses[i - 1]];
  renderUses();
});

/* The picker: a grid of this brand's assets to tick */
const pick = { selected: new Map(), results: [], page: 1, pages: 1, seq: 0 };
let pickTimer;

$("#e-uses-choose").addEventListener("click", () => {
  pick.selected = new Map((editUses ?? []).map((x) => [x.id, x])); // keeps the current order
  $("#pick-q").value = "";
  $("#pick-only").checked = false;
  $("#pick-brand").innerHTML = `<option value="">All brands</option>` + brandList.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("");
  $("#pick-cat").innerHTML =
    `<option value="">All categories</option>` + meta.categories.filter((c) => c.id !== "layouts").map((c) => `<option value="${c.id}">${esc(c.label)}</option>`).join("");
  $("#pick-dialog").showModal();
  loadPick();
  $("#pick-q").focus();
});

async function loadPick({ append = false } = {}) {
  const seq = ++pick.seq;
  if (!append) pick.page = 1;
  const grid = $("#pick-grid");
  if ($("#pick-only").checked) {
    pick.results = [...pick.selected.values()];
    pick.pages = 1;
  } else {
    const p = new URLSearchParams({ limit: "60", page: String(pick.page), sort: "name" });
    const q = $("#pick-q").value.trim();
    if (q) p.set("q", q);
    if ($("#pick-cat").value) p.set("category", $("#pick-cat").value);
    if ($("#pick-brand").value) p.set("brand", $("#pick-brand").value); // none = every brand
    if (!append) grid.setAttribute("aria-busy", "true");
    const data = await api(`/api/assets?${p}`);
    if (seq !== pick.seq) return;
    const found = data.assets.filter((x) => x.id !== editing?.id);
    pick.results = append ? [...pick.results, ...found] : found;
    pick.pages = data.pages;
  }
  grid.removeAttribute("aria-busy");
  grid.innerHTML = pick.results.length
    ? pick.results
        .map(
          (x) => `<button type="button" class="pick-tile" data-pick="${esc(x.id)}" aria-pressed="${pick.selected.has(x.id)}" title="${esc(x.title)}">
            ${previewHtml(x, { bg: x.useOn === "dark" ? "dark" : "checker" })}<span class="pick-check" aria-hidden="true">✓</span>
            <span class="pick-name">${esc(x.title)}</span><small>${esc(formatName(x.extension))}${x.category ? ` · ${esc(meta.categories.find((c) => c.id === x.category)?.label ?? x.category)}` : ""}</small>
            ${$("#pick-brand").value ? "" : `<small class="pick-brand">${esc(brandList.find((b) => b.id === x.brand)?.name ?? "")}</small>`}</button>`
        )
        .join("")
    : `<p class="hint pick-empty">${$("#pick-only").checked ? "Nothing selected yet." : "No assets match. Try another search, category or brand."}</p>`;
  $("#pick-more").hidden = pick.page >= pick.pages;
  updatePickCount();
}

function updatePickCount() {
  const n = pick.selected.size;
  $("#pick-count").textContent = n ? `${n} selected` : "Nothing selected";
  $("#pick-done").textContent = n ? `Use ${n} asset${n === 1 ? "" : "s"}` : "Use none";
}

$("#pick-grid").addEventListener("click", (e) => {
  const t = e.target.closest("[data-pick]");
  if (!t) return;
  const x = pick.results.find((r) => r.id === t.dataset.pick);
  if (pick.selected.has(x.id)) pick.selected.delete(x.id);
  else pick.selected.set(x.id, x);
  t.setAttribute("aria-pressed", String(pick.selected.has(x.id)));
  updatePickCount();
});
$("#pick-q").addEventListener("input", () => {
  clearTimeout(pickTimer);
  pickTimer = setTimeout(() => loadPick().catch((err) => toast(err.message)), 200);
});
$("#pick-q").addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault());
$("#pick-cat").addEventListener("change", () => loadPick().catch((err) => toast(err.message)));
$("#pick-brand").addEventListener("change", () => loadPick().catch((err) => toast(err.message)));
$("#pick-only").addEventListener("change", () => loadPick().catch((err) => toast(err.message)));
$("#pick-more").addEventListener("click", () => {
  pick.page++;
  loadPick({ append: true }).catch((err) => toast(err.message));
});
const closePick = () => $("#pick-dialog").close();
$("#pick-close").addEventListener("click", closePick);
$("#pick-cancel").addEventListener("click", closePick);
$("#pick-dialog").addEventListener("cancel", (e) => e.stopPropagation()); // Escape closes the picker, not the edit dialog
$("#pick-done").addEventListener("click", () => {
  editUses = [...pick.selected.values()];
  renderUses();
  closePick();
  $("#e-uses-choose").focus();
});

// Build a thumbnail from the preview inside an EPS that is already uploaded (reads only the parts it needs).
$("#e-make-preview").addEventListener("click", async () => {
  const a = editing;
  const note = $("#e-preview-note");
  note.textContent = "Reading the file…";
  try {
    const read = async (offset, length) => {
      const res = await fetch(a.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}`, Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Couldn't read the file (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    };
    const p = PDF_LIKE.includes(a.extension)
      ? await pdfThumb({ url: new URL(a.url, location.origin).href, headers: { Authorization: `Bearer ${token}` } }, { xmpBytes: await read(0, Math.min(a.sizeBytes, 4 * 1024 * 1024)) })
      : await epsPreview(read, a.sizeBytes);
    if (!p) return (note.textContent = PDF_LIKE.includes(a.extension) ? NO_AI_PREVIEW : NO_EPS_PREVIEW);
    const blob = await drawThumb(p.canvas, p.canvas.width, p.canvas.height);
    await api(`/api/admin/assets/${a.id}/thumbnail`, { method: "PUT", token, body: blob, headers: { "Content-Type": blob.type } });
    note.textContent = "Preview saved.";
    loadManage();
  } catch (err) {
    note.textContent = err.message;
  }
});

$("#edit-dialog").addEventListener("close", async () => {
  if ($("#edit-dialog").returnValue !== "save" || !editing) return;
  try {
    await api(`/api/admin/assets/${editing.id}`, {
      method: "PATCH",
      token,
      body: {
        title: $("#e-title").value,
        category: $("#e-category").value,
        ...($("#e-brand").value && $("#e-brand").value !== editing.brand ? { brand: $("#e-brand").value } : {}),
        ...($("#e-useon").value !== (editing.useOn ?? "") ? { useOn: $("#e-useon").value || null } : {}),
        ...($("#e-pending").checked !== !!editing.pending ? { pending: $("#e-pending").checked } : {}),
        tags: editTags.value,
        description: $("#e-desc").value,
        ...($("#e-mode").value !== (editing.colorMode ?? "") ? { colorMode: $("#e-mode").value } : {}),
        ...(editUses && JSON.stringify(editUses.map((x) => x.id)) !== JSON.stringify(editing.uses ?? []) ? { uses: editUses.map((x) => x.id) } : {}),
      },
    });
    toast("Saved");
    loadManage();
    loadTags(token, { force: true }).catch(() => {}); // refresh the "used by" counts
  } catch (err) {
    toast(err.message);
  }
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  $("#login").hidden = true;
  brandList = (await brandReady).brands;
  meta = await api(withBrand("/api/meta")); // load before showing the app: the queue needs categories
  renderBrandTabs({
    hrefFor: (id) => `/admin.html?brand=${id}${location.hash}`,
    canLeave: () =>
      (!running || confirm("Files are still uploading to this brand. Leave and stop them?")) &&
      (!hasUnsavedBrandChanges() || confirm("You have unsaved brand changes. Leave without saving?")),
  });
  renderBrandAdmin();
  $("#app").hidden = false;
  $("#max-size").textContent = fmtBytes(meta.maxUploadBytes);
  $("#default-category").innerHTML += meta.categories.map((c) => `<option value="${c.id}">${esc(c.label)}</option>`).join("");
  loadManage();
  loadTags(token).catch(() => {});
  defaultTags = tagPicker($("#default-tags"), { token, placeholder: "e.g. launch-2027, primary" });
  editTags = tagPicker($("#e-tags"), { token, showAll: true });
  initBrandEditor(token).catch((e) => toast(`Brand settings failed to load: ${e.message}`));
  setupWebMcp();
  // Opened from an asset's "Edit details" button on the library page (read before showTab tidies the URL).
  const editId = new URLSearchParams(location.search).get("edit");
  openPickerOnLoad = new URLSearchParams(location.search).get("pick") === "1";
  showTab(location.hash === "#brand" ? "brand" : "assets");
  if (editId) {
    api(`/api/assets/${encodeURIComponent(editId)}`).then(openEdit, () => toast("That asset no longer exists"));
  }
}

/** Offer the admin tools to AI agents in this browser (WebMCP), and say whether that worked. */
async function setupWebMcp() {
  const el = $("#webmcp-status");
  el.hidden = false;
  if (!modelContext()) {
    el.textContent = "AI agent tools: not supported in this browser";
    el.title = "This page offers WebMCP tools to AI agents. Your browser doesn't support WebMCP yet.";
    return;
  }
  const n = await registerAdminTools(token, {
    isDirty: hasUnsavedBrandChanges,
    onBrandChange: reloadBrand,
    onAssetsChange: () => loadManage(),
  });
  el.textContent = n ? `AI agent tools: ${n} available` : "AI agent tools: failed to register";
  el.classList.toggle("on", n > 0);
  el.title = "AI agents in this browser can read and edit the brand and asset details through WebMCP.";
}

/* ------------------------------------------------------------------ */
/* Brands: add, reorder, remove                                        */
/* ------------------------------------------------------------------ */

let brandList = [];

function renderBrandAdmin() {
  $("#brand-list").innerHTML = brandList
    .map(
      (b, i) => `<li data-id="${esc(b.id)}" ${b.id === brandId() ? `aria-current="true"` : ""}>
        <img src="${esc(b.logoUrl)}" alt=""><a href="/admin.html?brand=${esc(b.id)}#brand">${esc(b.name)}</a>
        <small>${b.assets} asset${b.assets === 1 ? "" : "s"}</small>
        <span class="brand-row-actions">
          <button type="button" class="btn small" data-brand-move="-1" ${i === 0 ? "disabled" : ""} aria-label="Move ${esc(b.name)} left">←</button>
          <button type="button" class="btn small" data-brand-move="1" ${i === brandList.length - 1 ? "disabled" : ""} aria-label="Move ${esc(b.name)} right">→</button>
          <button type="button" class="btn small danger" data-brand-remove ${brandList.length < 2 ? "disabled" : ""} title="${b.assets ? "Move or delete its assets first" : "Remove this brand"}">Remove</button>
        </span>
      </li>`
    )
    .join("");
}

async function brandsChanged(brands) {
  brandList = brands;
  renderBrandAdmin();
  // Tabs come from brandReady, which is fixed for this page load: rebuild them from the new list.
  const nav = $("#brand-tabs");
  if (nav) {
    nav.hidden = brands.length < 2;
    nav.innerHTML = brands
      .map((b) => `<a href="/admin.html?brand=${esc(b.id)}${location.hash}" data-brand-tab="${esc(b.id)}" ${b.id === brandId() ? `aria-current="page"` : ""} style="--tab-colour:${esc(b.primary)}"><img src="${esc(b.logoUrl)}" alt=""><span>${esc(b.name)}</span><small>${b.assets}</small></a>`)
      .join("");
  }
}

$("#brand-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#brand-add-name").value.trim();
  if (!name) return;
  try {
    const res = await api("/api/admin/brands", { method: "POST", token, body: { name } });
    $("#brand-add-name").value = "";
    await brandsChanged(res.brands);
    toast(`Added ${name}. Open its tab to add colours, fonts and a logo.`);
  } catch (err) {
    toast(err.message);
  }
});

$("#brand-list").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-id]");
  const btn = e.target.closest("button");
  if (!li || !btn) return;
  const id = li.dataset.id;
  try {
    if (btn.dataset.brandMove) {
      const order = brandList.map((b) => b.id);
      const i = order.indexOf(id);
      const j = i + Number(btn.dataset.brandMove);
      [order[i], order[j]] = [order[j], order[i]];
      await brandsChanged((await api("/api/admin/brands/order", { method: "PUT", token, body: { order } })).brands);
    } else if (btn.hasAttribute("data-brand-remove")) {
      const b = brandList.find((x) => x.id === id);
      if (!confirm(`Remove ${b.name}? Its colours, fonts and logo are deleted too.`)) return;
      const res = await api(`/api/admin/brands/${encodeURIComponent(id)}`, { method: "DELETE", token });
      if (id === brandId()) location.href = "/admin.html#brand"; // the brand being edited is gone
      else await brandsChanged(res.brands);
    }
  } catch (err) {
    toast(err.message);
  }
});

function showTab(name) {
  for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", b.dataset.tab === name);
  $("#tab-assets").hidden = name !== "assets";
  $("#tab-brand").hidden = name !== "brand";
  const brandQ = brandId() ? `?brand=${brandId()}` : "";
  history.replaceState(null, "", location.pathname + brandQ + (name === "brand" ? "#brand" : ""));
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) showTab(b.dataset.tab);
});

if (token && (await checkToken(token))) boot();
else $("#login").hidden = false;
