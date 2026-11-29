# The October 2026 ink event, taken down (2026-11-29)

Owner, 2026-11-29: "let's take down all the inktober stuff." The event ran through
October 2026 and its name is a third-party mark. Goal: no visitor meets the name
anywhere, nobody's art or account data is lost, and an owner can still reach the
art they made in October. Branch `wip/no-inktober`.

## What visitors no longer see
- The event page (`/inktober`), its homepage and gallery book strips, the Explore
  and footer links, the Explore topic, the community invitation (events page,
  homepage "Open invitations", `/api/community-events`), the events-calendar draft
  and its link-out path, the news entry's wording, the page's SEO metadata (server
  `PAGE_META`, `src/data/discoverySeo.js`, `src/data/legacyPageMeta.js`), the
  Curator link choice and the server-rendered landing footer link.
- The studio: the share sheet's event card theme and its style toggle, the
  timelapse export border and prompt caption, the "Join the event" studio opt-in
  (create form and settings), the room banner and start-your-own buttons, the
  shared room's "start a sketchbook" strip, the ink-only rule for opted-in studios
  and sketchbook pages, the vote denial and the event state in the handshake.
- The wall: new posts are never stamped with the event; the tag the server put on
  October posts stays stored but is not shown, counted, searchable or offered as a
  chip (`RETIRED_TAG` in server.js), and the retired event id reads as no event in
  the public post view. Public studio cards and chips hide the same tag (owners
  still see their own tags in their settings).
- Curator: stored copy that names the event or links to its page reads as that
  page's default (palette and art kept), so no stored edit can show it.

## Addresses (301, permanent)
| Old address | Goes to |
| --- | --- |
| `/inktober`, `/inktober/*` (any case) | `/gallery` |
| `/sketchbook` (the old start page) | `/me` (My studio, where the October sketchbook is) |
| `/draw`, `/gallery`, `/studios`, `/wall` with `?event=inktober-2026` | the same page, no filter |
| `/events/inktober`, `/events/inktober-2026` | `/events` |
| `/join/INKTOBER`, `/live/INKTOBER` | `/rooms` |

The client router does the same for an in-app hop from a page opened before the
change. `/api/inktober` is gone (404). A book's reader `/sketchbook/<id>` and its
invitation links `/sketchbook/invite/<token>` stay: that is someone's art.

## What is kept
- Every October sketchbook (account and guest), every page room and its art.
  New books, guest starts and new pages are closed (410), everything else works
  (docs/SKETCHBOOKS-CONTRACT.md, top section). Owners reach their book from My
  studio ("Your October sketchbook"), from the personal sketchbook cover card
  ("See my October 2026 sketchbook") and from each page's studio banner.
- The shared ink room's mural (`INKTOBER`): kept on disk, protected like every
  retired room (never swept, never wiped by members; moderators can still open
  it through `/watch`), but closed: joins are refused (`room_blocked
  room_closed`) and it is left out of "Rooms you've been in" and of a device's
  recent rooms. Its code is the event's name, so it cannot open without showing
  it. Reopen by removing the code from `CLOSED_ROOM_CODES` (server.js) and
  `src/utils/closedRooms.js`.
- Wall posts from October (with their stored event and tag), studio opt-in flags
  and stored event ids, as data. `server/inktober.js` and
  `src/data/inktober2026.json` stay server-side (not in the client bundle) so
  stored books keep their meaning.
- Account deletion: the only event-era client store, the device's unsaved book
  record (`drawesome:guestbook:v1`), is still used and still on the wipe lists.

## Not changed
- Words people typed themselves (titles, descriptions, book titles, chat) are not
  rewritten.
- The existing 120-day retention of event-stamped wall posts
  (`WALL_EVENT_RETENTION_DAYS`) still applies to October's posts.

## Checks
`node scripts/no-inktober-verify.mjs` (after `npm run build`) serves the build with
event-era data on disk and fails on the word anywhere visible or in metadata at 375
and 1280 wide (pages, nav sheet and dropdowns, footer, share sheet), in the sitemap,
robots.txt, the calendar feed and the public APIs, and checks every move above.
`node --test test/october-sketchbooks.integration.mjs` covers the kept books and
the closed room.
