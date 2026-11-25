// Framing for the read-only live views (LiveRoomCanvas: /live/CODE, /watch,
// the homepage previews and the moderator glass room).
//
// The view frames the drawn content instead of the whole empty mural. The
// content box counts what each op really paints: every symmetry copy of a
// draw op (the copies opReplay draws), half the brush or shape width, a text
// op's lines, an image's rectangle and a fill's tapped point (its reach
// depends on pixels). The crop pads that box, and while people paint it only
// ever GROWS (nextCrop) to take in new art, so a stroke far from the first one
// is never left outside the view; a history rebuild or a clear starts over.
// All coordinates are document (world) px. Pure: Node tests load it.

import { CANVAS_WIDTH, CANVAS_HEIGHT } from "./layers.js";
import { normalizeSymmetry, transformSymmetryPoint } from "./symmetry.js";

export const FULL_PAGE = Object.freeze({ x: 0, y: 0, w: CANVAS_WIDTH, h: CANVAS_HEIGHT });
const MIN_CROP = 240;
const MAX_HALF_WIDTH = 400; // a brush / shape stroke never pads more than this

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const halfWidth = (size) => (finite(size) && size > 0 ? Math.min(MAX_HALF_WIDTH, size / 2) : 0);

function grow(box, x, y, r = 0) {
  if (!finite(x) || !finite(y)) return box;
  if (!box) return { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
  if (x - r < box.x0) box.x0 = x - r;
  if (y - r < box.y0) box.y0 = y - r;
  if (x + r > box.x1) box.x1 = x + r;
  if (y + r > box.y1) box.y1 = y + r;
  return box;
}

// Every copy of a point under a (wire, untrusted) symmetry value.
function growSymmetric(box, point, symmetry, r) {
  if (!point || !finite(point.x) || !finite(point.y)) return box;
  for (let i = 0; i < symmetry.copies; i += 1) {
    const p = i === 0 ? point : transformSymmetryPoint(point, symmetry, i, CANVAS_WIDTH, CANVAS_HEIGHT);
    box = grow(box, p.x, p.y, r);
  }
  return box;
}

// Extend a content box ({x0,y0,x1,y1} or null) by one op. `settings` is the
// draw op's stroke settings (the op's own, or carried from the stroke's first
// op when it arrived without them). Returns the (possibly new) box.
export function extendContent(box, op, settings = op?.settings) {
  if (!op || typeof op !== "object") return box;
  if (op.kind === "draw") {
    const symmetry = op.symmetryExpanded ? normalizeSymmetry("none") : normalizeSymmetry(settings?.symmetry || "none");
    const r = halfWidth(settings?.size);
    for (const p of Array.isArray(op.points) ? op.points : []) box = growSymmetric(box, p, symmetry, r);
  } else if (op.kind === "shape") {
    // A shape made in a symmetry room carries it in opts (src/utils/shapes.js
    // drawShapeSymmetric). A radial copy of a rectangle or ellipse is turned,
    // so all four corners of its box count, not just the two it was dragged by.
    const symmetry = normalizeSymmetry(op.symmetry || op.opts?.symmetry || "none");
    const r = halfWidth(op.opts?.size);
    const { start, end } = op;
    if (!start || !end || !finite(start.x) || !finite(start.y) || !finite(end.x) || !finite(end.y)) return box;
    const corners = op.tool === "line"
      ? [start, end]
      : [start, end, { x: start.x, y: end.y }, { x: end.x, y: start.y }];
    for (const corner of corners) box = growSymmetric(box, corner, symmetry, r);
  } else if (op.kind === "text" && op.point && finite(op.point.x) && finite(op.point.y)) {
    // drawText: bold, top baseline, 1.2 line height; ~0.62 em per character.
    const fontSize = Math.max(8, finite(op.opts?.fontSize) ? op.opts.fontSize : 64);
    const lines = String(op.text ?? "").split("\n");
    const longest = lines.reduce((n, line) => Math.max(n, line.length), 0);
    box = grow(box, op.point.x, op.point.y);
    box = grow(box, op.point.x + longest * fontSize * 0.62, op.point.y + lines.length * fontSize * 1.2);
  } else if (op.kind === "fill") {
    box = grow(box, op.x, op.y);
  } else if (op.kind === "image" && finite(op.w) && finite(op.h)) {
    box = grow(box, op.x, op.y);
    box = grow(box, op.x + op.w, op.y + op.h);
  }
  return box;
}

// Content box of a whole op list (a history), carrying each stroke's settings
// to its later ops the way the replay does.
export function contentOf(ops) {
  const tracker = createContentTracker();
  for (const op of ops || []) tracker.add(op);
  return tracker.box();
}

export function createContentTracker() {
  let box = null;
  const settingsByStroke = new Map();
  return {
    add(op) {
      if (!op || typeof op !== "object") return box;
      let settings = op.settings;
      if (op.kind === "draw" && op.strokeId != null) {
        if (settings && typeof settings === "object") settingsByStroke.set(op.strokeId, settings);
        else settings = settingsByStroke.get(op.strokeId);
        if (op.end) settingsByStroke.delete(op.strokeId);
      }
      box = extendContent(box, op, settings);
      return box;
    },
    box: () => box,
    reset() {
      box = null;
      settingsByStroke.clear();
    },
  };
}

// The padded crop {x,y,w,h} for a content box, clamped to the page (null for
// no content: the caller shows the whole page).
export function cropFor(content) {
  if (!content) return null;
  const minX = Math.max(0, Math.min(CANVAS_WIDTH, content.x0));
  const minY = Math.max(0, Math.min(CANVAS_HEIGHT, content.y0));
  const maxX = Math.max(minX, Math.min(CANVAS_WIDTH, content.x1));
  const maxY = Math.max(minY, Math.min(CANVAS_HEIGHT, content.y1));
  const w = maxX - minX;
  const h = maxY - minY;
  const padX = Math.max(60, w * 0.14);
  const padY = Math.max(60, h * 0.14);
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, minY - padY);
  return {
    x,
    y,
    w: Math.min(CANVAS_WIDTH - x, Math.max(MIN_CROP, w + padX * 2)),
    h: Math.min(CANVAS_HEIGHT - y, Math.max(MIN_CROP, h + padY * 2)),
  };
}

