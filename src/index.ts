import { Hono } from "hono";
import { brandAse, type AseModel } from "./ase";
import { isAdminRequest, requireAdmin } from "./auth";
import { COLOUR_MODES, detectColourMode, HEAD_BYTES, TAIL_BYTES, wantsTail, type ColourMode } from "./colour-mode";
import { BRAND_ID, brandCss, BrandError, listBrands, loadBrand, logoUrl, newBrand, placeholderLogo, resolveBrandId, saveBrand, slugify, validateBrand } from "./brand";
import { FINGERPRINT, fingerprintObject } from "./fingerprint";
import { extOf, guessUseOn, kindFor, normaliseMime, safeFileName, USE_ON, type UseOn } from "./kinds";
import { CATEGORIES, CATEGORY_IDS, type AppEnv, type AssetRow, type Env } from "./types";

const MiB = 1024 * 1024;
const MIN_PART = 10 * MiB; // R2 needs ≥5 MiB for every part but the last
const MAX_PART = 90 * MiB; // stays under the Workers 100 MB request body limit
const MAX_PARTS = 10_000; // R2 multipart limit
const MAX_THUMB_BYTES = 5 * MiB;
const STALE_UPLOAD_HOURS = 24;

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message || "Server error" }, 500);
});

/* ------------------------------------------------------------------ */
/* Public: browse                                                      */
/* ------------------------------------------------------------------ */

// Counts for the filters. ?brand=<id> counts one brand's assets; without it, every brand's.
app.get("/api/meta", async (c) => {
  const db = c.env.DB;
  const brand = c.req.query("brand") ? await resolveBrandId(c.env, c.req.query("brand")) : null;
  const where = brand ? `a.status='ready' AND a.brand=?` : `a.status='ready' AND ?1 IS NULL`;
  const q = (sql: string) => db.prepare(sql).bind(brand);
  const [cats, kinds, tags, totals, modes, exts] = await db.batch([
    q(`SELECT category, COUNT(*) AS n FROM assets a WHERE ${where} GROUP BY category`),
    q(`SELECT kind, COUNT(*) AS n FROM assets a WHERE ${where} GROUP BY kind`),
    q(
      `SELECT t.tag, COUNT(*) AS n FROM asset_tags t JOIN assets a ON a.id=t.asset_id
       WHERE ${where} GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT 60`
    ),
    q(`SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes),0) AS bytes FROM assets a WHERE ${where}`),
    q(`SELECT color_mode AS mode, COUNT(*) AS n FROM assets a WHERE ${where} AND color_mode IS NOT NULL GROUP BY color_mode`),
    q(`SELECT ext, COUNT(*) AS n FROM assets a WHERE ${where} AND ext != '' GROUP BY ext ORDER BY n DESC, ext LIMIT 30`),
  ]);
  const catCounts = Object.fromEntries((cats.results as any[]).map((r) => [r.category, r.n]));
  return c.json({
    name: c.env.LIBRARY_NAME ?? "Brand Library",
    brand,
    maxUploadBytes: maxUpload(c.env),
    categories: CATEGORIES.map((cat) => ({ ...cat, count: catCounts[cat.id] ?? 0 })),
    kinds: kinds.results,
    tags: tags.results,
    colourModes: modes.results,
    formats: exts.results,
    totals: totals.results[0],
  });
});

app.get("/api/assets", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const kind = c.req.query("kind");
  const category = c.req.query("category");
  const tag = c.req.query("tag");
  const mode = c.req.query("mode");
  const format = c.req.query("format");
  const sort = c.req.query("sort") ?? "newest";
  const limit = clampInt(c.req.query("limit"), 1, 100, 48);
  const page = clampInt(c.req.query("page"), 1, 10_000, 1);

  const where: string[] = ["a.status = 'ready'"];
  const params: unknown[] = [];
  const brandQ = c.req.query("brand");
  if (brandQ) (where.push("a.brand = ?"), params.push(await resolveBrandId(c.env, brandQ)));
  // on=light|dark: assets made for that background, plus those that bring their own ("any").
  const on = c.req.query("on");
  if (on === "light" || on === "dark") (where.push("a.use_on IN (?, 'any')"), params.push(on));
  const pendingQ = c.req.query("pending");
  if (pendingQ === "1" || pendingQ === "0") where.push(`a.pending = ${pendingQ}`);
  if (kind) (where.push("a.kind = ?"), params.push(kind));
  if (category) (where.push("a.category = ?"), params.push(category));
  // RGB files are for screens and CMYK for print, so mode=screen / mode=print work too.
  const MODE_ALIAS: Record<string, string> = { screen: "rgb", digital: "rgb", web: "rgb", print: "cmyk" };
  if (mode) (where.push("a.color_mode = ?"), params.push(MODE_ALIAS[mode.toLowerCase()] ?? mode.toLowerCase()));
  if (format) (where.push("a.ext = ?"), params.push(format.toLowerCase().replace(/^\./, "")));
  // tag=a,b stacks: an asset must carry every tag listed.
  for (const t of new Set((tag ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean))) {
    where.push("EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.tag = ?)");
    params.push(t);
  }
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push(`(a.title LIKE ? ESCAPE '\\' OR a.description LIKE ? ESCAPE '\\' OR a.file_name LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.tag LIKE ? ESCAPE '\\')
      OR a.color_mode = lower(?))`);
    params.push(like, like, like, like, MODE_ALIAS[q.toLowerCase()] ?? q);
  }
  const whereSql = where.join(" AND ");
  const order =
    {
      newest: "a.created_at DESC",
      oldest: "a.created_at ASC",
      name: "a.title COLLATE NOCASE ASC",
      size: "a.size_bytes DESC",
    }[sort] ?? "a.created_at DESC";

  const db = c.env.DB;
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT a.*, (SELECT GROUP_CONCAT(tag, ',') FROM asset_tags t WHERE t.asset_id = a.id) AS tags,
           (SELECT COUNT(*) FROM asset_links l WHERE l.layout_id = a.id) AS uses_count
         FROM assets a WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, (page - 1) * limit),
    db.prepare(`SELECT COUNT(*) AS n FROM assets a WHERE ${whereSql}`).bind(...params),
  ]);
  const total = (count.results[0] as any).n as number;
  return c.json({
    assets: (rows.results as unknown as AssetRow[]).map(present),
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  });
});

