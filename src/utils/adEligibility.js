// "May this visitor see the site's display ad?" (GET /api/ads/eligibility,
// server/adEligibility.js). Asked only in a build with an AdSense client and
// site slot; otherwise the answer is false and nothing is fetched. One question
// per page load and sign-in: the advent grid asks, and its day pages reuse the
// answer. Anything unclear (offline, slow, an error) is "no ad". Loaded on
// demand with the advent ad (components/adventAds.js), never by pages without ads.
import { SITE_ADS_CONFIGURED } from "./adConfig";
import { adsSwitchedOff } from "./adRuntime";
import { getSession, hasStoredSession, isCloudConfigured } from "./auth";

const WAIT_MS = 1200;
let asked = null; // { token, answer: Promise<boolean> }

const signedOut = () => !isCloudConfigured || !hasStoredSession();

// An installed app window has no browser navigation, where AdSense does not allow ads.
function appWindow() {
  try { return window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches; } catch { return false; }
}

async function sessionToken() {
  if (signedOut()) return "";
  const session = await getSession();
  return session?.access_token || "";
}

async function ask(token) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), WAIT_MS);
  try {
    const res = await fetch("/api/ads/eligibility", {
      cache: "no-store",
      signal: controller.signal,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const body = res.ok ? await res.json() : null;
    return body?.ads === true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export function siteAdsAllowed() {
  if (!SITE_ADS_CONFIGURED || adsSwitchedOff() || appWindow()) return Promise.resolve(false);
  return sessionToken().catch(() => "").then((token) => {
    if (!asked || asked.token !== token) asked = { token, answer: ask(token) };
    return asked.answer;
  });
}
