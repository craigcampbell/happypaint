// Share one picture: the helpers behind ShareArtSheet (studio, /me, Wall).
//
// Everything happens in the visitor's browser. Drawesome never posts for
// anyone: X gets a public web intent (text plus, when the picture has one, its
// Wall permalink), Instagram gets the image file through the phone's share
// sheet or a plain download. Nothing here holds a key, a token or an account.
//
// The shared image can carry a small "drawesome.art" band ADDED UNDER the
// painting (never drawn over it). The file never carries a room code, a join
// link or anyone's name.
//
// Deliberately self-contained: no imports from inviteCard.js (931 lines of card
// renderer) or replayShare.js (the video encoder), so /me and /wall stay small.
// Nothing at module top level touches window, document or navigator: a Node
// test imports this file.

export const SHARE_BAND = { ratio: 0.045, min: 44, max: 96, paper: "#fffdf4", ink: "#181916", text: "drawesome.art" };

const BRAND_MARK = "/icon-192.png";
const BAND_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

// Height of the footer band for a picture this many pixels wide.
export function bandHeight(width) {
  const value = Math.round((Number(width) || 0) * SHARE_BAND.ratio);
  return Math.min(SHARE_BAND.max, Math.max(SHARE_BAND.min, value));
}

// '“TITLE”, drawn on Drawesome' or 'Drawn on Drawesome'.
export function shareCaption({ title } = {}) {
  const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  return clean ? `“${clean}”, drawn on Drawesome` : "Drawn on Drawesome";
}

// X's public post composer. The url parameter is added only when there is one.
export function xPostIntent({ text = "", url = "" } = {}) {
  const base = `https://x.com/intent/post?text=${encodeURIComponent(String(text || ""))}`;
  return url ? `${base}&url=${encodeURIComponent(String(url))}` : base;
}