app.get("/api/assets/:id", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row || row.status !== "ready") return c.json({ error: "Not found" }, 404);
  return c.json({ ...present(row), ...(await links(c.env, row.id)) });
});

/* ------------------------------------------------------------------ */
/* Public: brand settings (colours, type, name, logo)                  */
/* ------------------------------------------------------------------ */

// Every brand, in tab order.
app.get("/api/brands", async (c) => {
  c.header("Cache-Control", "no-cache");
  return c.json({ brands: await listBrands(c.env) });
});

// One brand's settings: ?brand=<id>, or the first brand.
const brandParam = (c: { env: Env; req: { query(k: string): string | undefined } }) => resolveBrandId(c.env, c.req.query("brand"));

app.get("/api/brand", async (c) => {
  const id = await brandParam(c);
  const brand = await loadBrand(c.env, id);
  c.header("Cache-Control", "no-cache");
  return c.json({ id, ...brand, logoUrl: logoUrl(id, brand) });
});

app.get("/api/brand.css", async (c) => {
  const brand = await loadBrand(c.env, await brandParam(c));
  return c.body(brandCss(brand), 200, {
    "Content-Type": "text/css; charset=utf-8",
    "Cache-Control": "no-cache",
  });
});

// Brand palette as Adobe Swatch Exchange, for Illustrator, InDesign and Photoshop.
app.get("/api/brand/swatches.ase", async (c) => {
  const q = c.req.query("model");
  const model: AseModel = q === "cmyk" || q === "rgb" ? q : "both";
  const brand = await loadBrand(c.env, await brandParam(c));
  const slug = brand.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "brand";
  const name = `${slug}-swatches${model === "both" ? "" : `-${model}`}.ase`;
  return c.body(brandAse(brand, model), 200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${name}"`,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
});

app.get("/api/brand/logo", async (c) => {
  const brand = await loadBrand(c.env, await brandParam(c));
  // Versioned URLs (?v=) change whenever the logo does, so they can be cached; a bare URL can't.
  const cache = c.req.query("brand") && c.req.query("v") ? "public, max-age=300" : "no-cache";
  if (brand.logo) return serveObject(c.req.raw, c.env, brand.logo.key, { cache, contentType: brand.logo.type });
  return c.body(placeholderLogo(brand), 200, { "Content-Type": "image/svg+xml", "Cache-Control": cache });
});

/* ------------------------------------------------------------------ */
/* Public: file delivery (streams from R2, supports Range for video)   */
/* ------------------------------------------------------------------ */

app.get("/files/:id/thumb", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row?.thumb_key) return c.notFound();
  return serveObject(c.req.raw, c.env, row.thumb_key, { cache: "public, max-age=86400" });
});

app.get("/files/:id/:name?", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row || row.status !== "ready") return c.notFound();
  const download = c.req.query("download") !== undefined;
  if (row.pending && !(await isAdminRequest(c))) {
    // Waiting for approval: no downloads. Images can still be looked at (the library's watermarked preview).
    const viewable = !download && (row.kind === "image" || (row.kind === "vector" && extOf(row.file_name) === "svg"));
    if (!viewable)
      return c.text("This asset is pending approval, so it can't be downloaded yet.", 403, { "Cache-Control": "no-store" });
    return serveObject(c.req.raw, c.env, row.file_key, { cache: "no-store", contentType: row.mime_type });
  }
  return serveObject(c.req.raw, c.env, row.file_key, {
    cache: row.pending ? "private, no-store" : "public, max-age=3600",
    contentType: row.mime_type,
    disposition: download ? contentDisposition(row.file_name) : undefined,
  });
});

