// Getting a photo of a drawing ready on the device (docs/specs/sketchbook.md 6.1).
// The picture is decoded, scaled so its longest edge is at most 2560 px and re-encoded
// as a JPEG over white, ALWAYS, even when it is already small: re-encoding drops the
// camera's EXIF/GPS before anything leaves the phone. The server strips everything
// again (defense in depth). Nothing is stored: the blob lives in memory only.

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function isHeic(file) {
  return /image\/hei[cf]/i.test(file?.type || "") || /\.hei[cf]$/i.test(file?.name || "");
}

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // fall through to an <img>
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality));
}

async function encode(source, width, height, maxEdge, quality) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);
  const blob = await toBlob(canvas, quality);
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

// file: File -> Promise<Blob> (image/jpeg), or throws Error(code):
// too_large, heic_unsupported, bad_image.
export async function prepareUpload(file, { maxEdge = 2560, quality = 0.9, maxInputBytes = 40 * 1024 * 1024, maxOutputBytes = 9.5 * 1024 * 1024 } = {}) {
  if (!file || typeof file.size !== "number") throw fail("bad_image");
  if (file.size > maxInputBytes) throw fail("too_large");
  let source;
  try {
    source = await decode(file);
  } catch {
    throw fail(isHeic(file) ? "heic_unsupported" : "bad_image");
  }
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (!width || !height) throw fail("bad_image");
  // Where the browser can decode straight to the target size, use that bitmap and let the
  // full-size one go at once (keeps memory low on phones).
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  if (scale < 1 && typeof createImageBitmap === "function" && typeof source.close === "function") {
    try {
      const small = await createImageBitmap(file, {
        imageOrientation: "from-image", resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale), resizeQuality: "high",
      });
      source.close();
      source = small;
    } catch {
      // keep the full-size decode
    }
  }
  try {
    let blob = await encode(source, width, height, maxEdge, quality);
    if (blob && blob.size > maxOutputBytes) blob = await encode(source, width, height, 2048, 0.8);
    if (!blob) throw fail("bad_image");
    return blob;
  } finally {
    source.close?.();
  }
}
