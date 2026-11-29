# Design study: tools for mouse and trackpad users, and reasons to come back

Date: 2026-11-29. Repo: `happypaint-release-20260929`, branch `bots-buddy-connect` (same code as production `3a82342`).
Design only. No code was changed. No production data or analytics were used, so every ranking is a judgment, not a measurement.

Evidence tags: **[read]** I read the code or spec. **[web]** from a cited source. **[judgment]** my opinion.

---

## 0. The short version

- People without a tablet draw with a mouse or a finger. Their lines wobble, their shapes come out lumpy, and their fills leak. They leave with a picture they don't like. Fix that first.
- The most important finding: **Fill does not seem to see the coloring sheet's lines** [read]. The sheet is a separate overlay (`drawSheet`, `src/App.jsx:2622`), and Fill floods only the active layer's pixels (`floodFill(active.canvas, …)`, `src/App.jsx:4745`). So tapping inside a shape on a blank coloring sheet probably fills the whole page. Coloring sheets are the site's biggest library (6,294 sheets). Tap-to-color is the easiest way for a mouse user to make something nice. Check this in the app before building.
- For return visits, the site already has the pieces: a daily prompt, Jump back in, the advent calendar, events with `.ics` reminders, and Resend email (built, off). What's missing is **one reason to come back tomorrow that a child can see**, and **one message to the parent**.
- Money: ads can't run until the legal lock is cleared (operator details, a COPPA privacy notice, the region gate; `docs/specs/adsready.md`) [read]. **Jam Pass and gifts are already on sale and are the fastest way to earn.** Return visits help both. Keep the core drawing tools free.

---

## (a) Mouse and trackpad tools, ranked

Effort: S = 1 to 2 days, M = 3 to 5 days, L = over a week. Effort includes the room/replay rules this codebase needs (every op must replay the same on every screen).

