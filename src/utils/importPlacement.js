// Where an imported picture lands on the page (bugfix spec step 11).
//
// It goes in the middle of the view, but never off the page: when the middle
// of the view is over the table, the picture moves onto the part of the page
// that is on screen, and it is always kept wholly on the page, so something
// always appears. Pure geometry in document px; no canvas, no DOM.

// Clip a convex polygon ([{x,y}...], either winding) to the rectangle
// 0..pageW x 0..pageH (Sutherland-Hodgman, one edge at a time).
export function clipToPage(polygon, pageW, pageH) {
  const edges = [
    (p) => p.x >= 0,
    (p) => p.x <= pageW,
    (p) => p.y >= 0,
    (p) => p.y <= pageH,
  ];
  const cut = [
    (a, b) => ({ x: 0, y: a.y + ((b.y - a.y) * (0 - a.x)) / (b.x - a.x) }),
    (a, b) => ({ x: pageW, y: a.y + ((b.y - a.y) * (pageW - a.x)) / (b.x - a.x) }),
    (a, b) => ({ x: a.x + ((b.x - a.x) * (0 - a.y)) / (b.y - a.y), y: 0 }),
    (a, b) => ({ x: a.x + ((b.x - a.x) * (pageH - a.y)) / (b.y - a.y), y: pageH }),
  ];
  let out = polygon.slice();
  for (let e = 0; e < edges.length && out.length; e += 1) {
    const inside = edges[e];
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i += 1) {
      const a = input[(i + input.length - 1) % input.length];
      const b = input[i];
      if (inside(b)) {
        if (!inside(a)) out.push(cut[e](a, b));
        out.push(b);
      } else if (inside(a)) {
        out.push(cut[e](a, b));
      }
    }
  }
  return out;
}

// Area-weighted centroid of a polygon (falls back to the vertex average for a
// sliver with no area). Inside the polygon for a convex one.
export function polygonCentroid(polygon) {
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) < 1e-9) {
    const n = polygon.length || 1;
    return {
      x: polygon.reduce((sum, p) => sum + p.x, 0) / n,
      y: polygon.reduce((sum, p) => sum + p.y, 0) / n,
    };
  }
  return { x: cx / (3 * area2), y: cy / (3 * area2) };
}

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

/**
 * The top-left corner of a w x h picture placed for import.
 *
 * `viewCorners` are the four corners of the visible canvas box mapped to
 * document px (in order around the box; the view may be rotated), `center` is
 * the middle of the view in document px. Returns integer { x, y } with the
 * whole picture on the page (w and h no larger than the page).
 *
 *  - The middle of the view is on the page: the picture is centred there
 *    (as before), then pushed in from any page edge it would cross.
 *  - It is over the table: the picture is centred on the middle of the part
 *    of the page that is on screen, then pushed in the same way. Pushing in
 *    never moves the picture off that point, so part of it is always visible.
 *  - No part of the page is on screen (the view never allows that, but):
 *    the middle of the page.
 */
export function placeImport({ viewCorners, center, w, h, pageW, pageH }) {
  let target = center;
  const onPage = center && Number.isFinite(center.x) && Number.isFinite(center.y)
    && center.x >= 0 && center.x <= pageW && center.y >= 0 && center.y <= pageH;
  if (!onPage) {
    const visible = Array.isArray(viewCorners) && viewCorners.length >= 3 ? clipToPage(viewCorners, pageW, pageH) : [];
    target = visible.length ? polygonCentroid(visible) : { x: pageW / 2, y: pageH / 2 };
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) target = { x: pageW / 2, y: pageH / 2 };
  }
  return {
    x: Math.round(clamp(target.x - w / 2, 0, Math.max(0, pageW - w))),
    y: Math.round(clamp(target.y - h / 2, 0, Math.max(0, pageH - h))),
  };
}
