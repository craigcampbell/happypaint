// The bots' snow day in the /advent hero (docs/specs/advent-snow.md). A lazy
// chunk, loaded after the page has loaded and gone idle (AdventPage's
// SnowfieldBox). The ground is inline SVG, drawn once per size; two canvases (the
// bots' paint, and the short-lived fx with the labelled cursors) change as the
// scene plays; all aria-hidden: the box carries the one text alternative. Every
// canvas in the page is handed to the compositor again on every frame the page
// draws, changed or not, so a still canvas for the ground cost as much as a moving
// one (fixer D1). The plan (utils/snowfieldPlan.js) decides every pixel from the
// scene time alone, where each label and bubble sits included (placeSteps, per box
// geometry); this file only advances the time and draws. The labelled cursors and
// their bubbles are drawn on the top canvas (the homepage look; redrawn only when
// something on it moves): four DOM tags moved every frame cost about 3.7 ms of
// style, paint and layerizing per frame at 4x CPU throttle on this page
// (docs/specs/advent-snow.md builder notes).
//
// Runs at most 30 fps, only while the tab is visible, the box is on screen and
// the snow is not paused (the existing snow button, read from its click and
// from storage). Reduced motion and Save-Data get the finished still scene.
// Nothing is fetched and nothing is stored.
import { useEffect, useRef } from "react";
import { BOTS } from "../data/bots";
import { ADVENT_LOCAL_KEY, snowPreference } from "../utils/adventLocal";
import {
  BOT_IDS, BUBBLE_WORDS, CLEAR_T, DEFAULT_SEED, FADE_S, FADE_T, INK, LAYOUTS, LOOP_S, STILL_T,
  ballAt, bubbleRect, buildPlan, crestY, cursorAt, hash3, layoutForWidth, pillRect, pillSide, placeSteps, planSteps, puffParticle, smooth, swingAngle,
} from "../utils/snowfieldPlan";

// Scene time survives a visit to a day page and back (spec 5.2); never stored.
let resumeAt = null;
// The next loop's plan is built (in idle slices) from this scene time on.
const NEXT_AT = 30;
// Before a plan's labels are placed: every pill right of its arrow, every bubble above right.
const UNPLACED = { switches: BOT_IDS.map(() => ({ start: 0, at: new Float64Array(0), to: new Uint8Array(0) })), bubbleSide: [] };

const TAU = Math.PI * 2;
const REDUCED = "(prefers-reduced-motion: reduce)";

export default function AdventSnowfield({ boxRef, seed = DEFAULT_SEED }) {
  const base = useRef(null);
  const paint = useRef(null);
  const fx = useRef(null);
  useEffect(() => {
    const box = boxRef?.current;
    if (!box || !base.current || !paint.current?.getContext) return undefined;
    let scene = null;
    try {
      scene = createScene({ box, base: base.current, paint: paint.current, fx: fx.current, seed });
    } catch {
      return undefined; // the CSS hills stay
    }
    return () => scene.destroy();
  }, [boxRef, seed]);
  return (
    <>
      <div ref={base} className="snowfield-base" aria-hidden="true" />
      <canvas ref={paint} className="snowfield-paint" aria-hidden="true" />
      <canvas ref={fx} className="snowfield-fx" aria-hidden="true" />
    </>
  );
}

