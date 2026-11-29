// The site ad unit on the advent pages (AdSpot in AdventPage.jsx; docs/ADS_SETUP.md).
// A chunk of its own, fetched only in a build with AdSense ids and only after the
// server said this visitor may see an ad. The unit is a fixed 300 x 250 box
// (advent.css), reserved before the request, so it fills without moving anything.
//
// The rules it keeps (docs/specs/adsready.md R2, R4, R6, R14):
// - One request per page view: when the box comes near the screen and nothing
//   covers the page (the menu sheet, doodling, any dialog). Never again on a
//   rerender, resize or returning tab.
// - Never covered and never hidden: if the menu sheet or a dialog opens over the
//   ad, or doodling starts, the unit is removed for the rest of the page view
//   (AdSense does not allow hiding an ad).
// - The corner buttons (snow pause, doodle tray) step aside while the filled ad
//   passes within 64 px of them.
import { useCallback, useEffect, useRef, useState } from "react";
import { AdSenseUnit } from "../utils/ads";
import { ADSENSE_SLOT_SITE } from "../utils/adConfig";

const doodling = () => Boolean(document.querySelector('.page-ink-workspace[data-drawing="on"]'));
const covered = () => doodling() || document.documentElement.classList.contains("sn-lock")
  || Boolean(document.querySelector('[aria-modal="true"]'));
const onScreen = (r) => r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;

const FLOATING = [["snow", ".season-snow-toggle"], ["ink", ".page-ink-tray.is-floating"]];
const GAP = 64;

// Re-runs `check` whenever an overlay could have opened or closed.
function watchOverlays(check) {
  const changes = new MutationObserver(check);
  changes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-drawing", "aria-modal"] });
  return () => changes.disconnect();
}

export default function AdventAdUnit({ onState }) {
  const anchor = useRef(null);
  const [go, setGo] = useState(false);
  const [status, setStatus] = useState("");

  // Before the request: wait until the box is near the screen and nothing covers the page.
  useEffect(() => {
    if (go) return undefined;
    const node = anchor.current;
    let near = !("IntersectionObserver" in window);
    const check = () => { if (near && !covered()) setGo(true); };
    const seen = near ? null : new IntersectionObserver(([entry]) => { near = entry.isIntersecting; check(); }, { rootMargin: "600px 0px" });
    seen?.observe(node);
    const stop = watchOverlays(check);
    check();
    return () => { seen?.disconnect(); stop(); };
  }, [go]);

  // After it: anything over the ad (or doodling anywhere) removes it for this page view.
  useEffect(() => {
    if (!go) return undefined;
    const check = () => {
      if (doodling() || (covered() && onScreen(anchor.current.getBoundingClientRect()))) onState?.("covered");
    };
    return watchOverlays(check);
  }, [go, onState]);

  // "" (waiting) never replaces an answer Google already gave.
  const onStatus = useCallback((next) => setStatus((current) => next || current), []);
  useEffect(() => { onState?.(status || "pending"); }, [status, onState]);

  useEffect(() => {
    if (status !== "filled") return undefined;
    const ad = anchor.current; // the ad's own 300 x 250 box, not the full-width row
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = ad.getBoundingClientRect();
      const under = FLOATING.filter(([, selector]) => {
        const r = document.querySelector(selector)?.getBoundingClientRect();
        return r && r.width > 0 && r.left < box.right + GAP && r.right > box.left - GAP && r.top < box.bottom + GAP && r.bottom > box.top - GAP;
      }).map(([name]) => name).join(" ");
      if ((root.dataset.adUnder || "") === under) return;
      if (under) root.dataset.adUnder = under;
      else delete root.dataset.adUnder;
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    measure();
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      delete root.dataset.adUnder;
    };
  }, [status]);

  return (
    <div ref={anchor} className="advent-ad-unit">
      {go ? <AdSenseUnit slot={ADSENSE_SLOT_SITE} name="advent" sizeClass="advent-ad-ins" onStatus={onStatus} /> : null}
    </div>
  );
}
