# Pre-existing drawing bugs: one fix batch

## 1. Goal

Fix the older bugs that three independent testers found on 2026-11-24 while checking the shape-tool
fix (commits 04489a9 and ae114a7). None of them was caused by that work, and none is fixed yet. The
studio is the product's heart and the primary audience is on phones and tablets, so the touch bugs
matter most. Everything ships to production, which runs main at 06b3cfe (room paint bots, Messy Bots,
the homepage poster, the AI buddy and Connect are all merged; the buddy, messages and social handles
are switched off by env flags).

## 2. Rules that every fix must respect

- Anonymous-first: no fix may require sign-in or account config; test the unconfigured path.
- The document is 4000 x 2500 world px (8:5). The view is `{scale, tx, ty, rot}`; use `worldToScreen` /
  `screenToWorld` and the existing `applyView` / `paintShapePreview` machinery in `src/App.jsx`.
- Ops on the wire: draw ops `{kind:'draw', strokeId, points, settings, end}` (v3 settings carry `dab`,
  `seed`, `layerId`), shape ops `{kind:'shape', tool, start, end, opts}`. The server is an op relay that
  never rasterizes; persisted room fields need the four edits (loadRoom twice, saveRoomNow, getRoom).
  Bots live in `room.bots`; a stroke id starting with `bot-` is a bot's alone.
- Ink-only rooms (`inkOnlyRef`) refuse every tool but the brush; keep that true for any new op kind.
- Every new durable browser store goes into the wipe lists in `src/utils/accountDeletion.js`.
- Do not edit `server/messageGate.js`, `src/components/MessagesPage.jsx` or `messages-page.css`: a
  separate branch (wip/gate) owns them.
- Do not touch the homepage poster (`JamPoster.jsx`, `jam-poster.css`, `src/utils/poster*.js`).

## 3. Evidence

The testers' full reports, with reproductions, measurements and screenshots:

- `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/shape-testers.txt`
  (three JSON reports: verify:audit, verify:touch, verify:desktop; each defect has title, severity,
  repro, evidence and a suggested fix).
- Their scripts and logs: `.../scratchpad/pw/audit/`, `.../scratchpad/pw/touch/` (two-finger gestures
  are driven with CDP `Input.dispatchTouchEvent`; see `lib.mjs`, `interrupt.mjs`, `locked.mjs`,
  `hybrid.mjs`, `extras.mjs`), `.../scratchpad/pw/desktop/`. They targeted a server on port 8931, which
  you must NOT use: copy a script into your own folder and point it at a server on a port in your block.
- NEVER run `.../scratchpad/pw/live-shapes.mjs` or `live-fit.mjs`: they target the live site.
- The shape-alignment regression kit `.../scratchpad/pw/shapes-reference.mjs` (12 cases) must still pass
  after your changes (copy it, change its base URL).

## 4. Out of scope

