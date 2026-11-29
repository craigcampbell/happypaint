// "Go to page" (docs/specs/sketchbook.md 10.3, 10.5): a page number, and a grid of small
// thumbnails that load only here, lazily, one metadata chunk at a time as the grid scrolls.
import { useEffect, useRef, useState } from "react";
import { SketchDialog } from "./MySketchbookDialogs";
import Loader from "./Loader";

export default function MySketchbookGoTo({ total, current, pageAt, ensureChunk, chunkSize, onGo, onClose }) {
  const [value, setValue] = useState(String(Math.max(1, current || 1)));
  const [busy, setBusy] = useState(false);
  const [visibleChunks, setVisibleChunks] = useState(1);
  // Page numbers whose thumbnail has come near the dialog's view (focus round 2, FV1-PRE1): only
  // those get a src, so opening the dialog never asks for the whole grid. null: no
  // IntersectionObserver, every thumbnail loads (with loading="lazy").
  const [near, setNear] = useState(() => (typeof IntersectionObserver === "undefined" ? null : new Set()));
  const sentinel = useRef(null);
  const grid = useRef(null);

  // Grow the grid one metadata chunk at a time as its end scrolls into view.
  useEffect(() => {
    const node = sentinel.current;
    if (!node || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setVisibleChunks((n) => (n * chunkSize < total ? n + 1 : n));
    }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [chunkSize, total]);
  useEffect(() => {
    for (let i = 0; i < visibleChunks; i += 1) ensureChunk(i * chunkSize + 1);
  }, [visibleChunks, chunkSize, ensureChunk]);
  const shown = Math.min(total, visibleChunks * chunkSize);
  // Watch the grid's items against the dialog's own scroll box, a row or so ahead.
  useEffect(() => {
    const list = grid.current;
    if (!list || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).map((e) => Number(e.target.dataset.n));
      if (!seen.length) return;
      setNear((prev) => {
        if (seen.every((n) => prev.has(n))) return prev;
        const next = new Set(prev);
        for (const n of seen) next.add(n);
        return next;
      });
    }, { root: list.closest(".studio-modal"), rootMargin: "160px 0px" });
    for (const item of list.querySelectorAll("li[data-n]")) observer.observe(item);
    return () => observer.disconnect();
  }, [shown]);

  const go = async (n) => {
    const target = Math.min(total, Math.max(1, Math.round(Number(n) || 1)));
    setBusy(true);
    await ensureChunk(target);
    setBusy(false);
    onGo(target);
  };
  return (
    <SketchDialog title="Go to page" onClose={onClose} className="msb-goto">
      <form className="msb-goto-form" onSubmit={(e) => { e.preventDefault(); go(value); }}>
        <label className="msb-field msb-goto-field">
          <span>Page number (1 to {total})</span>
          <input type="number" inputMode="numeric" min={1} max={total} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <button type="submit" className="msb-button is-loud" disabled={busy}>Go</button>
      </form>
      {busy ? <Loader size="sm" label="Finding that page…" /> : null}
      <ol ref={grid} className="msb-goto-grid" aria-label="Pages">
        {Array.from({ length: shown }, (_, i) => i + 1).map((n) => {
          const page = pageAt(n);
          const showThumb = page && (near === null || near.has(n));
          return (
            <li key={n} data-n={n}>
              <button type="button" className={`msb-goto-thumb${n === current ? " is-current" : ""}`} onClick={() => go(n)} aria-label={page?.title ? `Page ${n}: ${page.title}` : `Page ${n}`}>
                {showThumb ? <img src={page.src.thumb} alt="" loading="lazy" decoding="async" width={page.w > page.h ? 120 : Math.round(120 * (page.w / page.h))} /> : <span className="msb-goto-blank" aria-hidden="true" />}
                <span className="msb-goto-num">{n}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <div ref={sentinel} className="msb-goto-sentinel" aria-hidden="true" />
    </SketchDialog>
  );
}