function createScene({ box, base, paint, fx, seed }) {
  const pctx = paint.getContext("2d");
  const fctx = fx.getContext("2d");
  const lctx = fctx; // the top canvas carries the fx and the labels
  if (!pctx || !fctx) throw new Error("no canvas");
  let reducedQuery = null;
  try { reducedQuery = window.matchMedia(REDUCED); } catch { /* old browser */ }
  const saveData = navigator.connection?.saveData === true;
  let calm = Boolean(reducedQuery?.matches) || saveData;
  let paused = !snowPreference();
  let visible = document.visibilityState !== "hidden";
  let onScreen = true;
  let still = calm || paused; // showing the finished still scene, waiting
  let layout = null;
  let plan = null;
  let nextPlan = null;
  let loop = 0;
  let t = 0;
  let op = 0;
  let cleared = false;
  let ready = false;
  let rendering = false;
  let running = false;
  let destroyed = false;
  let raf = 0;
  let last = 0;
  let frames = 0;
  let renderJob = 0;
  let resizeTimer = 0;
  let boxW = 0;
  let boxH = 0;
  let scale = 1;
  let offX = 0;
  let offY = 0;
  let nextJob = false; // the next loop's plan is being built
  let placing = 0; // label placements under way
  let geoKey = "";
  let fxShown = false; // something was on the fx layer last frame
  let shownT = "";
  const zOrder = BOTS.map((_, i) => i); // back to front: the bot that started moving or drawing last is on top
  let style = "";
  let lineW = -1;
  const tmp = [0, 0];
  const tmp3 = [0, 0, 0];
  const tmpB = [0, 0, 0];
  const tmp4 = [0, 0, 0, 0];
  const side = [0, 0];
  const rect = [0, 0, 0, 0];
  // Label geometry in box CSS px (the homepage tag: an 18 x 20 arrow, a pill from
  // (13, 13) with 7 px padding and a 1.5 px border, .64rem on phones, .72rem up).
  const font = { family: "sans-serif", tag: 11.52, bubble: 10.88 };
  const pillW = BOTS.map(() => 80);
  const nameW = BOTS.map(() => 30);
  const arrowSprites = [];
  const pillSprites = [];
  const bubbleSprites = new Map();
  const bubbleW = {};
  let spriteR = 1;
  let stageW = 1;
  let stageH = 1;
  const tagState = BOTS.map(() => ({ x: NaN, y: NaN, lx: NaN, ly: NaN, r: 0, s: 0, active: 0 }));
  const bubbleState = BOTS.map(() => ({ word: "", side: 0, w: 60, x: NaN, y: NaN }));
  // The label geometry the placement works in (box CSS px), kept current by measure().
  const geo = { scale: 1, offX: 0, offY: 0, left: 0, right: 1, top: 0, bottom: 1, pillW, pillH: 18, bubbleW, bubbleH: 18 };
  // Test hooks (spec 6.2): the exact scene time and what the label layer drew last,
  // as plain numbers, and a seek that freezes the scene at a given time.
  const drawn = { t: 0, loop: 0, busy: true, tags: BOTS.map((b) => ({ id: b.id, x: 0, y: 0, alpha: 0, angle: 0, arrow: [0, 0, 0, 0], pill: [0, 0, 0, 0], text: `${b.name} the bot` })), bubbles: [] };
  box.snowfieldDrawn = drawn;
  let frozen = false;

  const setAttr = (name, value) => { if (box.getAttribute(name) !== value) box.setAttribute(name, value); };
  const state = () => (!ready ? "loading" : still ? "still" : paused ? "paused" : running ? "running" : "stopped");
  const writeHooks = () => {
    setAttr("data-state", state());
    const shown = t.toFixed(1);
    if (shown !== shownT) { shownT = shown; setAttr("data-t", shown); }
    setAttr("data-loop", String(loop));
  };

  // ---- Size and layout (spec 3.2, 4.3) -------------------------------------------------
  // Sizes come from the box's ResizeObserver (delivered after layout), so reading them
  // never forces a layout of the page.
  let sized = null;
  const measure = () => {
    const rect = sized || box.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return false;
    boxW = rect.width;
    boxH = rect.height;
    const name = layoutForWidth(boxW);
    const L = LAYOUTS[name];
    scale = Math.min(boxH / L.h, boxW / L.w);
    offX = (boxW - L.w * scale) / 2;
    offY = boxH - L.h * scale;
    const r = Math.min(window.devicePixelRatio || 1, boxW * boxH < 120000 ? 3 : 2);
    const sw = L.w * scale;
    const sh = L.h * scale;
    // The paint and top canvases cover only the stage (nothing is drawn outside it).
    for (const c of [paint, fx]) {
      c.style.display = "block"; // hidden until sized, so they never move once shown (CLS 0)
      c.style.left = `${offX}px`;
      c.style.top = `${offY}px`;
      c.style.width = `${sw}px`;
      c.style.height = `${sh}px`;
      c.width = Math.round(sw * r);
      c.height = Math.round(sh * r);
    }
    stageW = sw;
    stageH = sh;
    Object.assign(geo, { scale, offX, offY, left: offX, right: Math.min(boxW, offX + sw), top: offY, bottom: boxH });
    pctx.setTransform(paint.width / L.w, 0, 0, paint.height / L.h, 0, 0);
    pctx.lineCap = "round";
    pctx.lineJoin = "round";
    style = "";
    lineW = -1;
    if (!layout || layout.name !== name) {
      layout = L;
      plan = null; // built in slices (buildSliced), then rendered
      nextPlan = null;
      setAttr("data-layout", name);
    }
    return true;
  };
  // Builds a plan in slices of at most ~8 ms (the first build runs before the JIT has
  // warmed up), so it never makes a long task; `done` gets the plan.
  // Background work (start-up, plan slices, paint slices) runs in idle time, so it never
  // delays the page's own tasks; a timeout keeps it moving on a busy page.
  const pending = new Set();
  const whenIdle = (fn) => {
    const run = () => { pending.delete(entry); if (!destroyed) fn(); };
    const entry = typeof window.requestIdleCallback === "function"
      ? { idle: window.requestIdleCallback(run, { timeout: 400 }) }
      : { timer: window.setTimeout(run, 16) };
    pending.add(entry);
  };
  let building = 0;
  const buildSliced = (name, loopN, done) => {
    building += 1;
    const steps = planSteps(name, seed, loopN);
    const slice = () => {
      if (destroyed) return;
      // At most ~8 ms and 3 steps a slice: the step cap holds even where the clock is
      // coarse or frozen (privacy-rounded timers, test clocks).
      const started = performance.now();
      let r = steps.next();
      for (let n = 1; !r.done && n < 3 && performance.now() - started < 8; n += 1) r = steps.next();
      if (r.done) { building -= 1; done(r.value); return; }
      whenIdle(slice);
    };
    slice();
  };
  const measurePills = () => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    font.family = getComputedStyle(box).fontFamily || "sans-serif";
    font.tag = (layout.name === "S" ? 0.64 : 0.72) * rem;
    font.bubble = (layout.name === "S" ? 0.62 : 0.68) * rem;
    // Each label is painted once into two small sprites (the arrow, the pill) at the
    // canvas's pixel ratio and only copied each frame: no per-frame text or paths.
    spriteR = fx.width / stageW;
    const pillH = font.tag * 1.3 + 5;
    BOTS.forEach((bot, i) => {
      lctx.font = `800 ${font.tag}px ${font.family}`;
      nameW[i] = lctx.measureText(bot.name).width;
      lctx.font = `600 ${font.tag}px ${font.family}`;
      pillW[i] = nameW[i] + lctx.measureText(" the bot").width + 17;
      arrowSprites[i] = sprite(22, 24, spriteR, (g) => {
        g.translate(2, 2);
        g.fillStyle = bot.tag;
        g.fill(ARROW);
        g.strokeStyle = "#181916";
        g.lineWidth = 1.6;
        g.lineJoin = "round";
        g.stroke(ARROW);
      });
      pillSprites[i] = sprite(pillW[i] + 4, pillH + 4, spriteR, (g) => {
        g.translate(2, 2);
        pill(g, 0.75, 0.75, pillW[i] - 1.5, pillH - 1.5);
        g.fillStyle = bot.tag;
        g.fill();
        g.strokeStyle = "#181916";
        g.lineWidth = 1.5;
        g.stroke();
        g.fillStyle = "#fff";
        g.textBaseline = "middle";
        g.font = `800 ${font.tag}px ${font.family}`;
        g.fillText(bot.name, 8.5, pillH / 2 + 0.2);
        g.font = `600 ${font.tag}px ${font.family}`;
        g.globalAlpha = 0.9;
        g.fillText(" the bot", 8.5 + nameW[i], pillH / 2 + 0.2);
      });
    });
    bubbleSprites.clear();
    tagState.forEach((s) => { s.x = NaN; });
    bubbleState.forEach((s) => { s.word = ""; });
    lctx.font = `800 ${font.bubble}px ${font.family}`;
    for (const word of BUBBLE_WORDS) bubbleW[word] = lctx.measureText(word).width + 17;
    geo.pillH = pillH;
    geo.bubbleH = font.bubble * 1.25 + 6;
    // What a placement depends on: when it changes, the labels are placed again.
    geoKey = [boxW, boxH, ...pillW, geo.bubbleH, ...BUBBLE_WORDS.map((w) => bubbleW[w])].map((v) => v.toFixed(2)).join(",");
  };
  // A bubble: white pill, dark edge, a tail at the lower left (above right of its bot)
  // or the lower right (above left).
  const bubbleSprite = (word, left) => {
    const key = `${left ? 1 : 0}${word}`;
    if (!bubbleSprites.has(key)) {
      const w = bubbleW[word];
      const h = geo.bubbleH;
      const a = left ? w - 14 : 7; // the tail's root
      bubbleSprites.set(key, { w, h, c: sprite(w + 4, h + 10, spriteR, (g) => {
        g.translate(2, 2);
        g.fillStyle = "#fff";
        g.strokeStyle = "#181916";
        g.lineWidth = 1.5;
        g.lineJoin = "round";
        // The tail, then the pill over its top edge.
        g.beginPath();
        g.moveTo(a, h - 1.5);
        g.lineTo(left ? a + 5 : a + 2, h + 4.5);
        g.lineTo(a + 7, h - 1.5);
        g.fill();
        g.stroke();
        pill(g, 0.75, 0.75, w - 1.5, h - 1.5);
        g.fill();
        g.stroke();
        g.fillRect(a + 0.5, h - 2.4, 6, 1.6);
        g.fillStyle = "#181916";
        g.textBaseline = "middle";
        g.font = `800 ${font.bubble}px ${font.family}`;
        g.fillText(word, 8.5, h / 2 + 0.2);
      }) });
    }
    return bubbleSprites.get(key);
  };

  // ---- The ground (layer 0): inline SVG, drawn once per size -------------------------
  // Not a canvas: a still canvas is handed to the compositor again on every frame the page
  // draws (the falling snow draws 30 a second), an SVG is painted once.
  const drawBase = () => {
    const L = layout;
    const x0 = -offX / scale - 2;
    const x1 = (boxW - offX) / scale + 2;
    const bottom = L.h + 2;
    const out = [];
    // A far ridge, cool and pale, just above the crest.
    let d = `M${n2(x0)} ${n2(bottom)}`;
    for (let x = x0; x <= x1; x += 6) d += `L${n2(x)} ${n2(crestY(L, x) - 7 - 5 * Math.sin(x / 71 + 1.3) - 3 * Math.sin(x / 29))}`;
    out.push(`<path fill="#cfdeec" d="${d}L${n2(x1)} ${n2(bottom)}Z"/>`);
    // Distant pale pines beyond the stage (M and L).
    if (L.name !== "S") {
      for (const side of [-1, 1]) {
        for (let k = 0; k < 6; k += 1) {
          const x = side < 0 ? -46 - k * 104 - (k % 2) * 18 : L.w + 46 + k * 104 + (k % 2) * 18;
          if (x < x0 - 20 || x > x1 + 20) continue;
          out.push(distantPine(x, crestY(L, x) - 4, 34 + ((k * 37) % 17)));
        }
      }
    }
    // The snowfield: warm white at the crest, melting into the wall over the last 14 units.
    const g0 = L.crest - 6;
    out.push(`<defs><linearGradient id="snowfield-ground" gradientUnits="userSpaceOnUse" x1="0" y1="${g0}" x2="0" y2="${L.h}"><stop offset="0" stop-color="#fdfaf2"/><stop offset="${n2(Math.max(0, (L.h - 14 - g0) / (L.h - g0)))}" stop-color="#f6f0e2"/><stop offset="1" stop-color="#f7f0e1"/></linearGradient></defs>`);
    const crest = (dy) => { let c = ""; for (let x = x0; x <= x1; x += 4) c += `${c ? "L" : "M"}${n2(x)} ${n2(crestY(L, x) + dy)}`; return c; };
    out.push(`<path fill="url(#snowfield-ground)" d="M${n2(x0)} ${n2(bottom)}${crest(0).replace("M", "L")}L${n2(x1)} ${n2(bottom)}Z"/>`);
    // Crest shadow and a bright rim; soft drifts across the field.
    out.push(`<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path stroke="rgba(120,155,195,.32)" stroke-width="3" d="${crest(2.2)}"/><path stroke="#fff" stroke-width="1.4" d="${crest(0.2)}"/>`);
    let drift = "";
    for (let k = 0; k < 3; k += 1) {
      const y = L.crest + (L.h - L.crest) * (0.32 + k * 0.2);
      let pen = false;
      for (let x = x0; x <= x1; x += 6) {
        const at = `${n2(x)} ${n2(y + Math.sin(x / (38 + k * 9) + k * 2.1) * 2.4)}`;
        drift += Math.sin(x / (90 + k * 20) + k) > 0.15 && pen ? `L${at}` : `M${at}`;
        pen = true;
      }
    }
    out.push(`<path stroke="rgba(150,180,215,.22)" stroke-width="2.2" d="${drift}"/></g>`);
    // A few sparkles in the snow.
    let dots = "";
    for (let k = 0; k < 40; k += 1) {
      const x = x0 + hash3(k, 11, 3) * (x1 - x0);
      const y = crestY(L, x) + 4 + hash3(k, 12, 3) * (L.h - L.crest - 16);
      const r = 0.6 + hash3(k, 13, 3) * 0.7;
      dots += `M${n2(x - r)} ${n2(y)}a${n2(r)} ${n2(r)} 0 1 0 ${n2(2 * r)} 0a${n2(r)} ${n2(r)} 0 1 0 ${n2(-2 * r)} 0Z`;
    }
    out.push(`<path fill="#fff" d="${dots}"/>`);
    base.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(boxW)}" height="${n2(boxH)}" viewBox="0 0 ${n2(boxW)} ${n2(boxH)}" preserveAspectRatio="none" focusable="false"><g transform="matrix(${n4(scale)} 0 0 ${n4(scale)} ${n2(offX)} ${n2(offY)})">${out.join("")}</g></svg>`;
    base.classList.add("is-drawn");
  };

  // ---- Paint ops (layer 1) ---------------------------------------------------------------
  const setStroke = (color, width) => {
    if (color !== style) { pctx.strokeStyle = color; style = color; }
    if (width !== lineW) { pctx.lineWidth = width; lineW = width; }
  };
  const runOp = (j) => {
    const si = plan.opS[j];
    if (si < 0) { drawBake(pctx, plan.bakes[-1 - si]); style = ""; lineW = -1; return; }
    const s = plan.strokes[si];
    const i = plan.opI[j];
    const p = s.p;
    if (i === -1) {
      // The dry edge: the outline once more, darker, when the shape is done.
      setStroke(s.edge, 1.4);
      const e = s.edgePoly;
      pctx.beginPath();
      pctx.moveTo(e[0], e[1]);
      for (let k = 2; k < e.length; k += 2) pctx.lineTo(e[k], e[k + 1]);
      pctx.stroke();
      return;
    }
    if (s.n === 1) {
      pctx.fillStyle = s.color;
      pctx.beginPath();
      pctx.arc(p[0], p[1], p[2] / 2, 0, TAU);
      pctx.fill();
      return;
    }
    const k = i * 3;
    const w = p[k + 2];
    if (s.shadow) {
      setStroke(INK.shadow, w);
      pctx.beginPath();
      pctx.moveTo(p[k - 3], p[k - 2] + 1.2);
      pctx.lineTo(p[k], p[k + 1] + 1.2);
      pctx.stroke();
    }
    setStroke(s.color, w);
    pctx.beginPath();
    // A snow piece also re-covers the previous piece, so its shadow never shows through.
    if (s.shadow && i >= 2) { pctx.moveTo(p[k - 6], p[k - 5]); pctx.lineTo(p[k - 3], p[k - 2]); } else pctx.moveTo(p[k - 3], p[k - 2]);
    pctx.lineTo(p[k], p[k + 1]);
    pctx.stroke();
  };
  const clearPaint = () => {
    pctx.save();
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.clearRect(0, 0, paint.width, paint.height);
    pctx.restore();
  };
  const paintOpacity = (time) => (time < FADE_T ? 1 : time < FADE_T + FADE_S ? 1 - smooth((time - FADE_T) / FADE_S) : time < CLEAR_T ? 0 : 1);
  let shownOpacity = "";
  const setPaintOpacity = (value) => { const v = value.toFixed(3); if (v !== shownOpacity) { shownOpacity = v; paint.style.opacity = v; } };

  // renderTo(target): the paint layer exactly as it is at `target`, in slices of at
  // most ~10 ms (spec 4.4), with the layer hidden until it is complete.
  const renderTo = (target, done) => {
    if (!plan) return;
    const job = (renderJob += 1);
    rendering = true;
    clearPaint();
    style = "";
    lineW = -1;
    op = 0;
    cleared = target >= CLEAR_T;
    shownOpacity = "";
    paint.style.opacity = "0";
    const slice = () => {
      if (destroyed || job !== renderJob) return; // a newer render took over
      const started = performance.now();
      const first = op;
      const n = plan.opT.length;
      if (!cleared) {
        while (op < n && plan.opT[op] <= target) {
          runOp(op);
          op += 1;
          if ((op & 31) === 0 && (performance.now() - started > 10 || op - first >= 600)) { whenIdle(slice); return; }
        }
      } else {
        while (op < n && plan.opT[op] <= target) op += 1;
      }
      rendering = false;
      t = target;
      paint.classList.add("is-revealing");
      window.setTimeout(() => paint.classList.remove("is-revealing"), 260);
      setPaintOpacity(paintOpacity(t));
      drawTop(t, true);
      done?.();
    };
    slice();
  };

  // ---- The top canvas (layer 2): fx and labels, redrawn only while something on it moves --
  const stageTransform = () => fctx.setTransform((fx.width / stageW) * scale, 0, 0, (fx.height / stageH) * scale, 0, 0);
  const anyFx = (time) => {
    const list = plan.fx;
    for (let k = 0; k < list.length; k += 1) if (time >= list[k].t0 && time < list[k].t1) return true;
    return false;
  };
  // Two passes: everything under the labels, then the puffs over them (a hit bursts over
  // the bot it lands on, fixer V2).
  const drawFx = (time, puffs) => {
    const list = plan.fx;
    stageTransform();
    fctx.lineCap = "round";
    fctx.lineJoin = "round";
    for (let k = 0; k < list.length; k += 1) {
      const it = list[k];
      if (time < it.t0 || time >= it.t1) continue;
      if ((it.k === "puff") !== puffs) continue;
      if (it.k === "ball") drawBall(it, time);
      else if (it.k === "puff") drawPuff(it, time);
      else if (it.k === "swing") drawBauble(fctx, it.x, it.y, it.r, it.color, it.rim, swingAngle(it, time), clampUnit((time - it.t0) / (it.tDraw - it.t0)));
      else if (it.k === "spark") drawSpark(it, time);
      else {
        cursorAt(plan, it.bot, time, tmp);
        const u = it.k === "scoop" ? smooth(clampUnit((time - it.t0) / (it.t1 - it.t0))) : 1;
        snowballAt(fctx, tmp[0] - 1, tmp[1] - 1, it.r * (0.25 + 0.75 * u), it.k === "scoop" ? (time - it.t0) * 9 : 0);
      }
    }
  };
  const drawBall = (b, time) => {
    const L = layout;
    ballAt(b, time, tmp3);
    const x = tmp3[0];
    const y = tmp3[1];
    // Ground shadow: slides along the snow, smaller as the ball rises.
    const gy = crestY(L, x) + (L.h - L.crest) * 0.28;
    const lift = clampUnit((gy - y) / 120);
    fctx.fillStyle = `rgba(110,150,190,${(0.18 * (1 - lift * 0.6)).toFixed(3)})`;
    fctx.beginPath();
    fctx.ellipse(x, gy, b.r * (1.5 - lift * 0.8), b.r * (0.5 - lift * 0.25), 0, 0, TAU);
    fctx.fill();
    // Trail: a soft streak along the last 0.12 s of flight, narrowing and fading behind.
    for (let k = 5; k >= 1; k -= 1) {
      const ta = Math.max(b.t0, time - k * 0.024);
      const tb = Math.max(b.t0, time - (k - 1) * 0.024);
      if (tb <= ta) continue;
      ballAt(b, ta, tmpB);
      ballAt(b, tb, tmp4);
      fctx.strokeStyle = TRAIL[k];
      fctx.lineWidth = b.r * (1.9 - k * 0.3);
      fctx.beginPath();
      fctx.moveTo(tmpB[0], tmpB[1]);
      fctx.lineTo(tmp4[0], tmp4[1]);
      fctx.stroke();
    }
    snowballAt(fctx, x, y, b.r, tmp3[2]);
  };
  const drawPuff = (it, time) => {
    // A quick ring at the impact, so even a small burst reads.
    const v0 = time - it.t0;
    if (v0 < 0.22) {
      const u = v0 / 0.22;
      const rr = (3 + 10 * smooth(u)) * (it.s || 1) * (it.big ? 1.6 : 1);
      fctx.globalAlpha = 0.9 * (1 - u);
      fctx.strokeStyle = INK.shadow;
      fctx.lineWidth = 2.6;
      fctx.beginPath();
      fctx.arc(it.x, it.y + 0.6, rr, 0, TAU);
      fctx.stroke();
      fctx.strokeStyle = INK.snow;
      fctx.lineWidth = 1.6;
      fctx.beginPath();
      fctx.arc(it.x, it.y, rr, 0, TAU);
      fctx.stroke();
    }
    for (let k = 0; k < it.n; k += 1) {
      puffParticle(it, k, time, tmp4);
      if (tmp4[3] <= 0) continue;
      fctx.globalAlpha = tmp4[3];
      fctx.fillStyle = INK.shadow;
      fctx.beginPath();
      fctx.arc(tmp4[0] + 0.5, tmp4[1] + 0.7, tmp4[2] + 0.5, 0, TAU);
      fctx.fill();
      fctx.fillStyle = INK.snow;
      fctx.beginPath();
      fctx.arc(tmp4[0], tmp4[1], tmp4[2], 0, TAU);
      fctx.fill();
    }
    if (it.big) {
      const v = time - it.t0;
      const life = it.t1 - it.t0;
      fctx.strokeStyle = INK.spark;
      fctx.lineWidth = 1.3;
      for (let k = 0; k < 6; k += 1) {
        const a = (k / 6) * TAU + 0.4;
        const d = 10 + v * 40 + hash3(it.seed, k, 9) * 8;
        const sx = it.x + Math.cos(a) * d;
        const sy = it.y - 6 + Math.sin(a) * d * 0.7;
        const s = 2.5 + 2 * Math.sin((v / life) * Math.PI);
        fctx.globalAlpha = clampUnit(1 - v / life);
        fctx.beginPath();
        fctx.moveTo(sx - s, sy); fctx.lineTo(sx + s, sy);
        fctx.moveTo(sx, sy - s); fctx.lineTo(sx, sy + s);
        fctx.stroke();
      }
    }
    fctx.globalAlpha = 1;
  };
  const drawSpark = (it, time) => {
    const v = time - it.t0;
    fctx.strokeStyle = "#fff6cf";
    fctx.lineCap = "round";
    fctx.lineWidth = 1.4;
    for (let k = 0; k < 4; k += 1) {
      const a = -Math.PI / 4 + (k * Math.PI) / 2;
      const pulse = 0.5 + 0.5 * Math.sin(v * 9 + k * 1.7);
      const fade = clampUnit((it.t1 - time) / 0.5);
      fctx.globalAlpha = (0.35 + 0.65 * pulse) * fade;
      const r0 = it.r * 1.35;
      const r1 = r0 + it.r * (0.5 + 0.7 * pulse);
      fctx.beginPath();
      fctx.moveTo(it.x + Math.cos(a) * r0, it.y + Math.sin(a) * r0);
      fctx.lineTo(it.x + Math.cos(a) * r1, it.y + Math.sin(a) * r1);
      fctx.stroke();
    }
    fctx.globalAlpha = 1;
  };

  // ---- Labelled cursors and bubbles, on top of the fx --------------------------------
  const drawTop = (time, force = false) => {
    const fxNow = anyFx(time);
    let changed = force || fxNow || fxShown;
    fxShown = fxNow;
    const placed = plan.placed || UNPLACED;
    // Whole device pixels (labels are drawn snapped): a sub-pixel glide redraws nothing.
    const px = (v) => Math.round(v * spriteR) / spriteR;
    for (let i = 0; i < BOT_IDS.length; i += 1) {
      const id = BOT_IDS[i];
      const st = tagState[i];
      cursorAt(plan, id, time, tmp);
      const x = px(offX + tmp[0] * scale);
      const y = px(offY + tmp[1] * scale);
      pillSide(placed, i, time, side);
      pillRect(geo, i, x, y, side[0], side[1], rect);
      const lx = px(rect[0]);
      const ly = px(rect[1]);
      const sway = labelSway(plan, id, time);
      if (x !== st.x || y !== st.y || lx !== st.lx || ly !== st.ly || sway[0] !== st.r || sway[1] !== st.s) { changed = true; st.x = x; st.y = y; st.lx = lx; st.ly = ly; st.r = sway[0]; st.s = sway[1]; }
      st.active = lastActive(plan.tracks[id], time);
    }
    // The bot that started moving or drawing last is drawn on top (spec 3.3): a pure
    // function of the scene time, so a seek stacks the labels as the live scene does.
    for (let k = 1; k < zOrder.length; k += 1) {
      for (let j = k; j > 0; j -= 1) {
        const p = zOrder[j - 1];
        const q = zOrder[j];
        if (tagState[p].active > tagState[q].active || (tagState[p].active === tagState[q].active && p > q)) { zOrder[j - 1] = q; zOrder[j] = p; changed = true; } else break;
      }
    }
    for (let i = 0; i < BOT_IDS.length; i += 1) {
      const st = bubbleState[i];
      let word = "";
      let left = 0;
      for (let k = 0; k < plan.bubbles.length; k += 1) {
        const b = plan.bubbles[k];
        if (b.bot === BOT_IDS[i] && time >= b.t0 && time < b.t1) { word = b.word; left = placed.bubbleSide[k] || 0; }
      }
      if (word !== st.word || left !== st.side) { changed = true; st.word = word; st.side = left; }
      if (word) {
        const tg = tagState[i];
        st.w = bubbleW[word];
        bubbleRect(geo, st.w, tg.x, tg.y, left, rect);
        if (rect[0] !== st.x || rect[1] !== st.y) { changed = true; st.x = rect[0]; st.y = rect[1]; }
      }
    }
    drawn.t = time;
    drawn.loop = loop;
    drawn.busy = rendering || building > 0 || placing > 0;
    if (!changed) return;
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.clearRect(0, 0, fx.width, fx.height);
    if (fxNow) drawFx(time, false);
    // Labels are placed in box CSS px; the top canvas starts at the stage's corner.
    const toBox = () => fctx.setTransform(fx.width / stageW, 0, 0, fx.height / stageH, (-offX * fx.width) / stageW, (-offY * fx.height) / stageH);
    toBox();
    const pillH = geo.pillH;
    // Whole device pixels keep the text crisp.
    const snap = (v) => Math.round((v - offX) * spriteR) / spriteR + offX;
    const snapY = (v) => Math.round((v - offY) * spriteR) / spriteR + offY;
    drawn.bubbles.length = 0;
    for (let z = 0; z < zOrder.length; z += 1) {
      const i = zOrder[z];
      const st = tagState[i];
      const d = drawn.tags[i];
      const W = pillW[i];
      d.x = st.x; d.y = st.y; d.alpha = 1; d.angle = st.r;
      d.arrow[0] = st.x - 2; d.arrow[1] = st.y - 1; d.arrow[2] = 18; d.arrow[3] = 20;
      d.pill[0] = st.lx; d.pill[1] = st.ly; d.pill[2] = W; d.pill[3] = pillH;
      if (!arrowSprites[i]) continue;
      if (st.r || st.s) {
        // A wobble or a wave: turn about the arrow tip.
        fctx.save();
        fctx.translate(st.x, st.y);
        fctx.rotate(st.r);
        fctx.translate(st.s, 0);
        fctx.drawImage(arrowSprites[i], -4, -3, 22, 24);
        fctx.drawImage(pillSprites[i], st.lx - st.x - 2, st.ly - st.y - 2, W + 4, pillH + 4);
        fctx.restore();
      } else {
        fctx.drawImage(arrowSprites[i], snap(st.x) - 4, snapY(st.y) - 3, 22, 24);
        fctx.drawImage(pillSprites[i], snap(st.lx) - 2, snapY(st.ly) - 2, W + 4, pillH + 4);
      }
    }
    for (let i = 0; i < BOT_IDS.length; i += 1) {
      const st = bubbleState[i];
      if (!st.word) continue;
      const b = bubbleSprite(st.word, st.side);
      drawn.bubbles.push({ id: BOT_IDS[i], word: st.word, rect: [st.x, st.y, b.w, b.h] });
      fctx.drawImage(b.c, snap(st.x) - 2, snapY(st.y) - 2, b.w + 4, b.h + 10);
    }
    if (fxNow) drawFx(time, true);
  };

  // ---- Label placement and the next loop's plan, in idle slices ------------------------
  // Places a plan's labels for the box as it is now (placeSteps, at most ~6 ms and 3 steps
  // a slice); `done` runs when they are. A newer geometry takes over a placement under way,
  // and with it whatever was waiting for that one.
  const ensurePlaced = (p, done) => {
    const key = geoKey;
    if (p.placedKey === key) { done?.(); return; }
    if (done) (p.waiters ||= []).push(done);
    if (p.placingKey === key) return;
    p.placingKey = key;
    placing += 1;
    const steps = placeSteps(p, { ...geo, pillW: pillW.slice(), bubbleW: { ...bubbleW } });
    const slice = () => {
      if (p.placingKey !== key) { placing -= 1; return; }
      const begun = performance.now();
      let r = steps.next();
      for (let k = 1; !r.done && k < 3 && performance.now() - begun < 6; k += 1) r = steps.next();
      if (!r.done) { whenIdle(slice); return; }
      placing -= 1;
      p.placingKey = "";
      p.placed = r.value;
      p.placedKey = key;
      if (p === plan && !rendering) drawTop(t, true);
      const waiting = p.waiters || [];
      p.waiters = [];
      waiting.forEach((fn) => fn());
    };
    whenIdle(slice);
  };
  // From NEXT_AT on (and on any path that lands there: a resume, a resize, a seek), the next
  // loop's plan is built and placed ahead of the wrap, never on the frame that needs it.
  const ensureNextPlan = () => {
    if (destroyed || !layout || nextJob) return;
    const want = loop + 1;
    if (nextPlan && nextPlan.loop === want && nextPlan.layout === layout) { ensurePlaced(nextPlan); return; }
    nextPlan = null;
    nextJob = true;
    const name = layout.name;
    buildSliced(name, want, (p) => {
      nextJob = false;
      if (loop + 1 !== want || layout.name !== name) return; // stale: the next frame asks again
      nextPlan = p;
      ensurePlaced(p);
    });
  };
  const nextReady = () => nextPlan && nextPlan.loop === loop + 1 && nextPlan.layout === layout && nextPlan.placedKey === geoKey;

  // ---- The frame loop ----------------------------------------------------------------
  const advance = (dt) => {
    t += dt;
    if (t >= NEXT_AT) ensureNextPlan();
    if (t >= LOOP_S) {
      if (!nextReady()) {
        // Not built yet (only after a late resume or a resize): hold the last instant, the
        // bots waiting at home, until it is.
        t = LOOP_S - 1e-6;
      } else {
        t -= LOOP_S;
        loop += 1;
        plan = nextPlan;
        nextPlan = null;
        op = 0;
        cleared = false;
        clearPaint();
        style = "";
        lineW = -1;
      }
    }
    if (!cleared) {
      const n = plan.opT.length;
      while (op < n && plan.opT[op] <= t) { runOp(op); op += 1; }
      if (t >= CLEAR_T) { clearPaint(); cleared = true; }
    }
    setPaintOpacity(paintOpacity(t));
    drawTop(t);
  };
  // The scene draws in the frames the falling snow draws in, about 30 a second. Every canvas
  // on the page is handed to the compositor again on each frame in which any of them
  // changed, so the two drawing on alternate frames doubled the cost of all of them
  // (fixer D1; it varied from page load to page load). This callback runs after the snow's
  // in each frame (the scene starts after the snow, on every path including the snow
  // button, and each re-registers first thing; measured), so the snow has drawn this frame
  // or not by now. Without the snow drawing, the scene keeps its own pace.
  let snowEl = null;
  let snowSeen = "";
  let snowAt = -1e9;
  // Named so the browser verify can measure this callback alone (spec SN6).
  function snowfieldFrame(now) {
    raf = window.requestAnimationFrame(snowfieldFrame);
    if (!snowEl || !snowEl.isConnected) snowEl = document.querySelector("canvas.season-snow");
    const seen = snowEl ? snowEl.dataset.frames || "" : "";
    if (seen !== snowSeen) { snowSeen = seen; snowAt = now; }
    if (last && (now - snowAt < 70 ? snowAt !== now || now - last < 20 : now - last < 31)) return;
    const dt = last ? Math.min(50, now - last) / 1000 : 0;
    last = now;
    advance(dt);
    frames += 1;
    box.setAttribute("data-frames", String(frames));
    writeHooks();
  }
  // Minifiers rename functions; the name is the verify script's handle (SN6).
  Object.defineProperty(snowfieldFrame, "name", { value: "snowfieldFrame" });
  const update = () => {
    const want = ready && !rendering && !still && !paused && visible && onScreen && !calm && !destroyed && !frozen;
    if (want && !running) { running = true; last = 0; raf = window.requestAnimationFrame(snowfieldFrame); }
    else if (!want && running) { running = false; window.cancelAnimationFrame(raf); }
    if (ready) writeHooks();
  };
  const showStill = () => {
    still = true;
    update();
    renderTo(STILL_T, () => { writeHooks(); update(); }); // before the first plan: its build renders the still scene
  };

  // ---- Inputs ------------------------------------------------------------------------
  const onVisibility = () => { visible = document.visibilityState !== "hidden"; update(); };
  const onCalm = () => {
    const next = Boolean(reducedQuery?.matches) || saveData;
    if (next === calm) return;
    calm = next;
    if (calm) showStill();
    else if (!paused) { still = false; update(); }
  };
  const onPreference = () => {
    const next = !snowPreference();
    if (next === paused) return;
    paused = next;
    if (!paused && still && !calm) still = false;
    update();
  };
  // The snow button's own handler (React, on the root) has already saved the choice.
  // Its icon is re-rendered during the click, so the target may be detached by now:
  // the path recorded at dispatch time still lists the button.
  const onClick = (event) => {
    const path = event.composedPath?.() || [];
    if (path.some((node) => node.classList?.contains("season-snow-toggle"))) queueMicrotask(onPreference);
  };
  const onStorage = (event) => { if (!event.key || event.key === ADVENT_LOCAL_KEY) onPreference(); };
  let observer = null;
  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) { onScreen = entry.isIntersecting; update(); }
    }, { threshold: 0 });
    observer.observe(box);
  }
  let resizer = null;
  let started = false;
  if (typeof ResizeObserver === "function") {
    resizer = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (rect) sized = { width: rect.width, height: rect.height };
      if (!started) { start(); return; }
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (destroyed || !ready) return;
        const w = sized ? sized.width : box.getBoundingClientRect().width;
        if (Math.abs(w - boxW) < 0.5) return;
        const before = layout;
        if (!measure()) return;
        drawBase();
        measurePills();
        const at = t;
        if (layout === before && plan) { ensurePlaced(plan); renderTo(at, () => update()); update(); return; }
        rendering = true;
        update();
        buildSliced(layout.name, loop, (p) => { plan = p; ensurePlaced(p, () => renderTo(at, () => update())); });
      }, 150);
    });
    resizer.observe(box);
  }
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("click", onClick);
  window.addEventListener("storage", onStorage);
  reducedQuery?.addEventListener?.("change", onCalm);

  box.snowfieldSeek = (time, loopN = loop) => {
    if (!plan) return;
    frozen = true;
    update();
    if (loopN !== loop) { loop = loopN; plan = buildPlan(layout.name, seed, loop); nextPlan = null; }
    ensurePlaced(plan);
    renderTo(time, () => writeHooks());
  };

  // ---- Start ---------------------------------------------------------------------------
  setAttr("data-state", "loading");
  setAttr("data-frames", "0");
  if (resumeAt && !still) { loop = resumeAt.loop; t = resumeAt.t; }
  // Start-up in separate short tasks once the box has a size: the canvases, the ground,
  // the label sprites, the plan in slices, then the paint in slices (no long task, SN7).
  const later = whenIdle;
  function start() {
    if (started || destroyed || !measure()) return; // no size yet: the next resize starts it
    started = true;
    later(() => {
      drawBase();
      later(() => {
        measurePills();
        // Web fonts change the label widths: measure again and place the labels again.
        document.fonts?.ready?.then(() => { if (!destroyed && plan) { measurePills(); drawTop(t, true); ensurePlaced(plan); if (nextPlan) ensurePlaced(nextPlan); } });
        later(() => buildSliced(layout.name, loop, (p) => {
          plan = p;
          ensurePlaced(p, () => renderTo(still ? STILL_T : t, () => { ready = true; writeHooks(); update(); }));
        }));
      });
    });
  }
  if (!resizer) start();

  return {
    destroy() {
      destroyed = true;
      delete box.snowfieldSeek;
      if (ready && !calm) resumeAt = { t: still ? STILL_T : t, loop };
      running = false;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      pending.forEach((e) => { if (e.idle) window.cancelIdleCallback?.(e.idle); else window.clearTimeout(e.timer); });
      observer?.disconnect();
      resizer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("click", onClick);
      window.removeEventListener("storage", onStorage);
      reducedQuery?.removeEventListener?.("change", onCalm);
    },
  };
}

