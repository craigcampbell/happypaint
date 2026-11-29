import { ADSENSE_CLIENT } from "./adConfig";

// Keep the deployed unit path when moving the display placement out of chat.
export const ROOM_AD_UNIT = (import.meta.env.VITE_GAM_AD_UNIT_CHAT || "").trim();
export const BREAK_AD_UNIT = import.meta.env.VITE_GAM_AD_UNIT_INTERSTITIAL || "";
export const BREAK_MINUTES = Math.max(1, Number(import.meta.env.VITE_AD_BREAK_MINUTES) || 10);
export const breakSignals = new Set();

// Google AdSense, the simpler alternative to an Ad Manager unit. A Google Ad
// Manager room unit wins when both are set. Empty = no script, no ad UI. The ids
// themselves are read and checked in adConfig.js.
export { ADSENSE_CLIENT, ADSENSE_SLOT_ROOM, ADSENSE_SLOT_SITE } from "./adConfig";

let adsenseRequested = false;
let adsenseFailed = false;
const adsenseFailures = new Set();

// Set for this tab by the tripwire below: no ad script loads again until the tab closes.
export const ADS_OFF_KEY = "drawesome:ads-off:v1";
export function adsSwitchedOff() {
  try { return window.sessionStorage.getItem(ADS_OFF_KEY) === "1"; } catch { return false; }
}

// Every unit of ours carries data-drawesome-slot. Anything else AdSense puts on
// the page (Auto ads, an anchor or a vignette: a setting switched on in the
// AdSense account, docs/ADS_SETUP.md) could land on a canvas or a button, so the
// tab turns ads off and reloads once without the script. Google's elements are
// never hidden or edited (hiding an ad is against AdSense's rules).
const GOOGLE_PLACED = "ins.adsbygoogle:not([data-drawesome-slot]), .google-auto-placed, ins[data-anchor-status], ins[data-vignette-loaded]";
function watchForGooglePlacedAds() {
  const tripped = () => {
    if (!document.querySelector(GOOGLE_PLACED) || adsSwitchedOff()) return;
    try { window.sessionStorage.setItem(ADS_OFF_KEY, "1"); } catch { return; } // no storage: no reload loop either
    console.warn("[ads] AdSense placed an ad of its own (Auto ads, anchor or vignette): ads are off in this tab");
    window.location.reload();
  };
  new MutationObserver(tripped).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-anchor-status", "data-vignette-loaded"] });
}

// Loads AdSense once and asks for non-personalized ads on every request. The
// child treatment itself rides each unit (data-tag-for-age-treatment="1").
export function ensureAdsense() {
  if (typeof window === "undefined" || !ADSENSE_CLIENT || adsSwitchedOff()) return null;
  window.adsbygoogle = window.adsbygoogle || [];
  window.adsbygoogle.requestNonPersonalizedAds = 1;
  if (!adsenseRequested) {
    adsenseRequested = true;
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
    script.crossOrigin = "anonymous";
    // Blocked (an ad blocker, a school filter): a waiting slot collapses instead of staying an empty box.
    script.addEventListener("error", () => {
      adsenseFailed = true;
      for (const listener of adsenseFailures) listener();
    });
    document.head.appendChild(script);
    watchForGooglePlacedAds();
  }
  return window.adsbygoogle;
}

// Calls `listener` once if the AdSense script fails to load (at once if it already has).
export function onAdsenseFailure(listener) {
  if (adsenseFailed) {
    listener();
    return () => {};
  }
  adsenseFailures.add(listener);
  return () => adsenseFailures.delete(listener);
}

let gptRequested = false;

export function ensureGpt() {
  if (typeof window === "undefined") return null;
  window.googletag = window.googletag || { cmd: [] };
  if (!gptRequested) {
    gptRequested = true;
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://securepubads.g.doubleclick.net/tag/js/gpt.js";
    script.crossOrigin = "anonymous";
    document.head.appendChild(script);
  }
  return window.googletag;
}

export function applyChildSafeSettings(googletag) {
  googletag.pubads().setPrivacySettings({
    childDirectedTreatment: true,
    underAgeOfConsent: true,
    nonPersonalizedAds: true,
    restrictDataProcessing: true,
  });
}

export function signalNaturalAdBreak(reason = "natural_break") {
  for (const listener of breakSignals) listener(reason);
}
