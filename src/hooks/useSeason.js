// The winter season, from this visitor's own clock (src/data/season.js). Computed
// on the first render (no fetch, so no layout shift) and refreshed every 30 s
// while the tab is visible, so a tab left open across local midnight on
// December 31 drops the banner, the snow and the advent nav link (the Explore
// menu's "Holidays 2026" link takes its place), and the countdown keeps ticking.
import { useEffect, useState } from "react";
import { localParts } from "../data/advent";
import { christmasCountdown, readSeasonOverride, seasonActive, seasonNavLink, seasonPhase } from "../data/season";

function compute() {
  const date = new Date();
  const parts = localParts(date);
  const override = readSeasonOverride();
  return { active: seasonActive(parts, override), phase: seasonPhase(parts), countdown: christmasCountdown(date) };
}

function computeNavLink() {
  return seasonNavLink(localParts(), readSeasonOverride());
}

// `read()` now, again every 30 s while the tab is visible, and when it comes back.
function useClockValue(read) {
  const [value, setValue] = useState(read);
  useEffect(() => {
    let timer = 0;
    const refresh = () => setValue(read());
    const schedule = () => {
      clearInterval(timer);
      timer = document.visibilityState === "hidden" ? 0 : setInterval(refresh, 30_000);
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") refresh();
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [read]);
  return value;
}

export default function useSeason() {
  return useClockValue(compute);
}

// Only whether the season is on (seasonNavLink is 'advent' exactly when
// seasonActive is true; one clock for both keeps the homepage entry small). The
// snow and the other decorations re-render only when the link changes (at local
// midnight on December 31, or the first day).
export function useSeasonActive() {
  return useSeasonNavLink() === "advent";
}

// The Explore menu's seasonal link: 'advent' | 'holidays' | null (season.js
// seasonNavLink). A string, so the nav re-renders only when it changes.
export function useSeasonNavLink() {
  return useClockValue(computeNavLink);
}

// The holiday chunk (docs/specs/holiday.md 2.1), fetched only in season. (JamPoster.jsx
// imports it itself: see the spec's builder notes, 2.)
let holidayLoad = null;
export const loadHoliday = () => holidayLoad
  || (computeNavLink() === "advent" ? (holidayLoad = import("../holiday/holiday.js").catch(() => null)) : null);

// The holiday module while the season is on for this visitor, else null (so from
// local midnight on December 31, an open tab's decorations unmount too).
// wait (the homepage): fetched when the poster's round 0 is under way (its 'xmas'
// event, JamPoster.jsx), or after that many ms, so the poster starts as off season.
export function useHoliday(wait) {
  const on = useSeasonActive();
  const [mod, setMod] = useState(null);
  useEffect(() => {
    if (!on) return undefined;
    const go = () => loadHoliday()?.then(setMod);
    if (!wait || holidayLoad) return void go();
    const timer = setTimeout(go, wait);
    addEventListener("xmas", go);
    return () => { clearTimeout(timer); removeEventListener("xmas", go); };
  }, [on, wait]);
  return on ? mod : null;
}
