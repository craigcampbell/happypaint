// "Share this picture": the one sheet for sharing a finished picture to X,
// Instagram or anywhere else, opened from the studio, from a saved picture on
// /me and from a Wall post. Helpers live in src/utils/shareArt.js.
//
// Everything happens in this browser: X gets its public web intent, Instagram
// gets the image file through the phone's share sheet (or a download). Nothing
// is posted for anyone and no account of theirs is ever asked for.
//
// Gesture discipline (as in ShareInviteSheet): the picture is prepared BEFORE
// any tap, so in every handler navigator.share (or window.open) is the first
// thing that runs; clipboard work comes after; a cancelled sheet (AbortError)
// changes nothing.
//
// getImage (optional) returns a canvas, a Blob, a data URL, or null ("no image
// for this viewer": only the link actions are offered). It is called once per
// sheet; toggling the footer only re-renders.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  canShareFile,
  copyText,
  downloadBlob,
  prefersShareSheet,
  renderShareImage,
  shareCaption,
  shareFile,
  xPostIntent,
} from "../utils/shareArt";
import "./share-art.css";

// Open a new tab and report whether the browser allowed it. ("noopener" in the
// features string makes window.open return null even when the tab opened, so
// the opener link is cut by hand instead.)
function openTab(url) {
  let tab = null;
  try {
    tab = window.open(url, "_blank");
  } catch {
    tab = null;
  }
  if (!tab) return false;
  try {
    tab.opener = null;
  } catch {
    // Already navigated away; nothing to cut.
  }
  return true;
}

function probeFileShare() {
  if (typeof File === "undefined") return false;
  try {
    return canShareFile(new File([""], "probe.png", { type: "image/png" }));
  } catch {
    return false;
  }
}

