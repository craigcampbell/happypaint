// The winter snow loader (docs/specs/advent.md 6.5). Tiny and eager, rendered by
// the Router outside the per-route error boundary so the snow keeps falling
// while a visitor moves between snowy pages. It renders nothing unless the path
// is a snowy one (the homepage, /advent and the info pages; never a canvas),
// the season is on for this visitor, and neither reduced motion nor Save-Data
// asks for calm. The snow itself (SeasonSnow) is a separate chunk fetched only
// after the page has loaded (and, on the homepage, the poster has started) and gone idle. A visitor who paused the snow keeps
// the button (and no snow chunk is fetched), so they can turn it back on.
import { useEffect, useState } from "react";
import { useSeasonActive } from "../hooks/useSeason";
import { setSnowPreference, snowPreference } from "../utils/adventLocal";
import "./season-snow.css";

const SNOW_EXACT = new Set(["/", "/advent", "/about", "/faq", "/privacy", "/safety", "/parents", "/contact", "/news", "/events"]);
const REDUCED = "(prefers-reduced-motion: reduce)";

function isSnowPath(path) {
  const clean = String(path || "/").replace(/\/+$/, "") || "/";
  return SNOW_EXACT.has(clean) || /^\/advent\/[^/]+$/.test(clean);
}

function prefersReduced() {
  try { return window.matchMedia(REDUCED).matches; } catch { return false; }
}

export default function SeasonEffects({ path }) {
  const [reduced, setReduced] = useState(prefersReduced);
  const [on, setOn] = useState(snowPreference);
  const [Snow, setSnow] = useState(null);
  const saveData = typeof navigator !== "undefined" && navigator.connection?.saveData === true;
  // Re-checked every 30 s, so a tab left open across local midnight on December 31 loses the snow and its button.
  const active = useSeasonActive();
  const can = isSnowPath(path) && !reduced && !saveData && active;

  useEffect(() => {
    let query;
    try { query = window.matchMedia(REDUCED); } catch { return undefined; }
    const onChange = () => setReduced(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    if (!can || !on || Snow) return undefined;
    let cancelled = false;
    let idle = 0;
    let timer = 0;
    const fetchSnow = () => {
      import("./SeasonSnow").then((module) => { if (!cancelled) setSnow(() => module.default); }).catch(() => {});
    };
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(fetchSnow, { timeout: 2000 });
      else timer = window.setTimeout(fetchSnow, 1500);
    };
    // The homepage poster's start-up (its font ready to its first move) has a budget of its own
    // (scripts/poster-verify.mjs item 20): the snow waits until the poster's first round is
    // planned (its stage drops data-waiting), then 1.5 s more; never longer than about 8 s.
    let polls = 0;
    const afterPoster = () => {
      const stage = document.querySelector(".jam-poster-stage");
      timer = stage?.dataset.waiting && ++polls < 32 ? window.setTimeout(afterPoster, 250) : window.setTimeout(whenIdle, stage ? 1500 : 0);
    };
    if (document.readyState === "complete") afterPoster();
    else window.addEventListener("load", afterPoster, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", afterPoster);
      if (idle) window.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
    };
  }, [can, on, Snow]);

  // The footer makes room for the button while it shows (season-snow.css).
  const buttonShown = can && (Boolean(Snow) || !on);
  useEffect(() => {
    if (!buttonShown) return undefined;
    const root = document.documentElement;
    root.setAttribute("data-snow-button", "");
    return () => root.removeAttribute("data-snow-button");
  }, [buttonShown]);

  if (!can) return null;
  const toggle = () => {
    const next = !on;
    setSnowPreference(next);
    setOn(next);
  };
  return (
    <>
      {Snow ? <Snow paused={!on} /> : null}
      {buttonShown ? (
        <button type="button" className={`season-snow-toggle${on ? "" : " is-off"}`} onClick={toggle} aria-label={on ? "Pause snow" : "Let it snow"} title={on ? "Pause snow" : "Let it snow"}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
            <path d="M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6M12 2.5 9.6 4.9M12 2.5l2.4 2.4M12 21.5l-2.4-2.4M12 21.5l2.4-2.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            {on ? null : <path d="M4 20 20 4" stroke="#c8372d" strokeWidth="2.6" strokeLinecap="round" />}
          </svg>
        </button>
      ) : null}
    </>
  );
}
