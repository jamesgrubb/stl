// A fingerprint of a file's bytes, the same here and in the browser (public/js/fingerprint.js):
//   up to 128 MiB:  "sha256:" + SHA-256 of the whole file
//   larger:         "sample:" + SHA-256 of `${size}\n` + first 8 MiB + 8 MiB from the middle + last 8 MiB
// Sampling keeps multi-gigabyte videos quick to check; two different big files matching on size and all three
// samples is vanishingly unlikely.

const MiB = 1024 * 1024;
export const FULL_HASH_MAX = 128 * MiB;
export const SAMPLE = 8 * MiB;
export const FINGERPRINT = /^(sha256|sample):[0-9a-f]{64}$/;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The three sampled ranges [offset, length] for a large file. */
export function sampleRanges(size: number): [number, number][] {
  return [
    [0, SAMPLE],
    [Math.floor(size / 2) - SAMPLE / 2, SAMPLE],
    [size - SAMPLE, SAMPLE],
  ];
}

/** Fingerprint of an object already in R2. */
export async function fingerprintObject(bucket: R2Bucket, key: string, size: number): Promise<string | null> {
  if (size <= FULL_HASH_MAX) {
    const obj = await bucket.get(key);
    if (!obj) return null;
    const ds = new crypto.DigestStream("SHA-256");
    await obj.body.pipeTo(ds);
    return `sha256:${hex(await ds.digest)}`;
  }
  const parts: Uint8Array[] = [new TextEncoder().encode(`${size}\n`)];
  for (const [offset, length] of sampleRanges(size)) {
    const obj = await bucket.get(key, { range: { offset, length } });
    if (!obj) return null;
    parts.push(new Uint8Array(await obj.arrayBuffer()));
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (all.set(p, at), (at += p.length));
  return `sample:${hex(await crypto.subtle.digest("SHA-256", all))}`;
}