/* ------------------------------------------------------------------ */
/* Admin: chunked (multipart) upload straight into R2                  */
/* ------------------------------------------------------------------ */

const admin = new Hono<AppEnv>();
admin.use("*", requireAdmin);

admin.get("/check", (c) => c.json({ ok: true }));

admin.post("/uploads", async (c) => {
  const body = await c.req.json<{
    fileName: string;
    mimeType?: string;
    size: number;
    title?: string;
    description?: string;
    category?: string;
    tags?: string[] | string;
    width?: number;
    height?: number;
    durationSeconds?: number;
    brand?: string;
    useOn?: string | null;
    hash?: string;
    pending?: boolean;
  }>();

  const brand = await resolveBrandId(c.env, body.brand);
  const fileName = String(body.fileName ?? "").trim();
  const size = Number(body.size);
  if (!fileName) return c.json({ error: "fileName is required" }, 400);
  if (!Number.isFinite(size) || size <= 0) return c.json({ error: "size must be > 0" }, 400);
  if (size > maxUpload(c.env)) return c.json({ error: `File is larger than the ${fmtBytes(maxUpload(c.env))} limit` }, 413);

  const partSize = Math.min(MAX_PART, Math.max(MIN_PART, Math.ceil(size / MAX_PARTS / MiB) * MiB));
  const partCount = Math.max(1, Math.ceil(size / partSize));
  if (partCount > MAX_PARTS) return c.json({ error: "File too large for multipart upload" }, 413);

  const id = crypto.randomUUID();
  const mime = normaliseMime(body.mimeType, fileName);
  const key = `assets/${id}/${safeFileName(fileName)}`;
  const mpu = await c.env.BUCKET.createMultipartUpload(key, {
    httpMetadata: { contentType: mime },
    customMetadata: { assetId: id, originalName: fileName.slice(0, 200) },
  });

  const category = CATEGORY_IDS.has(body.category ?? "") ? body.category! : guessCategory(mime, fileName);
  const tags = normaliseTags(body.tags);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO assets (id, title, description, category, kind, file_key, file_name, mime_type,
         size_bytes, width, height, duration_seconds, status, upload_id, ext, brand, use_on, content_hash, pending)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      (body.title?.trim() || titleFromFileName(fileName)).slice(0, 200),
      (body.description ?? "").slice(0, 4000),
      category,
      kindFor(mime, fileName),
      key,
      fileName.slice(0, 255),
      mime,
      size,
      intOrNull(body.width),
      intOrNull(body.height),
      Number.isFinite(body.durationSeconds) ? Number(body.durationSeconds) : null,
      mpu.uploadId,
      extOf(fileName).slice(0, 12),
      brand,
      body.useOn === undefined ? guessUseOn(fileName) : useOnOrNull(body.useOn),
      typeof body.hash === "string" && FINGERPRINT.test(body.hash) ? body.hash : null,
      body.pending === true ? 1 : 0
    ),
    ...tagInserts(c.env.DB, id, tags),
  ]);

  return c.json({ id, key, uploadId: mpu.uploadId, partSize, partCount }, 201);
});

admin.put("/uploads/:id/parts/:part", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row || row.status !== "uploading" || !row.upload_id) return c.json({ error: "Upload not found" }, 404);
  const partNumber = Number(c.req.param("part"));
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS)
    return c.json({ error: "Bad part number" }, 400);
  const len = Number(c.req.header("Content-Length"));
  if (!len) return c.json({ error: "Content-Length is required" }, 411);
  if (len > MAX_PART) return c.json({ error: "Part too large" }, 413);
  if (!c.req.raw.body) return c.json({ error: "Empty body" }, 400);

  const mpu = c.env.BUCKET.resumeMultipartUpload(row.file_key, row.upload_id);
  const part = await mpu.uploadPart(partNumber, c.req.raw.body);
  return c.json({ partNumber: part.partNumber, etag: part.etag });
});

admin.post("/uploads/:id/complete", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row || row.status !== "uploading" || !row.upload_id) return c.json({ error: "Upload not found" }, 404);
  const { parts } = await c.req.json<{ parts: R2UploadedPart[] }>();
  if (!Array.isArray(parts) || parts.length === 0) return c.json({ error: "parts is required" }, 400);

  const mpu = c.env.BUCKET.resumeMultipartUpload(row.file_key, row.upload_id);
  const obj = await mpu.complete([...parts].sort((a, b) => a.partNumber - b.partNumber));
  await c.env.DB.prepare(
    `UPDATE assets SET status='ready', upload_id=NULL, size_bytes=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id=?`
  )
    .bind(obj.size, row.id)
    .run();
  const color_mode = await detectAndStore(c.env, { ...row, size_bytes: obj.size });
  return c.json(present({ ...row, status: "ready", size_bytes: obj.size, upload_id: null, color_mode, mode_checked: 1 }));
});

admin.delete("/uploads/:id", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row || row.status !== "uploading") return c.json({ error: "Upload not found" }, 404);
  await abortAndForget(c.env, row);
  return c.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Admin: thumbnails, metadata, delete                                 */
