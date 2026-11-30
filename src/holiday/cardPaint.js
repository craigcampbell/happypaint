// The Jam Pass block's decorations, painted by the four demo bots (docs/specs/
// holiday.md 6.3, 6.4): a string of lights across the postcard, a Santa hat on
// the whale, snowflakes in the postcard's sky and on the Jam Pass card. Once
// per page view, when the block comes into view; finished at once for the
// calm (reduced motion, Save-Data, snow paused). A small engine of its own:
// each bot gets its jobs phase by phase (the lights' wires and the hat's red
// body, then the bulbs, the fur and the folds, then the hat's outline), the
// snowflakes fill whoever is waiting, and the markers move at one pace so the
// whole decoration takes about eight seconds at any width.
import { BOTS } from '../data/bots';
import { calmData, snowOn } from './calm.js';
import { paintGlows } from './glow.js';
import { INK, PAPER, POSTCARD, POSTCARD_FLAKES, flakeStrokes, mapThrough, mirrorBox, placeFlakes, postcardLights, seeded } from './geometry.js';

const HOP = 2.6; // a lifted pen moves this many times faster (posterPlan.js TRAVEL_BOOST)
const SECONDS = 8;
const WIRE_BOTS = [3, 2, 1, 3]; // the postcard's four swags: Zed, Momo, Fern, Zed
const ROOM = 70; // the bots' layer reaches this far above (and below) the sheet: .xmas-bots in holiday.css

let hatPlan = null;
const loadHat = () => hatPlan || (hatPlan = import('../data/poster/whaleHat.js').then(m => decodeHat(m.default)).catch(() => null));
// The whale-hat plan (src/utils/posterPicture.js format, in postcard px) as
// jobs[bot][phase] = [{ color, strokes: [{ width, points }] }].
function decodeHat(plan) {
  return plan.bots.map(phases => phases.map(jobs => jobs.map(([ink, ...strokes]) => ({
    color: plan.inks[ink],
    strokes: strokes.map(([width, ...flat]) => {
      const points = [];
      for (let i = 0, x = 0, y = 0; i < flat.length; i += 2) points.push([x += flat[i], y += flat[i + 1]]);
      return { width, points };
    }),
  }))));
}

// The image's layout box to the fraction of a pixel (offsetLeft and clientWidth
// are rounded): its untransformed border box in its offset parent, from where
// the browser drew it, when that parent is not itself transformed.
function exactBox(img, cs, matrix) {
  const px = name => parseFloat(cs[name]) || 0;
  const border = ['borderLeftWidth', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth'].map(px);
  const pad = ['paddingLeft', 'paddingTop', 'paddingRight', 'paddingBottom'].map(px);
  const outer = cs.boxSizing === 'border-box' ? [px('width'), px('height')] : [px('width') + border[0] + border[2] + pad[0] + pad[2], px('height') + border[1] + border[3] + pad[1] + pad[3]];
  let left = img.offsetLeft;
  let top = img.offsetTop;
  const parent = img.offsetParent;
  if (parent && outer[0] && getComputedStyle(parent).transform === 'none') {
    const r = img.getBoundingClientRect();
    const p = parent.getBoundingClientRect();
    left = r.left + r.width / 2 - (matrix ? matrix[4] : 0) - p.left - parent.clientLeft - outer[0] / 2;
    top = r.top + r.height / 2 - (matrix ? matrix[5] : 0) - p.top - parent.clientTop - outer[1] / 2;
  }
  if (!outer[0]) return img;
  return {
    offsetLeft: left, offsetTop: top, offsetWidth: outer[0], offsetHeight: outer[1], clientLeft: border[0] + pad[0], clientTop: border[1] + pad[1],
    clientWidth: outer[0] - border[0] - border[2] - pad[0] - pad[2], clientHeight: outer[1] - border[1] - border[3] - pad[1] - pad[3],
  };
}

const el = (tag, className, parent) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.setAttribute('aria-hidden', 'true');
  parent?.append(node);
  return node;
};
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// [t, x, y][] (t rising) less the points that lie, within a pixel, on the straight
// and even-paced line between the points kept either side: a bot's track in as
// few keyframes as follow its pen to within a pixel.
function simplify(points) {
  const keep = [points[0]];
  let a = 0;
  for (let k = 2; k < points.length; k += 1) {
    const [ta, xa, ya] = points[a];
    const [tk, xk, yk] = points[k];
    let straight = k - a < 48;
    for (let i = a + 1; straight && i < k; i += 1) {
      const f = (points[i][0] - ta) / (tk - ta || 1);
      straight = Math.hypot(xa + (xk - xa) * f - points[i][1], ya + (yk - ya) * f - points[i][2]) <= 1;
    }
    if (!straight) keep.push(points[a = k - 1]);
  }
  if (points.length > 1) keep.push(points[points.length - 1]);
  return keep;
}

