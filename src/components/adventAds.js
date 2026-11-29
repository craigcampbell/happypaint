// What the advent pages load, on demand, to show the site ad: the eligibility
// question and the unit. AdventPage imports this only in a build with AdSense
// ids, so a build without them never fetches any ad code on these pages, and
// nothing here reaches the homepage entry.
export { default as AdventAdUnit } from "./AdventAdUnit";
export { siteAdsAllowed } from "../utils/adEligibility";
