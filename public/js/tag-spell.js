// Spelling for tags: a British English dictionary (nspell + dictionary-en-gb, both vendored under /vendor/spell),
// loaded the first time a tag box appears, plus near-matches against the tags already saved.
// A tag is split into words on "-", "_" and "."; words with digits or of two letters or fewer are never flagged.

// Words a brand library uses that aren't in a general dictionary.
const DOMAIN = `rgb rgba cmyk hex pms pantone eps svg png jpg jpeg pdf psd tif tiff gif webp ase ai indd idml
  logo logos logotype wordmark lockup lockups favicon monochrome mono duotone offblack offwhite onlight ondark
  stl aps gobo gobos led leds hd uhd 4k 8k dpi ppi bleed artboard keynote powerpoint pptx docx
  linkedin instagram tiktok youtube facebook twitter whatsapp ig fb yt cta ctas ui ux mockup mockups`.split(/\s+/);

let checker = null;
let loading = null;

/** Load the dictionary once. Resolves to true when spelling can be checked, false if it couldn't load. */
export function loadSpell() {
  loading ??= Promise.all([
    import("/vendor/spell/nspell.mjs"),
    fetch("/vendor/spell/en-gb.aff").then((r) => r.text()),
    fetch("/vendor/spell/en-gb.dic").then((r) => r.text()),
  ])
    .then(([m, aff, dic]) => {
      checker = m.default(aff, dic);
      DOMAIN.forEach((w) => checker.add(w));
      return true;
    })
    .catch(() => false);
  return loading;
}

export const spellReady = () => !!checker;

const words = (tag) => tag.split(/[-_.]+/).filter(Boolean);
const checkable = (w) => w.length > 2 && !/\d/.test(w);

/** The words in a tag that aren't in the dictionary ([] until the dictionary has loaded). */
export function misspelt(tag) {
  if (!checker) return [];
  return [...new Set(words(tag).filter((w) => checkable(w) && !checker.correct(w)))];
}

/** The tag with each misspelt word replaced by the dictionary's first suggestion, or null if there's nothing to offer. */
export function correctTag(tag) {
  const bad = misspelt(tag);
  if (!bad.length) return null;
  const fix = {};
  for (const w of bad) {
    const s = checker.suggest(w)[0];
    if (!s) return null;
    fix[w] = s.toLowerCase().replace(/\s+/g, "-");
  }
  const out = tag.replace(/[^-_.]+/g, (w) => fix[w] ?? w);
  return out === tag ? null : out;
}

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const squash = (t) => t.replace(/[-_.]/g, "").replace(/s$/, "");

/** Saved tags that look like a typo or variant of `q` (e.g. "on-linght" → "on-light", "logo" → "logos"). */
export function nearTags(q, saved) {
  if (q.length < 3) return [];
  return saved
    .filter((t) => t !== q && (squash(t) === squash(q) || (q.length >= 4 && distance(t, q) <= (q.length >= 7 ? 2 : 1))))
    .slice(0, 3);
}
