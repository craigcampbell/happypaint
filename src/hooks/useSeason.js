// The winter season, from this visitor's own clock (src/data/season.js). Computed
// on the first render (no fetch, so no layout shift) and refreshed every 30 s
// while the tab is visible, so a tab left open across January 1 drops the
// banner and the countdown keeps ticking.
import { useEffect, useState } from "react";
import { localParts } from "../data/advent";
import { christmasCountdown, readSeasonOverride, seasonActive, seasonPhase } from "../data/season";

function compute() {
  const date = new Date();
  const parts = localParts(date);
  const override = readSeasonOverride();
  return { active: seasonActive(parts, override), phase: seasonPhase(parts), countdown: christmasCountdown(date), parts, override };
}

export default function useSeason() {
  const [season, setSeason] = useState(compute);
  useEffect(() => {
    let timer = 0;
    const refresh = () => setSeason(compute());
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
  }, []);
  return season;
}
