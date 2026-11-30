// The homepage poster's Christmas lights (docs/specs/holiday.md 3.2 to 3.4): an
// adapter the poster engine (JamPoster.jsx) talks to. It adds a layer above
// the stage, hands the engine the lights as two phases of jobs in the first
// headline round (the wires, then the bulbs, each by its colour's bot), keeps
// them up through every later round, twinkles them once lit, and takes the
// season's picture list (the tree, the Mona Lisa with her hat) in and out.
import { localParts } from '../data/advent';
import { readSeasonOverride, seasonActive } from '../data/season';
import { INK, PAPER, posterLightsSize, seeded, stringLights } from './geometry.js';
import { seasonPictures } from './pictures.js';
import { calmData, snowOn } from './calm.js';
import { paintGlows } from './glow.js';

const BOT_SWAGS = [3, 2, 1]; // swag 1 Zed, swag 2 Momo, swag 3 Fern (bot indexes)
const live = new WeakMap(); // stage -> its adapter: a poster that starts over (new headline lines) gets a fresh one

export function poster({ host, state, paused, pictures, setPictures, replay }) {
  live.get(host)?.dispose();
  const layer = document.createElement('div');
  layer.className = 'xmas-poster';
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset.lights = 'waiting';
  const calm = calmData();
  layer.toggleAttribute('data-calm', calm.saveData); // no twinkle for a visitor saving data
  const canvas = document.createElement('canvas');
  canvas.className = 'xmas-lights';
  layer.append(canvas);
  host.append(layer);
  const ctx = canvas.getContext('2d');
  setPictures(seasonPictures(pictures, document.documentElement.getAttribute('data-poster-pictures'), calm.saveData));

  // The lights are painted in the first headline round that starts after this (the poster asks
  // for this chunk once round 0 is under way, so its start stays as it is off season). A still
  // poster is started again at once, with them finished; for a visitor saving data they are
  // drawn finished when their round comes. (A round still held for its letters' fills or a
  // resize is planned later, with the lights.)
  const unplanned = host.dataset.phase === undefined || Boolean(state.waiting);
  const early = !unplanned && Boolean(state.calm);
  const from = unplanned || early ? state.n : state.n + 1;
  let round = -1;
  let done = false;
  let shape = null; // { lift, width, wires, bulbs }
  let disposed = false;
  let visible = true;
  let tick = 0;
  let settle = 0;

  // The layer's size and the lights' geometry for the stage as it is now.
  const plan = () => {
    const width = host.clientWidth;
    // The room above the stage, up to the masthead's kicker (one layout read per plan).
    const kicker = host.closest('.jam-layout')?.querySelector('.jam-kicker');
    const room = kicker ? host.getBoundingClientRect().top - kicker.getBoundingClientRect().bottom : Infinity;
    const size = posterLightsSize(width, state.unit, room);
    const rand = seeded(1225 + Math.round(width));
    const lights = stringLights({ x0: 0.02 * width, x1: 0.98 * width, y: -size.lift / 2, swags: size.swags, sag: size.sag, L: size.L, wire: size.wire, rand });
    const scale = Math.min(2, window.devicePixelRatio || 1);
    // The layer is only the band the lights hang in (a small layer is a cheap one to composite):
    // the lift, the sag, a bulb and its glow.
    const height = Math.ceil(size.lift / 2 + size.sag + 2.5 * size.L);
    layer.style.setProperty('--lift', size.lift + 'px');
    layer.style.height = height + 'px';
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    // Stage coordinates: the layer starts `lift` above the stage.
    ctx.setTransform(scale, 0, 0, scale, 0, size.lift * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    shape = { ...size, ...lights, width, height, glows: lights.bulbs.map(bulb => ({ at: [bulb.at[0], bulb.at[1] + size.lift], size: bulb.size, colour: bulb.colour })) };
    // The bulbs' glow, behind the painted bulbs, is made when they are lit: three more layers on the
    // stage while round 0 plays made every frame's layer update dearer on a slow computer.
    if (done) glow();
    else for (const old of layer.querySelectorAll('.xmas-glows')) old.remove();
    layer.dataset.bulbsBy = [0, 1, 2, 3].map(bot => lights.bulbs.filter(bulb => bulb.owner === bot).length).join(',');
    return shape;
  };
  const line = (stroke, colour) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    stroke.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (stroke.points.length === 1) ctx.lineTo(stroke.points[0][0] + 0.1, stroke.points[0][1]);
    ctx.stroke();
  };
  const finished = () => {
    for (const wire of shape.wires) line(wire, INK);
    for (const bulb of shape.bulbs) { line(bulb.socket, INK); line(bulb.body, bulb.colour); line(bulb.shine, PAPER); }
  };
  const glow = () => paintGlows(layer, canvas, shape.glows, shape.width, shape.height);
  const lit = () => {
    done = true;
    glow();
    layer.dataset.lights = 'lit';
    watch();
  };

  // Twinkle only while the poster plays, the snow is on, the stage is on screen and the tab is visible.
  const still = () => {
    const stop = paused.current || !snowOn() || !visible || document.hidden || calm.reduced();
    if (stop !== layer.hasAttribute('data-still')) layer.toggleAttribute('data-still', stop);
  };
  const watch = () => { if (!tick && !disposed) tick = window.setInterval(still, 250); still(); };
  const seen = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => { visible = entries[entries.length - 1].isIntersecting; }) : null;
  seen?.observe(host);
  // More than a screen away, the poster's canvases are not drawn at all (CSS, data-xmas-away): while
  // the bots paint the Jam Pass block, every frame made the browser copy them out again, off screen,
  // and that put long tasks on a slow phone. They are back a screen before they can be seen.
  const away = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    host.toggleAttribute('data-xmas-away', !entries[entries.length - 1].isIntersecting);
  }, { rootMargin: '100% 0px' }) : null;
  away?.observe(host);
  // The bulbs are all on once the second lights phase has ended.
  const phases = new MutationObserver(() => { if (!done && state.n === round && Number(host.dataset.phase) >= 2) lit(); });
  phases.observe(host, { attributes: true, attributeFilter: ['data-phase'] });
  // After the lights round a resize redraws them finished (during it, the poster's own replay repaints them).
  const resized = new ResizeObserver(() => {
    window.clearTimeout(settle);
    settle = window.setTimeout(() => {
      if (disposed || !done || state.n === round) return;
      plan();
      finished();
    }, 160);
  });
  resized.observe(host);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(tick);
    window.clearInterval(season);
    window.clearTimeout(settle);
    seen?.disconnect();
    away?.disconnect();
    host.removeAttribute('data-xmas-away');
    phases.disconnect();
    resized.disconnect();
    layer.remove();
    setPictures(pictures);
  };
  // A tab left open over New Year (or a poster taken off the page) puts everything back.
  const season = window.setInterval(() => {
    if (!host.isConnected || state.disposed || !seasonActive(localParts(), readSeasonOverride())) dispose();
  }, 30_000);

  const adapter = {
    ctx,
    dispose,
    // The lights phases for a headline round about to be planned: [wires, bulbs], each
    // a list of jobs per bot, or [] (no lights to paint in this round).
    lights() {
      if (disposed) return [];
      if (round < 0 && state.n >= from) round = state.n;
      if (state.n !== round) {
        if (round >= 0 && !done && shape) { finished(); lit(); }
        return [];
      }
      plan();
      if (state.calm || calm.saveData) { finished(); lit(); return []; }
      if (!done) layer.dataset.lights = 'painting';
      const rand = seeded(state.seed + 1225);
      const job = (stroke, colour) => ({ layer: 'lights', color: colour, strokes: [stroke], bulge: rand(), pause: rand() });
      const wires = [[], [], [], []];
      shape.wires.forEach((wire, index) => wires[BOT_SWAGS[index % BOT_SWAGS.length]].push(job(wire, INK)));
      const bulbs = [[], [], [], []];
      for (const bulb of shape.bulbs) bulbs[bulb.owner].push(job(bulb.socket, INK), job(bulb.body, bulb.colour), job(bulb.shine, PAPER));
      return [wires, bulbs];
    },
  };
  live.set(host, adapter);
  if (early) window.setTimeout(() => { if (!disposed && state.n === from) replay(); }, 0);
  return adapter;
}