// Is the content (clamped to the page) inside the crop with at least `margin`
// px to spare on every side, except a side where the crop already reaches the
// page edge (it cannot grow that way)?
export function cropHolds(crop, content, margin = 24) {
  if (!content) return true;
  if (!crop) return false;
  const EPS = 1e-6;
  const x0 = Math.max(0, Math.min(CANVAS_WIDTH, content.x0));
  const y0 = Math.max(0, Math.min(CANVAS_HEIGHT, content.y0));
  const x1 = Math.max(0, Math.min(CANVAS_WIDTH, content.x1));
  const y1 = Math.max(0, Math.min(CANVAS_HEIGHT, content.y1));
  const left = crop.x <= EPS ? 0 : crop.x + margin;
  const top = crop.y <= EPS ? 0 : crop.y + margin;
  const right = crop.x + crop.w >= CANVAS_WIDTH - EPS ? CANVAS_WIDTH : crop.x + crop.w - margin;
  const bottom = crop.y + crop.h >= CANVAS_HEIGHT - EPS ? CANVAS_HEIGHT : crop.y + crop.h - margin;
  return x0 >= left - EPS && y0 >= top - EPS && x1 <= right + EPS && y1 <= bottom + EPS;
}

export function sameCrop(a, b) {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
}

export function unionCrop(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// The crop after new content: unchanged while it still holds the content,
// else grown (never shrunk) to take in the content's padded crop. A null
// current crop (no content yet) becomes the content's crop.
export function nextCrop(current, content) {
  if (!content) return current;
  if (!current) return cropFor(content);
  if (cropHolds(current, content)) return current;
  const next = unionCrop(current, cropFor(content));
  return sameCrop(next, current) ? current : next;
}

export function lerpCrop(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
  };
}
