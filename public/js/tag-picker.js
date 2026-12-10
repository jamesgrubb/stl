// Tag picker: chips for the chosen tags, a box to type new ones (with suggestions), and, optionally,
// every saved tag as a chip to click. Tags typed here are saved to the library's tag list straight away.

import { api, esc, toast } from "./common.js";
import { loadSpell, misspelt, correctTag, nearTags } from "./tag-spell.js";

let library = null; // [{ tag, n }] shared by every picker on the page
let loading = null;
const listeners = new Set();

export function normTag(t) {
  return String(t).trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9\-_.]/g, "").slice(0, 40);
}

/** The saved tags ([{tag, n}]) and a way to hear when they change (returns an unsubscribe function). */
export const savedTags = () => library ?? [];
export function onTagsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Load (or reload) the saved tags. */
export function loadTags(token, { force = false } = {}) {
  if (!loading || force) {
    loading = api("/api/admin/tags", { token })
      .then(({ tags }) => {
        library = tags;
        listeners.forEach((fn) => fn());
      })
      .catch((e) => {
        loading = null;
        throw e;
      });
  }
  return loading;
}

// Closes the class attribute: adds a warning style and tooltip when a tag has a word the dictionary doesn't know.
function warnAttr(tag) {
  const bad = misspelt(tag);
  return bad.length ? ` warn" title="Check the spelling: ${esc(bad.join(", "))}"` : `"`;
}

async function rememberTags(token, tags) {
  const fresh = tags.filter((t) => !library?.some((x) => x.tag === t));
  if (!fresh.length) return;
  library = [...(library ?? []), ...fresh.map((tag) => ({ tag, n: 0 }))];
  listeners.forEach((fn) => fn());
  try {
    await api("/api/admin/tags", { method: "POST", token, body: { tags: fresh } });
  } catch (e) {
    toast(`Couldn't save the tag: ${e.message}`);
  }
}

/**
 * Mount a picker into `root`. Returns { get value(), set value(list), destroy() }.
 * options: token, value (array), showAll (list every saved tag), disabled, onChange(list), placeholder
 */
