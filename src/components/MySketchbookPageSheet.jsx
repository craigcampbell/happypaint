// One paper page of the sketchbook viewer (docs/specs/sketchbook.md 10.2, 10.5). The page
// picture is the very HTMLImageElement the preloader fetched and decoded: the sheet mounts
// that element itself instead of rendering a fresh <img src> for the same URL (image
// responses are `private, no-cache`, so a second element could ask the server again).
import { useEffect, useRef } from "react";
import Loader from "./Loader";

export function PreloadedImage({ image, alt, ratio = 1, taped = false, className = "" }) {
  const holder = useRef(null);
  useEffect(() => {
    const node = holder.current;
    if (!node || !image) return undefined;
    image.alt = alt || "";
    image.className = "msb-page-img";
    image.draggable = false;
    node.replaceChildren(image);
    return () => { if (image.parentNode === node) node.removeChild(image); };
  }, [image, alt]);
  // The photo box takes the picture's own shape inside the page (container query units), so
  // the washi tape sits on the picture's corners whatever its size.
  return (
    <div className="msb-page-img-box">
      <div ref={holder} className={`msb-photo${taped ? " is-taped" : ""} ${className}`} style={{ "--msb-photo-ratio": ratio }} />
    </div>
  );
}

export default function MySketchbookPageSheet({ page, entry, number, onRetry }) {
  const alt = page?.title || `Page ${number}`;
  return (
    <div className="msb-page-art">
      {entry?.state === "loaded" && entry.img ? (
        <PreloadedImage image={entry.img} alt={alt} ratio={page ? page.w / page.h : 1} taped={page?.kind === "upload"} />
      ) : entry?.state === "failed" ? (
        <div className="msb-page-missing" role="status">
          <span aria-hidden="true">🖍️</span>
          <p>This picture couldn’t load.</p>
          {onRetry ? <button type="button" className="msb-button is-small" onClick={onRetry}>Try again</button> : null}
        </div>
      ) : (
        <Loader size="sm" label={page ? "Getting the page…" : "Finding the page…"} />
      )}
    </div>
  );
}
