/** Classify a file into a broad "kind" used for filtering and choosing a preview. */
export function kindFor(mime: string, fileName: string): string {
  const ext = extOf(fileName);
  const m = mime.toLowerCase();

  if (m === "image/svg+xml" || ext === "svg") return "vector";
  if (["ai", "eps"].includes(ext)) return "vector";
  if (["psd", "fig", "sketch", "xd", "indd", "aep", "prproj"].includes(ext)) return "design";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("font/") || ["ttf", "otf", "woff", "woff2"].includes(ext)) return "font";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext) || m.includes("zip")) return "archive";
  if (
    m === "application/pdf" ||
    ["pdf", "doc", "docx", "ppt", "pptx", "key", "xls", "xlsx", "txt", "md"].includes(ext)
  )
    return "document";
  return "other";
}

export function extOf(fileName: string): string {
  const i = fileName.lastIndexOf(".");
  return i === -1 ? "" : fileName.slice(i + 1).toLowerCase();
}

/** Browsers often send an empty or generic type for design files; fill in what we can. */
const MIME_BY_EXT: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  m4v: "video/x-m4v",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  pdf: "application/pdf",
  zip: "application/zip",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  ai: "application/postscript",
  eps: "application/postscript",
  psd: "image/vnd.adobe.photoshop",
};

export function normaliseMime(mime: string | undefined, fileName: string): string {
  const m = (mime || "").trim().toLowerCase();
  if (m && m !== "application/octet-stream") return m;
  return MIME_BY_EXT[extOf(fileName)] ?? "application/octet-stream";
}

/** Make a file name safe for an R2 key and a URL path segment. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 120);
  return cleaned || "file";
}

export const USE_ON = ["light", "dark", "any"] as const;
export type UseOn = (typeof USE_ON)[number];

/**
 * Which background a file is made for, guessed from its name (null = can't tell):
 * backgrounds, patterns and photos bring their own ("any"); white / reversed artwork goes on dark;
 * black / "on light" artwork goes on light. Same rules as migration 0006 and guessUseOn in public/js/common.js.
 */
export function guessUseOn(fileName: string): UseOn | null {
  const n = fileName.toLowerCase().replace(/[\s\-_.@]/g, "");
  if (/background|pattern|texture|photo|stars/.test(n)) return "any";
  if (/white|ondark|reverse|negative|knockout/.test(n)) return "dark";
  if (/onlight|black|positive/.test(n)) return "light";
  return null;
}