function clampUnit(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
// When the bot last started moving or drawing (a segment that is not a hold), at or before t.
function lastActive(segs, t) {
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].t0 <= t) lo = mid; else hi = mid - 1; }
  for (let k = lo; k >= 0; k -= 1) if (segs[k].k !== "hold" && segs[k].t0 <= t) return segs[k].t0;
  return -1;
}
const ARROW = typeof Path2D === "function" ? new Path2D("M2 1.5 16 10l-6.6 1.4L6 18Z") : null;
function sprite(w, h, r, draw) {
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * r);
  c.height = Math.ceil(h * r);
  const g = c.getContext("2d");
  g.scale(c.width / w, c.height / h);
  draw(g);
  return c;
}
function pill(ctx, x, y, w, h) {
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
  ctx.closePath();
}
// A hit makes the label wobble (600 ms), a goodbye makes it wave (400 ms): an angle
// about the arrow tip and a little shake, from the scene time (spec 2.3, R4).
const WOBBLE = [[0, 0, 0], [0.2, -14, -2], [0.45, 10, 2], [0.7, -6, -1], [1, 0, 0]];
const WAVE = [[0, 0, 0], [0.25, -12, 0], [0.5, 10, 0], [0.75, -8, 0], [1, 0, 0]];
const swayOut = [0, 0];
function swayFrom(list, keys, id, time) {
  for (let k = 0; k < list.length; k += 1) {
    const w = list[k];
    if (w.bot !== id || time < w.t0 || time >= w.t1) continue;
    const u = (time - w.t0) / (w.t1 - w.t0);
    let j = 1;
    while (j < keys.length - 1 && keys[j][0] < u) j += 1;
    const f = smooth(clampUnit((u - keys[j - 1][0]) / (keys[j][0] - keys[j - 1][0])));
    swayOut[0] = (Math.round((keys[j - 1][1] + (keys[j][1] - keys[j - 1][1]) * f) * 10) / 10) * (Math.PI / 180);
    swayOut[1] = Math.round((keys[j - 1][2] + (keys[j][2] - keys[j - 1][2]) * f) * 10) / 10;
  }
}
function labelSway(plan, id, time) {
  swayOut[0] = 0;
  swayOut[1] = 0;
  swayFrom(plan.wobbles, WOBBLE, id, time);
  swayFrom(plan.waves, WAVE, id, time);
  return swayOut;
}
const TRAIL = ["", "rgba(255,253,247,.55)", "rgba(255,253,247,.42)", "rgba(255,253,247,.3)", "rgba(255,253,247,.18)", "rgba(255,253,247,.08)"];

