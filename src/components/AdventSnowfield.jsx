// The bots' snow day in the /advent hero (docs/specs/advent-snow.md). A lazy
// chunk, loaded after the page has loaded and gone idle (AdventPage's
// SnowfieldBox). Three canvases (the ground, the bots' paint, the short-lived
// fx) and four labelled cursors, all aria-hidden: the box carries the one text
// alternative. The plan (utils/snowfieldPlan.js) decides every pixel from the
// scene time alone; this file only advances the time and draws. The labelled
// cursors and their bubbles are drawn on the top canvas (the homepage look,
// with the fx; redrawn only when something on it moves): four DOM tags moved every frame cost about
// 3.7 ms of style, paint and layerizing per frame at 4x CPU throttle on this
// page, the canvas a fraction of that (docs/specs/advent-snow.md builder notes).
//
// Runs at most 30 fps, only while the tab is visible, the box is on screen and
// the snow is not paused (the existing snow button, read from its click and
// from storage). Reduced motion and Save-Data get the finished still scene.
// Nothing is fetched and nothing is stored.
import { useEffect, useRef } from "react";
import { BOTS } from "../data/bots";
import { ADVENT_LOCAL_KEY, snowPreference } from "../utils/adventLocal";
import {
  BOT_IDS, CLEAR_T, DEFAULT_SEED, FADE_S, FADE_T, INK, LAYOUTS, LOOP_S, STILL_T,
  ballAt, buildPlan, crestY, cursorAt, hash3, layoutForWidth, planSteps, puffParticle, smooth, swingAngle, tagAlpha,
} from "../utils/snowfieldPlan";

// Scene time survives a visit to a day page and back (spec 5.2); never stored.
let resumeAt = null;

const TAU = Math.PI * 2;
const REDUCED = "(prefers-reduced-motion: reduce)";

