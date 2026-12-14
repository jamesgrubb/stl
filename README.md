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
  css/theme.css      default theme tokens (live values come from /api/brand.css)
  js/brand-editor.js Brand tab on the admin page
  css/app.css        layout & components (reads theme.css)
  index.html, js/library.js   public library
  admin.html, js/admin.js     upload & manage
src/
  index.ts   routes, upload, file streaming, hourly cleanup
  brand.ts   brand settings: defaults, validation, generated theme CSS
  auth.ts    admin token check
  kinds.ts   file-type detection
migrations/                   D1 schema (0001 assets, 0002 settings)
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
| `GET /api/meta` | – | Categories, file kinds, formats, colour modes, tags, totals |
| `GET /api/assets?q=&category=&kind=&format=png&mode=rgb\|cmyk\|gray\|mixed\|screen\|print&tag=a,b&sort=newest\|oldest\|name\|size&page=&limit=` | – | Search & list |
| `GET /api/assets/:id` | – | One asset |
| `GET /files/:id/:name` (`?download` for attachment) | – | Original file, Range supported |
| `GET /files/:id/thumb` | – | Preview image |
| `POST /api/admin/uploads` | admin | Start an upload → `{id, partSize, partCount}` |
| `PUT /api/admin/uploads/:id/parts/:n` | admin | Send one chunk |
| `POST /api/admin/uploads/:id/complete` | admin | Finish (`{parts:[{partNumber, etag}]}`) |
| `DELETE /api/admin/uploads/:id` | admin | Cancel |
| `PUT /api/admin/assets/:id/thumbnail` | admin | Set preview image |
| `PATCH /api/admin/assets/:id` | admin | Edit title, description, category, tags, `colorMode` (`"auto"` re-detects) |
| `DELETE /api/admin/assets/:id` | admin | Delete file and record |
| `GET /api/admin/tags` | admin | Every saved tag with how many assets use it (unused ones included) |
| `POST /api/admin/tags` | admin | Save tags to the list (`{tags:[...]}`) without putting them on an asset |
| `DELETE /api/admin/tags/:tag` | admin | Delete a tag from the list and from every asset |

Uploaded files are served with `X-Content-Type-Options: nosniff` and a sandboxing CSP, so an SVG containing script can't run on the library's origin.

## Automatic sorting on upload