| # | Tool | Effort | What exists now | Why it helps a non-tablet user |
|---|------|--------|-----------------|--------------------------------|
| 1 | **Tap-to-color on coloring sheets** (Fill treats the sheet's lines as walls, plus a small "close gaps" setting) | M | Fill exists with room-shared ops (`src/utils/fill.js`, tolerance 0.16) [read]. It reads only the active layer, not the sheet overlay [read]. It has no gap closing [read]. Public (`kid_safe`) rooms hide Fill and the server refuses it there (`src/App.jsx:~4705`) [read]. | One click gives a clean, filled shape. No wobble, no leaks. This is how Happy Color and other color-by-number apps work [web: Happy Color listing]. Clip Studio's Fill has "Close gap" and "refer to other layers" settings for exactly this case [web: CSP]. |
| 2 | **Steady hand (stroke stabilizer)**: an Off/Low/High switch that smooths mouse input before it reaches the brush | S to M | Nothing found: no stabilizer, smoothing, or lazy-mouse code in `App.jsx`, `penInput.js`, or `strokeBuffer.js` [read]. `penInput.js` smooths stylus pressure only (line 109) [read]. | Mouse lines shake and corners come out jagged. A moving average of the last few points (Krita's "Stabilizer") or a pull-string makes lines look confident [web: Krita, perfect-freehand]. It can run on the input points before `startStroke`/`continueStroke`, like the pen path does, so the server and peers see an ordinary stroke [read: AGENTS.md pen path note] [judgment]. |
| 3 | **Snap shapes**: hold Shift to snap Line to 15-degree angles and make perfect squares and circles; later, "hold at the end of a stroke to snap" | S (Shift); M (hold-to-snap) | Line, Rectangle, Ellipse, and Text tools exist (`TOOLS`, `src/App.jsx:621`) [read]. Shift is used only by the pen path [read]. No hold-to-snap [read]. | Straight lines and round circles are where mouse drawings look worst. Procreate's QuickShape (hold to snap a line, ellipse, or polygon; second finger for perfect shapes and 15-degree steps) is one of its best-loved features [web: Procreate]. |
| 4 | **Symmetry for everyone in their own room** | S | Mirror, Four-way, and Eight-way exist as a room setting. Only the `KALEIDO` room and hosts of private rooms see it (`src/App.jsx:14576`) [read]. | Mirror drawing turns a few rough strokes into a pattern that looks planned. Kid-focused sites offer it as a "magic mirror" [web: Toy Theater]. Show it in solo and private rooms where it is already allowed, with a clearer button than a dropdown [judgment]. |
| 5 | **Stickers and stamps** (a kid-safe starter set of drawn stamps; click to place, drag to size) | M to L | You can save your own art as a sticker to Paint Space (`saveStickerToSpace`, `src/App.jsx:8939`) [read]. Ink-only and public rooms refuse pasted pixels (`src/App.jsx:9301`) [read]. No stamp library. | Stamps finish a scene fast (a sun, a tree, eyes). They give a mouse user a polished element next to their own lines. Own the art (the owner draws them, or the AI page pipeline with its reviewers). Keep stamps out of public rooms at first. |
| 6 | **Click-to-click lines** (polyline: each click adds a corner, double-click ends) | S | The pen path tool does Bezier curves with editable points (`src/utils/penPath.js`, `penEdit.js`) [read]. | Clicking is easy with a mouse; dragging is not. Many kids will find "click, click, click" easier than Bezier handles. It can be a pen path mode with every point sharp [judgment]. |
| 7 | **Color picker from the canvas** (Alt-click or a dropper button) | S | Not found in `App.jsx` [read]. A color wheel exists (`ColorWheelPicker`) [read]. | Lets a child reuse a color they like without hunting for it. Every major paint app has it [judgment]. |
| 8 | **Make the pen path and Trace easy to find** | S | The pen path is live (desktop toolbar, the brush menu's "Draw with", `P`) [read]. Trace-a-photo and the rotoscope clip exist (`src/App.jsx:1273-1287`) [read]. | Built tools that people don't find don't help. A first-visit hint for mouse users ("No tablet? Try Steady hand, Shapes, and Tap to color") costs little [judgment]. |
| 9 | **Undo history strip** (thumbnails of the last few steps; click one to go back) | M | Undo and Redo exist, with snapshot history (`redoRef`, `applySnapshot`, `src/App.jsx:939, 3028`) [read]. | Fear of ruining a picture stops kids from trying. A visible "go back to here" makes it safe to experiment [judgment]. |
| 10 | **Step-by-step "draw it" guides** (draw a cat in 5 steps, each step shown faint underneath) | M | Drawing prompts and idea pages exist (`src/utils/drawingPrompts.js`, homepage "Draw this idea") [read]. | A guide gives a beginner a picture to be proud of on the first visit. It also makes a good daily item (see b1) [judgment]. |
| 11 | **Zoom shortcuts** (zoom to the area under the mouse, `0` to fit) | S | Wheel zoom around the cursor, zoom buttons, and `fitView` exist (`src/App.jsx:2319, 2557, 5187`) [read]. | Mostly done. Add keyboard shortcuts and tell people about them. Small detail work is easier zoomed in [judgment]. |
| 12 | Doodle-to-clip-art suggestions (AutoDraw style) | L | None. | AutoDraw guesses what you're drawing and offers clean clip art [web: Google]. It would need an AI model, cost, and moderation, and it swaps the child's drawing for someone else's. **Not recommended now** [judgment]. |

Notes for building:
- Tool 1 changes what a fill op means. Every place that replays a fill (peers, late joiners, film export, server checkpoints) must use the same sheet pixels. That probably needs a new fill op version that names the sheet, and the checkpoint renderer must load the sheet [read: `fill.js` header] [judgment]. That is why it is M, not S.
- Tools 2, 3, 6, and 7 only change what the painter's own screen sends. They send normal strokes and shapes, so the server, the room rules, and replays don't change [judgment].
- Public rooms are brush-only on purpose. Leave that rule alone. Tools 2 and 3 (Shift snap for brush lines) still help there.

---

## (b) Reasons to come back, ranked

| # | Driver | Effort | What exists now | Risks for a kids' site |
|---|--------|--------|-----------------|-------------------------|
| 1 | **A daily page all year**: "Today's page" on the home screen (a coloring page or a step guide), with a calendar of past days | M | Advent: 25 daily pages until Dec 25 (`docs/specs/advent.md`) [read]. The homepage daily prompt and "Today's theme" for sheets [read]. Happy Color's Daily section with a year calendar [web]. | Low. New content is the reason to come back, not pressure. Keep the AI page pipeline's two image reviews. Don't lock past days behind a timer for free users. |
| 2 | **Pick up where you left off**: the unfinished picture opens first, with "Keep going?" | S | The draft autosaves to IndexedDB (`DRAFT_IDB_KEY`, `src/App.jsx:326`) [read]. Jump back in on the home page and My studio (`JumpBackIn.jsx`) [read]. `KeepColoringVersion` [read]. | Low. Works without an account. Make it the first thing a returning visitor sees on the home page, with a thumbnail. |
| 3 | **A gentle "days I drew" sticker calendar** (each day you draw earns a sticker; missing a day costs nothing; no number to lose) | S to M | No streak feature found [read]. Play-money "drops" exist (`src/utils/economy.js`) [read]. | **Medium.** The UK Children's Code warns against nudges, and press reports name streaks as an example [web: ICO, Mobile World Live]. The FTC dropped its proposed push-notification ban but says it is still concerned about engagement tricks aimed at kids [web: Jones Day, Latham]. So: no "your streak will end!" messages, no lost progress, no push notifications. Duolingo found that some slack (Streak Freeze) keeps people going better than strict rules [web: Duolingo]. A calendar that only adds things is the kid-safe version. Any new localStorage key must go on the wipe lists in `accountDeletion.js` [read: AGENTS.md]. |
| 4 | **A weekly email to the parent** (opt-in): "Here's what your family drew this week", plus this week's events and the new pages | M | Resend is built and off: one welcome email and admin sends only (`docs/specs/email.md`) [read]. | **Medium.** Send only to the adult account owner who opted in, never to a child. One-click unsubscribe (CAN-SPAM). Disclose it on the Privacy page. No pictures of other people's children. This needs the same COPPA privacy notice that ads are waiting for. |
| 5 | **Switch on My sketchbook** | S (ops); the owner must run the paid check evaluation first | Built, off (`SKETCHBOOK_ENABLED`; public pages need the two-model check) [read: `docs/specs/sketchbook.md`]. | Medium. Keep pages private by default (already the design). A personal book of finished work is a reason to add one more page. |
| 6 | **Events and seasons**: a new themed jam every week or two, with `.ics` reminders | S (content) | Events calendar, event pages, the `EVENTS` room, and `.ics` feeds are live (`docs/specs/events.md`) [read]. | Low. The calendar is the reminder, so no notifications are needed. Plan a "January" season so the site doesn't go quiet after the advent calendar. |
| 7 | **Finished picture → postcard or print → share with family** | S | Art postcards, print, and sharing to X and Instagram exist [read: ROADMAP]. | Low. A printed page on the fridge brings families back [judgment]. Add a "Print it" button at the end of a coloring page. |
| 8 | **Collections**: "You colored 5 animal pages", earning drops or a badge | S | Drops and cosmetics exist [read]. | Low to medium. Reward finished pictures, not time spent. Never sell randomized rewards. |
| 9 | **Friends**: "Your friend added to your room" | M to L | Friend codes, rooms, and invites exist. Friend messages and the inbox are off until the AI check runs [read]. | High. Contact between children is the riskiest area. Keep it parent-run and keep the switches off for now. |

---

## (c) How each one ties to money

Facts first [read: `docs/specs/adsready.md`, ROADMAP]:
- Ads may show only on the `/live` watch page, `/news`, the desktop side column (off at launch), and the advent pages (`wip/ads-advent`, off until AdSense ids are set). Never on drawing screens. No ads for Jam Pass holders or visitors from the EU, UK, or Switzerland.
- **No ad can run until the legal lock passes**: operator details, the COPPA notice, Terms. The spec itself says ad views will be low and Jam Pass will earn more.
- Jam Pass ($2.99 a month, $15 a year) and gift passes are live with Stripe.

| Item | Ads | Jam Pass | Gifts |
|------|-----|----------|-------|
| a1 Tap-to-color | Indirect: more finished pages, more visits to the advent and daily pages that carry ads | Keep it free. Better results make the free site worth upgrading. | — |
| a2 Steady hand, a3 snapping, a6, a7 | Indirect | Keep free. Never paywall basic drawing tools for kids [judgment]. | — |
| a5 Stamps | — | Free starter set. **Extra stamp packs as a Jam Pass benefit** (a new benefit with no child purchase). | Seasonal packs make good gift hooks ("comes with the winter stickers") |
| a10 Step guides | One ad slot on a guide's landing page (not the drawing screen) once ads are legal | More guides for Jam Pass, or Buddy-made guides (Buddy is a Jam Pass feature) | — |
| b1 Daily page | **The best ad spot**: the daily page and its archive are content pages like the advent pages, not drawing screens | Full archive and AI "make your own page" for Jam Pass; today's page always free | — |
| b2 Resume, b3 calendar | Each return visit is another chance to see the ad pages | Free saves are capped at 10 boards; a child who comes back fills them. That is a fair upgrade moment for the parent (100 with Jam Pass) [read: ROADMAP]. Show the upgrade message to the grown-up, not the child. | — |
| b4 Parent email | No ads in the email | **The main place to tell parents about Jam Pass**, one short line, not every week | Holiday and birthday gift reminders to the parent |
| b5 Sketchbook | No ads (the spec rules out sketchbooks) | More pages or photo uploads for Jam Pass | "Give a year of sketchbook" |
| b6 Events | No ads on event pages (spec) | Private event rooms for Jam Pass families | Event-themed gift cards |
| b7 Postcards and print | — | Postcards are already a Jam Pass benefit [read] | A printed picture plus a gift code makes a family present |

Plain advice: **the money you can make this week comes from Jam Pass and gifts, not ads.** Use December (advent and gift season) to point grown-ups to gifts at the moments they're proud of their child's picture: after printing or sharing.

---

## (d) First sprint: three things for about a week

1. **Steady hand + Shift snapping** (a2 + the S part of a3). About 2 days. Painter-side only, so no server or replay changes. Add a small "No tablet?" hint the first time a mouse user draws. Check it at 375 px and on desktop; check the pen path and the shape previews still work.
2. **Tap-to-color on coloring sheets** (a1). About 3 days. First confirm in the app that Fill floods past the sheet lines today. Then add a fill op version that uses the sheet's pixels as walls, with a small built-in gap closing, and make the server checkpoint renderer and replays do the same. Keep public rooms brush-only.
3. **"Keep going" + "Today's page" on the home screen** (b2 + the start of b1). About 2 days. The unfinished draft first, with a thumbnail. Today's page after it: the advent door until Dec 25, then Today's theme sheet. This sets up the post-advent daily page for January.

Next, in this order: the sticker calendar (b3), symmetry for everyone (a4), then the parent email (b4) once the COPPA notice is ready.

How to know it worked, without new tracking [judgment]: count finished fills on sheets and saved boards per day in the server logs you already have, and compare "came back within 7 days" in Google Analytics before and after (GA is already disclosed; Google signals and ad personalization are off).

---

## Sources

- Krita brush smoothing (Stabilizer averages the last N points): https://docs.krita.org/pt_BR/_sources/reference_manual/tools/freehand_brush.rst.txt and https://imagy.app/how-to-use-line-smoothing-in-krita
- perfect-freehand (streamline, smoothing, simulated pressure): https://cdn.jsdelivr.net/gh/steveruizok/perfect-freehand@main/README.md
- Procreate QuickShape: https://help.procreate.com/procreate/handbook/guides/quickshape and https://help.procreate.com/procreate/handbook/interface-gestures/gestures
- Clip Studio Paint Fill, "Close gap" and reference layers: https://help.clip-studio.com/en-us/manual_en/420_fill/Fill_Tool.htm and https://tips.clip-studio.com/en-us/articles/591
- Toy Theater mirror drawing for kids: https://toytheater.com/twirl/
- Google AutoDraw: https://blog.google/technology/ai/fast-drawing-everyone/
- Happy Color (daily pictures, year calendar, ads plus remove-ads and premium): https://play.google.com/store/apps/eventdetails/4828933274205464050 , https://apptopia.com/google-play/app/com.pixel.art.coloring.color.number/about , https://apps.apple.com/us/app/id1407852246?l=en-us
- Duolingo streaks and Streak Freeze (company-reported): https://blog.duolingo.com/how-duolingo-streak-builds-habit , https://blog.duolingo.com/improving-the-streak , https://making.duolingo.com/how-streaks-keep-duolingo-learners-committed-to-their-language-goals
- UK Children's Code, standard 13 (nudge techniques): https://ico.org.uk/for-organisations/guide-to-data-protection/ico-codes-of-practice/age-appropriate-design-a-code-of-practice-for-online-services/13-nudge-techniques and press report naming streaks: https://www.mobileworldlive.com/europe/uk-plots-strict-rules-to-protect-children-online/
- FTC COPPA amendments 2025 (push-notification limit dropped, concern stays): https://jonesday.com/en/insights/2025/05/ftc-finalizes-amendments-to-coppa--rule and https://www.lw.com/en/insights/2025/05/ftc-publishes-updates-to-coppa-rule
- Repo: `ROADMAP.md`, `AGENTS.md`, `docs/specs/{pen,advent,sketchbook,email,events,gift,adsready,bots,buddy}.md`, `src/App.jsx`, `src/utils/{fill,penInput,shapes,symmetry,strokeBuffer,economy}.js`.