export function tagPicker(root, { token, value = [], showAll = false, disabled = false, onChange = () => {}, placeholder = "Add a tag…" } = {}) {
  let tags = [...new Set(value.map(normTag).filter(Boolean))];
  let active = -1; // highlighted suggestion
  const id = `tp-${Math.random().toString(36).slice(2, 8)}`;

  root.classList.add("tag-picker");
  root.innerHTML = `
    <div class="tp-box${disabled ? " disabled" : ""}">
      <span class="tp-chips"></span>
      <input class="tp-input" type="text" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="true" lang="en-GB"
        role="combobox" aria-expanded="false" aria-controls="${id}-list" aria-label="Add a tag" ${disabled ? "disabled" : ""}>
    </div>
    <ul class="tp-suggest" id="${id}-list" role="listbox" hidden></ul>
    ${showAll ? `<div class="tp-all"><span class="tp-all-label">Saved tags</span><span class="tp-all-list"></span></div>` : ""}`;
  const input = root.querySelector(".tp-input");
  const suggest = root.querySelector(".tp-suggest");

  const set = (list) => {
    tags = list;
    render();
    onChange([...tags]);
  };
  const add = (raw) => {
    const fresh = String(raw).split(",").map(normTag).filter((t) => t && !tags.includes(t));
    if (!fresh.length) return;
    rememberTags(token, fresh);
    set([...tags, ...fresh]);
  };
  const remove = (t) => set(tags.filter((x) => x !== t));
  const commit = () => {
    if (!input.value.trim()) return;
    add(input.value);
    input.value = "";
  };

  function matches() {
    const q = normTag(input.value);
    if (!q || !library) return [];
    return library
      .filter((x) => !tags.includes(x.tag) && x.tag.includes(q))
      .sort((a, b) => (b.tag.startsWith(q) - a.tag.startsWith(q)) || b.n - a.n || a.tag.localeCompare(b.tag))
      .slice(0, 8);
  }

  function renderSuggest() {
    const list = matches();
    const q = normTag(input.value);
    const exact = list.some((x) => x.tag === q) || tags.includes(q) || library?.some((x) => x.tag === q);
    const items = list.map((x) => ({ tag: x.tag, label: `${esc(x.tag)} <small>${x.n}</small>` }));
    if (q && !exact) {
      // Saved tags that look like what was meant, then the dictionary's correction, then the text as typed.
      const shown = new Set([...items.map((x) => x.tag), ...tags]);
      const near = nearTags(q, (library ?? []).map((x) => x.tag)).filter((t) => !shown.has(t));
      near.forEach((t) => (shown.add(t), items.push({ tag: t, label: `Did you mean <b>#${esc(t)}</b>?`, cls: "near" })));
      const fix = correctTag(q);
      if (fix && !shown.has(fix)) items.push({ tag: fix, label: `Add “${esc(fix)}” <small>spelling</small>`, cls: "new fix" });
      const bad = misspelt(q);
      items.push({
        tag: q,
        label: `Add “${esc(q)}”${bad.length ? ` <small>not in dictionary: ${bad.map(esc).join(", ")}</small>` : ""}`,
        cls: bad.length ? "new warn" : "new",
      });
    }
    active = Math.min(active, items.length - 1);
    suggest.innerHTML = items
      .map((x, i) => `<li role="option" data-tag="${esc(x.tag)}" aria-selected="${i === active}" class="${x.cls ?? ""}">${x.label}</li>`)
      .join("");
    suggest.hidden = items.length === 0 || document.activeElement !== input;
    input.setAttribute("aria-expanded", String(!suggest.hidden));
  }

  function render() {
    root.querySelector(".tp-chips").innerHTML = tags
      .map((t) => `<span class="tp-chip${warnAttr(t)}>#${esc(t)}${disabled ? "" : `<button type="button" data-remove="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button>`}</span>`)
      .join("");
    const all = root.querySelector(".tp-all-list");
    if (all) {
      all.innerHTML = library?.length
        ? library
            .map(
              (x) => `<span class="tp-saved${warnAttr(x.tag)} aria-pressed="${tags.includes(x.tag)}"><button type="button" class="tag" data-toggle="${esc(x.tag)}" aria-pressed="${tags.includes(x.tag)}" ${disabled ? "disabled" : ""}>#${esc(x.tag)} <small>${x.n}</small></button><button type="button" class="tp-del" data-delete="${esc(x.tag)}" title="Delete this tag everywhere" aria-label="Delete tag ${esc(x.tag)} everywhere">×</button></span>`
            )
            .join("")
        : `<small class="hint">${library ? "No tags yet. Type one above." : "Loading…"}</small>`;
    }
    renderSuggest();
  }

  input.addEventListener("input", () => {
    if (input.value.includes(",")) {
      add(input.value);
      input.value = "";
    }
    active = 0;
    renderSuggest();
  });
  input.addEventListener("keydown", (e) => {
    const opts = [...suggest.querySelectorAll("li")];
    if (e.key === "ArrowDown" && opts.length) {
      e.preventDefault();
      active = (active + 1) % opts.length;
      renderSuggest();
    } else if (e.key === "ArrowUp" && opts.length) {
      e.preventDefault();
      active = (active - 1 + opts.length) % opts.length;
      renderSuggest();
    } else if (e.key === "Enter" || (e.key === "Tab" && input.value.trim())) {
      e.preventDefault(); // Enter in the tag box never submits (or cancels) the surrounding form
      if (!input.value.trim()) return;
      add(!suggest.hidden && opts[active] ? opts[active].dataset.tag : input.value);
      input.value = "";
      active = -1;
      renderSuggest();
    } else if (e.key === "Backspace" && !input.value && tags.length) {
      remove(tags.at(-1));
    } else if (e.key === "Escape" && !suggest.hidden) {
      e.stopPropagation(); // don't close the dialog
      e.preventDefault();
      suggest.hidden = true;
    }
  });
  input.addEventListener("focus", renderSuggest);
  // Leaving the box (e.g. clicking Save) keeps what was typed. Runs at once, before the click that caused it.
  // Clicking a suggestion doesn't blur: its mousedown is cancelled below.
  input.addEventListener("blur", () => {
    commit();
    suggest.hidden = true;
  });
  root.querySelector(".tp-box").addEventListener("click", (e) => e.target === e.currentTarget && input.focus());

  root.addEventListener("mousedown", (e) => e.target.closest(".tp-suggest li") && e.preventDefault()); // keep focus
  root.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-remove], [data-toggle], [data-delete], .tp-suggest li");
    if (!t || disabled) return;
    if (t.dataset.remove) remove(t.dataset.remove);
    else if (t.dataset.toggle) tags.includes(t.dataset.toggle) ? remove(t.dataset.toggle) : add(t.dataset.toggle);
    else if (t.matches(".tp-suggest li")) {
      add(t.dataset.tag);
      input.value = "";
      input.focus();
    } else if (t.dataset.delete) {
      const tag = t.dataset.delete;
      const n = library.find((x) => x.tag === tag)?.n ?? 0;
      if (!confirm(n ? `Delete #${tag}? It will be removed from ${n} asset${n === 1 ? "" : "s"}.` : `Delete #${tag} from the tag list?`)) return;
      try {
        await api(`/api/admin/tags/${encodeURIComponent(tag)}`, { method: "DELETE", token });
        library = library.filter((x) => x.tag !== tag);
        if (tags.includes(tag)) remove(tag);
        listeners.forEach((fn) => fn());
        toast(`Deleted #${tag}`);
      } catch (err) {
        toast(err.message);
      }
    }
  });

  listeners.add(render);
  render();
  if (!library) loadTags(token).catch(() => {});
  loadSpell().then((ok) => ok && render());

  return {
    /** The tags, including anything typed but not yet turned into a chip. */
    get value() {
      commit();
      return [...tags];
    },
    set value(list) {
      tags = [...new Set(list.map(normTag).filter(Boolean))];
      render();
    },
    destroy() {
      listeners.delete(render);
    },
  };
}
