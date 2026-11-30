// The poster's pictures while the Christmas season is on (docs/specs/holiday.md
// 3.1, 4.3): the bots' own Christmas tree first, then the Mona Lisa, who gets a
// Santa hat once her portrait is finished, then the rest in their usual order.
// Part of the lazy holiday chunk; pure (no DOM, no Node globals), so the offline
// generator and the tests import it too.

// An original drawing, made for Drawesome by scripts/poster/build.mjs (TREE_SCENE).
// finale: the star (the plan's slowPhase) is drawn twice as slowly; beats: after a rest.
export const XMAS_TREE = {
  id: 'xmas-tree', kind: 'painting', words: 'Deck the page.', caption: 'painting their own Christmas tree', seconds: 26, finale: 2, beats: 1,
  load: () => import('../data/poster/xmasTree.js'),
};

// The Mona Lisa round with the hat takes this long, so the portrait itself is
// painted at the same pace as without it: 32 s times the merged plan's makespan
// over the portrait's (scripts/poster/build.mjs prints the ratio; the holiday
// browser check measures the pace).
export const MONA_HAT_SECONDS = 36.7;

// The Mona Lisa's plan with the hat's phases after her own. The hat's inks are
// added to hers (each colour once); the slow finale stays on her last phase
// (the eyes), so the hat is drawn at the normal pace. A hat that does not fit
// leaves the portrait as it is.
export function mergeHat(base, hat) {
  try {
    const inks = base.inks.slice();
    const map = hat.inks.map((ink) => {
      if (!inks.includes(ink)) inks.push(ink);
      return inks.indexOf(ink);
    });
    if (hat.w !== base.w || hat.h !== base.h || base.bots.some(phases => phases.length !== base.bots[0].length)) return base;
    return {
      v: 1, id: base.id, w: base.w, h: base.h, inks, slowPhase: base.bots[0].length - 1,
      bots: base.bots.map((phases, bot) => [...phases, ...hat.bots[bot].map(jobs => jobs.map(([ink, ...strokes]) => [map[ink], ...strokes]))]),
    };
  } catch {
    return base;
  }
}

// The season's list from the page's own (selectPosterPictures: the operator's
// data-poster-pictures attribute and Save-Data already applied).
//   base      the page's list
//   attr      the data-poster-pictures attribute (null when absent)
//   saveData  the visitor asked for reduced data use: no pictures at all
export function seasonPictures(base, attr, saveData) {
  if (saveData) return base;
  const tree = attr === null || attr === undefined || String(attr).split(',').includes(XMAS_TREE.id);
  const mona = base.find(entry => entry.id === 'mona-lisa');
  const withHat = mona && {
    ...mona,
    seconds: MONA_HAT_SECONDS,
    load: () => Promise.all([mona.load(), import('../data/poster/monaHat.js').catch(() => null)])
      .then(([plain, hat]) => (hat ? { default: mergeHat(plain.default, hat.default) } : plain)),
  };
  return [...(tree ? [XMAS_TREE] : []), ...(withHat ? [withHat] : []), ...base.filter(entry => entry !== mona)];
}
