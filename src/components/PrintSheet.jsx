// A one-page print of a coloring page (docs/specs/advent.md 6.4, S2): a sheet
// rendered straight under <body> (outside every positioned or tall ancestor),
// shown only in print. While it is mounted, <html class="advent-print-ready">
// hides everything else in print and a landscape @page rule applies; both go
// away on unmount, so printing any other page of the app is unchanged.
import { useEffect } from "react";
import { createPortal } from "react-dom";
import "./print-sheet.css";

export default function PrintSheet({ src, footer, imgRef }) {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("advent-print-ready");
    const style = document.createElement("style");
    style.id = "advent-print-page";
    style.textContent = "@page { size: landscape; margin: 10mm; }";
    document.head.appendChild(style);
    return () => {
      root.classList.remove("advent-print-ready");
      style.remove();
    };
  }, []);
  return createPortal(
    <div className="advent-print-sheet" aria-hidden="true">
      <img ref={imgRef} src={src} alt="" />
      <p>{footer}</p>
    </div>,
    document.body,
  );
}
