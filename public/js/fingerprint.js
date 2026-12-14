// Same fingerprint as src/fingerprint.ts, worked out in the browser before a file is uploaded.
const MiB = 1024 * 1024;
const FULL_HASH_MAX = 128 * MiB;
const SAMPLE = 8 * MiB;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** "sha256:…" (whole file, up to 128 MB) or "sample:…" (size + start, middle and end of a bigger file). */
export async function fingerprint(file) {
  if (file.size <= FULL_HASH_MAX) return `sha256:${hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))}`;
  const mid = Math.floor(file.size / 2) - SAMPLE / 2;
  const blob = new Blob([`${file.size}\n`, file.slice(0, SAMPLE), file.slice(mid, mid + SAMPLE), file.slice(file.size - SAMPLE)]);
  return `sample:${hex(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))}`;
}