// 'drawesome-art-20261123.png' ('.jpg' for a JPEG). The date is the visitor's
// own calendar day.
export function shareFileName(base = "drawesome-art", mime = "image/png", date = new Date()) {
  const safe = String(base || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "drawesome-art";
  const day = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const stamp = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, "0")}${String(day.getDate()).padStart(2, "0")}`;
  const ext = mime === "image/jpeg" ? "jpg" : "png";
  return `${safe}-${stamp}.${ext}`;
}

function dataUrlToBlob(value) {
  const match = /^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is.exec(value);
  if (!match) throw new Error("not_an_image");
  const [, mime, base64, body] = match;
  if (!base64) return new Blob([decodeURIComponent(body)], { type: mime });
  const bytes = atob(body);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes.charCodeAt(i);
  return new Blob([out], { type: mime });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("decode"));
    image.src = src;
  });
}

// canvas | Blob | 'data:image/…' -> something drawImage takes, plus its size.
async function decodeSource(source) {
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    return { image: source, width: source.width, height: source.height, done() {} };
  }
  let blob = null;
  if (typeof source === "string") {
    if (!source.startsWith("data:image/")) throw new Error("not_an_image");
    blob = dataUrlToBlob(source);
  } else if (typeof Blob !== "undefined" && source instanceof Blob) {
    blob = source;
  } else {
    throw new Error("not_an_image");
  }
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return { image: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close?.() };
    } catch {
      // Fall back to an <img> (older Safari cannot make a bitmap from every blob).
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    return { image, width: image.naturalWidth, height: image.naturalHeight, done() {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The brand mark is the same-origin PNG icon (it cannot taint the canvas and
// the service worker already caches it). Loaded once per page; a failure only
// leaves the mark out.
let brandMark = null;
function loadBrandMark() {
  if (!brandMark) brandMark = loadImage(BRAND_MARK).catch(() => null);
  return brandMark;
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch {
      resolve(null);
    }
  });
}

async function paintBand(context, { width, top, height }) {
  context.fillStyle = SHARE_BAND.paper;
  context.fillRect(0, top, width, height);
  context.fillStyle = SHARE_BAND.ink;
  context.fillRect(0, top, width, 2);
  const mark = await loadBrandMark();
  const markSize = mark ? Math.round(height * 0.56) : 0;
  const gap = mark ? Math.round(height * 0.2) : 0;
  context.font = `700 ${Math.round(height * 0.42)}px ${BAND_FONT}`;
  context.textBaseline = "middle";
  context.textAlign = "left";
  const textWidth = context.measureText(SHARE_BAND.text).width;
  const groupWidth = markSize + gap + textWidth;
  const left = Math.max(0, Math.round((width - groupWidth) / 2));
  const middle = top + 1 + height / 2; // centred below the 2 px rule
  if (mark) {
    try {
      context.drawImage(mark, left, Math.round(middle - markSize / 2), markSize, markSize);
    } catch {
      // A broken mark is skipped; the text still goes in.
    }
  }
  context.fillStyle = SHARE_BAND.ink;
  context.fillText(SHARE_BAND.text, left + markSize + gap, middle);
}

// The picture, upscaled when it is small (a Wall frame is 384 x 240), with the
// footer band added below it when `footer` is on. PNG, or JPEG at 0.9 when the
// PNG is larger than maxBytes. -> { blob, file, width, height }
export async function renderShareImage(source, { footer = true, minWidth = 1080, maxBytes = 4_000_000, fileBase = "drawesome-art" } = {}) {
  const decoded = await decodeSource(source);
  try {
    if (!decoded.width || !decoded.height) throw new Error("empty");
    const scale = decoded.width < minWidth ? Math.min(4, Math.ceil(minWidth / decoded.width)) : 1;
    const width = decoded.width * scale;
    const pictureHeight = decoded.height * scale;
    const band = footer ? bandHeight(width) : 0;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = pictureHeight + band;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    // Flatten on white so a transparent picture never turns black in a JPEG
    // or in an app that ignores alpha.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, pictureHeight);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(decoded.image, 0, 0, width, pictureHeight);
    if (band) await paintBand(context, { width, top: pictureHeight, height: band });
    let blob = await canvasBlob(canvas, "image/png");
    if (blob && blob.size > maxBytes) blob = (await canvasBlob(canvas, "image/jpeg", 0.9)) || blob;
    if (!blob) throw new Error("encode");
    const type = blob.type === "image/jpeg" ? "image/jpeg" : "image/png";
    const file = new File([blob], shareFileName(fileBase, type), { type });
    return { blob, file, width, height: canvas.height };
  } finally {
    decoded.done();
  }
}

// Can the OS share sheet take this file? Never throws.
export function canShareFile(file) {
  try {
    return typeof navigator !== "undefined"
      && typeof navigator.share === "function"
      && typeof navigator.canShare === "function"
      && navigator.canShare({ files: [file] }) === true;
  } catch {
    return false;
  }
}

// "Phone-like": file sharing works AND the main pointer is a finger. Desktop
// Chrome on Windows and ChromeOS can share files too, but its system dialog
// rarely offers X or Instagram, so a desktop downloads instead.
export function prefersShareSheet(file) {
  if (!canShareFile(file)) return false;
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches === true;
  } catch {
    return false;
  }
}

// Hand a file to the OS share sheet. navigator.share is the first awaited call,
// so the tap's user activation survives. Results (the contract of
// replayShare.js shareFile, kept separate so this file stays small):
//   "shared"        the sheet completed
//   "aborted"       the person closed the sheet (not a failure)
//   "unsupported"   no Web Share file support here (the caller downloads)
//   "needs-gesture" the activation was used up; ask for one more tap
//   "failed"        anything else
export async function shareFile(file, data) {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return "unsupported";
  try {
    if (typeof navigator.canShare === "function" && !navigator.canShare({ files: [file] })) return "unsupported";
  } catch {
    return "unsupported";
  }
  try {
    await navigator.share(data);
    return "shared";
  } catch (error) {
    if (error?.name === "AbortError") return "aborted";
    if (error?.name === "NotAllowedError" || error?.name === "InvalidStateError" || error?.name === "SecurityError") {
      return "needs-gesture";
    }
    return "failed";
  }
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text) {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch {
    return false;
  }
}
