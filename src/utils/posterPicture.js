// A picture on the homepage poster (the Mona Lisa, a coloring page): reading
// its generated plan, working out where it goes on the stage, and turning it
// into the painters' jobs there. Pure
// functions: no DOM, no Node globals. Kept apart from posterPlan.js (which
// re-exports everything here) so that the page can fetch this module together
// with the first picture instead of shipping it in its first download.

export const PICTURE_MIN = { w: 100, h: 150 }; // a picture box smaller than this is not shown

// ---- picture plans ----------------------------------------------------------
// A picture (the Mona Lisa, a coloring page) arrives as a generated data module:
//   { v: 1, id, w, h, inks: ['#rrggbb', ...], bots: [pip, fern, momo, zed] }
// Each bot is a list of 1 to 4 phases, each phase a list of jobs in painting
// order, each job [inkIndex, stroke, ...] and each stroke
// [width, x0, y0, dx1, dy1, ...], all whole numbers in plan units (w x h).
// It is checked like any other input before a round is built on it. A marker
// may pass the paper's edge by at most 3% of the paper's width, half the
// marker's own width included: picture strokes land on every opaque pixel of
// the fill canvas, and the letters of the message line are opaque pixels a
// little further out.

// Reads a plan in one pass: throws on the first thing that is wrong (the
// message names it), otherwise returns the plan decoded.
function readPlan(plan) {
  const whole = Number.isInteger;
  const isList = Array.isArray;
  const fail = (what) => { throw new Error(what); };
  if (!plan || typeof plan !== 'object' || Object.keys(plan).sort().join() !== 'bots,h,id,inks,v,w') fail('keys');
  const { v, id, w, h, inks, bots } = plan;
  if (v !== 1) fail('version');
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) fail('id');
  if (!whole(w) || !whole(h) || w < 16 || h < 16 || w > 4096 || h > 4096) fail('size');
  if (!isList(inks) || inks.length > 24 || !inks.every(ink => typeof ink === 'string' && /^#[0-9a-f]{6}$/.test(ink))) fail('inks');
  if (!isList(bots) || bots.length !== 4) fail('bots');
  const edge = 0.03 * w;
  const phases = [];
  let jobs = 0;
  let strokes = 0;
  let points = 0;
  bots.forEach((list, bot) => {
    if (!isList(list) || !list.length || list.length > 4) fail('phases');
    list.forEach((phase, p) => {
      if (!isList(phase)) fail('phase');
      while (phases.length <= p) phases.push([[], [], [], []]);
      for (const job of phase) {
        if (!isList(job) || job.length < 2 || !whole(job[0]) || !inks[job[0]]) fail('job');
        if ((jobs += 1) > 1500) fail('jobs');
        const decoded = { ink: inks[job[0]], strokes: [] };
        for (let s = 1; s < job.length; s += 1) {
          const stroke = job[s];
          if (!isList(stroke) || stroke.length < 3 || stroke.length % 2 !== 1 || !stroke.every(whole)) fail('stroke');
          if ((strokes += 1) > 3000) fail('strokes');
          if ((points += (stroke.length - 1) / 2) > 20000) fail('points');
          const width = stroke[0];
          if (width < 1 || width > 0.2 * w) fail('width');
          // How close to an edge the middle of the marker may come.
          const reach = width / 2 - edge;
          const path = [];
          let x = 0;
          let y = 0;
          for (let i = 1; i < stroke.length; i += 2) {
            x += stroke[i];
            y += stroke[i + 1];
            if (x < reach || x > w - reach || y < reach || y > h - reach) fail('paper');
            path.push([x, y]);
          }
          decoded.strokes.push({ width, points: path });
        }
        phases[p][bot].push(decoded);
      }
    });
  });
  if (!jobs) fail('empty');
  return { id, w, h, inks, phases };
}

// { ok: true } or { ok: false, error }, where error names what is wrong:
// keys, version, id, size, inks, bots, phases, phase, job, stroke, width,
// paper (a marker leaves the paper), jobs, strokes or points (too many), empty.
// Never throws.
export function validatePicturePlan(plan) {
  try {
    readPlan(plan);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

// { id, w, h, inks, phases } with phases[p][bot] = [{ ink: '#rrggbb',
// strokes: [{ width, points }] }] in plan units; every phase has an entry for
// every bot. Throws when the plan is not valid.
export function decodePicture(plan) {
  return readPlan(plan);
}

// A decoded picture as the jobs the painters are given (see posterPlan.js),
// scaled onto its sheet of paper: phases[p][bot] = [job], with `box` the paper
// in stage pixels. Every job takes its `bulge` and `pause` from the round's
// seeded generator. `finale`, for a picture of more than one phase, is how
// many times slower the last phase is drawn (the Mona Lisa's dark lines and
// eyes would otherwise flash by). A marker is never thinner than 1.4 px.
export function picturePhases(scene, box, finale, rand) {
  const k = box.w / scene.w;
  const last = scene.phases.length > 1 && finale ? scene.phases.length - 1 : -1;
  return scene.phases.map((perBot, phase) => perBot.map(jobs => jobs.map(({ ink, strokes }) => ({
    layer: 'fill', color: ink, picture: true, bulge: rand(), pause: rand(), slow: phase === last ? finale : 1,
    strokes: strokes.map(({ width, points }) => ({ width: Math.max(1.4, width * k), points: points.map(([x, y]) => [box.x + x * k, box.y + y * k]) })),
  }))));
}

// Where a picture and its line of poster type go on a stage of width x height.
//   aspect   the picture's width / height
//   words    the message, e.g. 'Paint with us.' (printed in capitals)
//   measure  (text, size) -> { width, cap } for the poster face at that size
//   park     px to keep clear under the type of a narrow stage, for name tags
//            that wait there in two rows (0: they fit in one, below the stage)
// A narrow stage stacks the picture above one line of type; a wide one puts
// the picture on the right, under half the width, beside one word per row.
// Returns { narrow, box: { x, y, w, h }, rows } with rows shaped like the
// headline's ({ text, size, x, baseline, width, capHeight }), or null when the
// picture would come out smaller than PICTURE_MIN.
export function pictureLayout({ width, height, aspect, words, measure, park = 0 }) {
  const narrow = width < 620;
  const pad = Math.max(10, 0.025 * width);
  const text = words.toUpperCase().trim();
  let box;
  let rows;
  if (narrow) {
    const size = Math.min(0.24 * width, ((width - 2 * pad) / measure(text, 100).width) * 100);
    const type = measure(text, size);
    const bottom = Math.max(6, park, 0.12 * size); // room for the print shadow under the type
    const gap = Math.max(10, 0.2 * size);
    const top = Math.max(6, 0.02 * width);
    let ph = height - top - gap - type.cap - bottom;
    let pw = ph * aspect;
    if (pw > width - 2 * pad) { pw = width - 2 * pad; ph = pw / aspect; }
    // A stage taller than the block needs gets the block centred.
    const y = top + Math.max(0, (height - top - (ph + gap + type.cap + bottom)) / 2);
    box = { x: (width - pw) / 2, y, w: pw, h: ph };
    rows = [{ text, size, x: (width - type.width) / 2, baseline: y + ph + gap + type.cap, width: type.width, capHeight: type.cap }];
  } else {
    const top = Math.max(8, 0.02 * height);
    const shadow = 10;
    let ph = height - top - shadow;
    let pw = ph * aspect;
    if (pw > 0.5 * width) { pw = 0.5 * width; ph = pw / aspect; }
    box = { x: width - pad - pw - 4, y: top + (height - top - shadow - ph) / 2, w: pw, h: ph };
    const column = box.x - Math.max(24, 0.04 * width) - pad;
    // One word per row, in the headline's own rhythm; `tall` is the stack's
    // height, the last row's descent and print shadow included.
    const build = (shrink) => {
      const placed = [];
      let y = 0;
      let tall = 0;
      for (const word of text.split(/\s+/)) {
        const size = Math.min(0.5 * column, (column / measure(word, 100).width) * 100) * shrink;
        const type = measure(word, size);
        if (!placed.length) y = 0.16 * size;
        const baseline = y + type.cap;
        placed.push({ text: word, size, x: pad, baseline, width: type.width, capHeight: type.cap });
        y = baseline + 0.17 * size;
        tall = y + 0.06 * size;
      }
      return { placed, tall };
    };
    let stack = build(1);
    if (stack.tall > height) stack = build(height / stack.tall);
    rows = stack.placed;
  }
  if (!(box.h >= PICTURE_MIN.h && box.w >= PICTURE_MIN.w)) return null;
  return { narrow, box, rows };
}