/* ------------------------------------------------------------------ */

admin.put("/assets/:id/thumbnail", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  const type = c.req.header("Content-Type") ?? "";
  if (!/^image\/(webp|png|jpeg)$/.test(type)) return c.json({ error: "Thumbnail must be webp, png or jpeg" }, 415);
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > MAX_THUMB_BYTES) return c.json({ error: "Bad thumbnail size" }, 413);

  const key = `assets/${row.id}/thumb.${type.split("/")[1]}`;
  await c.env.BUCKET.put(key, buf, { httpMetadata: { contentType: type } });
  if (row.thumb_key && row.thumb_key !== key) await c.env.BUCKET.delete(row.thumb_key);
  await c.env.DB.prepare(`UPDATE assets SET thumb_key=? WHERE id=?`).bind(key, row.id).run();
  return c.json({ ok: true });
});

admin.patch("/assets/:id", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json<{ title?: string; description?: string; category?: string; tags?: string[] | string; colorMode?: string | null; brand?: string; useOn?: string | null; uses?: string[]; pending?: boolean }>();

  const title = body.title !== undefined ? body.title.trim().slice(0, 200) || row.title : row.title;
  const description = body.description !== undefined ? body.description.slice(0, 4000) : row.description;
  const category = body.category && CATEGORY_IDS.has(body.category) ? body.category : row.category;
  const stmts = [
    c.env.DB.prepare(
      `UPDATE assets SET title=?, description=?, category=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`
    ).bind(title, description, category, row.id),
  ];
  if (body.useOn !== undefined) {
    if (body.useOn && !USE_ON.includes(body.useOn as UseOn)) return c.json({ error: `useOn must be one of ${USE_ON.join(", ")} or empty` }, 400);
    stmts.push(c.env.DB.prepare(`UPDATE assets SET use_on=? WHERE id=?`).bind(useOnOrNull(body.useOn), row.id));
  }
  if (body.pending !== undefined) stmts.push(c.env.DB.prepare(`UPDATE assets SET pending=? WHERE id=?`).bind(body.pending ? 1 : 0, row.id));
  if (body.uses !== undefined) {
    // Layouts: the assets this one is built from, in order. Replaces the whole list.
    if (!Array.isArray(body.uses) || body.uses.length > 60) return c.json({ error: "uses must be a list of up to 60 asset ids" }, 400);
    const ids = [...new Set(body.uses.map(String))].filter((x) => x !== row.id);
    stmts.push(c.env.DB.prepare(`DELETE FROM asset_links WHERE layout_id=?`).bind(row.id));
    ids.forEach((id, i) =>
      stmts.push(
        c.env.DB.prepare(`INSERT INTO asset_links (layout_id, asset_id, position) SELECT ?, id, ? FROM assets WHERE id=? AND status='ready'`).bind(row.id, i, id)
      )
    );
  }
  if (body.brand !== undefined) {
    // Move the asset to another brand.
    const brand = await resolveBrandId(c.env, body.brand);
    if (brand !== body.brand) return c.json({ error: `No brand "${body.brand}"` }, 400);
    stmts.push(c.env.DB.prepare(`UPDATE assets SET brand=? WHERE id=?`).bind(brand, row.id));
  }
  if (body.tags !== undefined) {
    stmts.push(c.env.DB.prepare(`DELETE FROM asset_tags WHERE asset_id=?`).bind(row.id));
    stmts.push(...tagInserts(c.env.DB, row.id, normaliseTags(body.tags)));
  }
  // colorMode: "rgb" | "cmyk" | "gray" | "mixed" sets it, "" or null clears it, "auto" detects it again from the file.
  if (body.colorMode !== undefined && body.colorMode !== "auto") {
    const m = String(body.colorMode ?? "").toLowerCase();
    if (m && !COLOUR_MODES.includes(m as ColourMode)) return c.json({ error: `colorMode must be one of ${COLOUR_MODES.join(", ")}, "auto" or empty` }, 400);
    stmts.push(c.env.DB.prepare(`UPDATE assets SET color_mode=?, mode_checked=1 WHERE id=?`).bind(m || null, row.id));
  }
  await c.env.DB.batch(stmts);
  if (body.colorMode === "auto" && row.status === "ready") await detectAndStore(c.env, row);
  return c.json({ ...present((await getAsset(c.env, row.id))!), ...(await links(c.env, row.id)) });
});

/* ------------------------------------------------------------------ */
/* Admin: tag list                                                     */
/* ------------------------------------------------------------------ */

