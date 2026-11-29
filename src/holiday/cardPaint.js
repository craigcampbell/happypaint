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
const NS = 'http://www.w3.org/2000/svg';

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
  // The card's snowflakes: one small canvas each (a whole-card canvas repainted every frame made
  // each compositor commit dear on a slow phone). Surface 'c<i>' is flake i, in card coordinates.
  let flakes = [];
  const crowd = el('div', 'xmas-bots', sheet);
  const tags = BOTS.map((bot) => {
    const tag = el('span', 'jam-tag', crowd);
    tag.style.setProperty('--tag', bot.tag);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '20');
    svg.setAttribute('viewBox', '0 0 18 20');
    const path = document.createElementNS(NS, 'path');
    for (const [key, value] of [['d', 'M2 1.5 16 10l-6.6 1.4L6 18Z'], ['fill', 'var(--tag)'], ['stroke', INK], ['stroke-width', '1.6'], ['stroke-linejoin', 'round']]) path.setAttribute(key, value);
    svg.append(path);
    const name = document.createElement('b');
    name.append(bot.name);
    const small = document.createElement('small');
    small.append(' the bot');
    name.append(small);
    tag.append(svg, name);
    tag.toggleAttribute('data-idle', true);
    return tag;
  });

  let geo = null; // layout, read once per placement
  let hat = null;
  let run = null; // { bots, rate, clock, end }
  let state = 'waiting';
  let raf = 0;
  let last = 0;
  let onScreen = false;
  let near = false;
  let tick = 0;
  let disposed = false;
  const surface = s => (s === 'p' ? ctx : flakes[Number(s.slice(1))]?.ctx);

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
  // Lays the overlay over the image and sizes both canvases (one layout read).
  const measure = () => {
    const { box, matrix } = layOver();
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(box.width * scale);
    canvas.height = Math.round(box.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const cardBox = card && flakeBox ? { x: card.offsetLeft, y: card.offsetTop, w: card.clientWidth, h: card.clientHeight } : null;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    geo = { box, matrix, cardBox, scale, k: box.width / POSTCARD.w, w: sheet.clientWidth, h: sheet.clientHeight, taken: card ? takenRects() : [] };
  };
  // Where a point of a surface is in the sheet (the bots' coordinates).
  const toSheet = (s, point) => (s === 'p' ? mapThrough(geo.box, geo.matrix, point) : [geo.cardBox.x + point[0], geo.cardBox.y + point[1]]);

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

  // A canvas just big enough for one flake at (x, y), drawn on in card coordinates.
  const flakeSurface = (x, y, size) => {
    const pad = 4;
    const side = size + 2 * pad;
    const el2 = el('canvas', '', flakeBox);
    const { scale } = geo;
    el2.width = Math.ceil(side * scale);
    el2.height = Math.ceil(side * scale);
    Object.assign(el2.style, { left: `${x - side / 2}px`, top: `${y - side / 2}px`, width: `${side}px`, height: `${side}px` });
    const c = el2.getContext('2d');
    c.setTransform(scale, 0, 0, scale, -(x - side / 2) * scale, -(y - side / 2) * scale);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    flakes.push({ el: el2, ctx: c });
    return `c${flakes.length - 1}`;
  };

  // ---- what is painted, in surface coordinates ('p' the postcard overlay, 'c<i>' a card flake) ----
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
    const fillers = [];
    const flake = (s, x, y, size, rim) => {
      const turn = rand() * Math.PI;
      const core = Math.max(1.6, size * 0.1);
      fillers.push(job(s, rim, flakeStrokes(x, y, size, turn, core + 2)), job(s, PAPER, flakeStrokes(x, y, size, turn, core)));
    };
    if (cardBox) {
      const wide = window.innerWidth > 600;
      for (const spot of placeFlakes(geo.taken, cardBox.w, cardBox.h, { min: wide ? 22 : 16, max: wide ? 40 : 28, edge: 12, rand })) flake(flakeSurface(spot.x, spot.y, spot.size), spot.x, spot.y, spot.size, '#4fd4e6');
    }
    for (const [x, y, size] of POSTCARD_FLAKES) flake('p', x * k, y * k, Math.max(12, size * k), '#3d8bf2');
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
    // What a job costs a bot standing where it is (drawn in surface px: near enough to the sheet's).
    const costOf = (bot, j) => {
      let cost = dist(bot.at, toSheet(j.s, j.strokes[0].points[0])) / HOP;
      for (const stroke of j.strokes) for (let i = 1; i < stroke.points.length; i += 1) cost += dist(stroke.points[i - 1], stroke.points[i]);
      return cost + j.strokes.length * 4;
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
    const queue = fillers.slice();
    for (const perBot of phases) {
      perBot.forEach((list, i) => list.forEach(j => give(bots[i], j)));
      const barrier = Math.max(...bots.map(bot => bot.clock));
      // Whoever waits longest takes the next snowflake that fits before the barrier.
      for (let placed = true; placed && queue.length;) {
        placed = false;
        for (const bot of bots.slice().sort((a, b) => a.clock - b.clock)) {
          if (queue.length && costOf(bot, queue[0]) <= barrier - bot.clock) { give(bot, queue.shift()); placed = true; break; }
        }
      }
      for (const bot of bots) {
        if (bot.clock < barrier) bot.segs.push({ t0: bot.clock, t1: barrier, from: bot.at, to: bot.at });
        bot.clock = barrier;
      }
    }
    while (queue.length) give(bots.reduce((a, b) => (b.clock < a.clock ? b : a)), queue.shift());
    // Then each steps aside along the block's bottom edge.
    bots.forEach((bot, i) => hopTo(bot, [w * (0.1 + 0.24 * i), h - 8]));
    const end = Math.max(...bots.map(bot => bot.clock));
    return { bots: bots.map(bot => ({ segs: bot.segs, i: 0, f: 0, at: bot.segs[0]?.from || bot.at })), end };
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
    for (const flake of flakes) flake.el.remove();
    flakes = [];
  };
  const setGlows = glows => paintGlows(over, canvas, glows, geo.box.width, Math.min(geo.box.height, Math.ceil(Math.max(0, ...glows.map(g => g.at[1] + g.size / 2)))));
  // Where each bot's name label is drawn: a label that would cover another working bot's drops a
  // line below it (eased, so labels never jump), and comes back up once they have parted.
  const drops = BOTS.map(() => 0);
  const placeTags = () => {
    const shown = [];
    run.bots.forEach((bot, i) => {
      const tag = tags[i];
      const x = Math.min(geo.w, Math.max(0, bot.at[0]));
      const y = bot.at[1];
      tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      const held = Math.min(0, geo.w - run.widths[i] - x);
      const idle = bot.i >= bot.segs.length;
      let want = 0;
      for (let tries = 0; !idle && tries < 3; tries += 1) {
        const hit = shown.some(o => Math.abs(o.x - (x + held)) < Math.max(o.w, run.widths[i]) - 8 && Math.abs(o.y - (y + want)) < 20);
        if (!hit) break;
        want += 22;
      }
      drops[i] += (want - drops[i]) * 0.35;
      if (Math.abs(drops[i] - want) < 0.5) drops[i] = want;
      if (!idle) shown.push({ x: x + held, y: y + drops[i], w: run.widths[i] });
      tag.lastChild.style.transform = held || drops[i] ? `translate(${held.toFixed(1)}px, ${drops[i].toFixed(1)}px)` : '';
      tag.toggleAttribute('data-idle', idle);
    });
  };
  const setState = (next) => { state = next; over.dataset.xmas = next; };

  // Everything at once, at the current geometry: no bots.
  const finish = () => {
    window.cancelAnimationFrame(raf);
    raf = 0;
    measure();
    clear();
    const painted = plan();
    for (const perBot of painted.phases) for (const list of perBot) for (const j of list) draw(j);
    for (const j of painted.fillers) draw(j);
    setGlows(painted.glows);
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
    const dt = Math.min(50, now - (last || now)) / 1000;
    last = now;
    // The snow paused mid-run (asked four times a second): everything at once, and the bots leave.
    if (now - run.asked > 250) {
      run.asked = now;
      if (!snowOn()) { finish(); return; }
    }
    run.clock += dt * run.rate;
    for (const bot of run.bots) {
      while (bot.i < bot.segs.length) {
        const seg = bot.segs[bot.i];
        if (seg.t0 >= run.clock) break;
        const f = Math.min(1, (run.clock - seg.t0) / (seg.t1 - seg.t0));
        if (seg.a) paint(seg, bot.f, f);
        bot.at = [seg.from[0] + (seg.to[0] - seg.from[0]) * f, seg.from[1] + (seg.to[1] - seg.from[1]) * f];
        if (f < 1) { bot.f = f; break; }
        bot.i += 1;
        bot.f = 0;
      }
    }
    placeTags();
    if (run.clock >= run.end) { setState('done'); run = null; lit(); return; }
    if (onScreen && !document.hidden) raf = window.requestAnimationFrame(frame);
  };
  const resume = () => {
    if (run && !raf && onScreen && !document.hidden && !disposed) { last = 0; raf = window.requestAnimationFrame(frame); }
  };

  const start = async () => {
    if (state !== 'waiting') return;
    setState('starting');
    // The hat's plan: wait for it at most 1.5 s, then go without it.
    hat = await Promise.race([loadHat(), new Promise(done => window.setTimeout(done, 1500))]) || null;
    if (disposed) return;
    if (calm.reduced() || calm.saveData || !snowOn()) { finish(); return; }
    measure();
    // (Planning in a task of its own: on a slow phone measuring and planning together made one long task.)
    await new Promise(done => window.setTimeout(done, 0));
    if (disposed || state !== 'starting') return;
    clear();
    const painted = plan();
    setGlows(painted.glows);
    const timed = schedule(painted);
    run = { ...timed, clock: 0, rate: Math.min(900, Math.max(120, timed.end / SECONDS)), widths: tags.map(tag => tag.offsetWidth), asked: 0 };
    setState('painting');
    placeTags();
    resume();
  };

  // Twinkle only while lit, on screen, in a visible tab, with the snow on.
  const still = () => {
    const stop = !onScreen || document.hidden || !snowOn() || calm.reduced();
    if (stop !== over.hasAttribute('data-still')) over.toggleAttribute('data-still', stop);
  };
  function lit() {
    over.toggleAttribute('data-calm', calm.saveData);
    over.dataset.lights = 'lit';
    if (!tick) tick = window.setInterval(still, 250);
    still();
  }

  const seen = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    onScreen = entry.isIntersecting;
    if (entry.intersectionRatio >= 0.35 && !document.hidden) start();
    resume();
  }, { threshold: [0, 0.35] });
  seen.observe(watch);
  const close = new IntersectionObserver((entries) => {
    if (entries[entries.length - 1].isIntersecting && !near) { near = true; loadHat(); }
  }, { rootMargin: '600px' });
  close.observe(watch);
  const visibility = () => {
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
  let settle = 0;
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
    window.clearTimeout(settle);
    settle = window.setTimeout(() => {
      if (state === 'painting' && nudged()) return;
      if (state === 'painting' || state === 'done') finish();
    }, 120);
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
    window.clearTimeout(settle);
    seen.disconnect();
    close.disconnect();
    resized.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    over.remove();
    crowd.remove();
  };
}
