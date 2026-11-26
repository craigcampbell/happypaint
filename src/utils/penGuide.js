// Pen path guide drawing (client only): the curve, the rubber band, the
// handles and the points, drawn on the pen overlay canvas in SCREEN space.
// Nothing here touches a layer or the wire. Moved out of penPath.js, which the
// server imports and so must stay free of drawing code.

import { inHandleOf, segmentPairs } from "./penPath.js";

// Draw the guide (curve, rubber band, handles, anchors) in SCREEN space.
// `toScreen` maps a document point to canvas CSS pixels.
export function drawPenGuide(ctx, pen, toScreen) {
  const { nodes, hover, closed } = pen;
  if (!nodes.length) {
    return;
  }
  const trace = () => {
    const start = toScreen(nodes[0].x, nodes[0].y);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (const [a, b] of segmentPairs(nodes, closed)) {
      const c1 = toScreen(a.x + a.ox, a.y + a.oy);
      const bin = inHandleOf(b);
      const c2 = toScreen(b.x + bin.x, b.y + bin.y);
      const end = toScreen(b.x, b.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
    }
  };
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // White under blue reads on any paint color.
  trace();
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 3.5;
  ctx.stroke();
  trace();
  ctx.strokeStyle = "#1d6bf3";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const last = nodes[nodes.length - 1];
  if (hover && !pen.drag && !closed) {
    const from = toScreen(last.x, last.y);
    const c1 = toScreen(last.x + last.ox, last.y + last.oy);
    const to = toScreen(hover.x, hover.y);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.bezierCurveTo(c1.x, c1.y, to.x, to.y, to.x, to.y);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = "#1d6bf3";
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Handles of the newest smooth node, so the bend being pulled is visible.
  const lastIn = inHandleOf(last);
  if (last.ox || last.oy || lastIn.x || lastIn.y) {
    const anchor = toScreen(last.x, last.y);
    const out = toScreen(last.x + last.ox, last.y + last.oy);
    const inn = toScreen(last.x + lastIn.x, last.y + lastIn.y);
    ctx.beginPath();
    ctx.moveTo(inn.x, inn.y);
    ctx.lineTo(anchor.x, anchor.y);
    ctx.lineTo(out.x, out.y);
    ctx.strokeStyle = "#1d6bf3";
    ctx.lineWidth = 1;
    ctx.stroke();
    for (const knob of [inn, out]) {
      ctx.beginPath();
      ctx.arc(knob.x, knob.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = "#1d6bf3";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  }

  nodes.forEach((node, index) => {
    const at = toScreen(node.x, node.y);
    const isEnd = index === nodes.length - 1;
    const isStart = index === 0;
    const half = isStart || isEnd ? 4.5 : 3.5;
    ctx.beginPath();
    ctx.rect(at.x - half, at.y - half, half * 2, half * 2);
    ctx.fillStyle = isEnd ? "#1d6bf3" : "#fff";
    ctx.fill();
    ctx.strokeStyle = isEnd ? "#fff" : "#1d6bf3";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // The start point grows a ring once the path can be closed onto it.
    if (isStart && nodes.length > 2 && !closed) {
      ctx.beginPath();
      ctx.arc(at.x, at.y, 9, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(29,107,243,0.55)";
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  });
}