// All saved tags with how many assets use each (unused ones included), most used first.
admin.get("/tags", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.tag, COUNT(a.id) AS n FROM tags t
       LEFT JOIN asset_tags at ON at.tag = t.tag
       LEFT JOIN assets a ON a.id = at.asset_id AND a.status = 'ready'
     GROUP BY t.tag ORDER BY n DESC, t.tag`
  ).all<{ tag: string; n: number }>();
  return c.json({ tags: results });
});

// Save new tags to the list without putting them on an asset.
admin.post("/tags", async (c) => {
  const body = await c.req.json<{ tags?: string[] | string }>().catch(() => ({}) as { tags?: string[] | string });
  const tags = normaliseTags(body.tags);
  if (!tags.length) return c.json({ error: "tags is required" }, 400);
  await c.env.DB.batch(tags.map((t) => c.env.DB.prepare(`INSERT OR IGNORE INTO tags (tag) VALUES (?)`).bind(t)));
  return c.json({ saved: tags });
});

// Delete a tag from the list and from every asset that has it.
admin.delete("/tags/:tag", async (c) => {
  const tag = decodeURIComponent(c.req.param("tag")).toLowerCase();
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM asset_tags WHERE tag=?`).bind(tag),
    c.env.DB.prepare(`DELETE FROM tags WHERE tag=?`).bind(tag),
  ]);
  return c.json({ deleted: tag, removedFromAssets: res[0].meta.changes ?? 0 });
});

admin.delete("/assets/:id", async (c) => {
  const row = await getAsset(c.env, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.status === "uploading") {
    await abortAndForget(c.env, row);
  } else {
    await c.env.BUCKET.delete([row.file_key, ...(row.thumb_key ? [row.thumb_key] : [])]);
    await deleteRow(c.env, row.id);
  }
  return c.json({ ok: true });
});

// Which of these files are already in the library (any brand)?
// { files: [{ key, hash?, name, size }] } → { matches: { key: [{ ...asset, match: "same file" | "same name and size" }] } }
// A fingerprint match is certain. For assets not fingerprinted yet, the same file name and size counts as a likely match.
admin.post("/assets/duplicates", async (c) => {
  const { files } = await c.req.json<{ files?: { key: string; hash?: string; name: string; size: number }[] }>();
  if (!Array.isArray(files) || files.length > 200) return c.json({ error: "files must be a list of up to 200" }, 400);
  const db = c.env.DB;
  const sel = `SELECT a.*, (SELECT GROUP_CONCAT(tag, ',') FROM asset_tags t WHERE t.asset_id = a.id) AS tags FROM assets a WHERE a.status = 'ready' AND`;
  const stmts = files.flatMap((f) => [
    db.prepare(`${sel} a.content_hash = ? ORDER BY a.created_at LIMIT 5`).bind(FINGERPRINT.test(f.hash ?? "") ? f.hash : "-"),
    db.prepare(`${sel} a.content_hash IS NULL AND a.file_name = ? AND a.size_bytes = ? ORDER BY a.created_at LIMIT 5`).bind(String(f.name ?? ""), Number(f.size) || -1),
  ]);
  const res = stmts.length ? await db.batch(stmts) : [];
  const matches: Record<string, unknown[]> = {};
  files.forEach((f, i) => {
    const same = (res[i * 2].results as AssetRow[]).map((r) => ({ ...present(r), match: "same file" }));
    const likely = (res[i * 2 + 1].results as AssetRow[]).map((r) => ({ ...present(r), match: "same name and size" }));
    if (same.length + likely.length) matches[String(f.key)] = [...same, ...likely];
  });
  return c.json({ matches });
});