- **Title** comes from the file name (`spark_logo-primary.png` → "Spark logo primary").
- **Category** (when the upload's category is left on *Auto-detect*): words in the file name first
  (logo/wordmark/lockup → Logos, icon → Icons, guideline/brand book → Guidelines, insta/story/linkedin/tiktok/social/post → Social),
  otherwise by file type (video, fonts, images → Imagery, vectors → Logos).
- **Format**: the file extension (PNG, SVG, EPS, AI, PDF…), a filter in the library.
- **Colour mode** (RGB, CMYK, greyscale, or mixed), read from the file itself after upload. It is used as a library
  filter and shown as a badge on each asset.
  - PNG (never CMYK), JPEG, TIFF and PSD: from the image header, which is definitive.
  - SVG: RGB.
  - AI, EPS and PDF: a "CMYK" or "RGB" in the file name wins. Otherwise the Illustrator/EPS colour-model comments
    decide, and failing those, which colour spaces the file uses. A file that leans on both is marked "mixed".
  - Video, fonts and other documents have no colour mode.
- The library calls CMYK assets **Print** and RGB assets **Screen** (filter *Screen or print*: pick one, click it again
  to see everything; card badges), with the
  colour mode in brackets. `?mode=screen` and `?mode=print` work as links, and searching "screen" or "print" finds them.
- To correct a colour mode, use *Edit* in Manage assets (*Detect again* re-reads the file). Assets uploaded before this
  feature are filled in by the hourly job.

## EPS thumbnails

Browsers can't draw PostScript, so EPS thumbnails come from the preview picture most EPS files carry
(`public/js/eps-preview.js`, run in the browser at upload):
- the TIFF preview Illustrator, Photoshop and InDesign add when saving with *Preview: TIFF* (any of their
  colour, black & white, palette, CMYK or transparent options);
- the greyscale EPSI hex preview, used by some other apps.

An EPS saved with *Preview: None* shows a file icon, and the upload queue says how to fix it. For EPS files already
in the library, *Edit → Make preview from the EPS* builds the thumbnail, reading only the bytes it needs.

## Tags

Tags are kept in their own list (`tags` table, migration 0004), so a tag you type is saved straight away and can be
reused later even when no asset uses it. In the edit dialog, the batch tags field and each file in the upload queue:
- type a tag and press Enter, Tab or comma (suggestions from the saved list appear as you type);
- Backspace removes the last tag;
- in the edit dialog, *Saved tags* lists every tag with its use count. Click one to add or remove it; the × that appears
  on hover deletes the tag everywhere, after asking.

Spelling is checked as you type, with a British English dictionary ([nspell](https://github.com/wooorm/nspell) and
[dictionary-en-gb](https://github.com/wooorm/dictionaries), MIT and BSD-style licences in that folder, copied into `public/vendor/spell/`
by `npm run vendor:spell` and loaded only on the admin page):
- if a saved tag looks like what you meant, *Did you mean #on-light?* comes first, so Enter picks it;
- otherwise a misspelt word gets a corrected suggestion (*Add “colour”*), also picked by Enter. Use ↓ to choose
  *Add as typed* instead;
- tags with an unknown word get a wavy underline, in the chips and in *Saved tags*, so old typos stand out.
Words with digits (`stl-2027`), words of two letters or fewer, and file/brand terms (`cmyk`, `eps`, `pms`, `linkedin`…)
are never flagged. To accept another word, add it to the `DOMAIN` list in `public/js/tag-spell.js`.

Tag filters stack: click several tags in the library (or in *Manage assets*) and only assets with all of them show.
Each tag gets its own chip above the results; its × removes just that tag.

Tags are lower case with spaces turned into hyphens (`Launch 2027` → `launch-2027`).

## AI and PDF thumbnails

`public/js/pdf-thumb.js` draws a thumbnail in the browser at upload, trying these in order:
1. **Render the first page / artboard with pdf.js.** Illustrator saves a PDF copy inside every .ai file unless
   *Create PDF Compatible File* was turned off. The page is drawn on a transparent background. pdf.js is
   Apache-2.0, vendored in `public/vendor/pdfjs` (refresh with `npm run vendor:pdfjs`) and loaded only when needed.
2. **Illustrator's small XMP thumbnail** (about 256 px), if the file has no PDF copy.
3. **A same-named image:** an AI, EPS, PDF, PSD or TIFF with no picture borrows the thumbnail of a PNG, JPG or SVG
   with the same name, from the same upload or already in the library. Colour-mode words and separators are
   ignored when matching, so `Logo_CMYK.ai` pairs with `logo-rgb.png`.

Files over 300 MB are skipped at upload. For those, and for AI/PDF files uploaded earlier, use
*Edit → Make preview from the AI/PDF*, which reads the file from storage in parts.

## White logos

Previews of transparent artwork sit on a light checkerboard. If a preview is mostly white or very pale with a
transparent background (a reversed-out logo), it automatically gets a dark checkerboard instead, so it stays visible.
This runs in the browser as each preview loads (`isLightArtwork` in `public/js/common.js`). Choosing *Light* or *Dark*
in the preview toggle still overrides it.

## Fonts

The brand typeface **Industry** (Fort Foundry) loads from the Adobe Fonts web kit `asv0kqd`
(`https://use.typekit.net/asv0kqd.css`, linked in `index.html` and `admin.html`). The kit has
Book 400, Medium 500, Demi 600, Bold 700 and Black 800, and only serves these domains:
`stl-brand-library.jamesgrubb.workers.dev` and `localhost`.
**Add any custom domain** at fonts.adobe.com → My Adobe Fonts → Web Projects, or the font
falls back to Helvetica/Arial there.

## Editing the brand

Sign in at `/admin.html` and open the **Brand** tab. Everything there is saved to D1 (`settings` table) and
used by the live site straight away, with no redeploy:

- **Identity:** brand name, tagline, headline (and which words get the gradient), and the logo (SVG/PNG/WebP, stored in R2).
- **Site colours & fonts:** primary, secondary, background and text colours, plus the headline and body font. Surfaces,
  borders and muted text are derived from the background and text colours, so light or dark palettes both work.
  Text on the primary colour is picked automatically for contrast.
- **Colour palette:** each colour's name, role, HEX, RGB, CMYK and Pantone, shown on Brand basics with copy buttons.
  Typing HEX or RGB fills in the other, and CMYK is calculated as a starting point until you type the print value.
  RGB and CMYK have one box per channel, so you can Tab between them; pasting "86 31 48 7" into the first box fills them all.
- **Swatches download:** Brand basics has a *Download swatches (.ase)* button (plus CMYK-only and RGB-only),
  for Illustrator, InDesign and Photoshop. It is built from the palette, so it always matches what's saved.
- **Swatches import:** *Import swatches (.ase)* under the palette reads an .ase file in the browser (RGB, CMYK, Lab and
  Gray swatches; Pantone spot names fill the Pantone field). Colours with the same name are updated, others are added;
  a CMYK-only swatch doesn't replace a colour's existing HEX/RGB. Nothing is saved until you press Save.
- **Typography:** specimens for Brand basics (role, label, font, weight, sample text).

Fonts must be in the Adobe Fonts kit (see above) to render.

The site loads `/api/brand.css` after `css/theme.css`, so the saved colours and fonts override the defaults in
`theme.css`. Radius and other layout tokens still live in `theme.css`.

## AI agent tools (WebMCP)

The pages offer tools to AI agents running in the browser through
[WebMCP](https://webmachinelearning.github.io/webmcp/) (`public/js/webmcp.js`). WebMCP is a W3C Community Group
draft; browsers that don't support it simply skip this. The admin page shows whether tools are available next to its
tabs.

| Page | Tools |
| --- | --- |
| Library (`/`), anyone | `get_brand`, `search_assets` (read-only) |
| Admin (`/admin.html`), signed in | the above plus `update_brand_identity`, `set_site_colours`, `add_brand_colour`, `update_brand_colour`, `remove_brand_colour`, `add_type_style`, `update_type_style`, `remove_type_style`, `set_logo_svg`, `add_svg_asset`, `update_asset` |

Admin tools call the same API as the Brand and Assets tabs with the signed-in admin token, so server-side validation
applies. Removing a colour or type style asks the person to confirm. Tools refuse to change the brand while the Brand
tab has unsaved edits, and the page refreshes after each change. Signing out withdraws the tools. Deleting assets is
deliberately not offered as a tool.

## API additions

| Method & path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/brand` | – | Brand settings JSON |
| `GET /api/brand.css` | – | Theme tokens as CSS |
| `GET /api/brand/swatches.ase?model=both\|cmyk\|rgb` | – | Palette as an Adobe Swatch Exchange file |
| `GET /api/brand/logo` | – | Current logo (placeholder until one is uploaded) |
| `PUT /api/admin/brand` | admin | Save settings (validated) |
| `PUT /api/admin/brand/logo` | admin | Upload logo (SVG/PNG/WebP, under 2 MB) |
| `DELETE /api/admin/brand/logo` | admin | Back to the placeholder |

## Several brands

The library holds several brands, each with its own tab under the top bar (Spark The Launch, aHO Let's Go,
8th International Team Meeting, Rhythm). Each brand has its own name, hero text, theme colours, fonts, logo, palette,
type styles, swatch downloads and assets; tags are shared.

- The tab you pick is remembered in the browser and shown in the address (`?brand=rhythm`), so links can be shared.
  Switching keeps you on Assets or Brand basics.
- Uploads go to the brand whose tab is open on the Upload page ("Upload assets to …"). To move an asset, change
  *Brand* in its Edit dialog.
- Upload page → *Brand* tab → *Brands*: add a brand, change the tab order, or remove a brand (only once it has no
  assets). A new brand starts with no colours or fonts and a placeholder logo made from its initials.
- API: `GET /api/brands` lists them. `/api/brand`, `/api/brand.css`, `/api/brand/logo`, `/api/brand/swatches.ase`,
  `/api/meta` and `/api/assets` take `?brand=<id>` (without it, the brand routes use the first brand and
  `/api/assets` searches every brand). Admin: `POST /api/admin/brands {name}`, `PUT /api/admin/brands/order {order}`,
  `DELETE /api/admin/brands/:id`; uploads take `brand`, and `PATCH /api/admin/assets/:id {brand}` moves an asset.

## Light, dark or any background

Each asset can say which background it's made for (*Use on*):

| Use on | For | Examples |
| --- | --- | --- |
| Light backgrounds | dark or full-colour artwork | `*OnLight*`, `*Black*`, `*OffBlack*` logos |
| Dark backgrounds | white or reversed artwork | `*White*`, `*OffWhite*`, `*OnDark*`, `*Reversed*` logos |
| Any background | it brings its own background | patterns, background images, photos, a logo already placed on a background |

- **Uploading:** each file in the queue has *Light bg / Dark bg / Any bg* buttons. It starts with a guess (marked
  GUESS): first from the file name (rules above, `guessUseOn` in `src/kinds.ts` and `public/js/common.js`), otherwise
  from the picture (no transparency → any; mostly white ink → dark; otherwise light). Click to confirm or change;
  click the chosen one again to clear it.
- **Editing:** *Use on* in the Edit dialog (or *Not set*).
- **Library:** the *All / Light bg / Dark bg* buttons above the grid are filters. *Light bg* shows assets for light
  backgrounds plus the "any" ones, on a light background (`?on=light`); *Dark bg* likewise. Assets not set yet only
  show under *All*.
- Migration 0006 filled in existing assets from their file names; the rest stay *Not set* until edited.
- API: `GET /api/assets?on=light|dark`; uploads and `PATCH /api/admin/assets/:id` take `useOn` (`light`, `dark`,
  `any`, or null).

## Deleting many assets

Upload page → *Library* → **Delete all** deletes every asset in the brand whose tab is open. With a search or tag
filter on, the button reads **Delete these N** and deletes only the matches. A red popup lists what will go, and the
Delete button only works once you type `DELETE`. Files are removed from storage, with their tags and layout links;
other brands are never touched. API: `POST /api/admin/assets/delete {ids: [...]}` (up to 200 per call).

## Duplicate uploads

Each file dropped on the Upload page is fingerprinted in the browser (SHA-256 of the whole file up to 128 MB;
above that, of its size plus 8 MB from the start, middle and end, so huge videos stay quick) and checked against
every brand before anything is sent.

- A match is marked **Duplicate · won't be uploaded**, with links to the copies already in the library and which
  brand they're in. **Upload anyway** queues it again; **Remove** drops it (or *Remove N duplicates* for all).
- The same file dropped twice in one go: the second copy is the duplicate.
- Assets uploaded before this existed are fingerprinted by the hourly job (20 per run). Until then the same file name
  and size counts as *possibly* already in the library.
- Stored in `assets.content_hash` (migration 0008); `src/fingerprint.ts` and `public/js/fingerprint.js` must agree.
  API: `POST /api/admin/assets/duplicates {files: [{key, hash, name, size}]}`; uploads take `hash`.

## Layouts

A layout is an example of the brand in use (a social post, the plenary screen, a poster) together with the assets it's
built from.

1. Upload the example (PNG, JPG, PDF…). Names with *layout*, *mockup* or *example* go to the **Layouts** category
   automatically; otherwise pick it in the queue or in Edit.
2. *Manage assets* → *Edit*: with the category set to Layouts, **Assets used in this layout** appears. **Choose
   assets…** opens a picker with every brand's assets as thumbnails: search, filter by brand or category, tick as many as you
   like (*Selected only* shows your picks), then **Use N assets**. Back in Edit, ↑ reorders and × removes; Save.
3. In the library the layout's page lists **Uses these assets** (thumbnails, each opens that asset), and every one of
   those assets lists **Used in these layouts**. Layout cards say "uses N".

Stored in `asset_links` (migration 0007). `GET /api/assets/:id` returns `uses` and `usedIn`;
`PATCH /api/admin/assets/:id {uses: [id, …]}` sets the list.

## The logo at the top of each brand

Each brand tab shows its logo large beside the headline, on the background it's made for, with a download button for every version of it (.ai, .eps, @4x.png…).

- **Choose it** by tagging a logo `primary` (Logos category). Without a tag, the library picks the logo that suits the page background best.
- **Several shapes:** tag each shape `primary` (e.g. landscape and portrait) and they sit side by side at one height, up to three. Tag both the on-dark and on-light versions of a shape: the one that suits the page is shown. A file named with "landscape" or "portrait" gets that label.
- Clicking the logo opens its details.
- Brands with no logos yet show the headline on its own.

## Pending approval

Mark an asset **pending approval** while it's waiting for sign-off. The library shows it with a yellow "Pending approval" band across every preview (cards, details, hero), and a note in its details not to use it in final work.

- **When uploading:** tick *Pending approval* above the queue and the whole batch goes in pending.
- **In admin's asset list:** *Mark pending* / *Approve* on each row. *Edit* has the same switch.
- **In the library, signed in:** *Mark pending* next to *Edit details*, and *Approve* in the note.
- **Downloads are locked** until it's approved. Visitors get *Download watermarked PNG* instead: the image with "Pending approval" burned in (the preview image for Illustrator, EPS, PDF and video). The original file answers 403 to anyone not signed in.
- **Admins** signed in to the library can still download the original (*Download … (admin)*).
- `/api/assets?pending=1` lists what's waiting.

## Linking to a colour

Every colour has a short link: **`/?green-dark`** opens the brand page, scrolls to *STL Green Dark* and highlights it. The name is the colour's name in lower case with hyphens, minus a short capitals prefix like `STL` ("STL-Black" → `/?black`).

- The link icon on each colour card copies its link and puts it in the address bar.
- A link without a brand goes to the first brand (in tab order) with that colour. If an earlier brand has a colour with the same name, the copied link includes the brand: `/?brand=rhythm&black`.
- `/?colour=green-dark` works too.
