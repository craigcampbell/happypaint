# Paint mixing that stays colorful, deploy B: release record (2026-11-28)

Spec: `docs/specs/brushmix.md` (section 11, steps 6 and 7). Deploy A (the engine that understands
`mixModel: "vivid"`) has been live since 2026-11-26 12:13 UTC. Deploy B goes out no earlier than
2026-11-28 12:13 UTC, at least 48 hours later, so tabs opened before deploy A are rare.

**Status when this record was written (2026-11-26, branch `wip/brushmix-b`): built and verified, not
merged and not deployed.** The person who deploys adds the merge commit, the image and the time below.

## What ships

- The seven mixing presets (Paint, Gouache, Watercolor, Wet Wash, Oil, Palette Knife, Acrylic) write
  `mixModel: "vivid"` for new strokes; the room paint bots' `BOT_DABS.paint` does too. Every stroke
  saved before keeps its own `"km"` dab and looks exactly as it did.
- The What's new entry `paint-mixing`, which names only Paint, Oil, Acrylic, Gouache and the Palette
  Knife (spec 12.1). Watercolor, Wet Wash and Smudge still go gray in many-stroke cases; they are a
  separate follow-up and are not claimed here.
- Docs: the pigment bullet in `ARCHITECTURE.md`, the "Paint mixing" credits in `ASSET_CREDITS.md`, the
  `brushes.js` header comment, and a rollback note in `RUNNING.md`.
- Brush lab: the vivid scrub cost gate is relative to km's scrub cost in the same run (spec section 8).

## Verified on the branch (Linux, Node 22.17, headless Chromium 149, software raster)

- Unit tests: `test/paint-mix.test.mjs` (the seven presets write vivid, every other brush has no
  mixModel), `test/bot-doodles.test.mjs`, `test/bot-canvas.test.mjs`, `test/room-bots-pure.test.mjs`,
  `test/pigment.test.mjs`, `test/checkpoint-version.test.mjs`, `test/checkpoint-worker.test.mjs`.
- `test/brushmix-parity.integration.mjs`: wet Oil and dry Palette Knife strokes hash the same on the
  painter's screen, a live peer and the peer after a reload; the peer receives `"vivid"` ops.
- Full brush lab: every pre-existing golden group unchanged, `v3-vivid` PASS, mixing, vivid, smudge,
  determinism and mixPrefetch gates pass.
- Phone UI (375 px, signed out), six red/blue strokes back and forth, gray pixel share before
  (main) and after: Oil 72 % to 2 %, Palette Knife 67 % to 3 %, Paint 28 % to 5 %, Paint in a
  fun-mode private room 95 % to 4 %.

## Rollback

Never roll back to an image older than deploy A (built before 2026-11-26 12:13 UTC, for example
`pre-brushmix-a-20261126T121327Z`): it shows vivid strokes unmixed until rolled forward. To undo the
look, ship the presets back to `"km"` instead (spec 6.2, `RUNNING.md`).

## Deploy (to be filled in at deploy time)

- Merge commit:
- Image:
- Live at:
