// The standalone op interpreter, the third parity-tested consumer of the
// brush engine (after the studio's local + remote paths). Moved here from
// LiveRoomCanvas so BOTH the homepage spectator previews and the production
// film renderer replay ops through the exact same code.
//
// applyOp mirrors the studio's remote-op renderer byte-for-byte: non-eraser
// draw ops build in bbox-capped buffers at full alpha and land ONCE at the
// stroke's opacity on their end-op (#62); dab walks are per-stroke state so
// wire batching can't move dabs; smudge drags the paper directly; v3 stamp
// brushes defer until their tip pixels load. A fill op floods the op's own
// layer canvas from its point with utils/fill.js, the same call the studio
// makes, inside the op's box, so every consumer fills the same pixels at the
// same op-order point. Whole op lists (replayFrameOnto, and
// replayFillPlanFor for callers that loop themselves) fill a run of
// recolours once, in its last colour (fillReplayPlan).

import {
  drawBrushSegment,
  getStrokeDab,
  isBrushStampReady,
  makeSmudgeRenderer,
  makeStrokeEntryCore,
  normalizeSmudgeSettings,
  pointRand,
  preloadBrushStamp,
  prepareStrokeCommit,
} from "./brushes";
import { createMixMap } from "./mixMap";
import { applyFillOp, fillReplayPlan } from "./fill";
import { drawShapeSymmetric, drawText } from "./shapes";
import { CANVAS_WIDTH, CANVAS_HEIGHT } from "./layers";
import { normalizeSymmetry, transformPointsBySymmetry } from "./symmetry";
import { isInlineRaster, remoteOpImage } from "./safeImage";

// Cap on concurrently BUFFERED in-progress strokes (each buffer ≤2048x2048);
// stroke #5 falls back to the legacy direct per-segment path.
export const MAX_STROKE_BUFFERS = 4;

// The ONE randomness policy for the direct (unbuffered) eraser path, shared by
// this interpreter and the studio's local + remote eraser branches: a stroke
// whose settings carry a seed rolls pointRand(seed, x, y), the same dice for
// the same point on the painter, every live remote, history replay, spectator
// and cold-frame raster. Legacy ops WITHOUT a seed keep Math.random:
// reseeding them would repaint saved history, so seedless erasers stay a
// documented divergence (every stroke penned since seeds ride the wire
// carries one).
export function eraserRand(settings, point) {
  return settings?.seed != null ? pointRand(settings.seed, point.x, point.y) : Math.random;
}

