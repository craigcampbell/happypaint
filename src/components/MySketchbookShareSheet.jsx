// Sharing a sketchbook (docs/specs/sketchbook.md 12): the link with Copy, the phone's share
// sheet, and a QR code to save or show. Owner only; visitors get one "Copy link" button.
// The QR code comes from src/utils/qrCode.js (no dependency); if drawing it fails, the QR
// block is simply left out.
import { useEffect, useRef, useState } from "react";
import { SketchDialog } from "./MySketchbookDialogs";
import { copyText, downloadBlob } from "../utils/shareArt";
import { drawQr } from "../utils/qrCode";

export default function MySketchbookShareSheet({ url, title, onClose }) {
  const [status, setStatus] = useState("");
  const [qrOk, setQrOk] = useState(true);
  const canvas = useRef(null);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => {
    try {
      drawQr(canvas.current, url, { width: 240, margin: 2 });
    } catch {
      setQrOk(false);
    }
  }, [url]);

  const copy = async () => {
    const ok = await copyText(url);
    setStatus(ok ? "Link copied!" : "Copy it from the box above.");
  };
  const share = async () => {
    try {
      // The share sheet is the first thing this tap does (browsers want the gesture).
      await navigator.share({ title, text: "My sketchbook on Drawesome", url });
    } catch (error) {
      if (error?.name !== "AbortError") setStatus("Sharing didn’t open. Copy the link instead.");
    }
  };
  const saveQr = () => {
    canvas.current?.toBlob((blob) => {
      if (blob) downloadBlob(blob, "my-drawesome-sketchbook-qr.png");
    }, "image/png");
  };

  return (
    <SketchDialog title="Share my sketchbook" onClose={onClose} className="msb-share">
      <label className="msb-field">
        <span>Your sketchbook link</span>
        <input type="text" readOnly value={url} onFocus={(e) => e.target.select()} />
      </label>
      <div className="msb-share-actions">
        <button type="button" className="msb-button is-loud" onClick={copy}>Copy link</button>
        {canShare ? <button type="button" className="msb-button" onClick={share}>Share…</button> : null}
      </div>
      {status ? <p className="msb-note" role="status">{status}</p> : null}
      {qrOk ? (
        <div className="msb-qr">
          <canvas ref={canvas} className="msb-qr-canvas" role="img" aria-label="QR code for your sketchbook link" />
          <div>
            <p>Show this to a grown-up’s phone camera, or save it for a poster.</p>
            <button type="button" className="msb-button is-small" onClick={saveQr}>Save QR code</button>
          </div>
        </div>
      ) : null}
      <p className="msb-note">Only public pages show. You can make a page private any time.</p>
    </SketchDialog>
  );
}
