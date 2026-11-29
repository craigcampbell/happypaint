// Every durable browser store the client writes, and how account deletion
// clears it. Pure data (no imports) so test/account-wipe-lists.test.mjs can load
// it in Node and fail when a new key appears in src/ without being listed here.
//
// Adding a store? Put its key in one of the wipe lists below. Only a key that
// holds nothing about the person (or is the deletion receipt itself) may go in
// KEPT_STORAGE_KEYS, and it needs a written reason.

// localStorage keys removed one by one.
export const LOCAL_STORAGE_KEYS = [
  "happypaint:draft:v3",
  "happypaint:gallery:v2",
  "happypaint:studio-pass:v1",
  "happypaint:paintspace:v1",
  "happypaint:economy:v1",
  "happypaint:ai-consent:v1",
  "happypaint:ai-generations:v1",
  "happypaint:ai-moderation-actions:v1",
  "happypaint:brush-packs:v1",
  "happypaint:asset-moderation-queue:v1",
  "happypaint:asset-moderation-actions:v1",
  "happypaint:asset-uses:v1",
  "happypaint:event-profile:v1",
  "happypaint:event-votes:v1",
  "happypaint:social-profile:v1",
  "happypaint:social-sessions:v1",
  "happypaint:welcomed:v1",
  "happypaint:recent-rooms:v1",
  "happypaint:jump-back-in:v1", // per account (a one-way tag), whether it had rooms last time (components/JumpBackIn)
  "happypaint:notifications:v1",
  "happypaint:studio-rail:v1", // desktop tool-rail open/closed preference
  "happypaint:pen-pressure:v1", // learned stylus pressure ceiling (utils/penInput)
  "happypaint:input-prefs:v1", // handedness + pen-only touch mode (utils/inputPrefs)
  "drawesome:age-attestation:v1", // signup age/parent attestation
  "drawesome:guestbook:v1", // unsaved (guest) sketchbook save token (utils/guestSketchbook)
  // The device key (utils/deviceIdentity): owns the device gallery, guest books
  // and Wall posts. The next visit mints a fresh one, so anonymous painting keeps
  // working after the wipe.
  "drawesome:userkey:v1",
  "drawesome:advent:v1", // opened advent doors + snow on/off (utils/adventLocal)
  "drawesome:streak:v1", // drawing-streak days (App.jsx)
  "drawesome:profile:v1", // painter name + colour (App.jsx)
  // PocketBase SDK's own sign-in record. signOut() clears it too; listing it
  // here keeps the wipe total if sign-out fails.
  "pocketbase_auth",
];

// localStorage keys removed by prefix, for keys with a dynamic suffix.
export const LOCAL_STORAGE_PREFIXES = [
  "happypaint:draft:v3", // per-room draft fallbacks (happypaint:draft:v3:<ROOM>)
  "drawesome:art-migrated:", // one-time gallery migration flag, named after the device key
];

// IndexedDB "kv" store keys deleted one by one.
export const IDB_KV_KEYS = [
  "gallery:v2",
  "paintspace:v1",
  "economy:v1",
  "ai-consent:v1",
  "replay:v1:current",
];

// IndexedDB "kv" store keys deleted by prefix.
export const IDB_KV_PREFIXES = [
  "replay:v2:", // per-room timelapse snapshots (replay:v2:<ROOM>) and their index
];

// IndexedDB object stores cleared whole. Drafts are keyed per room
// (draft:v4:<ROOM>) plus a legacy un-suffixed key.
export const IDB_CLEARED_STORES = ["drafts"];

// Keys deliberately left in place, each with the reason. Nothing here may hold
// the person's drawings, names, choices or identifiers.
export const KEPT_STORAGE_KEYS = {
  "happypaint:account-deletion:v1":
    "The deletion receipt itself: written just before the wipe so the person keeps proof their request was filed.",
  "drawesome:adminsession:v1":
    "sessionStorage, admin console only: a moderator's four-hour console token for this tab, never a child account's data; it ends with the tab and the console has its own sign-out.",
  "drawesome:adminlogout:v1":
    "sessionStorage, admin console only: a pending-logout marker for the moderator console in this tab; holds no account data.",
  "drawesome:adminkey:v1":
    "Legacy admin console key: never written any more, only removed by utils/adminAuth on load.",
  "drawesome:ads-off:v1":
    "sessionStorage: '1' when AdSense placed an ad of its own in this tab (utils/adRuntime tripwire), so no ad script loads again until the tab closes; holds nothing about the person.",
};
