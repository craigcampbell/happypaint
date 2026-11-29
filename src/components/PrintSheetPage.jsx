// /print/sheet/<id>: one coloring page from the free library (or an advent page,
// "advent:N", once released) ready to print on one landscape page (docs/specs/advent.md
// S2). Opened in a new tab by the Print button in the sheet picker. The id is only ever a
// library file name or an advent id; the image URL is built here, never passed in.
import { useEffect, useRef, useState } from "react";
import PrintSheet from "./PrintSheet";
import { printWhenDecoded } from "../utils/printSheet";
import { adventSheetDay } from "../data/advent";
import { adventSheetUrl, sheetFullUrl } from "../utils/sheetAssets";
import "./print-sheet-page.css";

function printSheetSrc(id) {
  const day = adventSheetDay(id);
  if (day) return adventSheetUrl(day);
  return /^[a-z0-9-]{1,120}$/.test(id) ? sheetFullUrl(id) : "";
}

export default function PrintSheetPage({ sheetId }) {
  const src = printSheetSrc(sheetId);
  const [state, setState] = useState(src ? "loading" : "missing");
  const imgRef = useRef(null);
  const printed = useRef(false);
  useEffect(() => { document.title = "Print a coloring page | Drawesome"; }, []);
  const print = () => printWhenDecoded(imgRef.current, src, "");
  return (
    <main className="print-sheet-page">
      {state === "missing" ? (
        <p role="alert">That coloring page couldn’t be found.</p>
      ) : (
        <>
          <div className="print-sheet-bar">
            <button type="button" className="primary-action" onClick={print} disabled={state !== "ready"}>
              <span aria-hidden="true">🖨️</span> {state === "ready" ? "Print" : "Getting it ready…"}
            </button>
            <span>One page, landscape, A4 or Letter.</span>
          </div>
          <img className="print-sheet-preview" src={src} alt="The coloring page to print"
            onLoad={() => {
              setState("ready");
              if (!printed.current) { printed.current = true; window.setTimeout(print, 300); }
            }}
            onError={() => setState("missing")} />
          <PrintSheet src={src} footer="drawesome.art · Free coloring page" imgRef={imgRef} />
        </>
      )}
    </main>
  );
}
