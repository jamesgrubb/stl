# Spark The Launch — Brand Asset Library

**Live:** https://stl-brand-library.jamesgrubb.workers.dev · upload at `/admin.html`

A brand asset library for logos, video, SVG, PNG, PDFs, fonts, templates and zips. It runs entirely on Cloudflare:

| Piece | What it does |
| --- | --- |
| **R2** (`stl-brand-assets`) | Stores the files. No egress fees, files up to 20 GB each (configurable). |
| **D1** (`stl-brand-library`) | Searchable catalogue: title, description, category, tags, size, dimensions, duration. |
| **Worker** (`src/`) | JSON API, chunked uploads into R2, and file delivery with HTTP Range (video seeking) and ETag caching. |
| **Static front end** (`public/`) | Public library (search, filters, previews, download) plus an admin upload page. |

```
public/
  css/theme.css      ← BRAND TOKENS: colours, fonts, radius (the only CSS to change for the brand)
  brand/logo.svg     ← brand mark used in the header and favicon
  brand/brand.json   ← colours (HEX/RGB/CMYK/Pantone) and type shown on "Brand basics"
  css/app.css        layout & components (reads theme.css)
  index.html, js/library.js   public library
  admin.html, js/admin.js     upload & manage
src/
  index.ts   routes, upload, file streaming, hourly cleanup
  auth.ts    admin token check
  kinds.ts   file-type detection
migrations/0001_init.sql      D1 schema
```

## How large uploads work

The browser splits each file into 10–90 MB chunks and sends 4 at a time to `PUT /api/admin/uploads/:id/parts/:n`. The Worker streams each chunk into an **R2 multipart upload**. Failed chunks retry with backoff, and uploads can be cancelled. Chunks stay under the Workers 100 MB request limit, so files up to tens of GB work and no separate S3 API keys are needed.

The browser also reads each image's or video's dimensions and duration, and makes a WebP thumbnail before uploading. Hourly, a cron job aborts any upload left unfinished for more than 24 hours.

## Set up (one time)

```bash
npm install
npx wrangler login

npx wrangler r2 bucket create stl-brand-assets
npx wrangler d1 create stl-brand-library      # copy the database_id into wrangler.jsonc
npm run db:migrate:remote

npx wrangler secret put ADMIN_TOKEN           # a long random string, e.g. `openssl rand -hex 32`
npm run deploy
```

Open `https://<worker>.workers.dev/admin.html`, enter the admin token, and drop files in.

## Local development

```bash
cp .dev.vars.example .dev.vars   # sets ADMIN_TOKEN for local use
npm run db:migrate:local
npm run dev                      # http://localhost:8787 (local D1 + R2, no Cloudflare account needed)
```

## Access

- **Browsing and downloading are public.** Anyone with the URL can see the library.
- **Uploading, editing and deleting** need the `ADMIN_TOKEN`.
- To restrict the whole library to your team, put **Cloudflare Access** (Zero Trust → Access → Applications) in front of the Worker's domain. To keep the library public, protect only `/admin.html` and `/api/admin/*`.

## API

| Method & path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/meta` | – | Categories, file kinds, tags, totals |
| `GET /api/assets?q=&category=&kind=&tag=&sort=newest\|oldest\|name\|size&page=&limit=` | – | Search & list |
| `GET /api/assets/:id` | – | One asset |
| `GET /files/:id/:name` (`?download` for attachment) | – | Original file, Range supported |
| `GET /files/:id/thumb` | – | Preview image |
| `POST /api/admin/uploads` | admin | Start an upload → `{id, partSize, partCount}` |
| `PUT /api/admin/uploads/:id/parts/:n` | admin | Send one chunk |
| `POST /api/admin/uploads/:id/complete` | admin | Finish (`{parts:[{partNumber, etag}]}`) |
| `DELETE /api/admin/uploads/:id` | admin | Cancel |
| `PUT /api/admin/assets/:id/thumbnail` | admin | Set preview image |
| `PATCH /api/admin/assets/:id` | admin | Edit title, description, category, tags |
| `DELETE /api/admin/assets/:id` | admin | Delete file and record |

Uploaded files are served with `X-Content-Type-Options: nosniff` and a sandboxing CSP, so an SVG containing script can't run on the library's origin.

## Fonts

The brand typeface **Industry** (Fort Foundry) loads from the Adobe Fonts web kit `asv0kqd`
(`https://use.typekit.net/asv0kqd.css`, linked in `index.html` and `admin.html`). The kit has
Book 400, Medium 500, Demi 600, Bold 700 and Black 800, and only serves these domains:
`stl-brand-library.jamesgrubb.workers.dev` and `localhost`.
**Add any custom domain** at fonts.adobe.com → My Adobe Fonts → Web Projects, or the font
falls back to Helvetica/Arial there.

## Applying the brand

The current look is a **placeholder**. When the brand guidelines arrive:

1. Set the colours, fonts and radius in `public/css/theme.css`, and add `@font-face` rules for the brand typefaces.
2. Replace `public/brand/logo.svg`.
3. Fill in `public/brand/brand.json` (palette values and typography).
4. Adjust the hero line and tagline in `public/index.html`, and categories in `src/types.ts`, if needed.
