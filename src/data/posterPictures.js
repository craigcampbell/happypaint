// The pictures the homepage demo bots paint between headlines. Hand-picked: never
// choose sheets by category, search or /api/coloring-sheets/today (the library
// holds third-party characters that no index flag reliably marks).
//
// Each picture's stroke plan is generated offline by scripts/poster/build.mjs
// and loaded only when it is about to be shown. `seconds` is how long the round
// should take to paint. Plain ESM with no browser or Node globals.
export const POSTER_PICTURES = [
  // finale: the last phase (the dark detail lines and the eyes) is drawn this many times slower.
  // beats: its last marks (the two eyes) are each made after a short rest.
  { id: 'mona-lisa', kind: 'painting', words: 'Paint with us.', caption: 'painting their own Mona Lisa', seconds: 32, finale: 3, beats: 2,
    load: () => import('./poster/monaLisa.js') },
  { id: 'snail', kind: 'sheet', words: 'Color with us.', caption: 'coloring one of our pages', noun: 'snail', seconds: 22,
    art: '/media/poster/snail.webp', sheetId: 'rainbow-shell-snail-coloring-page', load: () => import('./poster/snail.js') },
  { id: 'whale', kind: 'sheet', words: 'Color with us.', caption: 'coloring one of our pages', noun: 'whale', seconds: 22,
    art: '/media/poster/whale.webp', sheetId: 'happy-whale-splashing-water-coloring-page', load: () => import('./poster/whale.js') },
];

export const POSTER_SHEET_IDS = POSTER_PICTURES.filter(entry => entry.sheetId).map(entry => entry.sheetId);

// Only the sheets shown on the poster may be opened by the /draw?sheet= link.
export function posterSheetId(value) {
  return POSTER_SHEET_IDS.includes(value) ? value : '';
}

// Which pictures this page view may show.
//   attr      the data-poster-pictures attribute of <html> (null when absent):
//             absent = all, otherwise a comma list of ids ("off" matches none)
//   saveData  true when the visitor asked for reduced data use
export function selectPosterPictures(attr, saveData) {
  if (saveData) return [];
  if (attr === null || attr === undefined) return POSTER_PICTURES;
  const allow = String(attr).split(',');
  return POSTER_PICTURES.filter(entry => allow.includes(entry.id));
}