export default function ShareArtSheet({ getImage, title = "", publicUrl = "", fileBase = "drawesome-art", onClose }) {
  const [footer, setFooter] = useState(true);
  // "loading" | "ready" | "failed" | "none" (no image for this viewer)
  const [phase, setPhase] = useState(getImage ? "loading" : "none");
  const [prepared, setPrepared] = useState(null); // { blob, file, url, width, height }
  // Whether this viewer gets a picture at all: "pending" until getImage() answers, then "image" or "none".
  const [imageKind, setImageKind] = useState(getImage ? "pending" : "none");
  const [status, setStatus] = useState("");
  const preparedRef = useRef(null);
  const sourceRef = useRef(null); // the promise of getImage(), called once
  const getImageRef = useRef(getImage);
  const onCloseRef = useRef(onClose);
  const closeRef = useRef(null);
  const hasGetter = Boolean(getImage);
  const caption = shareCaption({ title });
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const [canFiles] = useState(probeFileShare);

  useEffect(() => {
    getImageRef.current = getImage;
    onCloseRef.current = onClose;
  }, [getImage, onClose]);

  // Prepare (or re-prepare after the footer box changes) the exact file every
  // button shares, so the click handlers never await before sharing.
  useEffect(() => {
    let cancelled = false;
    if (preparedRef.current?.url) URL.revokeObjectURL(preparedRef.current.url);
    preparedRef.current = null;
    setPrepared(null);
    if (!hasGetter) {
      setPhase("none");
      return undefined;
    }
    setPhase("loading");
    (async () => {
      try {
        if (!sourceRef.current) sourceRef.current = Promise.resolve().then(() => getImageRef.current?.() ?? null);
        const source = await sourceRef.current;
        if (cancelled) return;
        if (!source) {
          setImageKind("none");
          setPhase("none");
          return;
        }
        setImageKind("image");
        const out = await renderShareImage(source, { footer, fileBase });
        const url = URL.createObjectURL(out.blob);
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        preparedRef.current = { ...out, url };
        setPrepared(preparedRef.current);
        setPhase("ready");
      } catch {
        sourceRef.current = null; // the next attempt asks again
        if (!cancelled) {
          setImageKind((known) => (known === "pending" ? "image" : known)); // show why there is no picture
          setPhase("failed");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [footer, hasGetter, fileBase]);

  useEffect(() => () => {
    if (preparedRef.current?.url) URL.revokeObjectURL(preparedRef.current.url);
    preparedRef.current = null;
  }, []);

  // Escape closes; focus moves into the sheet once and back where it came
  // from on close (parents pass inline onClose functions, hence the ref).
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    const onKey = (event) => {
      if (event.key === "Escape") onCloseRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous && typeof previous.focus === "function" && document.contains(previous)) previous.focus();
    };
  }, []);

  // A sheet that can share the link anyway (the Wall) shows no picture controls until it knows this viewer
  // gets the picture, so a non-owner never sees buttons appear and vanish.
  const hasImage = hasGetter && phase !== "none" && !(imageKind === "pending" && Boolean(publicUrl));
  const ready = phase === "ready" && Boolean(prepared);
  const fileShareAll = hasImage && canFiles;
  const showNative = canNativeShare && (fileShareAll || Boolean(publicUrl));

  const afterFileShare = useCallback((result, doneText) => {
    if (result === "shared") setStatus(doneText);
    else if (result === "needs-gesture") setStatus("Tap the button once more to share.");
    else if (result === "aborted") setStatus("");
    return result === "shared" || result === "aborted" || result === "needs-gesture";
  }, []);

  const postOnX = async () => {
    if (publicUrl) {
      if (openTab(xPostIntent({ text: caption, url: publicUrl }))) {
        setStatus("Opening X with a link to this picture.");
      } else {
        copyText(`${caption} ${publicUrl}`);
        setStatus("Your browser blocked the new tab. The post text was copied, so you can paste it into X.");
      }
      return;
    }
    const current = preparedRef.current;
    if (current && prefersShareSheet(current.file)) {
      const result = await shareFile(current.file, { files: [current.file], text: caption });
      if (afterFileShare(result, "Shared.")) return;
      // unsupported / failed: save the picture instead, below. The tap's
      // activation is gone, so no tab is opened now.
      downloadBlob(current.blob, current.file.name);
      setStatus("Picture saved.");
      return;
    }
    const home = `${window.location.origin}/`;
    const opened = openTab(xPostIntent({ text: caption, url: home })); // first, or the tab is blocked
    if (current) downloadBlob(current.blob, current.file.name);
    if (!opened) {
      copyText(`${caption} ${home}`);
      setStatus("Your browser blocked the new tab. The post text was copied, so you can paste it into X.");
      return;
    }
    setStatus(current ? "Picture saved. X is opening: add the saved picture to your post." : "Opening X.");
  };

  const shareInstagram = async () => {
    const current = preparedRef.current;
    if (!current) return;
    if (prefersShareSheet(current.file)) {
      const result = await shareFile(current.file, { files: [current.file], text: caption });
      if (result === "shared") {
        await copyText(caption);
        setStatus("Choose Instagram, then paste your caption.");
        return;
      }
      if (afterFileShare(result, "Shared.")) return;
    }
    downloadBlob(current.blob, current.file.name);
    setStatus("Picture saved. Open Instagram and add it from your photos.");
  };

  const shareNative = async () => {
    const current = preparedRef.current;
    if (fileShareAll) {
      if (!current) return;
      const result = await shareFile(current.file, { files: [current.file], text: caption });
      if (afterFileShare(result, "Shared.")) return;
      downloadBlob(current.blob, current.file.name);
      setStatus("Picture saved.");
      return;
    }
    if (!publicUrl) return;
    try {
      await navigator.share({ title: caption, text: caption, url: publicUrl });
      setStatus("Shared.");
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (error?.name === "NotAllowedError") {
        setStatus("Tap the button once more to share.");
        return;
      }
      if (await copyText(publicUrl)) setStatus("Link copied.");
    }
  };

  const copyLink = async () => {
    if (!publicUrl) return;
    if (await copyText(publicUrl)) {
      setStatus("Link copied.");
    } else {
      window.prompt("Copy this link:", publicUrl);
    }
  };

  const savePicture = () => {
    const current = preparedRef.current;
    if (!current) return;
    downloadBlob(current.blob, current.file.name);
    setStatus("Picture saved.");
  };

  return (
    <div className="modal-backdrop share-art-backdrop" role="presentation" onClick={onClose}>
      <section
        className="studio-modal share-art-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-art-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-title-row">
          <h2 id="share-art-title">Share this picture</h2>
          <button type="button" ref={closeRef} className="share-invite-close share-art-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {hasImage ? (
          <div className="share-art-preview">
            {ready ? (
              <img src={prepared.url} alt="The picture you are sharing" width={prepared.width} height={prepared.height} />
            ) : (
              <p className="share-art-preview-empty" role={phase === "failed" ? "alert" : "status"}>
                {phase === "failed" ? "The picture couldn’t be prepared. Close this and try again." : "Getting your picture ready…"}
              </p>
            )}
          </div>
        ) : null}

        {hasImage ? (
          <label className="share-art-footer-toggle">
            <input type="checkbox" checked={footer} onChange={(event) => { setStatus(""); setFooter(event.target.checked); }} />
            <span>Add a small drawesome.art footer under the picture</span>
          </label>
        ) : null}

        <div className="share-invite-grid share-art-grid">
          <button
            type="button"
            className="share-invite-btn share-x"
            onClick={postOnX}
            disabled={!publicUrl && phase === "loading"}
          >
            <span className="share-invite-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
            </span>
            Post on X
          </button>
          {hasImage ? (
            <button type="button" className="share-invite-btn share-instagram" onClick={shareInstagram} disabled={!ready}>
              <span className="share-invite-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="5" />
                  <circle cx="12" cy="12" r="4" />
                  <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                </svg>
              </span>
              Instagram
            </button>
          ) : null}
          {showNative ? (
            <button type="button" className="share-invite-btn share-native" onClick={shareNative} disabled={fileShareAll && !ready}>
              <span className="share-invite-icon" aria-hidden="true">📤</span>
              Share…
            </button>
          ) : null}
          {publicUrl ? (
            <button type="button" className="share-invite-btn share-copy" onClick={copyLink}>
              <span className="share-invite-icon" aria-hidden="true">🔗</span>
              Copy link
            </button>
          ) : null}
          {hasImage ? (
            <button type="button" className="share-invite-btn share-save" onClick={savePicture} disabled={!ready}>
              <span className="share-invite-icon" aria-hidden="true">🖼️</span>
              Save picture
            </button>
          ) : null}
        </div>

        <p className="share-art-status" role="status">{status}</p>

        <p className="share-invite-note share-art-note">
          Posting somewhere public? Check with a grown-up first.
          {publicUrl ? " Other sites make their own link previews. If this picture is unpublished later, a preview that was already posted can stay." : ""}
        </p>
      </section>
    </div>
  );
}