export default function AdventSnowfield({ boxRef, seed = DEFAULT_SEED }) {
  const base = useRef(null);
  const paint = useRef(null);
  const fx = useRef(null);
  useEffect(() => {
    const box = boxRef?.current;
    if (!box || !base.current?.getContext) return undefined;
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
      <canvas ref={base} className="snowfield-base" aria-hidden="true" />
      <canvas ref={paint} className="snowfield-paint" aria-hidden="true" />
      <canvas ref={fx} className="snowfield-fx" aria-hidden="true" />
    </>
  );
}

function createScene({ box, base, paint, fx, seed }) {
  const bctx = base.getContext("2d");
  const pctx = paint.getContext("2d");
  const fctx = fx.getContext("2d");
  const lctx = fctx; // the top canvas carries the fx and the labels
  if (!bctx || !pctx || !fctx) throw new Error("no canvas");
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
  let idle = 0;
  let boxW = 0;
  let boxH = 0;
  let scale = 1;
  let offX = 0;
  let offY = 0;
  let fxShown = false; // something was on the fx layer last frame
  let shownT = "";
  const zOrder = BOTS.map((_, i) => i); // back to front: the bot that started moving or drawing last is on top
  let style = "";
  let lineW = -1;
  const tmp = [0, 0];
  const tmp3 = [0, 0, 0];
  const tmpB = [0, 0, 0];
  const tmp4 = [0, 0, 0, 0];
  // Label geometry in box CSS px (the homepage tag: an 18 x 20 arrow, a pill from
  // (13, 13) with 7 px padding and a 1.5 px border, .64rem on phones, .72rem up).
  const font = { family: "sans-serif", tag: 11.52, bubble: 10.88 };
  const pillW = BOTS.map(() => 80);
  const nameW = BOTS.map(() => 30);
  const arrowSprites = [];
  const pillSprites = [];
  const bubbleSprites = new Map();
  let spriteR = 1;
  let stageW = 1;
  let stageH = 1;
  const tagState = BOTS.map(() => ({ x: NaN, y: NaN, a: -1, r: 0, s: 0, active: 0 }));
  const bubbleState = BOTS.map(() => ({ word: "", w: 60, x: NaN, y: NaN }));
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
    base.width = Math.round(boxW * r);
    base.height = Math.round(boxH * r);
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
    bctx.setTransform((base.width / boxW) * scale, 0, 0, (base.height / boxH) * scale, (base.width / boxW) * offX, (base.height / boxH) * offY);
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
  };
  const bubbleSprite = (word) => {
    if (!bubbleSprites.has(word)) {
      lctx.font = `800 ${font.bubble}px ${font.family}`;
      const w = lctx.measureText(word).width + 17;
      const h = font.bubble * 1.25 + 6;
      bubbleSprites.set(word, { w, h, c: sprite(w + 4, h + 10, spriteR, (g) => {
        g.translate(2, 2);
        g.fillStyle = "#fff";
        g.strokeStyle = "#181916";
        g.lineWidth = 1.5;
        g.lineJoin = "round";
        // The tail, then the pill over its top edge.
        g.beginPath();
        g.moveTo(7, h - 1.5);
        g.lineTo(9, h + 4.5);
        g.lineTo(14, h - 1.5);
        g.fill();
        g.stroke();
        pill(g, 0.75, 0.75, w - 1.5, h - 1.5);
        g.fill();
        g.stroke();
        g.fillRect(7.5, h - 2.4, 6, 1.6);
        g.fillStyle = "#181916";
        g.textBaseline = "middle";
        g.font = `800 ${font.bubble}px ${font.family}`;
        g.fillText(word, 8.5, h / 2 + 0.2);
      }) });
    }
    return bubbleSprites.get(word);
  };

  // ---- The ground (layer 0): drawn once per size --------------------------------------
  const drawBase = () => {
    const L = layout;
    const ctx = bctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, base.width, base.height);
    ctx.restore();
    const x0 = -offX / scale - 2;
    const x1 = (boxW - offX) / scale + 2;
    const bottom = L.h + 2;
    // A far ridge, cool and pale, just above the crest.
    ctx.fillStyle = "#cfdeec";
    ctx.beginPath();
    ctx.moveTo(x0, bottom);
    for (let x = x0; x <= x1; x += 6) ctx.lineTo(x, crestY(L, x) - 7 - 5 * Math.sin(x / 71 + 1.3) - 3 * Math.sin(x / 29));
    ctx.lineTo(x1, bottom);
    ctx.fill();
    // Distant pale pines beyond the stage (M and L).
    if (L.name !== "S") {
      for (const side of [-1, 1]) {
        for (let k = 0; k < 6; k += 1) {
          const x = side < 0 ? -46 - k * 104 - (k % 2) * 18 : L.w + 46 + k * 104 + (k % 2) * 18;
          if (x < x0 - 20 || x > x1 + 20) continue;
          const h = 34 + ((k * 37) % 17);
          distantPine(ctx, x, crestY(L, x) - 4, h);
        }
      }
    }
    // The snowfield: warm white at the crest, melting into the wall over the last 14 units.
    const grad = ctx.createLinearGradient(0, L.crest - 6, 0, L.h);
    grad.addColorStop(0, "#fdfaf2");
    grad.addColorStop(Math.max(0, (L.h - 14 - (L.crest - 6)) / (L.h - L.crest + 6)), "#f6f0e2");
    grad.addColorStop(1, "#f7f0e1");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x0, bottom);
    for (let x = x0; x <= x1; x += 4) ctx.lineTo(x, crestY(L, x));
    ctx.lineTo(x1, bottom);
    ctx.fill();
    // Crest shadow and a bright rim.
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(120,155,195,.32)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = x0; x <= x1; x += 4) ctx.lineTo(x, crestY(L, x) + 2.2);
    ctx.stroke();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = x0; x <= x1; x += 4) ctx.lineTo(x, crestY(L, x) + 0.2);
    ctx.stroke();
    // Soft drifts across the field.
    ctx.strokeStyle = "rgba(150,180,215,.22)";
    ctx.lineWidth = 2.2;
    for (let k = 0; k < 3; k += 1) {
      const y = L.crest + (L.h - L.crest) * (0.32 + k * 0.2);
      ctx.beginPath();
      for (let x = x0; x <= x1; x += 6) {
        const wave = Math.sin(x / (38 + k * 9) + k * 2.1) * 2.4;
        if (Math.sin(x / (90 + k * 20) + k) > 0.15) ctx.lineTo(x, y + wave); else ctx.moveTo(x, y + wave);
      }
      ctx.stroke();
    }
    // A few sparkles in the snow.
    ctx.fillStyle = "#ffffff";
    for (let k = 0; k < 40; k += 1) {
      const x = x0 + hash3(k, 11, 3) * (x1 - x0);
      const y = crestY(L, x) + 4 + hash3(k, 12, 3) * (L.h - L.crest - 16);
      ctx.beginPath();
      ctx.arc(x, y, 0.6 + hash3(k, 13, 3) * 0.7, 0, TAU);
      ctx.fill();
    }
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
  const drawFx = (time) => {
    const list = plan.fx;
    stageTransform();
    fctx.lineCap = "round";
    fctx.lineJoin = "round";
    for (let k = 0; k < list.length; k += 1) {
      const it = list[k];
      if (time < it.t0 || time >= it.t1) continue;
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
    // Trail: the last four drawn positions.
    for (let k = 4; k >= 1; k -= 1) {
      const tt = time - k * 0.034;
      if (tt < b.t0) continue;
      ballAt(b, tt, tmpB);
      fctx.fillStyle = TRAIL[k];
      fctx.beginPath();
      fctx.arc(tmpB[0], tmpB[1], b.r * (0.75 - k * 0.08), 0, TAU);
      fctx.fill();
    }
    snowballAt(fctx, x, y, b.r, tmp3[2]);
  };
  const drawPuff = (it, time) => {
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
    for (let i = 0; i < BOT_IDS.length; i += 1) {
      const id = BOT_IDS[i];
      const st = tagState[i];
      cursorAt(plan, id, time, tmp);
      // Whole device pixels (labels are drawn snapped): a sub-pixel glide redraws nothing.
      const x = Math.round((offX + tmp[0] * scale) * spriteR) / spriteR;
      const y = Math.round((offY + tmp[1] * scale) * spriteR) / spriteR;
      const a = Math.round(tagAlpha(plan, id, time) * 50) / 50;
      const sway = labelSway(plan, id, time);
      if (x !== st.x || y !== st.y || a !== st.a || sway[0] !== st.r || sway[1] !== st.s) { changed = true; st.x = x; st.y = y; st.a = a; st.r = sway[0]; st.s = sway[1]; }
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
      for (const b of plan.bubbles) if (b.bot === BOT_IDS[i] && time >= b.t0 && time < b.t1) word = b.word;
      if (word !== st.word) {
        changed = true;
        st.word = word;
        if (word) st.w = bubbleSprite(word).w;
      }
      if (word) {
        const tg = tagState[i];
        const x = Math.max(offX + 2, Math.min(Math.min(boxW, offX + stageW) - st.w - 2, tg.x + 4));
        const y = Math.max(offY + 2, tg.y - 24);
        if (x !== st.x || y !== st.y) { changed = true; st.x = x; st.y = y; }
      }
    }
    drawn.t = time;
    drawn.loop = loop;
    drawn.busy = rendering || building > 0;
    if (!changed) return;
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.clearRect(0, 0, fx.width, fx.height);
    if (fxNow) drawFx(time);
    // Labels are placed in box CSS px; the top canvas starts at the stage's corner.
    fctx.setTransform(fx.width / stageW, 0, 0, fx.height / stageH, (-offX * fx.width) / stageW, (-offY * fx.height) / stageH);
    const pillH = font.tag * 1.3 + 5;
    // Whole device pixels keep the text crisp.
    const snap = (v) => Math.round((v - offX) * spriteR) / spriteR + offX;
    const snapY = (v) => Math.round((v - offY) * spriteR) / spriteR + offY;
    drawn.bubbles.length = 0;
    const right = Math.min(boxW, offX + stageW);
    for (let z = 0; z < zOrder.length; z += 1) {
      const i = zOrder[z];
      const st = tagState[i];
      const d = drawn.tags[i];
      const W = pillW[i];
      const held = Math.min(0, right - 2 - (st.x + 13 + W));
      d.x = st.x; d.y = st.y; d.alpha = st.a; d.angle = st.r;
      d.arrow[0] = st.x - 2; d.arrow[1] = st.y - 1; d.arrow[2] = 18; d.arrow[3] = 20;
      d.pill[0] = st.x + 13 + held; d.pill[1] = st.y + 13; d.pill[2] = W; d.pill[3] = pillH;
      if (st.a <= 0 || !arrowSprites[i]) continue;
      fctx.globalAlpha = st.a;
      if (st.r || st.s) {
        // A wobble or a wave: turn about the arrow tip.
        fctx.save();
        fctx.translate(st.x, st.y);
        fctx.rotate(st.r);
        fctx.translate(st.s, 0);
        fctx.drawImage(arrowSprites[i], -4, -3, 22, 24);
        fctx.drawImage(pillSprites[i], 11 + held, 11, W + 4, pillH + 4);
        fctx.restore();
      } else {
        const x = snap(st.x);
        const y = snapY(st.y);
        fctx.drawImage(arrowSprites[i], x - 4, y - 3, 22, 24);
        fctx.drawImage(pillSprites[i], snap(x + 11 + held), y + 11, W + 4, pillH + 4);
      }
    }
    fctx.globalAlpha = 1;
    for (let i = 0; i < BOT_IDS.length; i += 1) {
      const st = bubbleState[i];
      if (!st.word) continue;
      const b = bubbleSprite(st.word);
      drawn.bubbles.push({ id: BOT_IDS[i], word: st.word, rect: [st.x, st.y, b.w, b.h] });
      fctx.drawImage(b.c, snap(st.x) - 2, snapY(st.y) - 2, b.w + 4, b.h + 10);
    }
  };

  // ---- The frame loop ----------------------------------------------------------------
  const scheduleNextPlan = () => {
    const forLoop = loop + 1;
    const name = layout.name;
    const make = () => { idle = 0; if (!destroyed && !nextPlan) buildSliced(name, forLoop, (p) => { if (loop + 1 === forLoop && layout.name === name) nextPlan = p; }); };
    if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(make, { timeout: 1500 });
    else idle = window.setTimeout(make, 200);
  };
  const advance = (dt) => {
    t += dt;
    if (t >= LOOP_S) {
      t -= LOOP_S;
      loop += 1;
      plan = nextPlan && nextPlan.layout === layout ? nextPlan : buildPlan(layout.name, seed, loop);
      nextPlan = null;
      op = 0;
      cleared = false;
      clearPaint();
      style = "";
      lineW = -1;
    }
    if (!cleared) {
      const n = plan.opT.length;
      while (op < n && plan.opT[op] <= t) { runOp(op); op += 1; }
      if (t >= CLEAR_T) { clearPaint(); cleared = true; scheduleNextPlan(); }
    }
    setPaintOpacity(paintOpacity(t));
    drawTop(t);
  };
  // Named so the browser verify can measure this callback alone (spec SN6).
  function snowfieldFrame(now) {
    raf = window.requestAnimationFrame(snowfieldFrame);
    if (last && now - last < 31) return; // about 30 fps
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
        if (layout === before && plan) { renderTo(at, () => update()); update(); return; }
        rendering = true;
        update();
        buildSliced(layout.name, loop, (p) => { plan = p; renderTo(at, () => update()); });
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
        document.fonts?.ready?.then(() => { if (!destroyed && plan) { measurePills(); drawTop(t, true); } });
        later(() => buildSliced(layout.name, loop, (p) => {
          plan = p;
          renderTo(still ? STILL_T : t, () => { ready = true; writeHooks(); update(); });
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
      if (idle) { window.cancelIdleCallback?.(idle); window.clearTimeout(idle); }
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
const TRAIL = ["", "rgba(255,253,247,.35)", "rgba(255,253,247,.25)", "rgba(255,253,247,.15)", "rgba(255,253,247,.05)"];

function distantPine(ctx, x, y, h) {
  ctx.fillStyle = "#a9c1d8";
  for (let k = 0; k < 3; k += 1) {
    const yb = y - k * h * 0.26;
    const hw = h * (0.3 - k * 0.075);
    ctx.beginPath();
    ctx.moveTo(x - hw, yb);
    ctx.lineTo(x, yb - h * 0.46);
    ctx.lineTo(x + hw, yb);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(255,255,255,.85)";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  for (let k = 0; k < 3; k += 1) {
    const yb = y - k * h * 0.26;
    const hw = h * (0.3 - k * 0.075);
    ctx.beginPath();
    ctx.moveTo(x - hw * 0.9, yb - 1);
    ctx.lineTo(x - hw * 0.45, yb - h * 0.2);
    ctx.moveTo(x + hw * 0.9, yb - 1);
    ctx.lineTo(x + hw * 0.45, yb - h * 0.2);
    ctx.stroke();
  }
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
// below 1 shows it half-coloured (the loop being drawn).
function drawBauble(ctx, x, y, r, color, rim, angle, progress) {
  const cx = x + Math.sin(angle) * (r + 0.6);
  const cy = y + Math.cos(angle) * (r + 0.6);
  ctx.fillStyle = INK.gold;
  ctx.beginPath();
  ctx.arc(x + Math.sin(angle) * 0.6, y + Math.cos(angle) * 0.6, Math.max(0.9, r * 0.32), 0, TAU);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = r;
  ctx.beginPath();
  const a0 = -Math.PI / 2 + angle;
  ctx.arc(cx, cy, r * 0.5, a0, a0 + TAU * Math.max(0.02, progress));
  ctx.stroke();
  if (progress < 1) return;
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
