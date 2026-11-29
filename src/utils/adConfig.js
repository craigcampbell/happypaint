// The AdSense ids baked in at build time (VITE_ADSENSE_*; docs/ADS_SETUP.md).
// Empty = no ad script, no ad request and no ad box anywhere. Kept apart from
// adRuntime.js so a page can ask "are ads configured?" without loading the
// ad code itself.
const raw = (value) => String(value || "").trim();
// AdSense writes the client id as "ca-pub-<16 digits>"; a bare "pub-<16 digits>" is accepted too.
const client = raw(import.meta.env.VITE_ADSENSE_CLIENT).replace(/^pub-/, "ca-pub-");
export const ADSENSE_CLIENT = /^ca-pub-\d{16}$/.test(client) ? client : "";
const slot = (value) => (ADSENSE_CLIENT && /^\d{6,20}$/.test(raw(value)) ? raw(value) : "");
export const ADSENSE_SLOT_ROOM = slot(import.meta.env.VITE_ADSENSE_SLOT_ROOM);
export const ADSENSE_SLOT_SITE = slot(import.meta.env.VITE_ADSENSE_SLOT_SITE);
// The site unit (the advent pages, My studio) needs both the client and its slot.
export const SITE_ADS_CONFIGURED = Boolean(ADSENSE_CLIENT && ADSENSE_SLOT_SITE);