// Delete several assets at once: { ids: [...] } (up to 200 per call). Files go from R2, rows, tags and layout links from D1.
admin.post("/assets/delete", async (c) => {
  const { ids } = await c.req.json<{ ids?: string[] }>();
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) return c.json({ error: "ids must be a list of 1–200 asset ids" }, 400);
  const unique = [...new Set(ids.map(String))];
  const rows: AssetRow[] = [];
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const { results } = await c.env.DB.prepare(`SELECT * FROM assets WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<AssetRow>();
    rows.push(...results);
  }
  for (const row of rows.filter((r) => r.status === "uploading")) await abortAndForget(c.env, row);
  const ready = rows.filter((r) => r.status !== "uploading");
  const keys = ready.flatMap((r) => [r.file_key, ...(r.thumb_key ? [r.thumb_key] : [])]);
  for (let i = 0; i < keys.length; i += 1000) await c.env.BUCKET.delete(keys.slice(i, i + 1000));
  const db = c.env.DB;
  if (ready.length) await db.batch(
    ready.flatMap((r) => [
      db.prepare(`DELETE FROM asset_tags WHERE asset_id=?`).bind(r.id),
      db.prepare(`DELETE FROM asset_links WHERE layout_id=? OR asset_id=?`).bind(r.id, r.id),
      db.prepare(`DELETE FROM assets WHERE id=?`).bind(r.id),
    ])
  );
  return c.json({ deleted: rows.length, notFound: unique.length - rows.length });
});

/* ------------------------------------------------------------------ */
/* Admin: brand settings                                               */
/* ------------------------------------------------------------------ */

const LOGO_TYPES = new Set(["image/svg+xml", "image/png", "image/webp"]);
const MAX_LOGO_BYTES = 2 * MiB;

admin.put("/brand", async (c) => {
  const id = await brandParam(c);
  const current = await loadBrand(c.env, id);
  try {
    const next = validateBrand(await c.req.json(), current);
    await saveBrand(c.env, id, next);
    const saved = await loadBrand(c.env, id);
    return c.json({ id, ...saved, logoUrl: logoUrl(id, saved) });
  } catch (e) {
    if (e instanceof BrandError) return c.json({ error: e.message }, 400);
    throw e;
  }
});

admin.put("/brand/logo", async (c) => {
  const type = (c.req.header("Content-Type") ?? "").split(";")[0].trim();
  if (!LOGO_TYPES.has(type)) return c.json({ error: "Logo must be SVG, PNG or WebP" }, 415);
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > MAX_LOGO_BYTES) return c.json({ error: "Logo must be under 2 MB" }, 413);

  const id = await brandParam(c);
  const brand = await loadBrand(c.env, id);
  const version = (brand.logo?.version ?? 0) + 1;
  const key = `brand/${id}/logo-${version}`;
  await c.env.BUCKET.put(key, buf, { httpMetadata: { contentType: type } });
  if (brand.logo) await c.env.BUCKET.delete(brand.logo.key);
  const next = { ...brand, logo: { key, type, version } };
  await saveBrand(c.env, id, next);
  return c.json({ ok: true, logoUrl: logoUrl(id, next) });
});

admin.delete("/brand/logo", async (c) => {
  const id = await brandParam(c);
  const brand = await loadBrand(c.env, id);
  if (brand.logo) await c.env.BUCKET.delete(brand.logo.key);
  // Keep counting versions so cached copies of the old logo are never reused.
  await saveBrand(c.env, id, { ...brand, logo: null });
  return c.json({ ok: true, logoUrl: `/api/brand/logo?brand=${id}&v=r${(brand.logo?.version ?? 0) + 1}` });
});

/* ------------------------------------------------------------------ */
/* Admin: brands (tabs)                                                */
/* ------------------------------------------------------------------ */

// Add a brand: { name }. It goes at the end of the tabs, with no colours, type or logo yet.
admin.post("/brands", async (c) => {
  const { name: raw } = await c.req.json<{ name?: string }>();
  const name = String(raw ?? "").trim().slice(0, 80);
  if (!name) return c.json({ error: "Name is required" }, 400);
  let id = slugify(name) || "brand";
  for (let n = 2; await c.env.DB.prepare(`SELECT 1 FROM brands WHERE id=?`).bind(id).first(); n++) id = `${slugify(name).slice(0, 44) || "brand"}-${n}`;
  if (!BRAND_ID.test(id)) return c.json({ error: "Couldn't make an id from that name" }, 400);
  await c.env.DB.prepare(`INSERT INTO brands (id, position) VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM brands))`).bind(id).run();
  await saveBrand(c.env, id, newBrand(name));
  return c.json({ id, brands: await listBrands(c.env) }, 201);
});

// Tab order: { order: [id, id, …] }.
admin.put("/brands/order", async (c) => {
  const { order } = await c.req.json<{ order?: string[] }>();
  if (!Array.isArray(order)) return c.json({ error: "order must be a list of brand ids" }, 400);
  await c.env.DB.batch(order.map((id, i) => c.env.DB.prepare(`UPDATE brands SET position=? WHERE id=?`).bind(i, String(id))));
  return c.json({ brands: await listBrands(c.env) });
});

// Remove a brand. Only an empty one (move or delete its assets first), and never the last.
admin.delete("/brands/:id", async (c) => {
  const id = c.req.param("id");
  const brands = await listBrands(c.env);
  const b = brands.find((x) => x.id === id);
  if (!b) return c.json({ error: "Not found" }, 404);
  if (brands.length === 1) return c.json({ error: "The library needs at least one brand" }, 400);
  const left = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM assets WHERE brand=?`).bind(id).first<{ n: number }>();
  if (left?.n) return c.json({ error: `${b.name} still has ${left.n} asset${left.n === 1 ? "" : "s"}. Move or delete them first.` }, 409);
  const brand = await loadBrand(c.env, id);
  if (brand.logo) await c.env.BUCKET.delete(brand.logo.key);
  await c.env.DB.batch([c.env.DB.prepare(`DELETE FROM brands WHERE id=?`).bind(id), c.env.DB.prepare(`DELETE FROM settings WHERE key=?`).bind(`brand:${id}`)]);
  return c.json({ brands: await listBrands(c.env) });
});

app.route("/api/admin", admin);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function useOnOrNull(v: unknown): UseOn | null {
  return USE_ON.includes(v as UseOn) ? (v as UseOn) : null;
}

