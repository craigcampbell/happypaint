# Turning on the Google ad on the advent calendar

This is for the owner. It says what is built, what to paste where, and what still stands in the way.
It is not legal advice.

## What is built

- **One ad box** at the bottom of the advent calendar (`/advent`, below all 25 doors) and one at the
  bottom of each opened day page (`/advent/7` and so on, below the "Day 6 / Day 8" links). Nowhere else.
- It is a fixed 300 × 250 box with the word **Advertisements** above it. The space is held before the
  ad arrives, so the page never jumps. If Google has no ad, or an ad blocker stops it, the box goes away.
- It stays well away from anything a child taps: at least 150 px from every door and from Print,
  Download and Color it, and at least 64 px from any other link or button. The "Doodle here" and snow
  buttons step aside while the ad scrolls past them. While an ad is on the page, the top menu bar
  scrolls away with the page instead of floating over it.
- Google is asked for **one ad per page view**, only when the box is about to come into view.
- Every ad request is marked as **child-directed** ("tag for age treatment"), **non-personalized** and
  with **restricted data processing**.
- **Who never sees it:**
  - Jam Pass holders (the server checks the same pass that makes rooms ad-free).
  - Visitors in the EU, the EEA, the UK, Switzerland and the territories that follow their rules
    (there is no consent tool, and children there cannot consent to ad cookies). The country comes from
    Cloudflare. If the country is unknown, no ad.
  - Anyone signed in whose sign-in the server cannot check right then.
  - The installed app window (no browser address bar), and printed pages.
- **Safety net:** if Google ever places an ad by itself (Auto ads, an anchor at the bottom of the
  screen, a full-screen "vignette"), that browser tab switches ads off and reloads without them. If you
  see ads missing everywhere, check that Auto ads is off (step 6).
- Without the two ids below the site loads **no** Google ad code at all and shows no box. That is how
  it is today.
- The old ad slot on **My studio** is removed (the reviewed ads plan, `docs/specs/adsready.md`, rules
  out account pages). The room banner stays switched off: leave `VITE_ADSENSE_SLOT_ROOM` empty.

## Before you switch it on: what still stands in the way

The ads evaluation (`docs/ads-readiness-2026-11-26.md`) said "not yet" for six reasons. Where they stand
for this ad:

| Blocker | Status |
|---|---|
| 1. Chat check live | Reported live since 2026-11-27. Confirm in `/admin` before applying. |
| 2. **Privacy notice rewrite (COPPA)** | **Still open.** The notice must name the operator with its legal name, postal address, phone and email (Steady Steps Parenting: those details are still missing), name Google as the ad partner and say what it collects, say how long data is kept, and explain parents' rights. AdSense's own rules also require a privacy policy that mentions Google's ad cookies. **A lawyer should review it.** Showing ads before this is done is a legal risk that only you can choose to take. |
| 3. Third-party characters in the coloring library | The advent pages are your own pictures, so this ad is not next to them. Google reviews the whole site, though, and the library is still on it. |
| 4. Ad placement | Done for this ad (above). |
| 5. Europe, UK, Switzerland | Done: no ad there. |
| 6. One audience answer (child-directed or mixed audience) | **Still open, for the lawyer.** The code treats every ad as child-directed, which is the safe side. |

Expect little money: child-directed ads pay less and fill less often, there is no ad in Europe, and
this is one box on one part of the site. Jam Pass will very likely earn more.

## Steps (you do these: they need your Google sign-in)

1. **AdSense account.** Sign up at https://adsense.google.com with an adult's Google account. Add your
   payment details early (review stalls without them). Choose plain AdSense, not Ad Manager.
2. **Add the site** `drawesome.art` in AdSense (Sites). AdSense shows your **publisher id**. It looks
   like `ca-pub-1234567890123456` (16 digits).
