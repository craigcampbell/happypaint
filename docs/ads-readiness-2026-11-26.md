# Google ads on Drawesome: readiness evaluation (2026-11-26)

The owner asked: "do another evaluation on if we can start google ads, and when and what to
submit to turn it on." This answers the main reading (showing Google ads on Drawesome). The
other reading (buying Google Ads to promote Drawesome) is at the end.

Method: four research streams (Google policy, privacy law, a code audit of the ad integration,
and a review of the live site as an anonymous visitor), each checked by an independent skeptic
against primary sources. No production data was read, nothing was submitted anywhere, and no
request reached Google's ad servers. This is not legal advice.

## Short answer

**Not yet.** Google allows ads on a kids' site like Drawesome in the form the code already
builds (contextual, non-personalized, every request tagged as child-directed), and US law
(COPPA) allows that without parental consent. But six things block a launch today, and two of
them (the privacy notice and the coloring library) are problems even without ads.

**When:** apply to AdSense once the chat check is live and the privacy and placement fixes
below have shipped. Google's review usually takes a few days and can take 2 to 4 weeks, and an
ads.txt check can take up to a month on a site that makes no ad requests yet. A realistic
first ad is 3 to 6 weeks away, most of it waiting on the legal review and Google.

**Money:** expect little. Child treatment turns off personalized ads, remarketing and
third-party ad servers and blocks many ad categories, so fill and rates are low. Traffic
figures were not read (production data is off-limits), so there is no dollar estimate. Jam Pass
will very likely earn more than ads; ads mainly make its "paint ad-free" perk mean something.

## Owner decisions (2026-11-26, after reading this evaluation)

- **Coloring sheets stay**, third-party ones included. The owner bought the library with rights
  from a seller whose own rights are uncertain, wants people to color what they want, and plans
  to retire them as the AI coloring page builder matures. Consequence for ads: no ad shows in a
  room whose current coloring sheet looks third-party (Google bars ads next to unlicensed
  copyrighted material). The six horror and gore sheets hidden for child safety stay hidden.
- **Where ads go:** public rooms and free rooms. Never in a room paid for with a Jam Pass,
  private or public (people share those through invite links with a small group), and never
  for Jam Pass holders. The placement inside rooms has to be redesigned to meet Google's
  accidental-click, layout and private-communication rules (blocker 4).
- **Operator:** the notice names **Steady Steps Parenting** as the company that operates
  Drawesome. Still needed from the owner: the exact legal name, a postal address, a phone
  number and the email to publish for privacy and parent requests.

## Already fixed on 2026-11-26 (deployed, commit 636d825)

- Six coloring sheets showing R-rated horror villains or gore are hidden from the library, the
  daily theme and the image routes: Chucky, Michael Myers, Jason Voorhees, Pennywise, Ghostface
  (labelled ages 3-6) and "Bloody Claws" (3-6). The files stay on disk
  (`server/coloringHidden.js`).
- The Privacy page now says Drawesome uses Google Analytics, what it collects, and how to opt
  out (`?ga=off`). The page never mentioned analytics before, which Google Analytics' terms
  require. The tag now sets `allow_google_signals: false` and
  `allow_ad_personalization_signals: false`.

## Blockers (must be done before any ad shows)

1. **Chat check live.** Google holds the publisher responsible for every chat line, drawing,
   nickname and room title on a page with ads, and COPPA's ad exception holds only if the site
   collects no other personal information from children. The always-on AI check is close
   (branch `wip/chat`); production runs the strict word filters until the owner's dedicated
   OpenRouter key is set. Today's live filter blocks 0 of 40 realistic risky lines.
2. **Privacy notice rewrite (COPPA).** The amended COPPA Rule has applied since
   22 April 2026. The notice must give the operator's name, postal address, phone and email;
   name each party that gets children's data and why (Google for ads and Analytics, Stripe,
   OpenRouter, hosting); say which "internal operations" persistent identifiers are used for
   (contextual ads, frequency capping, analytics) and how behavioral use is prevented; give a
   written retention schedule with deletion times; explain parents' rights; and carry an
   effective date and Google's ad and cookie wording. There is also no Terms page, and no page
   says who runs the site. This needs the owner's details and a lawyer.
