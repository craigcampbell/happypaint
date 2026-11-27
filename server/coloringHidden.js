// Coloring sheets kept out of the library (2026-11-26).
//
// The owner's library index (coloring-library/index.json, not in git) is served
// as-is, except for the sheets listed here. They show R-rated horror film
// villains or gore, and several were labelled for ages 3 to 9, so a child could
// pick them in any room. They are hidden from the search index, from "today's
// theme" and from the image routes. The files stay on disk; removing an id here
// brings its sheet back.
//
// Pure: no imports, no I/O. server.js applies it when it loads the index.

export const HIDDEN_COLORING_SHEET_IDS = new Set([
  'chucky-doll-horror-coloring-page',
  'michael-myers-horror-coloring-page',
  'jason-voorhees-in-forest-coloring-page',
  'pennywise-the-clown-coloring-page',
  'ghostface-mask-coloring-page',
  'bloody-claws-coloring-page',
]);

// The index without the hidden sheets: { raw, sheets }. `raw` is the JSON the
// search route sends. When nothing is hidden the owner's file is sent byte for
// byte. A file that is not an object with a sheets array is passed through as
// an empty library, as before.
export function filterColoringIndex(rawText, hidden = HIDDEN_COLORING_SHEET_IDS) {
  const parsed = JSON.parse(rawText);
  const all = Array.isArray(parsed?.sheets) ? parsed.sheets : [];
  const sheets = all.filter((sheet) => !hidden.has(sheet?.id));
  if (sheets.length === all.length) return { raw: rawText, sheets };
  const next = { ...parsed, sheets };
  if (typeof parsed.count === 'number') next.count = sheets.length;
  return { raw: JSON.stringify(next), sheets };
}

// True when a request path under /coloring-sheets/full or /coloring-sheets/thumbs
// names a hidden sheet ("/<id>.png", "/<id>.webp", percent-encoded or not).
export function isHiddenSheetPath(path, hidden = HIDDEN_COLORING_SHEET_IDS) {
  let name = String(path || '').replace(/^\/+/, '');
  try {
    name = decodeURIComponent(name);
  } catch {
    return false; // malformed escapes: express.static answers it
  }
  const id = name.replace(/\.[a-z0-9]+$/i, '');
  return hidden.has(id);
}