- Shared undo (Undo is local to the person's own screen today; there is no per-stroke undo op). That is
  a design decision for the owner, not a bug fix here. Do not add an undo op.
- Friend messages and their filter.

## 10. Test plan

- Each fix gets an automated test where practical: a unit test under `test/` for pure logic, an
  integration test (`test/*.integration.mjs`, real server on an OS-assigned port, scratch DATA_DIR) for
  wire and history behaviour, and a Playwright script under `scripts/` (named `*-verify.mjs`, OS ports,
  never 8787/8090/8931) for pointer and layout behaviour. Name every new test in the handoff notes.
- Regressions to re-run before finishing each stage: `npm run lint`, `npm run build`,
  `node --check server.js`, the unit suite (all `test/*.test.mjs` except checkpoint-worker,
  featured-rooms, admin-remembered-auth, featured-source-erasure, plus `test/community-events.mjs`,
  `scripts/device-ownership-client.test.mjs`, `src/utils/penPath.test.mjs`, with
  `--experimental-vm-modules`), `test/room-bots.integration.mjs`, `test/messy-bots.integration.mjs`,
  `test/messy-bots-ui.integration.mjs`, `test/room-fidelity-phase1.integration.mjs`,
  `test/room-cold-raster.integration.mjs` (these two launch Google Chrome: keep TMPDIR short),
  `scripts/history-perf-verify.mjs`, `scripts/shutdown-verify.mjs`, and the copied shapes-reference kit.

## 11. Work breakdown

1. **Account-deletion wipe lists.** `src/utils/deviceIdentity.js` says the device key
   `drawesome:userkey:v1` is covered by the account-deletion wipe, but `src/utils/accountDeletion.js`
   does not list it; `drawesome:streak:v1`, `drawesome:profile:v1` and the replay v2 keys are missing
   too. Audit every `localStorage`, `sessionStorage` and IndexedDB key the client writes (grep `src/`
   for `drawesome:` and for IndexedDB names) against the wipe lists, add what is missing, and add a unit
   test that fails when a new `drawesome:` key appears in `src/` without being in a wipe list or in an
   explicit allowlist with a written reason (for example a key that holds no personal data and must
   survive, if any). Keep the anonymous path working: wiping the device key must not break the next
   anonymous visit (a fresh key is made).
2. **`rename_rejected`.** The server sends `{type:'rename_rejected', ...}` (server.js, near the rename
   handler) and nothing in `src/` handles it, so a refused rename is silent. Show its reason as a toast
   and keep the old name in the UI.
3. **Pinch leaves a dab and an undo step.** Every two-finger gesture started with the Brush (and the
   shape tools) leaves paint where the first finger landed plus an undo entry, and that paint reaches
   the room. When a second finger arrives within the pinch window, the first finger's stroke must leave
   nothing: no pixels, no undo step, no op on the wire (or a retraction that every peer and the stored
   history honour). Look at `discardTouchStroke` and how strokes are flushed to the wire; the cleanest
   fix may be to hold back the first touch's wire flush and its history push until the gesture is known
   to be a stroke (moved far enough, or a short time passed with no second finger).
4. **Two fingers never become a pinch when the first finger did not start a stroke.** With Fill, with
   the pen path tool, and for a guest in a locked room, each finger acts as its own tap (Fill fills
   twice). Make two fingers a pinch/zoom in every tool and room state; on touch, Fill should commit on a
   single-finger tap release, not on touch-down.
5. **Orientation flip mid-drag** stretches the old preview until the finger moves: repaint through the
   view on resize (the follow-up in ae114a7 did this for other layout changes).
6. **Catch-up items:** the pen path rubber band after a wheel pan, and the shape preview thickness after
   `[` or `]` mid-drag, only update when the pointer next moves. Repaint at once.
7. **Fill is never sent to the room.** A fill is local only: friends never see it, live or after a
   reload, and it is gone from the stored history. Add a fill op (for example
   `{kind:'fill', x, y, color, opacity, tolerance, layerId, v:1}` in document space) that is sent,
   validated and stored by the server like the other op kinds, applied by peers and late joiners in
   order (flood fill runs on each client's own raster of the same history, so results match), refused in
   ink-only rooms, counted and capped like other ops, handled by every replay path (the studio's history
   replay, `src/utils/opReplay.js`, the spectator `LiveRoomCanvas`, `RoomWatch`, timelapse/replay
   export, the checkpoint/cold-raster renderer if it replays ops) and by moderation tools that hide or
   remove ops. Paint bots must treat a fill as paint (the occupancy grid: a fill's area is unknown to
   the server, so mark the grid blind or full for that layer region as `server/botCanvas.js` already
   does for ops it cannot bound, and keep the never-over-paint rule). Old cached client bundles that do
   not know the op kind must not crash. Test with two browsers and a late joiner.
8. **Replay, timelapse, GIF, MP4 and thumbnails are composed at 4:3.** The replay player, GIF and the
   shared MP4 are composed at 480 x 360 from the 8:5 document, so everything is stretched about 20%
   taller; quick-save previews and Paint Space thumbnails have the same stale 4:3 size. Compose at the
   document's 8:5 aspect (for example 480 x 300 or 640 x 400) everywhere, or letterbox without
   stretching; check every consumer of those images (gallery cards, Paint Space, share sheets, the Wall)
   still lays out correctly.
9. **Spectator view** (`/live/CODE`, `LiveRoomCanvas`) freezes its crop at connect time: art drawn later
   outside the crop is never shown, and symmetry copies are ignored. Let the crop follow the content (grow
   to include new art, with a gentle transition) and draw symmetry copies the way the studio does.
10. **First view not re-centred** when the canvas box changes after mount (25 px off in a private room at
    1280 x 800, more once the film strip appears): re-fit the first view on layout changes until the
    person pans or zooms.
11. **Image import lands outside the document** when the middle of the view is over the table: place it on
    the visible part of the page (clamp to the page), so something always appears.
12. **On portrait phones the pen path bar covers part of the zoom control**: move it so both are usable.
13. **Line, Rectangle and Ellipse ignore the room's symmetry**: draw the mirrored / quad / radial copies
    like brush strokes do, locally, for peers and in every replay path (the shape op must carry what the
    copies need, the same way draw ops carry their symmetry).
14. **A plain tap with Line or Ellipse leaves a 133-pixel dot and with Rectangle nothing visible, but each
    adds an undo step**: a zero-length shape must add nothing (no pixels, no undo step, no op).
15. **Public copy that does not match the code:** `src/components/SafetyPage.jsx` (hosts card) says a guest
    host's role "can pass to another painter when the guest host leaves"; in `server.js` it passes at the
    next join. Make the sentence match the code. Check `ParentsPage.jsx` classroom step 3 for the same
    claim.
