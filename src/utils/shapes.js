// Shape / line / text rendering helpers shared by the live preview overlay and
// the final commit onto the active layer. Drawing onto a temp overlay first and
// committing on release keeps the active layer untouched while dragging.

import { normalizeSymmetry } from "./symmetry.js";

export function drawShape(context, tool, start, end, settings) {
  const { color = "#111827", size = 8, opacity = 1, fillShape = false } = settings;

  context.save();
  context.globalAlpha = Math.max(0.05, Math.min(1, opacity));
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = Math.max(1, size);
  context.strokeStyle = color;
  context.fillStyle = color;

  if (tool === "line") {
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
    context.stroke();
  } else if (tool === "rect") {
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);
    if (fillShape) {
      context.fillRect(x, y, w, h);
    } else {
      context.strokeRect(x, y, w, h);
    }
  } else if (tool === "ellipse") {
    const cx = (start.x + end.x) / 2;
    const cy = (start.y + end.y) / 2;
    const rx = Math.abs(end.x - start.x) / 2;
    const ry = Math.abs(end.y - start.y) / 2;
    context.beginPath();
    context.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    if (fillShape) {
      context.fill();
    } else {
      context.stroke();
    }
  }

  context.restore();
}

// A Line, Rectangle or Ellipse drag shorter than this many CSS px on screen
// (a plain tap, a finger's wobble) is not a shape: it paints nothing, adds no
// undo step and sends no op. A pen or mouse tap lands exactly where it went
// down; a finger tap moves a pixel or three.
export const SHAPE_TAP_SLOP_PX = 2;
export const SHAPE_TAP_SLOP_TOUCH_PX = 6;

// Is the drag from `start` to `end` (document px) a tap rather than a shape,
// at view `scale` (CSS px per document px)?
export function isZeroLengthShape(start, end, scale, pointerType) {
  if (!start || !end) return true;
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  if (!Number.isFinite(dist)) return true;
  const slop = pointerType === "touch" ? SHAPE_TAP_SLOP_TOUCH_PX : SHAPE_TAP_SLOP_PX;
  return dist * (scale > 0 ? scale : 1) < slop;
}

// The affine map of one symmetry copy as canvas transform numbers
// [a, b, c, d, e, f] (x' = a x + c y + e, y' = b x + d y + f), the same map
// transformSymmetryPoint applies to a point: mirror across the page's vertical
// centre line, quad across both centre lines, radial copies rotated around the
// page centre. A rotated rectangle or ellipse is not described by its two
// transformed corners, so shapes are drawn through this map instead.
export function symmetryCopyMatrix(symmetry, copyIndex, pageWidth, pageHeight) {
  const sym = normalizeSymmetry(symmetry);
  const cx = pageWidth / 2;
  const cy = pageHeight / 2;
  if (copyIndex === 0 || sym.mode === "none") return [1, 0, 0, 1, 0, 0];
  if (sym.mode === "mirror" || (sym.mode === "quad" && copyIndex === 1)) return [-1, 0, 0, 1, pageWidth, 0];
  if (sym.mode === "quad" && copyIndex === 2) return [1, 0, 0, -1, 0, pageHeight];
  if (sym.mode === "quad") return [-1, 0, 0, -1, pageWidth, pageHeight];
  const t = (Math.PI * 2 * copyIndex) / sym.copies;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return [cos, sin, -sin, cos, cx - cx * cos + cy * sin, cy - cx * sin - cy * cos];
}

// drawShape once per symmetry copy named by `settings.symmetry` (a shape op
// carries it in its opts, the way a draw op carries it in its settings). No
// symmetry: exactly drawShape. `pageWidth`/`pageHeight` are the document's
// world size (the mirror axes), the context draws in document px.
export function drawShapeSymmetric(context, tool, start, end, settings, pageWidth, pageHeight) {
  const sym = normalizeSymmetry(settings?.symmetry || "none");
  drawShape(context, tool, start, end, settings || {});
  for (let i = 1; i < sym.copies; i += 1) {
    context.save();
    context.transform(...symmetryCopyMatrix(sym, i, pageWidth, pageHeight));
    drawShape(context, tool, start, end, settings);
    context.restore();
  }
}

export function drawText(context, point, text, settings) {
  const { color = "#111827", fontSize = 64, opacity = 1, fontFamily = "system-ui, sans-serif" } = settings;

  if (!text) {
    return;
  }

  context.save();
  context.globalAlpha = Math.max(0.05, Math.min(1, opacity));
  context.fillStyle = color;
  context.textBaseline = "top";
  context.font = `700 ${Math.max(8, fontSize)}px ${fontFamily}`;

  const lines = String(text).split("\n");
  const lineHeight = Math.max(8, fontSize) * 1.2;
  lines.forEach((line, index) => {
    context.fillText(line, point.x, point.y + index * lineHeight);
  });

  context.restore();
}
