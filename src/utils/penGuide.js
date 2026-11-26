// Pen path guide drawing (client only): the curve, what is under the pointer,
// the rubber band, the handles and the points, drawn on the pen overlay
// canvas in SCREEN space. Nothing here touches a layer or the wire. Kept out
// of penPath.js, which the server imports and so must stay free of drawing
// code.

import { inHandleOf, segmentPairs } from "./penPath.js";
import { canClose, visibleHandles } from "./penEdit.js";

const BLUE = "#1d6bf3";
const HALO = "rgba(29,107,243,0.45)";
const LABEL_BG = "rgba(34,48,65,0.92)";

// Draw the guide for `pen` ({ nodes, closed, selected, drag }) through
// `toScreen` (document point -> canvas CSS px).
//   touchUi    bigger points and knobs (phone and tablet tiers)
//   hover      hitTest result for the hovering pointer: the hovered point
//              grows, a hovered handle knob grows, a hovered line is drawn
//              thicker with a white dot where a click would add a point
//   hoverPoint the pointer in canvas CSS px (places the label)
//   label      short text drawn beside the pointer ("Close shape", ...)
//   rubber     document point the rubber band runs to from the newest point
//              (drawn only on an open path with nothing chosen, no drag and
//              nothing under the pointer)
export function drawPenGuide(
  ctx,
  pen,
  toScreen,
  { touchUi = false, hover = null, hoverPoint = null, label = null, rubber = null } = {},
) {
  const nodes = pen.nodes;
  if (!nodes || !nodes.length) {
    return;
  }
  const closed = Boolean(pen.closed);
  const selected = pen.selected ?? null;
  const half = touchUi ? 5.5 : 4; // points: 11 px across on touch, 8 px on desktop
  const knob = touchUi ? 6 : 4; // handle knobs: 12 px, 8 px
  const pairs = segmentPairs(nodes, closed);
  const trace = (list) => {
    for (const [a, b] of list) {
      const s = toScreen(a.x, a.y);
      const c1 = toScreen(a.x + a.ox, a.y + a.oy);
      const bin = inHandleOf(b);
      const c2 = toScreen(b.x + bin.x, b.y + bin.y);
      const e = toScreen(b.x, b.y);
      ctx.moveTo(s.x, s.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, e.x, e.y);
    }
  };

  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // White under blue reads on any paint color.
  ctx.beginPath();
  trace(pairs);
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.strokeStyle = BLUE;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // The line under the pointer, and the white dot where a click adds a point.
  if (hover?.type === "line" && pairs[hover.seg]) {
    const pair = pairs[hover.seg];
    ctx.beginPath();
    trace([pair]);
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 3;
    ctx.stroke();
    const t = Math.max(0, Math.min(1, Number(hover.t) || 0));
    const [a, b] = pair;
    const bin = inHandleOf(b);
    const P = [
      toScreen(a.x, a.y),
      toScreen(a.x + a.ox, a.y + a.oy),
      toScreen(b.x + bin.x, b.y + bin.y),
      toScreen(b.x, b.y),
    ];
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    const dot = {
      x: w[0] * P[0].x + w[1] * P[1].x + w[2] * P[2].x + w[3] * P[3].x,
      y: w[0] * P[0].y + w[1] * P[1].y + w[2] * P[2].y + w[3] * P[3].y,
    };
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, knob, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Rubber band to where the next point would land (mouse / hovering pen).
  const last = nodes[nodes.length - 1];
  const nothingUnder = !hover || hover.type === "none";
  if (rubber && !pen.drag && !closed && selected == null && nothingUnder) {
    const from = toScreen(last.x, last.y);
    const c1 = toScreen(last.x + last.ox, last.y + last.oy);
    const to = toScreen(rubber.x, rubber.y);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.bezierCurveTo(c1.x, c1.y, to.x, to.y, to.x, to.y);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Handles: a smooth point's knobs are round, a sharp point's free handles
  // are diamonds, a chosen sharp point's pull-out knobs are hollow on a
  // dashed stem.
  for (const h of visibleHandles(pen, selected, toScreen)) {
    const node = nodes[h.index];
    const hot = hover?.type === "handle" && hover.index === h.index && hover.which === h.which;
    ctx.beginPath();
    ctx.moveTo(h.from.x, h.from.y);
    ctx.lineTo(h.at.x, h.at.y);
    ctx.setLineDash(h.ghost ? [3, 3] : []);
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    const r = hot ? knob + 1.5 : knob;
    ctx.beginPath();
    if (!h.ghost && node.kind !== "smooth") {
      ctx.moveTo(h.at.x, h.at.y - r - 1);
      ctx.lineTo(h.at.x + r + 1, h.at.y);
      ctx.lineTo(h.at.x, h.at.y + r + 1);
      ctx.lineTo(h.at.x - r - 1, h.at.y);
      ctx.closePath();
    } else {
      ctx.arc(h.at.x, h.at.y, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = h.ghost ? "rgba(255,255,255,0.9)" : BLUE;
    ctx.fill();
    ctx.strokeStyle = h.ghost ? BLUE : "#fff";
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  // Points: sharp ones are squares, smooth ones circles. The chosen point is
  // filled blue with a halo; with nothing chosen, the newest point of an open
  // path is filled. The first point wears the close ring once the shape can
  // be closed onto it, thicker while hovered.
  const closable = canClose(pen);
  nodes.forEach((node, index) => {
    const at = toScreen(node.x, node.y);
    const chosen = selected === index;
    const isEnd = index === nodes.length - 1 && !closed;
    const hot = hover?.type === "point" && hover.index === index;
    const filled = chosen || (isEnd && selected == null);
    const h = (index === 0 || isEnd ? half + 1 : half) + (hot ? 1 : 0);
    ctx.beginPath();
    if (node.kind === "smooth") {
      ctx.arc(at.x, at.y, h, 0, Math.PI * 2);
    } else {
      ctx.rect(at.x - h, at.y - h, h * 2, h * 2);
    }
    ctx.fillStyle = filled ? BLUE : "#fff";
    ctx.fill();
    ctx.strokeStyle = filled ? "#fff" : BLUE;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (chosen || hot) {
      ctx.beginPath();
      ctx.arc(at.x, at.y, h + 4, 0, Math.PI * 2);
      ctx.strokeStyle = HALO;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (index === 0 && closable) {
      const ring = touchUi ? 12 : 9;
      ctx.beginPath();
      ctx.arc(at.x, at.y, hot ? ring + 3 : ring, 0, Math.PI * 2);
      ctx.strokeStyle = hot ? BLUE : "rgba(29,107,243,0.55)";
      ctx.lineWidth = hot ? 2.25 : 1.25;
      ctx.stroke();
    }
  });

  // A short label for the two moves a cursor cannot explain (desktop only:
  // the caller passes no label on the touch tiers).
  if (label && hoverPoint) {
    ctx.font = "600 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
    const w = ctx.measureText(label).width + 14;
    const x = hoverPoint.x + 14;
    const y = hoverPoint.y + 16;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, 22, 11);
    } else {
      ctx.rect(x, y, w, 22);
    }
    ctx.fillStyle = LABEL_BG;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(label, x + 7, y + 15);
  }
}