const n2 = (v) => String(Math.round(v * 100) / 100);
const n4 = (v) => String(Math.round(v * 10000) / 10000);
function distantPine(x, y, h) {
  let fill = "";
  let snow = "";
  for (let k = 0; k < 3; k += 1) {
    const yb = y - k * h * 0.26;
    const hw = h * (0.3 - k * 0.075);
    fill += `M${n2(x - hw)} ${n2(yb)}L${n2(x)} ${n2(yb - h * 0.46)}L${n2(x + hw)} ${n2(yb)}Z`;
    snow += `M${n2(x - hw * 0.9)} ${n2(yb - 1)}L${n2(x - hw * 0.45)} ${n2(yb - h * 0.2)}M${n2(x + hw * 0.9)} ${n2(yb - 1)}L${n2(x + hw * 0.45)} ${n2(yb - h * 0.2)}`;
  }
  return `<path fill="#a9c1d8" d="${fill}"/><path fill="none" stroke="rgba(255,255,255,.85)" stroke-width="2" stroke-linecap="round" d="${snow}"/>`;
}

// A snowball: a soft blue rim on its lower right, a white body, a seam that turns.
function snowballAt(ctx, x, y, r, turn) {
  ctx.fillStyle = INK.shadow;
  ctx.beginPath();
  ctx.arc(x + r * 0.16, y + r * 0.2, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = INK.snow;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = "rgba(96,128,168,.5)";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.58, turn, turn + 1.5);
  ctx.stroke();
}

