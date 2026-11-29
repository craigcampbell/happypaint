// One paper page of the sketchbook viewer (docs/specs/sketchbook.md 10.2, 10.5). The page
// picture is the very HTMLImageElement the preloader fetched and decoded: the sheet mounts
// that element itself instead of rendering a fresh <img src> for the same URL (image
// responses are `private, no-cache`, so a second element could ask the server again).
import { useEffect, useRef } from "react";
import Loader from "./Loader";

export function PreloadedImage({ image, alt, className = "" }) {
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
  return <div ref={holder} className={`msb-page-img-holder ${className}`} />;
}

export default function MySketchbookPageSheet({ page, entry, number, onRetry }) {
  const alt = page?.title || `Page ${number}`;
  return (
    <div className="msb-page-art">
      {entry?.state === "loaded" && entry.img ? (
        <PreloadedImage image={entry.img} alt={alt} />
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