3. **Third-party characters in the coloring library.** About 930 of the 6,288 sheets (about
   15 %) show Disney, Marvel, DC, Pokémon, Peppa Pig, Bluey, Sanrio, LEGO, Poppy Playtime,
   Nike, or real people (Trump, Taylor Swift, Elon Musk, Cristiano Ronaldo, BLACKPINK). Every
   room's picker and the daily rotation serve them. The library is Drawesome's own content, so
   the DMCA safe harbor (which covers user uploads) does not protect it, and Google bars ads
   next to unlicensed copyrighted material. Owner decision: remove them, keep only licensed
   ones, or at minimum keep them away from any page with ads. The index tagger also misses
   about 210 of them and mis-tags about 49 ("adorable" as Dora, "trumpet" as Trump).
4. **Ad placement (code, switched off until ads are configured).**
   - The room banner sits about 9 px above a touch drawing canvas. Google warns this layout
     causes accidental clicks and recommends at least 150 px between ads and a game area.
   - When it fills, the canvas jumps 134 px on phones (78 px on desktop).
   - It asks for a new ad on every socket reconnect, which counts as auto-refresh.
   - The first-visit Welcome pop-up can cover it (content obscuring an ad is banned).
   - It shows in free private rooms and studios with live chat; Google bans ads where private
     communication is the main focus.
   - The label must read "Advertisements" (or "Sponsored Links"), with the Jam Pass link apart.
   - Both AdSense containers start at height 0, which Google says can stop the request.
   - The GPT tags use the deprecated TFCD/TFUA pair; switch to "tag for age treatment".
   Recommendation: **no ads on any drawing screen.** Put ads only on public content pages
   (What's new, events, gallery, future coloring collection pages), never in private rooms,
   studios or event studios.
5. **Europe, the UK and Switzerland.** There is no consent tool. Without one Google serves
   "limited ads", which its policy allows, but UK and EU regulators say storing or reading
   anything on a device for ads needs consent, and children under 13 (UK) or 13-16 (EU) cannot
   give it alone. Recommendation: no ads for visitors there at launch. The server already reads
   the visitor's country from Cloudflare (`countryFromReq`), so a gate is simple.
6. **One audience answer.** The search metadata says ages 13+ (`index.html` JSON-LD), the
   Parents page says artists 13 and up can make accounts, but every ad request is tagged as
   child-directed. A lawyer should settle "child-directed" versus "mixed audience"; then the
   metadata, the Search Console tag and the ad tags must agree.

## Should do before applying (better odds at review)

- Serve real text without JavaScript on /privacy, /about, /faq, /safety, /parents and /contact.
  They are blank to a crawler today, and Google does not say whether its review runs JavaScript.
- Curated public coloring collection pages (non-third-party sheets, hand-written intros). The
  library is the site's biggest body of content and no crawler can see it.
- Unknown URLs return the home page with status 200 (soft 404s); give them a real 404.
- The /, /gallery, /events and /studios landing pages share 81-87 % of their text.
- Wall posts go public at once with no image review (3 of 11 sitemap posts are blank; one
  shows a face smoking). Consider holding posts for review before they reach landing pages.
- Private room codes reach Google Analytics in /join/ addresses; strip them.
- Keep ads away from "Draw for Rhoam" and any memorial or sensitive event studio.

## What to submit, in order

Owner steps (accounts and dashboards are the owner's; nobody else should enter credentials):

1. Hire a children's-privacy lawyer or an FTC-approved COPPA Safe Harbor program to review
   chat, ads and Google Analytics together (the chat review is already on the owner's list).
   Bring the open questions below. Supply the operator details the notice needs.
2. Approve the privacy rewrite and the Terms page (drafted for review, not published).
3. Decide the third-party coloring sheets.
4. Google Search Console: verify drawesome.art, submit the sitemap, and submit the "Tag for
   child-directed treatment" form for the whole domain
   (https://search.google.com/search-console/coppa).
5. In Google Analytics admin: confirm Google signals and ads personalization are off, no Google
   Ads link or remarketing audiences, shortest data retention.
6. Create an AdSense account with an adult's Google account and add payment details (review
   stalls in "Getting ready" without them). Choose plain AdSense, not Ad Manager.
7. Add drawesome.art in AdSense. Verify ownership through Search Console, and also publish the
   ads.txt line: set `GAM_ADS_TXT_PUBLISHER_ID=pub-<16 digits>` in the production .env and
   redeploy (no rebuild), then check https://drawesome.art/ads.txt. Request review. Do not
   remove and re-add the site while it is "Getting ready".
8. At the consent-tool prompt choose none (with Europe, the UK and Switzerland gated off).
9. After "Ready": turn off Auto ads, Auto optimize (on by default for new sites and able to
   switch on Auto ads formats), overlay formats, ad intents and "Fill empty in-page ads". Block
   every standard sensitive category. Set Limited ads as the lawyer advises.
10. Create one display unit for content pages and send the client id and slot id; the code then
    gets `VITE_ADSENSE_CLIENT` and the slot values and is rebuilt.
11. After go-live: check that ad requests carry `rdp=1`, look at the Policy center weekly, and
    confirm the payment-address PIN when it arrives (ads stop after 4 months without it).

Do not sign up for Ad Manager or request the H5 game interstitial: it is limited-access and
barred on non-gaming inventory. Leave `VITE_GAM_*` empty.

## Open questions for the lawyer

- Is Drawesome primarily child-directed or mixed audience under COPPA?
- Does it collect children's personal information beyond persistent identifiers (chat while only
  word filters run, the unchecked canvas and nicknames, account-linked chat logs)? If so, the
  contextual-ad exception fails.
- Can Google Analytics (signals and ad features off) rely on the internal-operations exception,
  and on the UK statistical-purposes exception, or should it be removed or gated?
- Are Google's standard data protection terms enough as COPPA's written assurances?
- Europe, the UK and Switzerland: limited ads without consent, a consent design, or excluded?
- New York Child Data Protection Act: the AG's guidance (19 May 2025) says a service primarily
  directed to children 12 and under can comply by complying with COPPA; confirm that applies.
- Vermont's design code takes effect 1 January 2027: is Drawesome covered?

## If the owner meant buying Google Ads to promote Drawesome

That can start any time: target adults (parents, teachers) with keyword or contextual
campaigns, complete advertiser verification, and build no audiences from site visitors (no
remarketing tag, no Google Analytics audiences). Google does not allow personalized ads to
anyone under 18.

## Main sources (read 2026-11-26)

- AdSense Program policies (last updated 4 Aug 2026): https://support.google.com/adsense/answer/48182
- Ad placement policies: https://support.google.com/adsense/answer/1346295
- Google Publisher Policies: https://support.google.com/publisherpolicies/answer/11112688
- Ads interfering with content: https://support.google.com/publisherpolicies/answer/11035030
- Child-directed treatment in Search Console: https://support.google.com/webmasters/answer/3221080
- Site review statuses: https://support.google.com/adsense/answer/12170222
- ads.txt: https://support.google.com/adsense/answer/12171612
- Auto optimize: https://support.google.com/adsense/answer/15878459
- Tag for age treatment (TFCD/TFUA deprecated): https://support.google.com/admanager/answer/3671211
- Limited ads: https://support.google.com/admanager/answer/9882911
- Amended COPPA Rule, 90 FR 16918: https://www.govinfo.gov/content/pkg/FR-2025-04-22/html/2025-05904.htm
- ICO, how the storage and access rules apply to online advertising (dated 15 Oct 2026): https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/how-do-the-rules-apply-to-online-advertising/
- ICO advice on a possible consent-free route for low-risk ads (18 May 2026, not yet law): https://ico.org.uk/about-the-ico/media-centre/news-and-blogs/2026/05/our-advice-to-government-on-potential-changes-to-online-advertising-rules/
- Google's partner-sites disclosure page: https://policies.google.com/technologies/partner-sites