// A bauble hanging from its hook's end at (x, y), turned by `angle`; `progress`
// below 1 shows it half-coloured (the loop being drawn). A small gold cap sits on top.
function drawBauble(ctx, x, y, r, color, rim, angle, progress) {
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const cx = x + sin * (r + 0.6);
  const cy = y + cos * (r + 0.6);
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = r;
  ctx.beginPath();
  const a0 = -Math.PI / 2 + angle;
  ctx.arc(cx, cy, r * 0.5, a0, a0 + TAU * Math.max(0.02, progress));
  ctx.stroke();
  if (progress >= 1) {
    ctx.strokeStyle = rim;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.9)";
    ctx.beginPath();
    ctx.arc(cx - r * 0.36, cy - r * 0.36, Math.max(0.6, r * 0.24), 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = INK.gold;
  ctx.beginPath();
  ctx.ellipse(x + sin * 0.9, y + cos * 0.9, Math.max(1, r * 0.4), Math.max(0.7, r * 0.22), -angle, 0, TAU);
  ctx.fill();
}

// Marks baked onto the paint layer: splats, craters, resting baubles.
function drawBake(ctx, b) {
  if (b.k === "bauble") { drawBauble(ctx, b.x, b.y, b.r, b.color, b.rim, 0, 1); return; }
  if (b.k === "wall") {
    const blob = (dx, dy, grow) => {
      ctx.beginPath();
      const n = b.lobes * 2;
      for (let k = 0; k <= n; k += 1) {
        const a = b.rot + (k / n) * TAU;
        const rr = (b.size / 2) * (k % 2 ? 0.55 : 1) * (0.85 + 0.3 * hash3(b.seed, k % n, 4)) + grow;
        const px = b.x + dx + Math.cos(a) * rr;
        const py = b.y + dy + Math.sin(a) * rr;
        if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };
    ctx.fillStyle = INK.shadow;
    blob(0.4, 1.2, 0.4);
    ctx.fillStyle = INK.snow;
    blob(0, 0, 0);
    ctx.strokeStyle = INK.snow;
    ctx.lineCap = "round";
    for (let k = 0; k < 2; k += 1) {
      const dx = (k ? 1 : -1) * b.size * 0.18;
      ctx.lineWidth = 1.6 - k * 0.3;
      ctx.beginPath();
      ctx.moveTo(b.x + dx, b.y + b.size * 0.3);
      ctx.lineTo(b.x + dx, b.y + b.size * 0.3 + 2.2 + hash3(b.seed, k, 5) * 1.8);
      ctx.stroke();
    }
    return;
  }
  // A crater in the open snow: a white ring mound with a shadow arc inside.
  const rx = b.size * (b.k === "bigcrater" ? 0.75 : 0.62);
  const ry = rx * 0.38;
  ctx.fillStyle = INK.snow;
  ctx.beginPath();
  ctx.ellipse(b.x, b.y, rx + 2, ry + 1.5, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = "rgba(110,150,190,.55)";
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.ellipse(b.x, b.y + 0.4, rx * 0.7, ry * 0.6, 0, Math.PI * 1.05, Math.PI * 1.95);
  ctx.stroke();
  ctx.strokeStyle = "rgba(96,128,168,.3)";
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.ellipse(b.x, b.y, rx + 2, ry + 1.5, 0, 0.1, Math.PI - 0.1);
  ctx.stroke();
}