/** For one asset: the assets it uses (if it's a layout) and the layouts that use it. */
async function links(env: Env, id: string) {
  const sel = `SELECT a.*, (SELECT GROUP_CONCAT(tag, ',') FROM asset_tags t WHERE t.asset_id = a.id) AS tags FROM asset_links l`;
  const [uses, usedIn] = await env.DB.batch([
    env.DB.prepare(`${sel} JOIN assets a ON a.id = l.asset_id WHERE l.layout_id = ? AND a.status = 'ready' ORDER BY l.position`).bind(id),
    env.DB.prepare(`${sel} JOIN assets a ON a.id = l.layout_id WHERE l.asset_id = ? AND a.status = 'ready' ORDER BY a.title`).bind(id),
  ]);
  let usesRows = uses.results as AssetRow[];
  let usesFrom = null;
  if (!usesRows.length) {
    // Another version of the same layout (.ai / .eps / @4x.png / CMYK / RGB) may have the links: show those.
    const me = await env.DB.prepare(`SELECT id, brand, file_name FROM assets WHERE id = ? AND category = 'layouts'`).bind(id).first<{ id: string; brand: string; file_name: string }>();
    if (me) {
      const { results: linked } = await env.DB.prepare(
        `SELECT DISTINCT a.id, a.title, a.file_name, a.ext FROM asset_links l JOIN assets a ON a.id = l.layout_id
         WHERE a.brand = ? AND a.status = 'ready' AND a.id != ?`
      )
        .bind(me.brand, me.id)
        .all<{ id: string; title: string; file_name: string; ext: string }>();
      const twin = linked.find((x) => versionStem(x.file_name) === versionStem(me.file_name));
      if (twin) {
        usesRows = (await env.DB.prepare(`${sel} JOIN assets a ON a.id = l.asset_id WHERE l.layout_id = ? AND a.status = 'ready' ORDER BY l.position`).bind(twin.id).all<AssetRow>()).results;
        usesFrom = { id: twin.id, title: twin.title, extension: twin.ext || extOf(twin.file_name) };
      }
    }
  }
  return { uses: usesRows.map(present), usesFrom, usedIn: (usedIn.results as AssetRow[]).map(present) };
}

/** A file name without what differs between versions of one design: extension, @4x, CMYK/RGB, "copy". */
function versionStem(fileName: string): string {
  return fileName
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, "")
    .replace(/@\d+(\.\d+)?x/g, "")
    .replace(/\b(cmyk|cymk|rgb|copy)\b/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

async function getAsset(env: Env, id: string): Promise<AssetRow | null> {
  return env.DB.prepare(
    `SELECT a.*, (SELECT GROUP_CONCAT(tag, ',') FROM asset_tags t WHERE t.asset_id = a.id) AS tags
     FROM assets a WHERE a.id = ?`
  )
    .bind(id)
    .first<AssetRow>();
}

function present(row: AssetRow) {
  const base = `/files/${row.id}/${encodeURIComponent(safeFileName(row.file_name))}`;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    brand: row.brand ?? null,
    category: row.category,
    kind: row.kind,
    fileName: row.file_name,
    extension: row.ext || extOf(row.file_name),
    colorMode: row.color_mode ?? null,
    useOn: row.use_on ?? null,
    pending: !!row.pending,
    usesCount: row.uses_count ?? undefined,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    durationSeconds: row.duration_seconds,
    tags: row.tags ? row.tags.split(",").sort() : [],
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    url: base,
    downloadUrl: `${base}?download`,
    thumbUrl: row.thumb_key ? `/files/${row.id}/thumb` : null,
  };
}