// Apply one op to a full-res offscreen context. `lastMap` threads each
// stroke's previous point across op batches; `strokes` holds the per-strokeId
// in-progress buffers; `deferred` queues v3 stamp strokes until tips load.
// `docW`/`docH` are the document's WORLD bounds (symmetry axes + mix map) -
// callers replaying a smaller document can supply its own dimensions.
export function applyOp(ctx, op, lastMap, strokes, onImage, mix, deferred, docW = CANVAS_WIDTH, docH = CANVAS_HEIGHT, targetFor = null) {
  if (!op) return;
  // Per-layer routing: `targetFor(op)` names the canvas this op's ink belongs to
  // (the shared layer stack). Absent = every op lands on `ctx` (the flat
  // consumer: a film export, a thumbnail raster, or a single-layer document).
  const dest = targetFor ? (targetFor(op) || ctx) : ctx;
  if (op.kind === "draw") {
    let entry = strokes.get(op.strokeId);
    const settings = op.settings || entry?.settings || {};
    const symmetry = normalizeSymmetry(settings.symmetry || "none");
    if (!op.symmetryExpanded && symmetry.copies > 1) {
      const paths = transformPointsBySymmetry(op.points || [], symmetry, docW, docH);
      paths.forEach((points, copyIndex) => applyOp(
        ctx,
        {
          ...op,
          strokeId: `${op.strokeId}:sym${copyIndex}`,
          points,
          settings: { ...settings, symmetry: normalizeSymmetry("none") },
          symmetryExpanded: true,
        },
        lastMap,
        strokes,
        onImage,
        mix,
        deferred,
        docW,
        docH,
        targetFor,
      ));
      return;
    }
    if (!op.settings && !entry) {
      const queued = deferred.get(op.strokeId);
      if (queued) queued.ops.push(op);
      return;
    }
    const pendingDab = settings.v >= 3 ? getStrokeDab(settings) : null;
    if (pendingDab?.shape === "stamp" && !isBrushStampReady(pendingDab)) {
      let queued = deferred.get(op.strokeId);
      if (!queued) {
        queued = { ops: [], loading: false };
        deferred.set(op.strokeId, queued);
      }
      queued.ops.push(op);
      if (!queued.loading) {
        queued.loading = true;
        preloadBrushStamp(pendingDab).then((ok) => {
          const readyQueue = deferred.get(op.strokeId);
          deferred.delete(op.strokeId);
          if (!ok || !readyQueue) return;
          for (const queuedOp of readyQueue.ops) applyOp(ctx, queuedOp, lastMap, strokes, onImage, mix, deferred, docW, docH, targetFor);
          onImage?.();
        });
      }
      return;
    }
    let last = lastMap.get(op.strokeId);
    if (settings.brush === "eraser") {
      // Eraser keeps cutting the paper directly (destination-out can't buffer).
      // Seeded ops roll the shared per-point dice so every consumer cuts the
      // same holes; seedless legacy ops keep Math.random (documented).
      for (const point of op.points || []) {
        drawBrushSegment(dest, last || point, point, settings, eraserRand(settings, point));
        last = point;
      }
      if (op.end) lastMap.delete(op.strokeId);
      else lastMap.set(op.strokeId, last);
      return;
    }
    if (settings.brush === "smudge" && !normalizeSmudgeSettings(settings).v3) {
      // Legacy smudge (no `v`) edits the paper directly, the off canvas IS
      // this consumer's layer 0, with the frozen square renderer; no
      // buffer, end just cleans up. v3 smudge ops (Stage 4) take the
      // buffered path below like every brush: makeStrokeEntryCore builds
      // their drag / blend renderer over this canvas (smudgeSource) and the
      // buffer commits onto it, the same routing as the studio's local and
      // remote branches, through the same normalizer.
      let smudgeEntry = strokes.get(op.strokeId);
      if (!smudgeEntry) {
        smudgeEntry = { buf: null, lastTouch: 0, smudge: makeSmudgeRenderer(settings, dest.canvas) };
        strokes.set(op.strokeId, smudgeEntry);
      }
      smudgeEntry.lastTouch = Date.now();
      for (const point of op.points || []) smudgeEntry.smudge.addPoints(dest, [point]);
      if (op.end) {
        strokes.delete(op.strokeId);
        lastMap.delete(op.strokeId);
      }
      return;
    }
    if (!entry) {
      let buffered = 0;
      for (const open of strokes.values()) if (open.buf) buffered += 1;
      // The shared entry core (buffer / dab renderer / commit passes / pad /
      // opacity / commit composite), the same builder the studio's local +
      // remote branches use, so nothing about a stroke is decided differently
      // here. Past the buffer cap (buffered: false) it is the legacy direct
      // per-segment fallback; null = a v3 op whose inline dab can't render.
      const core = makeStrokeEntryCore(settings, mix.sample, { buffered: buffered < MAX_STROKE_BUFFERS, smudgeSource: dest.canvas });
      if (!core) return;
      entry = { ...core, settings, lastTouch: 0 };
      strokes.set(op.strokeId, entry);
    }
    entry.lastTouch = Date.now();
    const seeded = settings.seed != null; // legacy ops carry no seed
    if (entry.buf) {
      for (const point of op.points || []) {
        if (entry.buf.ensure(point.x, point.y, entry.pad).overflow) {
          // Outgrew the 2048² cap: bank into the paper and restart (rare,
          // visually-minor opacity seam on giant strokes). Commit passes run
          // per chunk; final = false keeps the dab walk state across the
          // restart (no end()) and restarts the renderer's ink bbox with the
          // buffer.
          prepareStrokeCommit(entry.buf, entry.renderer, entry.fx, false);
          entry.buf.commit(dest, entry.opacity);
          mix.markDirty(entry.buf.bounds());
          entry.buf.reset();
          entry.buf.ensure(point.x, point.y, entry.pad);
        }
        if (entry.renderer) {
          // One point at a time so batch boundaries can never matter.
          entry.renderer.addPoints(entry.buf.getCtx(), [point], entry.buf.base());
        } else {
          drawBrushSegment(entry.buf.getCtx(), last || point, point, entry.drawSettings, seeded ? pointRand(settings.seed, point.x, point.y) : Math.random);
        }
        last = point;
      }
    } else if (!entry.skip) {
      // (entry.skip = an over-cap v3 smudge: consistently dropped, no direct fallback)
      for (const point of op.points || []) {
        drawBrushSegment(dest, last || point, point, settings, seeded ? pointRand(settings.seed, point.x, point.y) : Math.random);
        last = point;
      }
    }
    if (op.end) {
      if (entry.buf) {
        // Flush the dab renderer + run the commit passes (wet edge / impasto
        // / grain), then the single opacity-stamped commit (legacy: no-op).
        prepareStrokeCommit(entry.buf, entry.renderer, entry.fx);
        entry.buf.commit(dest, entry.opacity);
        mix.markDirty(entry.buf.dirtyBounds()); // paper changed under the wet-mix mirror (+ a Wet Wash edge band laid outside the buffer, wwedge)
        entry.buf.dispose();
      }
      strokes.delete(op.strokeId);
      lastMap.delete(op.strokeId);
    } else {
      lastMap.set(op.strokeId, last);
    }
  } else if (op.kind === "shape") {
    // A shape made in a symmetry room carries it in opts: every copy, around
    // the document's own axes (docW/docH), as the studio drew them.
    drawShapeSymmetric(dest, op.tool, op.start, op.end, op.opts || {}, docW, docH);
  } else if (op.kind === "fill") {
    // A fill this version cannot read (a newer `v`, numbers out of range) is
    // skipped, the way an unknown kind always has been.
    if (!dest.canvas) return;
    // Every consumer replays onto world-size canvases; scale anyway, so a
    // smaller target would still fill under the right pixel (and box).
    const sx = dest.canvas.width / docW;
    const sy = dest.canvas.height / docH;
    const box = applyFillOp(dest.canvas, op, sx, sy);
    // A fill is a MARKED write (utils/mixMap.js): its box goes on the wet-mix
    // dirty list like a commit's, in world px.
    if (box) mix.markDirty({ x0: box.x0 / sx, y0: box.y0 / sy, w: box.w / sx, h: box.h / sy });
  } else if (op.kind === "text") {
    drawText(dest, op.point, op.text, op.opts || {});
  } else if (op.kind === "image" && op.dataUrl) {
    const img = remoteOpImage(op.dataUrl); // null → not an inline raster: never loaded
    if (!img) return;
    img.onload = () => {
      dest.drawImage(img, op.x, op.y, op.w, op.h);
      mix.markDirty({ x0: op.x, y0: op.y, w: op.w, h: op.h });
      onImage?.();
    };
    img.src = op.dataUrl;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The recolour plan (utils/fill.js fillReplayPlan) for a list of ops that a
// caller replays in order with applyOp: route each op by its frame and layer
// as `targetFor` would (no targetFor: one flat canvas per frame). Returns
// (op) => the op to apply, or null to skip it.
export function replayFillPlanFor(ops, targetFor = null) {
  if (!ops.some((op) => op && op.kind === "fill" && op.chain)) return (op) => op;
  const ids = new WeakMap();
  let next = 0;
  const idOf = (canvas) => {
    if (!canvas) return "flat";
    if (!ids.has(canvas)) ids.set(canvas, `c${(next += 1)}`);
    return ids.get(canvas);
  };
  const plan = fillReplayPlan(ops, (op) => `${op.frameId || ""}|${targetFor ? idOf(targetFor(op)?.canvas) : "flat"}`);
  return (op) => (plan.skip.has(op) ? null : plan.substitute.get(op) || op);
}

// Offline frame renderer for film export: reset the given full-res world
// canvas, replay ONE frame's complete op list onto it, and settle async
// assets (embedded images, stamp-brush tips) before returning. The canvas is
// caller-owned and reusable so a 500-frame film never stacks allocations.
// `docW`/`docH` default to the canvas's own size; callers using a scaled target
// can explicitly preserve the source world's symmetry axes and mix map.
export async function replayFrameOnto(canvas, ops, docW = canvas.width, docH = canvas.height, targetFor = null, options = {}) {
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  if (!options.preservePixels) ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Decode embedded images up front, then paint them synchronously in op
  // order below. A warm cache still dispatches Image.onload asynchronously:
  // letting applyOp schedule it would put a checkpoint ON TOP of later ink.
  const imageOps = ops.filter((op) => op.kind === "image" && isInlineRaster(op.dataUrl));
  const decodedImages = new Map();
  await Promise.all(
    [...new Set(imageOps.map((op) => op.dataUrl))].map(
      (dataUrl) =>
        new Promise((resolve) => {
          const img = remoteOpImage(dataUrl);
          if (!img) { resolve(); return; }
          img.onload = () => { decodedImages.set(dataUrl, img); resolve(); };
          img.onerror = () => resolve();
          img.src = dataUrl;
        }),
    ),
  );

  const mix = createMixMap(() => canvas, docW, docH);
  if (options.mixState) mix.restoreState(options.mixState);
  const lastMap = new Map();
  const strokes = new Map();
  const deferred = new Map();
  const planned = replayFillPlanFor(ops, targetFor);
  for (const listed of ops) {
    const op = planned(listed);
    if (!op) continue; // a recolour the first fill of its run already painted
    if (op.kind === "image") {
      const img = decodedImages.get(op.dataUrl);
      if (img) {
        // Route through targetFor like every other op kind: an image tagged
        // L1 (a per-layer checkpoint, a pasted cel) must land on L1, not the
        // flat base, cold hydration and layered composites pass a router.
        const dest = targetFor ? (targetFor(op) || ctx) : ctx;
        dest.drawImage(img, op.x, op.y, op.w, op.h);
        mix.markDirty({ x0: op.x, y0: op.y, w: op.w, h: op.h });
      }
      continue;
    }
    applyOp(ctx, op, lastMap, strokes, null, mix, deferred, docW, docH, targetFor);
  }
  // Stamp-brush strokes may be parked until their tips load; wait them out.
  const deadline = Date.now() + 10000;
  while (deferred.size > 0 && Date.now() < deadline) {
    await sleep(50);
  }
  // Commit anything still open (legacy strokes with no end marker).
  for (const [id, entry] of strokes) {
    if (entry.buf) {
      prepareStrokeCommit(entry.buf, entry.renderer, entry.fx);
      entry.buf.commit(ctx, entry.opacity);
      entry.buf.dispose();
    }
    strokes.delete(id);
  }
  options.onMixState?.(mix.captureState());
  return canvas;
}

// Offline LAYERED frame renderer (film/storybook export, cold-cel hydration):
// replay each op into the canvas of the layer it belongs to, then composite the
// visible layers in order at their opacity onto `target`. `scratch` is a
// reusable array of per-layer canvases so a 500-frame export doesn't allocate a
// stack per frame. A document with a single layer takes the flat path, so
// single-layer rooms render byte-identically to before.
//
// Caveat: a stroke with no end marker (legacy) commits into layer 0 whichever
// layer it was tagged with, the same "no end op" edge the flat consumer has.
export async function replayFrameComposite(target, layersMeta, ops, docW = target.width, docH = target.height, scratch = []) {
  const metas = Array.isArray(layersMeta) && layersMeta.length ? layersMeta : null;
  if (!metas || (metas.length === 1 && metas[0].visible !== false && metas[0].opacity === 1)) {
    await replayFrameOnto(target, ops, docW, docH);
    return target;
  }
  const indexOfLayer = new Map();
  metas.forEach((meta, i) => {
    if (!scratch[i] || scratch[i].width !== docW || scratch[i].height !== docH) {
      const canvas = document.createElement("canvas");
      canvas.width = docW;
      canvas.height = docH;
      scratch[i] = canvas;
    }
    const layerCtx = scratch[i].getContext("2d");
    layerCtx.setTransform(1, 0, 0, 1, 0, 0);
    layerCtx.globalCompositeOperation = "source-over";
    layerCtx.globalAlpha = 1;
    layerCtx.clearRect(0, 0, docW, docH);
    indexOfLayer.set(meta.id, i);
  });
  // An op naming a layer the metadata no longer has (a raced delete) lands on
  // layer 0, the same rule the live client uses.
  const targetFor = (op) => scratch[indexOfLayer.has(op.layerId) ? indexOfLayer.get(op.layerId) : 0].getContext("2d");
  await replayFrameOnto(scratch[0], ops, docW, docH, targetFor);

  const context = target.getContext("2d");
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  context.clearRect(0, 0, target.width, target.height);
  for (let i = 0; i < metas.length; i += 1) {
    const meta = metas[i];
    if (meta.visible === false || !(Number(meta.opacity) > 0)) continue;
    context.globalAlpha = typeof meta.opacity === "number" ? Math.max(0, Math.min(1, meta.opacity)) : 1;
    context.drawImage(scratch[i], 0, 0, target.width, target.height);
  }
  context.globalAlpha = 1;
  return target;
}