3. **ads.txt** (proves the site is yours, and is how Google likes to verify it):
   - In the production `.env` set `GAM_ADS_TXT_PUBLISHER_ID=pub-1234567890123456` (your 16 digits; the
     `ca-pub-…` form is accepted too).
   - Restart the app (no rebuild needed) and open https://drawesome.art/ads.txt. It should show one
     line: `google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0`.
   - In AdSense choose "Ads.txt snippet" as the way to connect the site, then **Request review**. Do not
     remove and re-add the site while it says "Getting ready".
4. **Child-directed treatment.**
   - The code already marks every ad request as child-directed.
   - Also tag the whole site in Google Search Console: verify `drawesome.art` there, then submit the
     form at https://search.google.com/search-console/coppa for the whole domain.
   - If AdSense shows a child-directed setting (look under **Settings → Account**), turn it on. I could
     not check the AdSense screens myself, so it may not be there.
5. **European regulations prompt.** If AdSense asks you to pick a consent tool, choose none: the site
   shows no ads in Europe, the UK or Switzerland.
6. **Wait for "Ready"**, then in AdSense:
   - **Ads → By site → drawesome.art: turn Auto ads OFF**, including anchor, vignette and side-rail
     formats. Also turn off **Auto optimize**, "ad intents" and anything that fills empty space by
     itself. (If an Auto ad still appears, the safety net above switches ads off in that tab.)
   - **Blocking controls:** block every sensitive category on offer.
7. **Make one ad unit:** Ads → By ad unit → **Display ads**. Name it `advent`. Ad size: **Fixed,
   300 × 250** (a "Responsive" unit works too, the page holds it at 300 × 250). Save, and copy the
   number after `data-ad-slot="…"` in the code it shows (digits only, for example `1234567890`). You do
   not paste Google's code anywhere: the site already has it.
8. **Put the two ids in the build** (they are build settings, so the app must be rebuilt):
   - In the production `.env`:
     ```
     VITE_ADSENSE_CLIENT=ca-pub-1234567890123456
     VITE_ADSENSE_SLOT_SITE=1234567890
     ```
     Leave `VITE_ADSENSE_SLOT_ROOM` and every `VITE_GAM_…` empty.
   - Rebuild and restart the app: `docker compose up -d --build app` (or the deploy recipe you use).
9. **Check it.** From the US, open https://drawesome.art/advent and scroll to the bottom: you should
   see "Advertisements" and an ad (or nothing, if Google has no ad yet; new sites often get none for a
   while). Signed in with a Jam Pass: no box. You can ask the server what it decided for you at
   https://drawesome.art/api/ads/eligibility (`{"ads":true}` or a reason it said no).
10. **After it is live:** look at AdSense's Policy center weekly. When Google posts a PIN to your
    address, enter it (ads stop after 4 months without it).

### How long it takes

Google's site review usually takes a few days and can take 2 to 4 weeks. The ads.txt check can take up
to a month on a site that has not shown ads before. Until the site is "Ready", the box stays away
(Google returns no ad and the box goes).

### Switching it off

Empty `VITE_ADSENSE_CLIENT` and `VITE_ADSENSE_SLOT_SITE` and rebuild. There is no instant switch in
`/admin` yet (the bigger ads plan in `docs/specs/adsready.md` adds one, with runtime ids instead of build
settings).

## For developers

- Server: `GET /api/ads/eligibility` (`server.js`, near `/ads.txt`) and the rules in
  `server/adEligibility.js` (unit test: `test/ad-eligibility.test.mjs`). Under `NODE_ENV=test` only, the
  `x-test-country` header stands in for Cloudflare's `cf-ipcountry`.
- Client: `src/utils/adConfig.js` (the build ids), `src/utils/adEligibility.js` (the question),
  `src/utils/adRuntime.js` (the script, the Auto ads tripwire), `src/utils/ads.jsx` (`AdSenseUnit`),
  `src/components/AdventAdUnit.jsx` and `AdSpot` in `src/components/AdventPage.jsx`, styles at the end of
  `src/components/advent.css`. The ad code is loaded on demand (`src/components/adventAds.js`), so the
  homepage entry does not grow.
- Browser check, never touching Google: `npm run build && TMPDIR=/tmp/<short> node scripts/advent-ads-verify.mjs`.
