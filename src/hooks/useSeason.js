// The winter season, from this visitor's own clock (src/data/season.js). Computed
// on the first render (no fetch, so no layout shift) and refreshed every 30 s
// while the tab is visible, so a tab left open across January 1 drops the
// banner, the snow and the nav link, and the countdown keeps ticking.
import { useEffect, useState } from "react";
import { localParts } from "../data/advent";
import { christmasCountdown, readSeasonOverride, seasonActive, seasonPhase } from "../data/season";

function compute() {
  const date = new Date();
  const parts = localParts(date);
  const override = readSeasonOverride();
  return { active: seasonActive(parts, override), phase: seasonPhase(parts), countdown: christmasCountdown(date), parts, override };
}

function computeActive() {
  return seasonActive(localParts(), readSeasonOverride());
}

// `read()` now, again every 30 s while the tab is visible, and when it comes back.
function useClockValue(read) {
  const [value, setValue] = useState(read);
  useEffect(() => {
    let timer = 0;
    const refresh = () => setValue(read());
    const schedule = () => {
      window.clearInterval(timer);
      timer = document.visibilityState === "hidden" ? 0 : window.setInterval(refresh, 30_000);
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") refresh();
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [read]);
  return value;
}

export default function useSeason() {
  return useClockValue(compute);
}

// Only whether the season is on. A boolean, so the nav and the snow re-render
// only when it flips (at local midnight on January 1, or the first day).
export function useSeasonActive() {
  return useClockValue(computeActive);
}

// The holiday chunk (docs/specs/holiday.md 2.1), fetched only in season. (JamPoster.jsx
// imports it itself: see the spec's builder notes, 2.)
let holidayLoad = null;
export const loadHoliday = () => holidayLoad
  || (computeActive() ? (holidayLoad = import("../holiday/holiday.js").catch(() => null)) : null);

// The holiday module while the season is on for this visitor, else null.
export function useHoliday() {
  const on = useSeasonActive();
  const [mod, setMod] = useState(null);
  useEffect(() => { if (on) loadHoliday()?.then(setMod); }, [on]);
  return on ? mod : null;
}