// Mounts the decorations of one block and returns its cleanup.
//   sheet      the element the overlay and the bots go in (the image's offset parent)
//   img        the postcard image
//   card       the Jam Pass card and its flake canvas (homepage only), else null
//   watch      what has to be in view to start
export function mountCard({ sheet, img, card = null, flakeBox = null, watch }) {
  const calm = calmData();
  const over = el('div', 'xmas-postcard', sheet);
  over.dataset.xmas = 'waiting';
  const canvas = el('canvas', '', over);
  const ctx = canvas.getContext('2d');
  // Small canvases of their own (a canvas repainted every frame costs its whole size to hand over
  // on a slow phone): the card's snowflakes, in card coordinates, and a postcard flake below the
  // band the lights and the hat are painted in, in the overlay's. Surface 'c<i>' is bits[i].
  let bits = [];
  const crowd = el('div', 'xmas-bots', sheet);
  const tags = BOTS.map((bot) => {
    const tag = el('span', 'jam-tag', crowd);
    tag.style.setProperty('--tag', bot.tag);
    // (A fixed template: the bot's name goes in as text.)
    tag.innerHTML = `<svg width="18" height="20" viewBox="0 0 18 20"><path d="M2 1.5 16 10l-6.6 1.4L6 18Z" fill="var(--tag)" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/></svg><b><small> the bot</small></b>`;
    tag.lastChild.prepend(bot.name);
    tag.toggleAttribute('data-idle', true);
    return tag;
  });

  let geo = null; // layout, read once per placement
  let hat = null;
  let run = null; // { bots, rate, clock, end, anims, t0, lag, follow }
  let state = 'waiting';
  let raf = 0;
  let onScreen = false;
  let near = false;
  let tick = 0;
  let disposed = false;
  const surface = s => (s === 'p' ? ctx : bits[Number(s.slice(1))]?.ctx);

  // Lays the overlay over the image: { box, matrix }.
  const layOver = () => {
    const cs = getComputedStyle(img);
    const t = cs.transform;
    const m = t && t !== 'none' ? new DOMMatrix(t) : null;
    const matrix = m && [m.a, m.b, m.c, m.d, m.e, m.f];
    const box = mirrorBox(exactBox(img, cs, matrix));
    Object.assign(over.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px', transform: m ? t : '', transformOrigin: `${box.origin[0]}px ${box.origin[1]}px` });
    return { box, matrix };
  };
  // Lays the overlay over the image and reads the rest of the layout (one layout read).
  const measure = () => {
    const { box, matrix } = layOver();
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const cardBox = card && flakeBox ? { x: card.offsetLeft, y: card.offsetTop, w: card.clientWidth, h: card.clientHeight } : null;
    geo = { box, matrix, cardBox, scale, k: box.width / POSTCARD.w, w: sheet.clientWidth, h: sheet.clientHeight, taken: card ? takenRects() : [] };
  };
  // The overlay's canvas: the postcard's width, `band` CSS px of it from the top.
  const size = (band) => {
    const { box, scale } = geo;
    canvas.width = Math.round(box.width * scale);
    canvas.height = Math.max(1, Math.round(band * scale));
    canvas.style.height = `${canvas.height / scale}px`;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };
  // Where a point of a surface is in the sheet (the bots' coordinates).
  const toSheet = (s, point) => (s === 'p' || !bits[Number(s.slice(1))].card ? mapThrough(geo.box, geo.matrix, point) : [geo.cardBox.x + point[0], geo.cardBox.y + point[1]]);

  // Everything on the card a flake must keep clear of, card-relative, grown by 10 px.
  function takenRects() {
    const origin = card.getBoundingClientRect();
    const rects = [];
    const add = (r) => { if (r.width && r.height) rects.push({ x: r.left - origin.left - 10, y: r.top - origin.top - 10, w: r.width + 20, h: r.height + 20 }); };
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) add(r);
    }
    for (const node of card.querySelectorAll('a, .plan-name, .xmas-tag, .xmas-bow, .xmas-ribbon')) add(node.getBoundingClientRect());
    // The bullets' tick marks (drawn by CSS, so not text).
    for (const node of card.querySelectorAll('li')) {
      const r = node.getBoundingClientRect();
      add({ left: r.left, top: r.top, width: 26, height: r.height });
    }
    // A flake under the postcard (it lies over the card on wide screens) would never be seen.
    add(img.getBoundingClientRect());
    return rects;
  }

  // A canvas just big enough for one flake at (x, y) of `parent`, drawn on in its coordinates.
  const flakeSurface = (parent, x, y, size, onCard) => {
    const pad = 4;
    const side = size + 2 * pad;
    const el2 = el('canvas', '', parent);
    const { scale } = geo;
    el2.width = Math.ceil(side * scale);
    el2.height = Math.ceil(side * scale);
    Object.assign(el2.style, { left: `${x - side / 2}px`, top: `${y - side / 2}px`, width: `${side}px`, height: `${side}px` });
    const c = el2.getContext('2d');
    c.setTransform(scale, 0, 0, scale, -(x - side / 2) * scale, -(y - side / 2) * scale);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    bits.push({ el: el2, ctx: c, card: onCard });
    return `c${bits.length - 1}`;
  };

  // ---- what is painted, in surface coordinates ('p' the postcard overlay, 'c<i>' a small canvas) ----
  const plan = () => {
    const { k, box, cardBox } = geo;
    const rand = seeded(20261225);
    const scale = stroke => ({ width: stroke.width * k, points: stroke.points.map(([x, y]) => [x * k, y * k]) });
    const job = (s, color, strokes) => ({ s, color, strokes });
    const phases = [0, 1, 2].map(() => BOTS.map(() => []));
    const lights = postcardLights(box.width, rand);
    lights.wires.forEach((wire, i) => phases[0][WIRE_BOTS[i]].push(job('p', INK, [scale(wire)])));
    const glows = [];
    for (const bulb of lights.bulbs) {
      phases[1][bulb.owner].push(job('p', INK, [scale(bulb.socket)]), job('p', bulb.colour, [scale(bulb.body)]), job('p', PAPER, [scale(bulb.shine)]));
      glows.push({ at: [bulb.at[0] * k, bulb.at[1] * k], size: bulb.size * k, colour: bulb.colour });
    }
    if (hat) hat.forEach((list, bot) => list.forEach((jobs, phase) => { for (const j of jobs) phases[Math.min(2, phase)][bot].push(job('p', j.color, j.strokes.map(scale))); }));
    // The overlay's canvas reaches down to the lowest ink of the lights and the hat.
    let band = 0;
    for (const perBot of phases) for (const list of perBot) for (const j of list) for (const stroke of j.strokes) for (const [, y] of stroke.points) band = Math.max(band, y + stroke.width / 2 + 2);
    band = Math.min(box.height, Math.ceil(band));
    size(band);
    // Each snowflake is a thick rim and then a thin paper core, painted by one bot in that order
    // (handed out apart, the core could go to a bot that got there first, and the rim covered it).
    const fillers = [];
    const flake = (s, x, y, size, rim) => {
      const turn = rand() * Math.PI;
      const core = Math.max(1.6, size * 0.1);
      fillers.push([job(s, rim, flakeStrokes(x, y, size, turn, core + 2)), job(s, PAPER, flakeStrokes(x, y, size, turn, core))]);
    };
    if (cardBox) {
      const wide = window.innerWidth > 600;
      for (const spot of placeFlakes(geo.taken, cardBox.w, cardBox.h, { min: wide ? 22 : 16, max: wide ? 40 : 28, edge: 12, rand })) flake(flakeSurface(flakeBox, spot.x, spot.y, spot.size, true), spot.x, spot.y, spot.size, '#4fd4e6');
    }
    for (const [x, y, size] of POSTCARD_FLAKES) {
      const s = Math.max(12, size * k);
      const low = y * k + s / 2 + (Math.max(1.6, s * 0.1) + 2) / 2;
      flake(low <= band ? 'p' : flakeSurface(over, x * k, y * k, s, false), x * k, y * k, s, '#3d8bf2');
    }
    return { phases, fillers, glows };
  };

  // Each bot's list of timed segments: { t0, t1, from, to, s?, a?, b?, color?, width? }
  // (from/to in the sheet, a/b on the surface when the pen is down).
  const schedule = ({ phases, fillers }) => {
    const { w, h } = geo;
    const bots = BOTS.map((_, i) => ({ at: [w * (0.15 + 0.23 * i), h + 30], clock: 0, segs: [] }));
    const hopTo = (bot, to) => {
      const t1 = bot.clock + Math.max(0.01, dist(bot.at, to) / HOP);
      bot.segs.push({ t0: bot.clock, t1, from: bot.at, to });
      bot.clock = t1;
      bot.at = to;
    };
    // What a snowflake costs a bot standing where it is (drawn in surface px: near enough to the sheet's).
    const costOf = (bot, group) => {
      let cost = dist(bot.at, toSheet(group[0].s, group[0].strokes[0].points[0])) / HOP;
      for (const j of group) {
        for (const stroke of j.strokes) for (let i = 1; i < stroke.points.length; i += 1) cost += dist(stroke.points[i - 1], stroke.points[i]);
        cost += j.strokes.length * 4;
      }
      return cost;
    };
    const give = (bot, j) => {
      for (const stroke of j.strokes) {
        hopTo(bot, toSheet(j.s, stroke.points[0]));
        for (let i = 1; i < stroke.points.length; i += 1) {
          const a = stroke.points[i - 1];
          const b = stroke.points[i];
          const to = toSheet(j.s, b);
          const t1 = bot.clock + Math.max(0.01, dist(bot.at, to));
          bot.segs.push({ t0: bot.clock, t1, from: bot.at, to, s: j.s, a, b, color: j.color, width: stroke.width });
          bot.clock = t1;
          bot.at = to;
        }
      }
    };
    const giveAll = (bot, group) => group.forEach(j => give(bot, j));
    const queue = fillers.slice();
    for (const perBot of phases) {
      perBot.forEach((list, i) => list.forEach(j => give(bots[i], j)));
      const barrier = Math.max(...bots.map(bot => bot.clock));
      // Whoever waits longest takes the next snowflake that fits before the barrier.
      for (let placed = true; placed && queue.length;) {
        placed = false;
        for (const bot of bots.slice().sort((a, b) => a.clock - b.clock)) {
          if (queue.length && costOf(bot, queue[0]) <= barrier - bot.clock) { giveAll(bot, queue.shift()); placed = true; break; }
        }
      }
      for (const bot of bots) {
        if (bot.clock < barrier) bot.segs.push({ t0: bot.clock, t1: barrier, from: bot.at, to: bot.at });
        bot.clock = barrier;
      }
    }
    while (queue.length) giveAll(bots.reduce((a, b) => (b.clock < a.clock ? b : a)), queue.shift());
    // Then each steps aside along the block's bottom edge.
    bots.forEach((bot, i) => hopTo(bot, [w * (0.1 + 0.24 * i), h - 8]));
    const end = Math.max(...bots.map(bot => bot.clock));
    return { bots: bots.map(bot => ({ segs: bot.segs, i: 0, f: 0 })), end };
  };

  // The name tags' moves as keyframes for the compositor (a style change on every frame made a slow
  // phone lay out the whole page's layers again on every frame): each tag follows its bot's pen;
  // its label keeps inside the block on the right, and a working bot's label that would cover
  // another's drops a line below it (eased) and comes back up once they have parted.
  // Returns [{ move, label }] per bot (label null when it never moves).
  const motion = ({ bots, end, rate }, widths) => {
    const { w } = geo;
    const fit = x => Math.min(w, Math.max(0, x));
    const keyframes = (points, top = 0) => simplify(points).map(([t, x, y]) => ({ offset: Math.min(1, t / end), transform: `translate(${x.toFixed(1)}px, ${(y + top).toFixed(1)}px)` }));
    // The labels, worked out at 60 steps a second of the run.
    const labels = bots.map(() => []);
    const drops = bots.map(() => 0);
    const at = bots.map(() => 0);
    for (let t = 0, last = false; !last; t = Math.min(end, t + rate / 60)) {
      last = t >= end;
      const shown = [];
      bots.forEach(({ segs }, i) => {
        while (at[i] < segs.length && segs[at[i]].t1 < t) at[i] += 1;
        const idle = at[i] >= segs.length;
        const seg = segs[Math.min(at[i], segs.length - 1)];
        const f = idle ? 1 : Math.max(0, (t - seg.t0) / (seg.t1 - seg.t0));
        const x = fit(seg.from[0] + (seg.to[0] - seg.from[0]) * f);
        const y = seg.from[1] + (seg.to[1] - seg.from[1]) * f;
        const held = Math.min(0, w - widths[i] - x);
        let want = 0;
        for (let tries = 0; !idle && tries < 3; tries += 1) {
          if (!shown.some(o => Math.abs(o.x - (x + held)) < Math.max(o.w, widths[i]) - 8 && Math.abs(o.y - (y + want)) < 20)) break;
          want += 22;
        }
        drops[i] += (want - drops[i]) * 0.35;
        if (Math.abs(drops[i] - want) < 0.5) drops[i] = want;
        if (!idle) shown.push({ x: x + held, y: y + drops[i], w: widths[i] });
        labels[i].push([t, held, drops[i]]);
      });
    }
    return bots.map(({ segs }, i) => {
      const points = [[0, fit(segs[0].from[0]), segs[0].from[1]], ...segs.map(seg => [seg.t1, fit(seg.to[0]), seg.to[1]])];
      // (Resting where it stepped aside until the last bot is done.)
      if (points[points.length - 1][0] < end) points.push([end, ...points[points.length - 1].slice(1)]);
      // (A tag is placed in the bots' layer, which starts ROOM px above the sheet the pens are in.)
      return { move: keyframes(points, ROOM), label: labels[i].some(([, x, y]) => x || y) ? keyframes(labels[i]) : null };
    });
  };
  // The tags stay where they are, as plain styles, and their animations go.
  const settle = () => {
    for (const anim of run?.anims || []) {
      try { anim.commitStyles(); } catch { /* not rendered: nothing to keep */ }
      anim.cancel();
    }
  };
  // Off screen or in a hidden tab, the tags wait with the paint.
  const hold = () => {
    if (!run || run.t0 === null) return;
    run.t0 = null;
    for (const anim of run.anims) anim.pause();
  };

  const paint = (seg, f0, f1) => {
    const c = surface(seg.s);
    if (!c) return;
    const [ax, ay] = seg.a;
    const [bx, by] = seg.b;
    c.strokeStyle = seg.color;
    c.lineWidth = seg.width;
    c.beginPath();
    c.moveTo(ax + (bx - ax) * f0, ay + (by - ay) * f0);
    c.lineTo(ax + (bx - ax) * f1 + (f1 === f0 ? 0.05 : 0), ay + (by - ay) * f1);
    c.stroke();
  };
  const clear = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const bit of bits) bit.el.remove();
    bits = [];
  };
  // The bulbs' glow is made when they are lit: three more layers on the page all through the run made
  // every frame's layer update dearer on a slow phone.
  let glowing = [];
  const setGlows = glows => paintGlows(over, canvas, glows, geo.box.width, Math.min(geo.box.height, Math.ceil(Math.max(0, ...glows.map(g => g.at[1] + g.size / 2)))));
  const setState = (next) => { state = next; over.dataset.xmas = next; };

  // Everything at once, at the current geometry: no bots.
  const finish = () => {
    window.cancelAnimationFrame(raf);
    raf = 0;
    settle();
    measure();
    clear();
    const painted = plan();
    for (const perBot of painted.phases) for (const list of perBot) for (const j of list) draw(j);
    for (const group of painted.fillers) group.forEach(draw);
    glowing = painted.glows;
    for (const tag of tags) tag.toggleAttribute('data-idle', true);
    run = null;
    setState('done');
    lit();
  };
  function draw(j) {
    for (const stroke of j.strokes) {
      if (stroke.points.length < 2) continue;
      for (let i = 1; i < stroke.points.length; i += 1) paint({ s: j.s, a: stroke.points[i - 1], b: stroke.points[i], color: j.color, width: stroke.width }, 0, 1);
    }
  }

  const frame = (now) => {
    raf = 0;
    if (disposed || !run) return;
    if (!onScreen || document.hidden) { hold(); return; }
    // The snow paused mid-run (asked four times a second): everything at once, and the bots leave.
    if (now - run.asked > 250) {
      run.asked = now;
      if (!snowOn()) { finish(); return; }
    }
    // The run's clock is the frames' own, and the tags' animations start on it. On a page whose frame
    // clock is not the animation timeline (a test's fake clock) the tags follow the frames instead.
    if (run.t0 === null) {
      run.t0 = now - (run.clock / run.rate) * 1000;
      run.lag = document.timeline.currentTime - now;
      for (const anim of run.anims) anim.startTime = run.t0 + run.lag;
    }
    run.clock = Math.min(run.end, ((now - run.t0) / 1000) * run.rate);
    if (run.follow || Math.abs(document.timeline.currentTime - now - run.lag) > 100) {
      run.follow = true;
      for (const anim of run.anims) anim.currentTime = now - run.t0;
    }
    run.bots.forEach((bot, n) => {
      while (bot.i < bot.segs.length) {
        const seg = bot.segs[bot.i];
        if (seg.t0 >= run.clock) break;
        const f = Math.min(1, (run.clock - seg.t0) / (seg.t1 - seg.t0));
        if (seg.a) paint(seg, bot.f, f);
        if (f < 1) { bot.f = f; break; }
        bot.i += 1;
        bot.f = 0;
      }
      tags[n].toggleAttribute('data-idle', bot.i >= bot.segs.length);
    });
    if (run.clock >= run.end) { settle(); setState('done'); run = null; lit(); return; }
    raf = window.requestAnimationFrame(frame);
  };
  const resume = () => {
    if (run && !raf && onScreen && !document.hidden && !disposed) raf = window.requestAnimationFrame(frame);
  };

  const start = async () => {
    if (state !== 'waiting') return;
    setState('starting');
    // The hat's plan: wait for it at most 1.5 s, then go without it.
    hat = await Promise.race([loadHat(), new Promise(done => window.setTimeout(done, 1500))]) || null;
    if (disposed) return;
    if (calm.reduced() || calm.saveData || !snowOn()) { finish(); return; }
    measure();
    const widths = tags.map(tag => tag.offsetWidth);
    // The rest in tasks of their own (on a slow phone, measuring, planning and timing it all together
    // made one long task): the plan, the timing, the tags' keyframes, then each tag's animations.
    const next = async () => { await new Promise(done => window.setTimeout(done, 0)); return disposed || state !== 'starting'; };
    if (await next()) return;
    clear();
    const painted = plan();
    glowing = painted.glows;
    if (await next()) return;
    const timed = schedule(painted);
    const rate = Math.min(900, Math.max(120, timed.end / SECONDS));
    if (await next()) return;
    const moves = motion({ ...timed, rate }, widths);
    const timing = { duration: (timed.end / rate) * 1000, fill: 'both' };
    const anims = [];
    for (const [i, { move, label }] of moves.entries()) {
      if (await next()) { for (const anim of anims) anim.cancel(); return; }
      anims.push(tags[i].animate(move, timing));
      if (label) anims.push(tags[i].lastChild.animate(label, timing));
      // (Held at the start: the first frame sets them going on its own clock.)
      for (const anim of anims) anim.pause();
    }
    run = { ...timed, clock: 0, rate, asked: 0, anims, t0: null, lag: 0, follow: false };
    setState('painting');
    for (const tag of tags) tag.toggleAttribute('data-idle', false);
    resume();
  };

  // Twinkle only while lit, on screen, in a visible tab, with the snow on.
  const still = () => {
    const stop = !onScreen || document.hidden || !snowOn() || calm.reduced();
    if (stop !== over.hasAttribute('data-still')) over.toggleAttribute('data-still', stop);
  };
  function lit() {
    setGlows(glowing);
    over.toggleAttribute('data-calm', calm.saveData);
    over.dataset.lights = 'lit';
    if (!tick) tick = window.setInterval(still, 250);
    still();
  }

  const seen = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    onScreen = entry.isIntersecting;
    if (!onScreen) hold();
    if (entry.intersectionRatio >= 0.35 && !document.hidden) start();
    resume();
  }, { threshold: [0, 0.35] });
  seen.observe(watch);
  const close = new IntersectionObserver((entries) => {
    if (!entries[entries.length - 1].isIntersecting || near) return;
    near = true;
    loadHat();
    close.disconnect(); // (an observer left watching is worked out again on every frame of the run)
  }, { rootMargin: '600px' });
  close.observe(watch);
  const visibility = () => {
    if (document.hidden) hold();
    if (!document.hidden && onScreen && state === 'waiting') {
      const r = watch.getBoundingClientRect();
      const shown = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)) / Math.max(1, Math.min(r.height, window.innerHeight));
      if (shown >= 0.35) start();
    }
    resume();
  };
  document.addEventListener('visibilitychange', visibility);
  // A resize mid-run finishes at once at the new size; afterwards the finished decoration is redrawn.
  // A small reflow mid-run (the card a few px taller once its price or a font is in, and the
  // postcard below it nudged down) only lays the overlay again, and the bots go on painting.
  const nudged = () => {
    const was = geo.box;
    const { box } = layOver();
    return Math.abs(box.width - was.width) <= 1 && Math.abs(box.height - was.height) <= 1
      && Math.abs(box.left - was.left) <= 6 && Math.abs(box.top - was.top) <= 6
      && (!geo.cardBox || (Math.abs(card.clientWidth - geo.cardBox.w) <= 1 && Math.abs(card.clientHeight - geo.cardBox.h) <= 12));
  };
  let later = 0;
  // (A change while the run is still being planned is looked at again once it is.)
  const recheck = () => {
    if (state === 'starting') later = window.setTimeout(recheck, 120);
    else if (state === 'painting' && nudged()) return;
    else if (state === 'painting' || state === 'done') finish();
  };
  // (Only a real change of size counts: an observer reports every box once when it starts watching.)
  const sizes = new Map();
  const resized = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      const size = `${entry.contentRect.width}x${entry.contentRect.height}`;
      if (sizes.has(entry.target) && sizes.get(entry.target) !== size) changed = true;
      sizes.set(entry.target, size);
    }
    if (!changed) return;
    window.clearTimeout(later);
    later = window.setTimeout(recheck, 120);
  });
  resized.observe(img);
  if (card) resized.observe(card);
  // (The sheet too: whatever grows above the postcard moves it without resizing it.)
  if (sheet !== card) resized.observe(sheet);
  // The calm see it all at once, without waiting to scroll. (Nothing is measured before the
  // block is wanted: no layout read while the page loads.)
  if (calm.reduced() || calm.saveData) { loadHat(); start(); }

  return () => {
    disposed = true;
    window.cancelAnimationFrame(raf);
    window.clearInterval(tick);
    window.clearTimeout(later);
    for (const anim of run?.anims || []) anim.cancel();
    seen.disconnect();
    close.disconnect();
    resized.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    over.remove();
    crowd.remove();
  };
}