async function serveObject(
  req: Request,
  env: Env,
  key: string,
  opts: { cache: string; contentType?: string; disposition?: string }
): Promise<Response> {
  let obj: R2Object | R2ObjectBody | null;
  try {
    obj = await env.BUCKET.get(key, { range: req.headers, onlyIf: req.headers });
  } catch {
    return new Response("Range Not Satisfiable", { status: 416 });
  }
  if (!obj) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (opts.contentType) headers.set("Content-Type", opts.contentType);
  headers.set("ETag", obj.httpEtag);
  headers.set("Cache-Control", opts.cache);
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");
  // Files are user uploads: never let one (e.g. an SVG with script) run as a page on this origin.
  headers.set("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src 'self'; sandbox");
  if (opts.disposition) headers.set("Content-Disposition", opts.disposition);

  if (!("body" in obj)) {
    // A precondition (If-None-Match etc.) failed.
    return new Response(null, { status: req.headers.has("If-None-Match") ? 304 : 412, headers });
  }

  const hasRange = req.headers.has("Range") && obj.range;
  if (hasRange) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const start = r.suffix !== undefined ? obj.size - r.suffix : r.offset ?? 0;
    const length = r.suffix !== undefined ? r.suffix : r.length ?? obj.size - start;
    headers.set("Content-Range", `bytes ${start}-${start + length - 1}/${obj.size}`);
    headers.set("Content-Length", String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}

async function abortAndForget(env: Env, row: AssetRow) {
  if (row.upload_id) {
    try {
      await env.BUCKET.resumeMultipartUpload(row.file_key, row.upload_id).abort();
    } catch (e) {
      console.warn("abort failed (already gone?)", row.id, e);
    }
  }
  if (row.thumb_key) await env.BUCKET.delete(row.thumb_key);
  await deleteRow(env, row.id);
}

async function deleteRow(env: Env, id: string) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM asset_tags WHERE asset_id=?`).bind(id),
    env.DB.prepare(`DELETE FROM asset_links WHERE layout_id=? OR asset_id=?`).bind(id, id),
    env.DB.prepare(`DELETE FROM assets WHERE id=?`).bind(id),
  ]);
}

/** Read the start (and for PDF-like files the end) of the stored file, work out its colour mode and save it. */
async function detectAndStore(env: Env, row: AssetRow): Promise<ColourMode | null> {
  let mode: ColourMode | null = null;
  try {
    const read = async (offset: number, length: number) => {
      if (offset >= row.size_bytes) return null;
      const obj = await env.BUCKET.get(row.file_key, { range: { offset, length: Math.min(length, row.size_bytes - offset) } });
      return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
    };
    const head = await read(0, HEAD_BYTES);
    if (head) {
      const tail = wantsTail(row.file_name, row.mime_type) && row.size_bytes > HEAD_BYTES ? await read(Math.max(HEAD_BYTES, row.size_bytes - TAIL_BYTES), TAIL_BYTES) : null;
      mode = await detectColourMode(row.file_name, row.mime_type, head, tail, read);
    }
  } catch (e) {
    console.warn("colour mode detection failed", row.id, e);
  }
  await env.DB.prepare(`UPDATE assets SET color_mode=?, mode_checked=1 WHERE id=?`).bind(mode, row.id).run();
  return mode;
}

function normaliseTags(tags: string[] | string | undefined): string[] {
  const list = Array.isArray(tags) ? tags : String(tags ?? "").split(",");
  const out = new Set<string>();
  for (const t of list) {
    const tag = String(t).trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9\-_.]/g, "").slice(0, 40);
    if (tag) out.add(tag);
    if (out.size >= 30) break;
  }
  return [...out];
}

function tagInserts(db: D1Database, id: string, tags: string[]) {
  return tags.flatMap((t) => [
    db.prepare(`INSERT OR IGNORE INTO tags (tag) VALUES (?)`).bind(t),
    db.prepare(`INSERT OR IGNORE INTO asset_tags (asset_id, tag) VALUES (?, ?)`).bind(id, t),
  ]);
}

function guessCategory(mime: string, fileName: string): string {
  const name = fileName.toLowerCase();
  if (/logo|wordmark|lockup|monogram/.test(name)) return "logos";
  if (/icon/.test(name)) return "icons";
  if (/guideline|brand-?book/.test(name)) return "guidelines";
  if (/layout|mock-?up|example|in-?use|composition/.test(name)) return "layouts";
  if (/insta|story|stories|linkedin|tiktok|social|post(?!er)/.test(name)) return "social";
  const kind = kindFor(mime, fileName);
  if (kind === "video") return "video";
  if (kind === "font") return "typography";
  if (kind === "image") return "imagery";
  if (kind === "vector") return "logos";
  return "other";
}

function titleFromFileName(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").replace(/[_\-]+/g, " ").trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : name;
}

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function maxUpload(env: Env): number {
  const n = Number(env.MAX_UPLOAD_BYTES);
  return Number.isFinite(n) && n > 0 ? n : 20 * 1024 * MiB;
}

function clampInt(v: string | undefined, min: number, max: number, dflt: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}

function intOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function fmtBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

/* ------------------------------------------------------------------ */
/* Worker entry: HTTP + hourly cleanup of abandoned uploads            */
/* ------------------------------------------------------------------ */

export default {
  fetch: app.fetch,
  async scheduled(_event, env, ctx) {
    const { results } = await env.DB.prepare(
      `SELECT * FROM assets WHERE status='uploading' AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?) LIMIT 200`
    )
      .bind(`-${STALE_UPLOAD_HOURS} hours`)
      .all<AssetRow>();
    ctx.waitUntil(Promise.all(results.map((row) => abortAndForget(env, row))));

    // Fingerprints for assets uploaded before duplicate detection (or by a client that didn't send one).
    const unhashed = await env.DB.prepare(`SELECT * FROM assets WHERE status='ready' AND content_hash IS NULL ORDER BY size_bytes LIMIT 20`).all<AssetRow>();
    ctx.waitUntil((async () => {
      for (const row of unhashed.results) {
        try {
          const hash = await fingerprintObject(env.BUCKET, row.file_key, row.size_bytes);
          if (hash) await env.DB.prepare(`UPDATE assets SET content_hash=? WHERE id=?`).bind(hash, row.id).run();
        } catch (e) {
          console.warn("fingerprint failed", row.id, e);
        }
      }
    })());

    // Colour mode for assets uploaded before detection existed (or whose detection failed).
    const pending = await env.DB.prepare(`SELECT * FROM assets WHERE status='ready' AND mode_checked=0 LIMIT 25`).all<AssetRow>();
    ctx.waitUntil((async () => {
      for (const row of pending.results) await detectAndStore(env, row);
    })());
  },
} satisfies ExportedHandler<Env>;
