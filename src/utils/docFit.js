// Pictures of the document at its true shape.
//
// The document is CANVAS_WIDTH x CANVAS_HEIGHT (4000 x 2500, 8:5). Every small
// picture of it (replay snapshots, the timelapse GIF and MP4, quick-save
// previews, Paint Space thumbnails) is drawn into the largest 8:5 box that fits
// its frame, letterboxed when the frame has another shape, never stretched.
//
// The box ignores the source image's own pixel size on purpose: every image
// handed to drawDocImage is a picture of the WHOLE document. Older saves were
// composed at 4:3 (480 x 360 snapshots, 400 x 300 previews, 200 x 150 thumbs),
// which stretched the 8:5 page about 20% taller; drawing one of those into an
// 8:5 box undoes that stretch, so old timelapses and thumbnails come back at
// their true shape too.

import { CANVAS_WIDTH, CANVAS_HEIGHT } from "./layers.js";

export const DOC_ASPECT = CANVAS_WIDTH / CANVAS_HEIGHT;

// The 8:5 size for a picture `width` px wide (rounded to whole px).
export function docHeightFor(width) {
  return Math.max(1, Math.round(width / DOC_ASPECT));
}

// The largest DOC_ASPECT box inside a width x height frame at (x, y), centred.
export function fitDocBox(width, height, x = 0, y = 0) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  if (w === 0 || h === 0) return { x, y, w: 0, h: 0 };
  let bw = w;
  let bh = w / DOC_ASPECT;
  if (bh > h) {
    bh = h;
    bw = h * DOC_ASPECT;
  }
  return { x: x + (w - bw) / 2, y: y + (h - bh) / 2, w: bw, h: bh };
}

// Draw a picture of the whole document into a frame at its true shape.
// Returns the box it used (empty frame -> nothing drawn).
export function drawDocImage(context, image, width, height, x = 0, y = 0) {
  const box = fitDocBox(width, height, x, y);
  if (image && box.w > 0 && box.h > 0) context.drawImage(image, box.x, box.y, box.w, box.h);
  return box;
}
