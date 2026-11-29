// Happy Paint, realtime multiplayer + static host (single process).
//
// In production this serves the built `dist/` SPA AND a WebSocket relay on the
// same port, so a single Cloudflare tunnel route (drawesome.art -> localhost)
// covers both the page load and the live drawing socket.
//
// The relay is deliberately op-agnostic: clients send small "op" messages
// (incremental brush points, shapes, text) that the server stores per-room and
// rebroadcasts to everyone else. Late joiners get the stored op history replayed
// so they see the shared canvas as it stands. Cursors and chat are relayed but
// not stored.

import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, rmSync, renameSync, readdirSync, appendFileSync, statSync, openSync, readSync, closeSync, promises as fsp } from 'fs';
import { randomBytes, randomInt, createHash, createHmac, timingSafeEqual } from 'crypto';
import { isIP } from 'net';
import { promises as dnsPromises } from 'dns';
import { monitorEventLoopDelay, performance } from 'perf_hooks';
import { buildGzippedHistoryFrame } from './server/historyFrame.js';
import { createCatchup } from './server/catchup.js';
import { createPresence, KIND_PAGE, KIND_PAINT, KIND_WATCH, F_VIEWS, F_JOINS, F_STROKES, F_CHATS } from './server/presence.js';
import { createContactInbox } from './server/contactInbox.js';
import { createEmail } from './server/email.js';
import { createAdminAuth } from './server/adminAuth.js';
import { createCheckpointService } from './server/checkpoints.js';
import { verifyAccessToken, pocketbaseConfigured, forgetProfileTokens, onVerifiedRecord, lookupSignInProviders } from './server/pocketbaseAuth.js';
import { createBilling } from './server/billing.js';
import { siteAdEligibility } from './server/adEligibility.js';
import { createCreditPacks } from './server/creditPacks.js';
import { createGiftStore } from './server/giftStore.js';
import { createGiftPass } from './server/giftPass.js';
import { createAiColoringStore } from './server/aiColoringStore.js';
import { DEFAULT_COLORING_MODEL, reserveMicroUsdFor, secondReviewModelFrom } from './server/aiColoringModels.js';
import { createColoringCreditsStore, createColoringUsage, creditCheckStatus, dailyCeilingMicroUsd } from './server/coloringCredits.js';
import { checkColoringPrompt } from './server/coloringPromptRules.js';
import { createAiBuddy } from './server/aiBuddy.js';
import { botOpsIn, botBlockReason } from './server/roomBots.js';
import { isSkinLikeHex } from './server/botDoodles.js';
import { AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION, getColoringRecipe } from './src/data/aiColoring.js';
import { createEconomy } from './server/economy.js';
import { scan } from './server/moderation/textFilter.js';
import { digestChat, summarizeReports, userRisk, riskBand } from './server/moderation/console.js';
import { pickWordChoices } from './server/gameWords.js';
import { dailyChallenge } from './server/dailyChallenges.js';
import { COMMUNITY_EVENTS, getCommunityEvent } from './src/data/communityEvents.js';
import { getDiscoverySeo, getPageSeo, DISCOVERY_PATHS } from './src/data/discoverySeo.js';
import { renderDiscoveryLanding } from './server/discoverySeo.js';
import { renderNewsLanding } from './server/newsSeo.js';
import { NEWS_META } from './src/data/news.js';
import { createBoards } from './server/boards.js';
import { createRecentRooms } from './server/recentRooms.js';
import { applyPosterSwitch } from './server/posterSwitch.js';
import { drawingPrompts } from './server/drawingPrompts.js';
import { createCurator } from './server/curator.js';
import { createFeaturedRooms } from './server/featuredRooms.js';
import { createFriends, registerFriends } from './server/friends.js';
import { createMessages, registerMessages, scrubMessageReports, expireMessageReports } from './server/messages.js';
import { registerMySketchbook } from './server/mySketchbookRoutes.js';
import { createMySketchbookStore } from './server/mySketchbookStore.js';
import { createMySketchbookCheck } from './server/mySketchbookCheck.js';
import { evidenceJpeg, jpegCopy } from './server/mySketchbookImages.js';
import { istUrl, parseIstQuery } from './src/utils/istUrl.js';
import { maskFriendCodes, maskGiftCodes } from './server/messageGate.js';
import { createChatGate } from './server/chatGate.js';
import { createChatCoolOffs, CHAT_COOL_OFF_MS } from './server/chatCoolOffs.js';
import { createChatPipeline, maskPrivateCodes, chatAuthorKey, chatMentionNames, chatRefusalCategory, isSelfHarmConcern, scrubChatReports, expireChatReports, redactRoomChatAuthor } from './server/chatPipeline.js';
import { createAutoReports, HELD_REPORT_RETRY_MS } from './server/autoReports.js';
import { createChatCheck, chatCheckAuditField } from './server/chatCheck.js';
import { createLegalHolds, registerLegalHolds } from './server/legalHolds.js';
import { createInbox, registerInbox } from './server/inbox.js';
import { sweepChatLogDir } from './server/chatLogRetention.js';
import { CHAT_NOTICE_ON, CHAT_CAPS, CHAT_PERSONAL_LIMITS, CHAT_OLD_BUNDLE_JOIN_LINE, CHAT_OLD_BUNDLE_GIVEN_BACK_LINE, CHAT_REFUSED_COPY, CHAT_SUPPORT_NOTE, CHAT_SUPPORT_LINK, chatHostLabel, chatPausedReason, isChatClientId } from './src/data/chatCheck.js';
import { createEventCalendar, eventsRoomCodeFree, clockFromFile } from './server/eventCalendar.js';
import { ADVENT_PAGE_META, createAdvent } from './server/advent.js';
import { loadAdventContent } from './server/adventPrompts.js';
import { CALENDAR_ROOMS } from './src/data/eventCalendar.js';
import { checkEventText, setGiftCodesLive } from './server/eventText.js';
import { createPlannedEvents } from './server/plannedEvents.js';
import { registerWallCard } from './server/wallCard.js';
import { INKTOBER_ROOM, INKTOBER_EVENT, inktoberState, inkDrawSettingsAllowed, INK_BRUSHES } from './server/inktober.js';
import {
  ARTIST_AUDIENCE, ARTIST_VIEWER_ALLOWLIST, ARTIST_MANAGE_HOST_ONLY,
  isArtistRoom, defaultGallery, normalizeGallery, normalizePainters,
  validateArtistFields, canPaintIn, roomProfileFor, galleryCard, galleryMatches,
} from './server/artistRooms.js';
import {
  SKETCHBOOK_EVENT, SKETCHBOOK_MAX_ARTISTS, SKETCHBOOK_MAX_PAGES,
  SKETCHBOOK_MAX_ACTIVE_INVITES, SKETCHBOOK_TITLE_MAX, SKETCHBOOK_GUEST_MAX_EMPTY_MS,
  mintBookId, mintInviteToken, hashInviteToken, mintClaimToken, hashClaimToken,
  normalizeSketchbookRef, normalizeBook, promptForDay,
  isBookOwner, isBookArtist, bookHasCapacity,
  isGuestBook, guestOwnsBook, guestBookMatchesClaim,
  bookPublicView, bookGalleryEligible, bookGalleryCard,
} from './server/sketchbooks.js';
import { questMissions, questSetFor } from './server/questDeck.js';
import { defaultStorybook, storybookPrompt } from './server/storybookPrompts.js';
import { createRoomBots, normalizeBotPrefs, peopleOpCount, noteTrimmedOps, dropCrashedRoundOps, splitBotOps, soloGuestDoor } from './server/roomBots.js';
import { createSiteSettings } from './server/siteSettings.js';
import { isBotStrokeId, isReservedBotName } from './src/utils/botIdentity.js';
import { FILL_RATE_SERVER, createFillBudget, fillBudgetVerdict, normalizeFillOp } from './src/utils/fill.js';
import { fillDependents, fillDependentsAfter } from './server/fillDeps.js';
import { createFillLedger } from './server/fillLedger.js';
import { filterColoringIndex, isHiddenSheetPath } from './server/coloringHidden.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Minimal .env loader (no dependency) so the same repo-root .env that Vite reads
// at build time also configures the server at runtime, e.g. SUPABASE_URL /
// SUPABASE_ANON_KEY for sign-in identity. Only fills vars not already set in the
// real process environment, so launch-env always wins.
(function loadDotEnv() {
  try {
    const txt = readFileSync(join(__dirname, '.env'), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || line.trim().startsWith('#')) continue;
      let val = m[2];
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
    }
  } catch {
    // No .env file, perfectly fine; the app runs fully local/anonymous.
  }
})();

const PORT = Number(process.env.PORT || 8787);
const MAX_HISTORY = Number(process.env.MAX_HISTORY || 20000);
// Public rooms are the ones that go viral AND they wipe every 3 days anyway, so
// they carry a lower op cap than private rooms: every O(history) path (join
// payload, RAM, client replay, boot parse) scales with this number.
const MAX_PUBLIC_HISTORY = Math.min(MAX_HISTORY, Number(process.env.MAX_PUBLIC_HISTORY || 12000));
// Per-socket draw-op token bucket. The size caps below bound how BIG an op is;
// this bounds how MANY. A real client sends ~7 batches/s per stroke (150ms
// flush) plus end markers, so 30/s sustained with a 120 burst never touches a
// human, it only stops a scripted socket from filling a room's history.
const OP_RATE_PER_SEC = Number(process.env.OP_RATE_PER_SEC || 30);
const OP_RATE_BURST = Number(process.env.OP_RATE_BURST || 120);
// Join catch-up cache: rooms past HISTORY_CACHE_MIN_OPS keep ONE gzipped
// history frame that every joiner shares; only the ops newer than it (the
// "tail") are serialized per join. The frame is rebuilt once the tail passes
// HISTORY_CACHE_TAIL_MAX, so a cap-full room costs one stringify+gzip per
// ~400 ops instead of one per joiner.
const HISTORY_CACHE_MIN_OPS = Number(process.env.HISTORY_CACHE_MIN_OPS || 200);
const HISTORY_CACHE_TAIL_MAX = Number(process.env.HISTORY_CACHE_TAIL_MAX || 400);
// Frame rebuilds are sliced: the stringify yields to the event loop whenever a
// slice exceeds this budget, so a cold rebuild of a cap-full room no longer
// stalls every room on the box for up to ~1.8s (see server/historyFrame.js).
const HISTORY_CACHE_BUILD_BUDGET_MS = Number(process.env.HISTORY_CACHE_BUILD_BUDGET_MS || 8);
// Rebuild the shared frame PROACTIVELY once this many ops have landed past the
// cached frame, so the next joiner finds a warm cache instead of awaiting a
// cold rebuild. 0 disables (join-time lazy rebuild only).
const HISTORY_CACHE_PREBUILD_TAIL = Number(process.env.HISTORY_CACHE_PREBUILD_TAIL || 200);
// Scene histories (animation joins / scene_fetch / modwatch) share the same
// gzipped-frame treatment: one frame per scene, one in-flight build, warm
// fetches served by binary-search tail. Bounded per room (entries + bytes,
// LRU). SCENE_CACHE_MIN_OPS keeps tiny scenes on the plain text path.
const SCENE_CACHE_MIN_OPS = Number(process.env.SCENE_CACHE_MIN_OPS || 200);
const SCENE_CACHE_MAX_ENTRIES = Number(process.env.SCENE_CACHE_MAX_ENTRIES || 8);
const SCENE_CACHE_MAX_BYTES = Number(process.env.SCENE_CACHE_MAX_BYTES || 32 * 1024 * 1024);
// While a join/scene-fetch catch-up is in flight, canvas/structure broadcasts
// to that socket queue up (see server/catchup.js). The queue is bounded; on
// overflow the socket is bounced (1013) so the client resyncs from durable
// history rather than silently losing ops. Sized so a legitimately busy room
// mid-join never trips it.
const CATCHUP_QUEUE_MAX_MESSAGES = Number(process.env.CATCHUP_QUEUE_MAX_MESSAGES || 2048);
const CATCHUP_QUEUE_MAX_BYTES = Number(process.env.CATCHUP_QUEUE_MAX_BYTES || 16 * 1024 * 1024);
// Bounded OUTGOING queues (independent of the catch-up gate): a stalled or
// slow consumer must never grow ws.bufferedAmount without bound. Once a
// socket's send buffer passes the soft limit, DURABLE traffic (ops, history,
// structure, chat) queues per-socket, bounded; overflow bounces the socket
// with 1013 so the client resyncs from durable history rather than losing
// messages silently. EPHEMERAL traffic (cursors, presence pips, hype, a Messy
// Bots round's progress ticks) may simply drop under backpressure: the next
// one supersedes it anyway.
const WS_SEND_SOFT_LIMIT_BYTES = Number(process.env.WS_SEND_SOFT_LIMIT_BYTES || 1024 * 1024);
const WS_SEND_QUEUE_MAX_MESSAGES = Number(process.env.WS_SEND_QUEUE_MAX_MESSAGES || 2048);
const WS_SEND_QUEUE_MAX_BYTES = Number(process.env.WS_SEND_QUEUE_MAX_BYTES || 32 * 1024 * 1024);
const EPHEMERAL_BROADCAST_TYPES = new Set(['cursor', 'frame_presence', 'hype', 'messy_tick']);
// Per-member scene_fetch token window: normal paging/resync/export bursts fit
// easily; a scripted socket churning scenes to force rebuilds does not.
const SCENE_FETCH_MAX = Number(process.env.SCENE_FETCH_MAX || 24);
const SCENE_FETCH_WINDOW_MS = Number(process.env.SCENE_FETCH_WINDOW_MS || 10_000);
const SPECTATOR_HISTORY_OPS = 1500; // newest ops a read-only homepage viewer gets
// Append-only persistence: draw ops append to `.rooms/<CODE>.ops.jsonl`; the
// full room JSON is rewritten (and the log truncated) only when non-op state
// changes or the log passes this many ops.
const OPLOG_COMPACT_OPS = Number(process.env.OPLOG_COMPACT_OPS || 2000);
const MAX_ROOM_USERS = Number(process.env.MAX_ROOM_USERS || 30);
const MAX_SPECTATORS = Number(process.env.MAX_SPECTATORS || 40); // read-only homepage viewers per public room
// Admin moderator watchers per room (see the modwatch join path) and how long a
// modwatch socket may sit unauthenticated before the server hangs up.
const MAX_MOD_WATCHERS = Number(process.env.MAX_MOD_WATCHERS || 4);
const MOD_WATCH_AUTH_MS = 5_000;
// Frames a joining socket may have queued while its join is still in flight
// (first-frame auth wait + token validation); replayed in order once the real
// handler is attached. Anything past the budget is dropped, as it always was.
const MAX_EARLY_FRAMES = 8;
const MAX_EARLY_FRAME_BYTES = 64 * 1024;
const KICK_BAN_MS = Number(process.env.KICK_BAN_MS || 15 * 60 * 1000); // how long a kicked signed-in user is blocked from rejoining
// Are accounts usable on this deployment? Private rooms are account-only (see
// the WS join gate), but that rule must NOT apply where nobody can sign in: the
// app has to keep working fully with the cloud unset, which is the repo's golden
// rule. The test is the SERVER's own view of PocketBase (PB_URL), not the
// browser's VITE_PB_URL, if the server can't verify a token, requiring an
// account would lock a room nobody could open.
const ACCOUNTS_CONFIGURED = pocketbaseConfigured();
// Connect: friend messages and social handles. Both need accounts and both stay
// off unless the deployment sets them to exactly "true" (.env.example).
const FRIEND_MESSAGES_ENABLED = ACCOUNTS_CONFIGURED && process.env.FRIEND_MESSAGES_ENABLED === 'true';
const SOCIAL_HANDLES_ENABLED = ACCOUNTS_CONFIGURED && process.env.SOCIAL_HANDLES_ENABLED === 'true';
// My sketchbook (docs/specs/sketchbook.md): personal books at /ist?=<handle>. Off unless
// exactly "true"; owning one also needs accounts, and public pages need the check key.
const MY_SKETCHBOOK_ENABLED = process.env.SKETCHBOOK_ENABLED === 'true';
const envPositive = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 && process.env[name] !== '' ? n : fallback;
};
// The account inbox at /inbox (chat spec 5.10): needs accounts, off unless exactly "true".
const INBOX_ENABLED = ACCOUNTS_CONFIGURED && process.env.INBOX_ENABLED === 'true';
// Chat checks (docs/specs/chat.md 5.4). The chat gate runs in every room when
// CHAT_GATE_ENABLED is exactly "true" (the strict filters); otherwise today's word
// filter, unchanged (the `legacy` state). Works without accounts. The AI check
// (server/chatCheck.js) runs whenever its dedicated key is set, and the key forces
// the gate on, CHAT_CHECK_ENABLED=false included, so the operator's outage switch
// falls back to the strict filters, never to today's word filter (D6).
const CHAT_GATE_FLAG = process.env.CHAT_GATE_ENABLED === 'true';
const CHAT_CHECK_KEY_SET = Boolean((process.env.CHAT_CHECK_OPENROUTER_API_KEY || '').trim());
const CHAT_GATE_ON = CHAT_GATE_FLAG || CHAT_CHECK_KEY_SET;
// Codes of private rooms, for the code mask in public chat (notePrivateCode, spec 5.9).
const privateRoomCodes = new Set();
const MAX_WATCHERS = Number(process.env.MAX_WATCHERS || 2); // elected in-browser NSFW watchers per public room
const WATCH_INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS || 8000); // min ms between watcher samples
const WATCH_MAX_DIM = Number(process.env.WATCH_MAX_DIM || 256); // longest snapshot edge the watcher downscales to
const FLAG_WINDOW_MS = Number(process.env.FLAG_WINDOW_MS || 30_000); // corroboration window for moderation flags

// Rendered-snapshot catch-up: late joiners load a client-rendered PNG of the
// mural plus only the ops drawn SINCE it, instead of replaying the whole
// history. Snapshots only apply to single-frame rooms (animation rooms page by
// scene). A room becomes snapshot-worthy past SNAPSHOT_MIN_OPS; it's refreshed
// when the op counter has advanced SNAPSHOT_STALE_OPS past the stored snapshot.
// Experimental until snapshots are built from an authoritative frozen op list:
// a live client canvas can include unacknowledged local strokes or advance past
// its watermark while encoding. Keep the normal history replay as the default.
const CLIENT_SNAPSHOTS_ENABLED = process.env.ENABLE_CLIENT_SNAPSHOTS === '1';
const SNAPSHOT_MIN_OPS = Number(process.env.SNAPSHOT_MIN_OPS || 1500);
const SNAPSHOT_STALE_OPS = Number(process.env.SNAPSHOT_STALE_OPS || 800);
const SNAPSHOT_MAX_CHARS = 14 * 1024 * 1024; // dataURL cap, under the 16MB ws maxPayload
const SNAPSHOT_REQUEST_COOLDOWN_MS = Number(process.env.SNAPSHOT_REQUEST_COOLDOWN_MS || 60_000);
const SNAPSHOT_REQUEST_TTL_MS = 30_000;

// Trusted single-frame checkpoints (phase 3, CHECKPOINT-CONTRACT.md): a
// trusted renderer worker replays a frozen, closed-stroke, seeded prefix of a
// single-frame room into per-layer full-res PNGs + the layer-0 mix state, and
// capable joiners (cp=<renderer fingerprint>) receive them as the optional
// history.checkpoint of the ordinary gzipped history frame with only the
// exact tail as ops. OFF by default: no worker, no Chromium, no startup or
// join cost. Every failure mode (missing executable, version mismatch, worker
// timeout, corrupt/oversize result, mutation mid-build) falls back to the
// ordinary full-history catch-up.
const TRUSTED_CHECKPOINTS_ENABLED = process.env.ENABLE_TRUSTED_CHECKPOINTS === '1';
// Explicit host Chromium/Chrome executable for the renderer worker. Never
// auto-installed at request time; a missing binary just disables checkpoints.
const CHECKPOINT_CHROME_PATH = process.env.CHECKPOINT_CHROME_PATH || '';
const CHECKPOINT_MIN_OPS = Number(process.env.CHECKPOINT_MIN_OPS || 600);
// Rebuild the cached frame in the background once this many ops landed past
// its watermark (keeps the NEXT join warm; tail appends never invalidate).
const CHECKPOINT_REBUILD_TAIL = Number(process.env.CHECKPOINT_REBUILD_TAIL || 400);
const CHECKPOINT_TAIL_MAX = Number(process.env.CHECKPOINT_TAIL_MAX || 800);
// Bounded derived cache: per-room entries + a GLOBAL byte ceiling (LRU).
// Memory-only by design, a restart replays full history and rebuilds lazily,
// and no new durable account-deletion store appears.
const CHECKPOINT_CACHE_MAX_ENTRIES = Number(process.env.CHECKPOINT_CACHE_MAX_ENTRIES || 12);
const CHECKPOINT_CACHE_MAX_BYTES = Number(process.env.CHECKPOINT_CACHE_MAX_BYTES || 192 * 1024 * 1024);
// Frozen job budgets (validated again inside the worker child).
const CHECKPOINT_JOB_MAX_OPS = Number(process.env.CHECKPOINT_JOB_MAX_OPS || 20000);
const CHECKPOINT_JOB_MAX_POINTS = Number(process.env.CHECKPOINT_JOB_MAX_POINTS || 4_000_000);
const CHECKPOINT_JOB_MAX_BYTES = Number(process.env.CHECKPOINT_JOB_MAX_BYTES || 96 * 1024 * 1024);
const CHECKPOINT_JOB_TIMEOUT_MS = Number(process.env.CHECKPOINT_JOB_TIMEOUT_MS || 45_000);
// The checkpoint history frame is ONE ws message: cap it under the 16MB
// maxPayload with headroom; an oversize build is dropped, never served.
const CHECKPOINT_SERVE_MAX_BYTES = Number(process.env.CHECKPOINT_SERVE_MAX_BYTES || 14 * 1024 * 1024);
// Phase 4: per-frame animation checkpoints (PHASE4-CONTRACT.md). A scene
// baseline may carry a SUBSET of its frames as checkpoint descriptors (every
// other frame rides its full ops); builds are LAZY, join/scene_fetch warm
// exactly the requested frame through a small bounded priority queue, and
// the op hot path only re-warms frames that already hold an entry. No eager
// whole-film renders, ever.
const CHECKPOINT_FRAME_MIN_OPS = Number(process.env.CHECKPOINT_FRAME_MIN_OPS || CHECKPOINT_MIN_OPS);
const CHECKPOINT_SCENE_MAX_FRAMES = Number(process.env.CHECKPOINT_SCENE_MAX_FRAMES || 8);
const CHECKPOINT_WORKER_MAX_QUEUE = Number(process.env.CHECKPOINT_WORKER_MAX_QUEUE || 3);

// Auto-close idle rooms. The allowed idle time scales with the room's complexity
// (op count) and engagement (cumulative user-seconds), so a rich, well-loved mural
// lingers far longer than a quick scribble before it's cleaned up. MAIN never closes.
const AUTO_CLOSE_ENABLED = process.env.AUTO_CLOSE !== 'off';
const AUTO_CLOSE_BASE_MS = Number(process.env.AUTO_CLOSE_BASE_MS || 12 * 60 * 60 * 1000); // 12h idle floor
const AUTO_CLOSE_MAX_MS = Number(process.env.AUTO_CLOSE_MAX_MS || 30 * 24 * 60 * 60 * 1000); // 30d ceiling
const AUTO_CLOSE_PER_OP_MS = Number(process.env.AUTO_CLOSE_PER_OP_MS || 20 * 1000); // +20s of life per op drawn
const AUTO_CLOSE_PER_USER_SEC_MS = Number(process.env.AUTO_CLOSE_PER_USER_SEC_MS || 2000); // +2s of life per user-second
const AUTO_CLOSE_SWEEP_MS = Number(process.env.AUTO_CLOSE_SWEEP_MS || 30 * 60 * 1000); // sweep cadence
// A private room OWNED by an account is that person's saved work, not a
// throwaway code: now that private rooms require an account, the 12h floor
// above would delete a signed-in kid's room overnight. Owned rooms get a
// month of idle time (every visit resets the clock) and the same op/engagement
// bonus on top, capped, bounded on purpose, so nobody's drawings are kept
// forever by accident. Unowned rooms (guest-era, or a deploy without accounts)
// keep the short scale above.
const AUTO_CLOSE_OWNED_BASE_MS = Number(process.env.AUTO_CLOSE_OWNED_BASE_MS || 30 * 24 * 60 * 60 * 1000); // 30d idle floor
const AUTO_CLOSE_OWNED_MAX_MS = Number(process.env.AUTO_CLOSE_OWNED_MAX_MS || 90 * 24 * 60 * 60 * 1000); // 90d ceiling
// Artist studios (audience 'artist_public') hold posted artwork that is the
// whole point of the room, so they are protected from the ordinary short idle
// sweeps: a long documented retention floor instead (still bounded, storage
// is capped by the per-account creation quota below plus this TTL).
const AUTO_CLOSE_ARTIST_BASE_MS = Number(process.env.AUTO_CLOSE_ARTIST_BASE_MS || 180 * 24 * 60 * 60 * 1000); // 180d floor
const AUTO_CLOSE_ARTIST_MAX_MS = Number(process.env.AUTO_CLOSE_ARTIST_MAX_MS || 365 * 24 * 60 * 60 * 1000); // 365d ceiling
// Artist-studio creation is bounded per account so gallery/storage growth
// stays finite even before moderation.
const ARTIST_ROOMS_PER_ACCOUNT = Number(process.env.ARTIST_ROOMS_PER_ACCOUNT || 5);
// Saved boards (docs/specs/site.md 3.3 and 9): how many private boards an
// account may own at once. The free limit is OFF unless the deployment sets
// FREE_BOARD_LIMIT above 0 (the owner switches it on at deploy, planned value
// 10), and even then only where accounts and the Jam Pass catalog exist. It
// only ever stops a NEW board; nothing is deleted. A Jam Pass keeps up to
// JAM_PASS_BOARD_LIMIT (0 = no cap). Negative or junk values read as 0.
function boardLimitFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
const FREE_BOARD_LIMIT = boardLimitFromEnv('FREE_BOARD_LIMIT', 0);
const JAM_PASS_BOARD_LIMIT = boardLimitFromEnv('JAM_PASS_BOARD_LIMIT', 100);
// Paint-access requests: session-targeted, expiring, bounded per room.
const ARTIST_REQUEST_TTL_MS = Number(process.env.ARTIST_REQUEST_TTL_MS || 10 * 60 * 1000);
const ARTIST_REQUEST_MAX = Number(process.env.ARTIST_REQUEST_MAX || 25);

// All durable server state (rooms, artworks, sheets, reports, admin key, metrics)
// lives under one directory so a single Docker volume persists everything.
//
// Without DATA_DIR it is `.data/` inside the app dir: NOT the app dir itself.
// Chat logs, room files and the admin key used to sit beside server.js, one
// careless express.static(__dirname) away from being served; a dot-directory is
// skipped by express.static even then. A checkout that ran the old default has
// its files moved across on boot (per entry, whenever the old one exists and
// the new one does not, so a move blocked by a locked file finishes next time).
const LEGACY_ROOT_DATA = ['.rooms', '.chatlog', '.thumbs', '.productions', '.artworks', '.wall', '.audio',
  '.admin-key', '.metrics.json', '.analytics.json', '.reports.json', '.blocked.json', '.sheets.json',
  '.sheet-theme.json', '.billing.json', '.evidence'];
function resolveDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const dir = join(__dirname, '.data');
  try { mkdirSync(dir, { recursive: true }); } catch { /* already exists */ }
  const moved = [];
  for (const name of LEGACY_ROOT_DATA) {
    const from = join(__dirname, name);
    const to = join(dir, name);
    if (!existsSync(from) || existsSync(to)) continue;
    try { renameSync(from, to); moved.push(name); } catch { /* in use, next boot */ }
  }
  if (moved.length) console.log(`Moved local data into .data/: ${moved.join(', ')}`);
  return dir;
}
const DATA_DIR = resolveDataDir();
try { mkdirSync(DATA_DIR, { recursive: true }); } catch { /* already exists */ }

const friendDirectory = createFriends(DATA_DIR);
// The inbox store (server/inbox.js): construction does no I/O; with the inbox off its
// room hooks do nothing, and only account erasure may touch an existing .inbox folder.
const inbox = createInbox(DATA_DIR, {
  enabled: INBOX_ENABLED, rateOk: (...args) => rateOk(...args), nameMentioned: (lower, name) => nameMentioned(lower, name),
  hint: (profileId) => sendInboxHint(profileId), log: console,
});
inbox.start();
const app = express();
// Nothing here is ever served from behind another Express-aware proxy we want
// to believe blindly: client IPs come from clientIp(), which checks the peer.
app.disable('x-powered-by');
// Baseline response hardening for EVERY route (the SPA shell, /admin, the API).
// Deliberately not a script-src policy: the page loads ad + analytics scripts
// whose hosts change, and a CSP that breaks the canvas is worse than none. What
// this does buy: /admin cannot be framed by another site (clickjacking the
// moderation buttons), no <base> hijack, no plugin content, and no MIME
// sniffing of anything a user uploaded. Routes that need stricter (the wall's
// frame images) set their own header afterwards, which replaces this one.
app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  next();
});

// ---- Site presence (who is on the site, now / 30m / 4h / today) -----------
// Every browser GET from a non-bot, non-admin client marks its device as seen
// (server/presence.js). This is what lets /admin count people reading the
// homepage, the Wall or the coloring library, who never open a socket. Hashed
// device key only (ip|ua), same privacy level as the daily traffic uniques.
const presence = createPresence({ dataDir: DATA_DIR });
const PRESENCE_SKIP_PATH = /^\/(?:api\/admin|admin|watch|healthz|coloring-sheets\/|assets\/|robots\.txt|sitemap\.xml)/;
const PRESENCE_SKIP_FILE = /\.(?:m?js|css|map|json|webmanifest|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf|wasm|mp[34]|webm|wav)$/i;
app.use((req, _res, next) => {
  if (req.get('x-admin-key')) {
    // A valid key marks this device as staff: the console's own polling and
    // the moderator's browsing are then left out of every visitor count.
    if (isAdmin(req)) presence.markStaff(presence.hash(clientIp(req), String(req.get('user-agent') || '')));
  } else if (req.method === 'GET' && !PRESENCE_SKIP_PATH.test(req.path) && !PRESENCE_SKIP_FILE.test(req.path)) {
    const ua = String(req.get('user-agent') || '');
    if (ua && !BOT_UA.test(ua)) presence.mark(presence.hash(clientIp(req), ua), KIND_PAGE);
  }
  next();
});
let shuttingDown = false;
let shutdownPersistenceFailed = false;
// Existing requests finish normally; keep-alive clients must retry new work on
// the replacement server, including billing webhooks (which remain unacked).
app.use((_req, res, next) => {
  if (!shuttingDown) return next();
  res.set('Connection', 'close').status(503).json({ error: 'server_restarting' });
});
const aiColoringEnabled = Boolean(ACCOUNTS_CONFIGURED && process.env.AI_COLORING_ENABLED === 'true' && process.env.OPENROUTER_API_KEY?.trim());
// Second image reviewer for every AI coloring page (another vendor than the shared reviewer). Unset
// means the default model; an empty value turns the second review off.
const aiColoringSecondReviewModel = secondReviewModelFrom(process.env.AI_COLORING_SECOND_REVIEW_MODEL);
// Paint buddy: accounts, an explicit opt-in, a Jam Pass product, the OpenRouter key and the bot engine.
// Off unless all five hold.
const aiBuddyEnabled = Boolean(ACCOUNTS_CONFIGURED && process.env.AI_BUDDY_ENABLED === 'true' &&
  process.env.STRIPE_PRODUCT_FAMILY?.trim() && process.env.OPENROUTER_API_KEY?.trim() &&
  process.env.ROOM_BOTS !== 'off');
let aiBuddy = null; // created once the bot engine exists (see createAiBuddy below)
// AI_COLORING_STORE_MB: disk the AI page outlines may use (512 MiB unless set).
const aiColoring = createAiColoringStore(DATA_DIR, { storeMb: process.env.AI_COLORING_STORE_MB });
const aiColoringModel = process.env.AI_COLORING_MODEL || DEFAULT_COLORING_MODEL;
// Coloring-page credits (server/coloringCredits.js). Spending needs the AI coloring
// generator (so accounts) and COLORING_CREDITS_ENABLED; with it off, balances and
// history stay readable and holds still settle. The ledger and the site spend
// meter touch no disk until first used.
const coloringCreditsEnabled = Boolean(aiColoringEnabled && /^(1|true|yes)$/i.test(process.env.COLORING_CREDITS_ENABLED || ''));
const coloringCredits = createColoringCreditsStore(DATA_DIR);
coloringCredits.setStatusOf((pageId) => aiColoring.deliveryStatus(pageId));
const coloringUsage = createColoringUsage(DATA_DIR);
// COLORING_CREDITS_GLOBAL_DAILY_USD: the most a UTC day of credit-funded pages may cost ($20; 0 stops them).
const coloringCreditsDailyMicroUsd = dailyCeilingMicroUsd(process.env.COLORING_CREDITS_GLOBAL_DAILY_USD);
// Credit packs (server/creditPacks.js): one-time Stripe Checkout through billing,
// on sale only with COLORING_CREDITS_PURCHASES_ENABLED, STRIPE_CHECKOUT_ENABLED, the
// spend switch and a verified catalog; paused while the AI page store is 90 % full.
const creditPacks = createCreditPacks({
  env: process.env, credits: coloringCredits, spendEnabled: coloringCreditsEnabled,
  storeUse: () => aiColoring.storeUse(),
});
const creditPurchasesOpen = () => creditPacks.purchasesOpen();
// Jam Pass gifts (server/giftStore.js, server/giftPass.js, docs/specs/gift.md). Always
// constructed, so a gift paid just before the switch went off is still made; the store
// touches no disk until the first sale. GIFT_PASS_ENABLED (with accounts) decides routes,
// pages and links; with it unset and no sold code waiting, the site is as before gifts.
const giftStore = createGiftStore(DATA_DIR, {
  codeKey: process.env.GIFT_CODE_KEY, codeKeyPrevious: process.env.GIFT_CODE_KEY_PREVIOUS,
});
const gifts = createGiftPass({
  env: ACCOUNTS_CONFIGURED ? process.env : { ...process.env, GIFT_PASS_ENABLED: '' },
  store: giftStore,
  checkText: checkEventText,
  // Declared further down; called only from a request.
  fileReport: (report) => fileReport(report),
  clientIp: (req) => clientIp(req),
});
// While gifts are live, a gift code is masked in public chat and refused in public text (7.11).
setGiftCodesLive(() => gifts.live());
const maskGiftCodesWhileLive = (text) => (gifts.live() ? maskGiftCodes(text) : text);
const paidColoringTimers = new Map();
const billing = createBilling({
  aiColoringEnabled,
  aiBuddyEnabled,
  dataDir: DATA_DIR,
  verifyAccessToken,
  onEntitlementChange: refreshFamilyRoomEntitlement,
  creditPacks,
  gifts,
  // Read lazily: `boards` is created just below.
  boardLimits: () => (boards.enforced() ? { free: FREE_BOARD_LIMIT, pass: JAM_PASS_BOARD_LIMIT } : null),
});
billing.registerWebhook(app);
// Saved boards: the in-memory index of private boards each account owns
// (server/boards.js, docs/specs/site.md 3.3). Rooms, room files and the
// friends directory are read through callbacks, so their later definitions
// are fine; the index is built once before the server listens (see the end
// of this file) and kept up to date where ownership changes or rooms go away.
// The limit itself is enforced only with accounts, the Jam Pass catalog in the
// environment and FREE_BOARD_LIMIT above 0. Two test-only knobs, read only
// under NODE_ENV=test (never passed through docker-compose.yml):
// BOARD_LIMIT_TEST_PLAN=1 stands in for the catalog, and
// BOARDS_TEST_NOW_OFFSET_MS moves the board module's clock (the one-day rule
// for empty boards).
const BOARDS_TEST_MODE = process.env.NODE_ENV === 'test';
const BOARD_LIMIT_ENFORCED = Boolean(ACCOUNTS_CONFIGURED && FREE_BOARD_LIMIT > 0
  && (billing.planConfigured() || (BOARDS_TEST_MODE && process.env.BOARD_LIMIT_TEST_PLAN === '1')));
const BOARDS_NOW_OFFSET_MS = BOARDS_TEST_MODE ? (Number(process.env.BOARDS_TEST_NOW_OFFSET_MS) || 0) : 0;
const boards = createBoards({
  liveRooms: () => rooms,
  dormantMetas: () => dormantRoomMetas(),
  dormantMeta: (code) => dormantRoomMeta(code),
  peopleOps: (room) => peopleOpCount(room),
  now: () => Date.now() + BOARDS_NOW_OFFSET_MS,
  isPairRoom: (code) => friendDirectory.roomPair(code) !== null,
  isEntitled: (profileId) => billing.isProfileEntitled(profileId),
  enforced: () => BOARD_LIMIT_ENFORCED,
  freeLimit: FREE_BOARD_LIMIT,
  passLimit: JAM_PASS_BOARD_LIMIT,
});
// "Rooms you've been in": each signed-in account's own capped list of the rooms
// it joined (server/recentRooms.js, DATA_DIR/.recent-rooms/, erased with the
// account). Imported once from analytics before the server listens.
const recentRooms = createRecentRooms(DATA_DIR);

// Server-authoritative Drops wallet + append-only ledger. Balances used to
// live only in the browser (IndexedDB), which made them forgeable; real money
// needs a balance the user cannot edit. Like billing, the webhook registers
// BEFORE the app-wide JSON parser so Stripe can verify the raw bytes, while
// the JSON routes register after it (below).
const economy = createEconomy({
  dataDir: DATA_DIR,
  resolveOwner: resolveArtOwner,
  resolveOwnerOptional: resolveArtOwner,
});
economy.registerWebhook(app);
const server = createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  // Compress frames >1KB (the join-history payload shrinks ~8x). No context
  // takeover keeps per-socket memory flat; browsers negotiate this natively.
  perMessageDeflate: { threshold: 1024, serverNoContextTakeover: true, clientNoContextTakeover: true },
  // Bound inbound frames (ws defaults to 100MiB!). The biggest legitimate
  // message is an image op's dataURL, comfortably under this.
  maxPayload: 16 * 1024 * 1024,
});

// ---- Rooms ----------------------------------------------------------------
// Each room keeps its connected users and a capped op history for replay.
const rooms = new Map();
let featuredRooms = null;
// The paint bot engine (server/roomBots.js). Created late, once everything it
// needs exists, so every call site uses `roomBots?.`: rooms are already being
// made while this file is still loading.
let roomBots = null;
// The events calendar (server/eventCalendar.js): Drawesome's public drawing days, the
// owner's schedule in DATA_DIR/.event-calendar.json, and the /api/calendar routes. Its
// clock can be moved only in tests (NODE_ENV=test with EVENTS_CLOCK_FILE). The callbacks
// run only after boot, once the featured-room tables and SITE_ORIGIN further down exist.
const eventsNow = process.env.NODE_ENV === 'test' && process.env.EVENTS_CLOCK_FILE ? clockFromFile(process.env.EVENTS_CLOCK_FILE) : Date.now;
const eventCalendar = createEventCalendar({
  dataDir: DATA_DIR,
  now: eventsNow,
  roomTitle: (code) => FEATURED_ROOMS[FEATURED_INDEX.get(code)]?.title || null,
  roomAvailable: (code) => FEATURED_CODES.has(code),
  siteOrigin: () => SITE_ORIGIN,
});
// Planned events (server/plannedEvents.js): a host plans an event for their own private
// room or studio and shares its link. Off unless accounts are configured and
// EVENT_PLANNING_ENABLED is exactly "true" (the Connect convention); friend invites also
// need friend messages. PLANS_MAX_FILES is read only in tests.
const plannedEvents = createPlannedEvents({
  dataDir: DATA_DIR,
  now: eventsNow,
  enabled: ACCOUNTS_CONFIGURED && process.env.EVENT_PLANNING_ENABLED === 'true',
  accountsConfigured: ACCOUNTS_CONFIGURED,
  invitesEnabled: FRIEND_MESSAGES_ENABLED,
  siteOrigin: () => SITE_ORIGIN,
  ...(process.env.NODE_ENV === 'test' && Number(process.env.PLANS_MAX_FILES) > 0 ? { maxFiles: Number(process.env.PLANS_MAX_FILES) } : {}),
});

// ---- Health instrumentation -----------------------------------------------
// Event-loop delay (how late the loop is firing, the best "is the server
// straining?" signal), CPU%, and an all-time peak-concurrent-users counter.
const ELD_RESOLUTION_MS = 20;
const eld = monitorEventLoopDelay({ resolution: ELD_RESOLUTION_MS });
eld.enable();
// The OS timer granularity (≈15.6ms on Windows) gives every sample a fixed
// floor, so even a totally idle loop reports ~30ms here. We learn that floor
// from the smallest delay ever observed and subtract it, so the number we show
// is *excess* lag: ~0 when healthy, climbing only when the loop is genuinely
// backed up. Self-calibrating, so it's honest on Windows and Linux alike.
let loopFloorMs = Infinity;
let lastCpu = process.cpuUsage();
let lastCpuAt = Date.now();

const METRICS_FILE = join(DATA_DIR, '.metrics.json');
let peakUsers = 0;
let peakAt = 0;
try {
  const saved = JSON.parse(readFileSync(METRICS_FILE, 'utf8'));
  peakUsers = saved.peakUsers || 0;
  peakAt = saved.peakAt || 0;
} catch {
  peakUsers = 0;
}
function persistPeak() {
  try { writeFileSync(METRICS_FILE, JSON.stringify({ peakUsers, peakAt })); } catch { /* ignore */ }
}
function totalUsers() {
  let n = 0;
  rooms.forEach((room) => { n += room.users.size; });
  return n;
}
function notePeak() {
  const t = totalUsers();
  if (t > peakUsers) {
    peakUsers = t;
    peakAt = Date.now();
    persistPeak();
  }
}

// ---- Lightweight product analytics ---------------------------------------
// Admin-only, bounded, and privacy-light: no raw IPs or user agents are stored.
// Location is a coarse deploy-provided country code when present; otherwise the
// client timezone/locale gives a rough "where in the world" hint.
const ANALYTICS_FILE = join(DATA_DIR, '.analytics.json');
const ANALYTICS_SESSION_CAP = Number(process.env.ANALYTICS_SESSION_CAP || 2000);
const ANALYTICS_USER_CAP = Number(process.env.ANALYTICS_USER_CAP || 1000);
const ANALYTICS_ROOM_CAP = Number(process.env.ANALYTICS_ROOM_CAP || 500);
const ANALYTICS_GALLERY_CAP = Number(process.env.ANALYTICS_GALLERY_CAP || 500);
const analyticsActiveSessions = new Map();
let analyticsPersistTimer = null;

function blankAnalytics() {
  return {
    version: 1,
    totals: {
      sessions: 0,
      signedInSessions: 0,
      anonymousSessions: 0,
      roomClears: 0,
      adminRoomClears: 0,
      gallerySaves: 0,
      signedInGallerySaves: 0,
      anonymousGallerySaves: 0,
      strokes: 0,
      drawOps: 0,
      points: 0,
      chats: 0,
    },
    users: {},
    rooms: {},
    brushes: {},
    countries: {},
    timezones: {},
    gallerySaves: [],
    sessions: [],
    // Hourly activity buckets (trend graphs) and server-side page traffic -
    // see seriesBump / recordPageView below.
    series: { rooms: {}, site: {} },
    traffic: {},
    // Persisted dedupe set for the CURRENT day's page-view uniques
    // (day -> [hash]). Without it every restart re-counts a returning
    // visitor as a new unique, and the stored counter only ever rises,
    // so the day is permanently inflated. Only the current day is kept;
    // see trimTraffic. Hashes are 16 chars and carry no PII.
    uniqueHashes: {},
  };
}

let analytics = blankAnalytics();
try {
  const loaded = JSON.parse(readFileSync(ANALYTICS_FILE, 'utf8'));
  analytics = { ...blankAnalytics(), ...loaded };
  analytics.totals = { ...blankAnalytics().totals, ...(loaded.totals || {}) };
  analytics.users = loaded.users && typeof loaded.users === 'object' ? loaded.users : {};
  analytics.rooms = loaded.rooms && typeof loaded.rooms === 'object' ? loaded.rooms : {};
  analytics.brushes = loaded.brushes && typeof loaded.brushes === 'object' ? loaded.brushes : {};
  analytics.countries = loaded.countries && typeof loaded.countries === 'object' ? loaded.countries : {};
  analytics.timezones = loaded.timezones && typeof loaded.timezones === 'object' ? loaded.timezones : {};
  analytics.gallerySaves = Array.isArray(loaded.gallerySaves) ? loaded.gallerySaves : [];
  analytics.sessions = Array.isArray(loaded.sessions) ? loaded.sessions : [];
  analytics.series = loaded.series && typeof loaded.series === 'object'
    ? { rooms: loaded.series.rooms && typeof loaded.series.rooms === 'object' ? loaded.series.rooms : {}, site: loaded.series.site && typeof loaded.series.site === 'object' ? loaded.series.site : {} }
    : { rooms: {}, site: {} };
  analytics.traffic = loaded.traffic && typeof loaded.traffic === 'object' ? loaded.traffic : {};
  analytics.uniqueHashes = loaded.uniqueHashes && typeof loaded.uniqueHashes === 'object' ? loaded.uniqueHashes : {};
} catch {
  analytics = blankAnalytics();
}

function topKey(bag) {
  let winner = null;
  let best = 0;
  if (!bag || typeof bag !== 'object') return null;
  for (const [key, value] of Object.entries(bag)) {
    const n = Number(value) || 0;
    if (n > best) {
      winner = key;
      best = n;
    }
  }
  return winner;
}

function bagList(bag, limit = 20) {
  if (!bag || typeof bag !== 'object') return [];
  return Object.entries(bag)
    .map(([id, count]) => ({ id, count: Number(count) || 0 }))
    .filter((item) => item.id && item.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, limit);
}

function bumpBag(bag, key, amount = 1) {
  const clean = typeof key === 'string' ? key.trim().slice(0, 80) : '';
  if (!clean) return;
  bag[clean] = (Number(bag[clean]) || 0) + amount;
}

// ---- Hourly activity series (the admin trend graphs) ----------------------
// One bucket per UTC hour, [joins, strokes, chats, peakUsers, pageViews],
// kept sparse (a quiet hour is simply absent) per room and site-wide.
// SERIES_HOURS deep; the SERIES_ROOM_CAP most recently active rooms.
const SERIES_HOURS = 24 * 14;
const SERIES_ROOM_CAP = 150;
const HOUR_MS = 3_600_000;
const SERIES_JOINS = 0;
const SERIES_STROKES = 1;
const SERIES_CHATS = 2;
const SERIES_PEAK = 3;
const SERIES_VIEWS = 4;
function seriesBucket(bag, hour) {
  const key = String(hour);
  if (!Array.isArray(bag[key]) || bag[key].length < 5) bag[key] = [0, 0, 0, 0, 0];
  return bag[key];
}
// Bump `field` by `amount` in this hour's site bucket and (when roomId is
// given) the room's bucket; `roomPeak` / `sitePeak` raise the concurrent-user
// high-water marks for the hour.
function seriesBump(roomId, field, amount = 1, roomPeak = null, sitePeak = null) {
  const hour = Math.floor(Date.now() / HOUR_MS);
  const site = seriesBucket(analytics.series.site, hour);
  if (field != null) site[field] += amount;
  if (sitePeak != null) site[SERIES_PEAK] = Math.max(site[SERIES_PEAK], sitePeak);
  if (roomId) {
    const bags = analytics.series.rooms;
    if (!bags[roomId] || typeof bags[roomId] !== 'object') bags[roomId] = {};
    const bucket = seriesBucket(bags[roomId], hour);
    if (field != null) bucket[field] += amount;
    if (roomPeak != null) bucket[SERIES_PEAK] = Math.max(bucket[SERIES_PEAK], roomPeak);
  }
}
function connectedUserTotal() {
  let n = 0;
  rooms.forEach((room) => { n += room.users.size; });
  return n;
}
// Painters + read-only spectators: everyone with a live window onto a room.
function onlineTotal() {
  let n = 0;
  rooms.forEach((room) => { n += room.users.size + (room.spectators ? room.spectators.size : 0); });
  return n;
}
// Every 30s, keep long-lived sockets "seen" in the presence windows (a kid who
// has painted for two hours straight is still on the site) and record the
// minute's concurrent high-water mark even when nobody joins or leaves.
function sweepPresence() {
  wss.clients.forEach((ws) => {
    if (!ws.visitorHash || ws.readyState !== 1) return;
    if (ws.isSpectator) presence.mark(ws.visitorHash, KIND_WATCH);
    else if (ws.userId) presence.mark(ws.visitorHash, KIND_PAINT);
    else if (ws.isNotifier) presence.mark(ws.visitorHash, KIND_PAGE);
  });
  presence.notePeak(onlineTotal());
}
const presenceSweep = setInterval(sweepPresence, 30_000);
if (presenceSweep.unref) presenceSweep.unref();
function trimSeries() {
  const oldest = Math.floor(Date.now() / HOUR_MS) - SERIES_HOURS;
  const prune = (bag) => { for (const key of Object.keys(bag)) if (Number(key) < oldest) delete bag[key]; };
  prune(analytics.series.site);
  const newest = (bag) => Object.keys(bag).reduce((max, key) => Math.max(max, Number(key) || 0), 0);
  const alive = [];
  for (const [id, bag] of Object.entries(analytics.series.rooms)) {
    if (!bag || typeof bag !== 'object') continue;
    prune(bag);
    if (Object.keys(bag).length) alive.push([id, bag]);
  }
  alive.sort((a, b) => newest(b[1]) - newest(a[1]));
  analytics.series.rooms = Object.fromEntries(alive.slice(0, SERIES_ROOM_CAP));
}
function seriesSnapshot() {
  const nowHour = Math.floor(Date.now() / HOUR_MS);
  const pack = (bag) => Object.entries(bag || {})
    .map(([hour, values]) => [Number(hour), ...values])
    .filter((row) => row[0] > nowHour - SERIES_HOURS)
    .sort((a, b) => a[0] - b[0]);
  const roomsOut = {};
  for (const [id, bag] of Object.entries(analytics.series.rooms)) roomsOut[id] = pack(bag);
  return { hour: nowHour, hours: SERIES_HOURS, site: pack(analytics.series.site), rooms: roomsOut };
}

// ---- Server-side traffic (page views + unique visitors per day) -----------
// Counts every HTML shell this origin serves to a non-bot user agent. It is
// what Google Analytics would see if every visitor ran the GA script, which
// they don't (content blockers, Safari ITP, consent), so this is the number to
// reconcile GA against. Uniques are a per-day set of sha1(ip|ua|day) kept in
// memory only (never written); a restart continues the stored day count and
// may re-count a returning visitor once.
const TRAFFIC_DAYS = 60;
const BOT_UA = /^node$|^undici|bot|crawl|spider|slurp|preview|fetch|monitor|headless|lighthouse|pagespeed|python|curl|wget|httpclient|java\/|okhttp|facebookexternalhit|whatsapp|telegram|discord|skype|slack|embedly|pinterest|vkshare|validator|uptime|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic|ccbot|applebot|yandex|baidu|bingpreview|duckduck/i;
const trafficUniques = new Map(); // day -> Set(hash)
// Bound on the persisted set: a day with more distinct visitors than
// this stops growing the file (the day's `uniques` counter still counts).
const UNIQUE_SET_CAP = Number(process.env.ANALYTICS_UNIQUE_SET_CAP || 20000);
// Restore today's dedupe set, or a restart re-counts returning visitors.
try {
  const todayKey = new Date().toISOString().slice(0, 10);
  const restored = analytics.uniqueHashes && analytics.uniqueHashes[todayKey];
  if (Array.isArray(restored) && restored.length) trafficUniques.set(todayKey, new Set(restored));
} catch { /* Ignore malformed analytics state; new traffic rebuilds the dedupe set. */ }
function routeClassOf(path) {
  if (path === '/' || path === '') return 'home';
  if (path.startsWith('/studio')) return 'studio';
  if (path.startsWith('/join/')) return 'join';
  if (path.startsWith('/wall')) return 'wall';
  if (path.startsWith('/watch') || path.startsWith('/admin')) return 'admin';
  return 'other';
}
function recordPageView(req) {
  const ua = String(req.get('user-agent') || '');
  if (!ua || BOT_UA.test(ua)) return;
  const route = routeClassOf(req.path);
  if (route === 'admin') return;
  const day = new Date().toISOString().slice(0, 10);
  const bag = analytics.traffic[day] && typeof analytics.traffic[day] === 'object'
    ? analytics.traffic[day]
    : (analytics.traffic[day] = { views: 0, uniques: 0, routes: {} });
  bag.views = (Number(bag.views) || 0) + 1;
  if (!bag.routes || typeof bag.routes !== 'object') bag.routes = {};
  bumpBag(bag.routes, route);
  let seen = trafficUniques.get(day);
  if (!seen) {
    seen = new Set(Array.isArray(analytics.uniqueHashes[day]) ? analytics.uniqueHashes[day] : []);
    trafficUniques.set(day, seen);
    for (const key of [...trafficUniques.keys()]) if (key !== day) trafficUniques.delete(key);
  }
  const hash = createHash('sha1').update(`${clientIp(req)}|${ua}|${day}`).digest('base64').slice(0, 16);
  if (!seen.has(hash)) {
    seen.add(hash);
    bag.uniques = (Number(bag.uniques) || 0) + 1;
    // Mirror into the persisted, bounded set so it survives a restart.
    if (seen.size <= UNIQUE_SET_CAP) analytics.uniqueHashes[day] = [...seen];
  }
  seriesBump(null, SERIES_VIEWS, 1);
  presence.count(F_VIEWS);
  scheduleAnalyticsPersist();
}
function trimTraffic() {
  const days = Object.keys(analytics.traffic).sort();
  while (days.length > TRAFFIC_DAYS) delete analytics.traffic[days.shift()];
  // Only the current day's dedupe set is still growing, and only its
  // loss corrupts a live counter - drop the rest to bound the file.
  const todayTrim = new Date().toISOString().slice(0, 10);
  for (const key of Object.keys(analytics.uniqueHashes || {})) {
    const set = analytics.uniqueHashes[key];
    if (key !== todayTrim || !Array.isArray(set) || set.length > UNIQUE_SET_CAP) delete analytics.uniqueHashes[key];
  }
}
function trafficSnapshot() {
  return Object.entries(analytics.traffic)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 30)
    .map(([day, t]) => ({ day, views: Number(t.views) || 0, uniques: Number(t.uniques) || 0, routes: t.routes && typeof t.routes === 'object' ? t.routes : {} }));
}

function normalizeAnalytics() {
  const now = Date.now();
  analytics.sessions = analytics.sessions
    .filter((s) => s && typeof s === 'object' && s.id)
    .map((s) => {
      if (!s.leftAt) {
        const last = Number(s.lastSeen || s.joinedAt || now);
        return { ...s, active: false, leftAt: last, durationSec: Math.max(0, Math.round((last - (s.joinedAt || last)) / 1000)) };
      }
      return { ...s, active: false };
    });
  for (const user of Object.values(analytics.users)) {
    if (user && typeof user === 'object') user.activeSessions = 0;
  }
  for (const room of Object.values(analytics.rooms)) {
    if (room && typeof room === 'object') room.activeSessions = 0;
  }
}
normalizeAnalytics();

function trimAnalytics() {
  analytics.sessions.sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0));
  if (analytics.sessions.length > ANALYTICS_SESSION_CAP) analytics.sessions.length = ANALYTICS_SESSION_CAP;

  const userEntries = Object.entries(analytics.users)
    .sort((a, b) => (b[1].lastSeen || 0) - (a[1].lastSeen || 0));
  if (userEntries.length > ANALYTICS_USER_CAP) {
    analytics.users = Object.fromEntries(userEntries.slice(0, ANALYTICS_USER_CAP));
  }

  const roomEntries = Object.entries(analytics.rooms)
    .sort((a, b) => (b[1].lastSeen || 0) - (a[1].lastSeen || 0));
  if (roomEntries.length > ANALYTICS_ROOM_CAP) {
    analytics.rooms = Object.fromEntries(roomEntries.slice(0, ANALYTICS_ROOM_CAP));
  }

  if (analytics.gallerySaves.length > ANALYTICS_GALLERY_CAP) {
    analytics.gallerySaves.length = ANALYTICS_GALLERY_CAP;
  }
  trimSeries();
  trimTraffic();
}

function persistAnalyticsNow() {
  trimAnalytics();
  try {
    writeFileSync(ANALYTICS_FILE, JSON.stringify(analytics));
  } catch {
    // Analytics must never break painting.
  }
}

function scheduleAnalyticsPersist() {
  if (analyticsPersistTimer) return;
  analyticsPersistTimer = setTimeout(() => {
    analyticsPersistTimer = null;
    persistAnalyticsNow();
  }, 3000);
  if (analyticsPersistTimer.unref) analyticsPersistTimer.unref();
}

function cleanCountry(value) {
  const cc = String(value || '').trim().toUpperCase();
  // XX = "unknown" and T1 = Tor: neither is a place, so neither is counted.
  return /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : null;
}

// This deployment sits behind the Cloudflare tunnel ONLY: cf-ipcountry is set
// by Cloudflare's edge from the connecting IP and a client cannot spoof it.
// Every other platform header (x-vercel-ip-country, x-country-code,
// cloudfront-viewer-country) is NOT stripped or rewritten by Cloudflare, the
// client can send them verbatim, so trusting them lets anyone forge a
// location. One trusted header, nothing else; approximate by design.
function countryFromReq(req) {
  return cleanCountry(req.headers['cf-ipcountry']);
}

function deviceTypeFromReq(req) {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  if (/(ipad|tablet|kindle|silk)/.test(ua)) return 'tablet';
  if (/(mobile|android|iphone|ipod)/.test(ua)) return 'mobile';
  if (ua) return 'desktop';
  return 'unknown';
}

function analyticsUserKey(user) {
  if (user.profileId) return `pb:${user.profileId}`;
  // A guest with a device key is a RECURRING person, not a new stranger at every
  // socket: keying them by device is what lets the console see "this one visitor
  // has been through 14 rooms" and lets a block stick. Without it (older client,
  // or keys stripped) we fall back to the per-socket id, as before.
  if (user.deviceKey) return `dev:${user.deviceKey}`;
  return `anon:${user.id}`;
}

function ensureAnalyticsRoom(roomId) {
  const id = String(roomId || 'UNKNOWN').slice(0, 32);
  let room = analytics.rooms[id];
  if (!room) {
    room = {
      id,
      firstSeen: Date.now(),
      lastSeen: 0,
      sessions: 0,
      activeSessions: 0,
      totalDurationSec: 0,
      strokes: 0,
      drawOps: 0,
      points: 0,
      clears: 0,
      chats: 0,
      gallerySaves: 0,
      brushes: {},
      countries: {},
      timezones: {},
    };
    analytics.rooms[id] = room;
  }
  return room;
}

function ensureAnalyticsUserFromKey(userKey, profileId = null, signedIn = false) {
  let user = analytics.users[userKey];
  if (!user) {
    user = {
      userKey,
      profileId: profileId || null,
      signedIn: !!signedIn,
      firstSeen: Date.now(),
      lastSeen: 0,
      sessions: 0,
      activeSessions: 0,
      totalDurationSec: 0,
      rooms: {},
      brushes: {},
      countries: {},
      timezones: {},
      strokes: 0,
      drawOps: 0,
      points: 0,
      clears: 0,
      chats: 0,
      gallerySaves: 0,
      lastRoom: null,
      lastDeviceType: null,
      lastLocale: null,
      displayName: null,
    };
    analytics.users[userKey] = user;
  }
  if (profileId) {
    user.profileId = profileId;
    user.signedIn = true;
  }
  return user;
}

function ensureAnalyticsUser(user) {
  const key = analyticsUserKey(user);
  const record = ensureAnalyticsUserFromKey(key, user.profileId || null, !!user.profileId);
  if (!user.profileId && user.name) {
    record.displayName = String(user.name).slice(0, 24);
  }
  return record;
}

function findAnalyticsSession(user) {
  const sid = user && user.analyticsSessionId;
  return sid ? analyticsActiveSessions.get(sid) : null;
}

function analyticsStartSession(roomId, user, req) {
  const now = Date.now();
  const userKey = analyticsUserKey(user);
  const signedIn = !!user.profileId;
  const country = countryFromReq(req);
  const deviceType = deviceTypeFromReq(req);
  const id = `ses_${now.toString(36)}_${randomBytes(4).toString('hex')}`;
  const session = {
    id,
    userKey,
    profileId: user.profileId || null,
    signedIn,
    displayName: signedIn ? null : String(user.name || 'Guest').slice(0, 24),
    room: roomId,
    joinedAt: now,
    lastSeen: now,
    leftAt: null,
    durationSec: 0,
    active: true,
    country,
    timezone: null,
    locale: null,
    deviceType,
    pointer: null,
    viewportBucket: null,
    strokes: 0,
    drawOps: 0,
    points: 0,
    clears: 0,
    chats: 0,
    brushes: {},
  };
  analytics.sessions.unshift(session);
  analyticsActiveSessions.set(id, session);
  user.analyticsSessionId = id;
  user.analyticsStrokeIds = new Set();

  analytics.totals.sessions += 1;
  if (signedIn) analytics.totals.signedInSessions += 1;
  else analytics.totals.anonymousSessions += 1;
  if (country) bumpBag(analytics.countries, country);
  seriesBump(roomId, SERIES_JOINS, 1, Math.max(1, rooms.get(roomId)?.users.size || 0), Math.max(1, connectedUserTotal()));
  presence.count(F_JOINS);
  presence.notePeak(onlineTotal());

  const userRecord = ensureAnalyticsUser(user);
  userRecord.sessions += 1;
  userRecord.activeSessions = (Number(userRecord.activeSessions) || 0) + 1;
  userRecord.lastSeen = now;
  userRecord.lastRoom = roomId;
  userRecord.lastDeviceType = deviceType;
  bumpBag(userRecord.rooms, roomId);
  if (country) bumpBag(userRecord.countries, country);

  const roomRecord = ensureAnalyticsRoom(roomId);
  roomRecord.sessions += 1;
  roomRecord.activeSessions = (Number(roomRecord.activeSessions) || 0) + 1;
  roomRecord.lastSeen = now;
  if (country) bumpBag(roomRecord.countries, country);

  scheduleAnalyticsPersist();
}

function cleanLocale(value) {
  const v = String(value || '').trim().slice(0, 24);
  return /^[a-z]{2,3}(-[A-Z0-9]{2,8})?$/i.test(v) ? v : null;
}

function cleanTimezone(value) {
  const v = String(value || '').trim().slice(0, 48);
  return /^[A-Za-z_]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?$/.test(v) || v === 'UTC' ? v : null;
}

function bucketNumber(value, step) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n / step) * step;
}

function analyticsUpdateClientInfo(user, data) {
  const session = findAnalyticsSession(user);
  if (!session) return;
  const now = Date.now();
  const timezone = cleanTimezone(data.timezone);
  const locale = cleanLocale(data.locale);
  const pointer = ['coarse', 'fine', 'none'].includes(data.pointer) ? data.pointer : null;
  const vw = bucketNumber(data.viewportW, 100);
  const vh = bucketNumber(data.viewportH, 100);
  session.lastSeen = now;
  if (timezone) session.timezone = timezone;
  if (locale) session.locale = locale;
  if (pointer) session.pointer = pointer;
  if (vw && vh) session.viewportBucket = `${vw}x${vh}`;

  const userRecord = analytics.users[session.userKey];
  if (userRecord) {
    userRecord.lastSeen = now;
    if (timezone) bumpBag(userRecord.timezones, timezone);
    if (locale) userRecord.lastLocale = locale;
  }
  const roomRecord = analytics.rooms[session.room];
  if (roomRecord) {
    roomRecord.lastSeen = now;
    if (timezone) bumpBag(roomRecord.timezones, timezone);
  }
  if (timezone) bumpBag(analytics.timezones, timezone);
  scheduleAnalyticsPersist();
}

function brushNameFromOp(op) {
  const settings = op && op.settings;
  if (!settings || typeof settings !== 'object') return null;
  if (typeof settings.brush === 'string' && settings.brush.trim()) return settings.brush.trim().slice(0, 40);
  if (settings.dab && settings.dab.shape === 'stamp') return 'imported stamp';
  return 'unknown';
}

function analyticsRecordDraw(roomId, user, op) {
  const session = findAnalyticsSession(user);
  if (!session || !op || op.kind !== 'draw') return;
  const now = Date.now();
  const points = Array.isArray(op.points) ? op.points.length : 0;
  const userRecord = analytics.users[session.userKey];
  const roomRecord = ensureAnalyticsRoom(roomId);
  session.lastSeen = now;
  session.drawOps += 1;
  session.points += points;
  analytics.totals.drawOps += 1;
  analytics.totals.points += points;
  roomRecord.lastSeen = now;
  roomRecord.drawOps += 1;
  roomRecord.points += points;
  if (userRecord) {
    userRecord.lastSeen = now;
    userRecord.drawOps += 1;
    userRecord.points += points;
  }

  const strokeId = op.strokeId ? String(op.strokeId).slice(0, 80) : null;
  const seen = user.analyticsStrokeIds || (user.analyticsStrokeIds = new Set());
  const shouldCountStroke = strokeId ? !seen.has(strokeId) : !!op.settings;
  if (strokeId && shouldCountStroke) {
    seen.add(strokeId);
    if (seen.size > 4000) seen.clear();
  }
  if (shouldCountStroke) {
    const brush = brushNameFromOp(op) || 'unknown';
    session.strokes += 1;
    bumpBag(session.brushes, brush);
    analytics.totals.strokes += 1;
    seriesBump(roomId, SERIES_STROKES, 1);
    presence.count(F_STROKES);
    bumpBag(analytics.brushes, brush);
    roomRecord.strokes += 1;
    bumpBag(roomRecord.brushes, brush);
    if (userRecord) {
      userRecord.strokes += 1;
      bumpBag(userRecord.brushes, brush);
    }
  }
  scheduleAnalyticsPersist();
}

function analyticsRecordChat(roomId, user) {
  const session = findAnalyticsSession(user);
  if (!session) return;
  const userRecord = analytics.users[session.userKey];
  const roomRecord = ensureAnalyticsRoom(roomId);
  session.chats += 1;
  session.lastSeen = Date.now();
  analytics.totals.chats += 1;
  roomRecord.chats += 1;
  seriesBump(roomId, SERIES_CHATS, 1);
  presence.count(F_CHATS);
  if (userRecord) {
    userRecord.chats += 1;
    userRecord.lastSeen = session.lastSeen;
  }
  scheduleAnalyticsPersist();
}

function analyticsRecordClear(roomId, user, source = 'user') {
  const session = user ? findAnalyticsSession(user) : null;
  const userRecord = session ? analytics.users[session.userKey] : null;
  const roomRecord = ensureAnalyticsRoom(roomId);
  const now = Date.now();
  analytics.totals.roomClears += 1;
  if (source === 'admin') analytics.totals.adminRoomClears += 1;
  roomRecord.clears += 1;
  roomRecord.lastSeen = now;
  if (session) {
    session.clears += 1;
    session.lastSeen = now;
  }
  if (userRecord) {
    userRecord.clears += 1;
    userRecord.lastSeen = now;
  }
  scheduleAnalyticsPersist();
}

function analyticsRecordGallerySave(key, req) {
  const now = Date.now();
  const signedIn = String(key || '').startsWith('pb_');
  const profileId = signedIn ? String(key).slice(3) : null;
  const country = countryFromReq(req);
  analytics.totals.gallerySaves += 1;
  if (signedIn) analytics.totals.signedInGallerySaves += 1;
  else analytics.totals.anonymousGallerySaves += 1;
  if (country) bumpBag(analytics.countries, country);
  analytics.gallerySaves.unshift({
    ts: now,
    signedIn,
    profileId: profileId || null,
    country,
  });
  if (profileId) {
    const userRecord = ensureAnalyticsUserFromKey(`pb:${profileId}`, profileId, true);
    userRecord.gallerySaves += 1;
    userRecord.lastSeen = now;
    if (country) bumpBag(userRecord.countries, country);
  }
  scheduleAnalyticsPersist();
}

function analyticsEndSession(user) {
  const session = findAnalyticsSession(user);
  if (!session) return;
  const now = Date.now();
  const durationSec = Math.max(0, Math.round((now - (session.joinedAt || now)) / 1000));
  session.leftAt = now;
  session.lastSeen = now;
  session.durationSec = durationSec;
  session.active = false;
  analyticsActiveSessions.delete(session.id);

  const userRecord = analytics.users[session.userKey];
  if (userRecord) {
    userRecord.activeSessions = Math.max(0, (Number(userRecord.activeSessions) || 0) - 1);
    userRecord.totalDurationSec += durationSec;
    userRecord.lastSeen = now;
  }
  const roomRecord = analytics.rooms[session.room];
  if (roomRecord) {
    roomRecord.activeSessions = Math.max(0, (Number(roomRecord.activeSessions) || 0) - 1);
    roomRecord.totalDurationSec += durationSec;
    roomRecord.lastSeen = now;
  }
  user.analyticsSessionId = null;
  user.analyticsStrokeIds = null;
  scheduleAnalyticsPersist();
}

function analyticsScrubProfile(profileId) {
  const pid = String(profileId || '');
  if (!pid) return 0;
  let scrubbed = 0;
  for (const session of analytics.sessions) {
    if (session.profileId === pid) {
      session.profileId = null;
      session.userKey = 'deleted';
      session.signedIn = false;
      session.displayName = '[deleted]';
      scrubbed += 1;
    }
  }
  for (const save of analytics.gallerySaves) {
    if (save.profileId === pid) {
      save.profileId = null;
      save.signedIn = false;
      scrubbed += 1;
    }
  }
  const key = `pb:${pid}`;
  if (analytics.users[key]) {
    delete analytics.users[key];
    scrubbed += 1;
  }
  if (scrubbed) scheduleAnalyticsPersist();
  return scrubbed;
}

function analyticsSnapshot() {
  const now = Date.now();
  const sessions = analytics.sessions
    .map((s) => {
      const active = analyticsActiveSessions.has(s.id);
      return {
        id: s.id,
        signedIn: !!s.signedIn,
        displayName: s.displayName || null,
        account: s.profileId ? s.profileId.slice(0, 8) : null,
        room: s.room,
        joinedAt: s.joinedAt || 0,
        leftAt: active ? null : s.leftAt || null,
        active,
        durationSec: active ? Math.max(0, Math.round((now - (s.joinedAt || now)) / 1000)) : Number(s.durationSec) || 0,
        country: s.country || null,
        timezone: s.timezone || null,
        locale: s.locale || null,
        deviceType: s.deviceType || 'unknown',
        pointer: s.pointer || null,
        viewportBucket: s.viewportBucket || null,
        strokes: Number(s.strokes) || 0,
        drawOps: Number(s.drawOps) || 0,
        points: Number(s.points) || 0,
        clears: Number(s.clears) || 0,
        chats: Number(s.chats) || 0,
        topBrush: topKey(s.brushes),
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.joinedAt - a.joinedAt)
    .slice(0, 120);

  const users = Object.values(analytics.users)
    .map((u) => ({
      label: u.signedIn && u.profileId ? `Account ${u.profileId.slice(0, 8)}` : u.displayName || 'Anonymous guest',
      signedIn: !!u.signedIn,
      active: (Number(u.activeSessions) || 0) > 0,
      activeSessions: Number(u.activeSessions) || 0,
      sessions: Number(u.sessions) || 0,
      firstSeen: u.firstSeen || 0,
      lastSeen: u.lastSeen || 0,
      totalDurationSec: Number(u.totalDurationSec) || 0,
      lastRoom: u.lastRoom || null,
      country: topKey(u.countries),
      timezone: topKey(u.timezones),
      deviceType: u.lastDeviceType || 'unknown',
      locale: u.lastLocale || null,
      topBrush: topKey(u.brushes),
      strokes: Number(u.strokes) || 0,
      drawOps: Number(u.drawOps) || 0,
      points: Number(u.points) || 0,
      clears: Number(u.clears) || 0,
      chats: Number(u.chats) || 0,
      gallerySaves: Number(u.gallerySaves) || 0,
    }))
    .sort((a, b) => Number(b.active) - Number(a.active) || b.lastSeen - a.lastSeen)
    .slice(0, 120);

  const roomStats = Object.values(analytics.rooms)
    .map((r) => ({
      id: r.id,
      activeSessions: Number(r.activeSessions) || 0,
      sessions: Number(r.sessions) || 0,
      totalDurationSec: Number(r.totalDurationSec) || 0,
      lastSeen: r.lastSeen || 0,
      strokes: Number(r.strokes) || 0,
      drawOps: Number(r.drawOps) || 0,
      points: Number(r.points) || 0,
      clears: Number(r.clears) || 0,
      chats: Number(r.chats) || 0,
      gallerySaves: Number(r.gallerySaves) || 0,
      topBrush: topKey(r.brushes),
      country: topKey(r.countries),
      timezone: topKey(r.timezones),
    }))
    .sort((a, b) => b.activeSessions - a.activeSessions || b.lastSeen - a.lastSeen || b.sessions - a.sessions)
    .slice(0, 100);

  const signedInUsers = users.filter((u) => u.signedIn).length;
  const anonymousUsers = users.filter((u) => !u.signedIn).length;
  const totalDurationSec = sessions.reduce((sum, s) => sum + s.durationSec, 0);
  const completedSessions = sessions.filter((s) => !s.active && s.durationSec > 0).length;

  return {
    totals: {
      ...analytics.totals,
      activeSessions: analyticsActiveSessions.size,
      knownUsers: users.length,
      signedInUsers,
      anonymousUsers,
      avgSessionSec: completedSessions ? Math.round(totalDurationSec / completedSessions) : 0,
    },
    users,
    sessions,
    rooms: roomStats,
    brushes: bagList(analytics.brushes, 30),
    countries: bagList(analytics.countries, 30),
    timezones: bagList(analytics.timezones, 30),
    gallerySaves: analytics.gallerySaves.slice(0, 80).map((save) => ({
      ts: save.ts,
      signedIn: !!save.signedIn,
      account: save.profileId ? save.profileId.slice(0, 8) : null,
      country: save.country || null,
    })),
    caps: {
      sessions: ANALYTICS_SESSION_CAP,
      users: ANALYTICS_USER_CAP,
      rooms: ANALYTICS_ROOM_CAP,
      gallerySaves: ANALYTICS_GALLERY_CAP,
    },
    series: seriesSnapshot(),
    traffic: trafficSnapshot(),
  };
}

// Per-room mural persistence: the op history is written to disk (debounced) and
// reloaded on startup, so a server restart doesn't wipe the painting and late
// joiners always replay the full mural.
const ROOM_DIR = process.env.ROOM_DIR || join(DATA_DIR, '.rooms');
const persistTimers = new Map();
// Sketchbook book store (docs/SKETCHBOOKS-CONTRACT.md). The maps are declared
// THIS early because getRoom / genRoomCode / the idle sweep consult them, and
// getRoom already runs during module evaluation (seedFeaturedRooms), long
// before the sketchbook route section at the bottom of this file. Only the
// declarations live here; the section's functions (hoisted) stay put.
const SKETCHBOOK_DIR = join(DATA_DIR, '.sketchbooks');
const sketchbooks = new Map(); // id -> normalized book
let sketchbooksLoaded = false;
const bookByOwnerEvent = new Map(); // `${profileId}:${event}` -> book id
// UNSAVED (guest) books: one per DEVICE + event. Keyed by the same per-browser
// device key the client sends in its WS auth frame, so a visitor who taps a
// prompt gets the SAME book back on the next tap (art intact) until saved.
const guestBookByDevice = new Map(); // `${device}:${event}` -> book id
// Page room code -> book id: the RESERVATION record. A referenced page code
// can never be re-minted for or squatted by a generic room, even while the
// page's room file is (temporarily) missing, getRoom rematerializes the page
// from this index instead of loading a blank ownable room.
const bookPageIndex = new Map();
function roomFile(roomId) {
  return join(ROOM_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.json`);
}
// The persisted audience WITHOUT materializing the room (no history load, no
// map entry): read-side probes (homepage spectate) check this BEFORE getRoom,
// so watching can never pull a private room into the live map.
function storedRoomAudience(roomId) {
  try {
    const data = JSON.parse(readFileSync(roomFile(roomId), 'utf8'));
    if (data && typeof data.audience === 'string') return data.audience;
    // Same default getRoom applies: an undecided audience is private.
    return roomId === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends';
  } catch {
    return null;
  }
}
// The persisted sketchbook back-reference WITHOUT materializing the room -
// same lightweight probe as storedRoomAudience, for read-side book gates
// (spectate/wall) that must decide BEFORE getRoom runs.
function storedSketchbookRef(roomId) {
  loadSketchbooks();
  const reserved = bookPageIndex.get(roomId);
  if (reserved) return { book: reserved };
  try {
    const raw = JSON.parse(readFileSync(roomFile(roomId), 'utf8')).sketchbook;
    // A damaged non-null reference remains restricted, never an ordinary room.
    return normalizeSketchbookRef(raw) || (raw != null ? { book: '' } : null);
  } catch {
    return null;
  }
}
function opLogFile(roomId) {
  return join(ROOM_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.ops.jsonl`);
}
function historyFile(roomId) {
  return join(ROOM_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.history.json`);
}
async function writeAtomic(file, data) {
  // Temp-file + rename so a crash mid-write never leaves a truncated file.
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}
function historyCapFor(room) {
  return room.audience === 'kid_safe' ? MAX_PUBLIC_HISTORY : MAX_HISTORY;
}
// `room.history` is reassigned wholesale by clears, wipes, restores, frame
// deletes and moderation removes, and mutated in place ONLY by the op push and
// the front trim. Turning it into an accessor gives every reassignment a
// generation bump for free, the join cache and the append-only persistence
// both key on it, so neither can ever serve or save a stale mural.
function trackHistory(room) {
  let history = room.history;
  room.historyGen = 0;
  Object.defineProperty(room, 'history', {
    enumerable: true,
    configurable: true,
    get() { return history; },
    set(next) { history = next; room.historyGen += 1; },
  });
  return room;
}
// Token bucket per connected user (see OP_RATE_PER_SEC). O(1), no allocations.
function opRateOk(user) {
  const now = Date.now();
  if (user.opTokens == null) { user.opTokens = OP_RATE_BURST; user.opTokensAt = now; }
  const refill = ((now - user.opTokensAt) / 1000) * OP_RATE_PER_SEC;
  if (refill > 0) {
    user.opTokens = Math.min(OP_RATE_BURST, user.opTokens + refill);
    user.opTokensAt = now;
  }
  if (user.opTokens < 1) return false;
  user.opTokens -= 1;
  return true;
}
// Ops appended since the last full room write, merged back on load. Only ops
// NEWER than the base file's last opId count (a crash between "write base" and
// "truncate log" leaves duplicates behind; a torn last line is skipped).
function mergeOpLog(roomId, base, cap = MAX_HISTORY) {
  let text;
  try { text = readFileSync(opLogFile(roomId), 'utf8'); } catch { return base; }
  const history = base.slice();
  let last = history.length ? (history[history.length - 1].opId || 0) : 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let op;
    try { op = JSON.parse(line); } catch { continue; }
    if (!op || typeof op !== 'object' || Array.isArray(op) || !(op.opId > last)) continue;
    history.push(op);
    last = op.opId;
  }
  return history.length > cap ? history.slice(-cap) : history;
}
// The persisted history: the `.history.json` base (newest) wins; a legacy room
// file that still carries `history` inline is the fallback; the op log is
// merged on top of either.
function loadRoomHistory(roomId, inline, cap) {
  let base = null;
  try {
    const parsed = JSON.parse(readFileSync(historyFile(roomId), 'utf8'));
    base = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.history) ? parsed.history : null);
  } catch {
    base = null;
  }
  const onDisk = !!base;
  if (!base) base = Array.isArray(inline) ? inline : [];
  return { history: mergeOpLog(roomId, base, cap), onDisk };
}

// ---- Rendered-snapshot catch-up -------------------------------------------
// A client-rendered PNG of the mural, stored beside the room file (NOT in it -
// a multi-MB dataURL inside the room JSON would bloat the 30MB histories even
// further). The sidecar is {opId, dataUrl}; the opId is the last op baked into
// the pixels, so a joiner only needs the ops after it.
function snapshotFile(roomId) {
  return join(ROOM_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.snap`);
}
function loadRoomSnapshot(roomId) {
  try {
    if (statSync(snapshotFile(roomId)).size > SNAPSHOT_MAX_CHARS + 256) return null;
    const parsed = JSON.parse(readFileSync(snapshotFile(roomId), 'utf8'));
    if (parsed && Number.isSafeInteger(parsed.opId) && parsed.opId > 0 && validSnapshotImage(parsed.dataUrl)) {
      return { opId: parsed.opId, dataUrl: parsed.dataUrl };
    }
  } catch {
    // No snapshot / corrupt, fall back to full-history replay.
  }
  return null;
}
function validSnapshotImage(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > SNAPSHOT_MAX_CHARS) return false;
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, comma);
  if (header !== 'data:image/png;base64' && header !== 'data:image/jpeg;base64') return false;
  const encoded = dataUrl.slice(comma + 1);
  if (!encoded || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) return false;
  const bytes = Buffer.from(encoded, 'base64');
  if (sniffWallImage(bytes) !== (header.includes('png') ? 'image/png' : 'image/jpeg')) return false;
  const dimensions = rasterDimensions(bytes);
  return !!dimensions && dimensions.w > 0 && dimensions.h > 0 && dimensions.w <= 4000 && dimensions.h <= 2500;
}
function snapshotWatermarkInHistory(room, opId) {
  const firstOpId = room.history[0]?.opId || 0;
  const lastOpId = room.history[room.history.length - 1]?.opId || 0;
  return Number.isSafeInteger(opId) && opId > 0 && firstOpId > 0 && opId >= firstOpId - 1 && opId <= lastOpId;
}
function saveRoomSnapshot(roomId, snapshot) {
  try {
    mkdirSync(ROOM_DIR, { recursive: true });
    const file = snapshotFile(roomId);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ opId: snapshot.opId, dataUrl: snapshot.dataUrl }));
    renameSync(tmp, file);
  } catch {
    // Best-effort, a lost snapshot just means full-history replay next join.
  }
}
// ---- Room thumbnails (the admin's at-a-glance view) -------------------------
// The server never rasterises ops, so a small JPEG of the live mural is baked
// by a connected member on request, the catch-up snapshot mechanism, but tiny
// and on a timer: every THUMB_SWEEP_MS a room that has drawn since its last
// thumbnail asks a ROTATING member for a fresh one (so in a busy room no single
// client gets to decide what the admin sees). Rooms keep their last thumbnail
// after everyone leaves. It is a triage aid for /admin; the authoritative view
// is /watch, which replays the server's own op history.
const THUMB_DIR = process.env.THUMB_DIR || join(DATA_DIR, '.thumbs');
const THUMB_SWEEP_MS = 15_000;
const THUMB_MAX_CHARS = 200 * 1024;
const THUMB_REQUEST_TTL_MS = 10_000;
function thumbFile(roomId) {
  return join(THUMB_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.jpg`);
}
function thumbBakedAt(room) {
  if (room.thumbBakedAt == null) {
    try { room.thumbBakedAt = statSync(thumbFile(room.code)).mtimeMs; } catch { room.thumbBakedAt = 0; }
  }
  return room.thumbBakedAt;
}
function validThumbImage(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > THUMB_MAX_CHARS) return null;
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return null;
  const bytes = Buffer.from(match[1], 'base64');
  if (sniffWallImage(bytes) !== 'image/jpeg') return null;
  const dims = rasterDimensions(bytes);
  if (!dims || dims.w < 16 || dims.h < 16 || dims.w > 640 || dims.h > 400) return null;
  return bytes;
}
function sweepRoomThumbs() {
  const now = Date.now();
  rooms.forEach((room) => {
    if (!room.users.size) return;
    if ((room.lastActivity || 0) <= thumbBakedAt(room)) return; // nothing new since the last bake
    if (room.thumbRequest && room.thumbRequest.expiresAt > now) return; // one in flight
    const members = [...room.users.values()].filter((u) => u.ws.readyState === 1 && !u.muted);
    if (!members.length) return;
    room.thumbRound = ((room.thumbRound || 0) + 1) % members.length;
    const candidate = members[room.thumbRound];
    room.thumbRequest = { userId: candidate.id, expiresAt: now + THUMB_REQUEST_TTL_MS };
    candidate.ws.send(JSON.stringify({ type: 'thumb_request' }));
  });
}

function invalidateRoomSnapshot(room, requireRemoval = false) {
  room.snapshotRequest = null; // an in-flight encoding predates this canvas change
  room.snapshotOpId = 0;
  room.snapshot = null;
  // Also discard dormant files while the experiment is disabled, so a later
  // opt-in cannot resurrect art hidden or removed in the meantime.
  // The mural changed under it (clear / wipe / sheet swap): a stale thumbnail
  // would show the admin art that is no longer there. The next sweep re-bakes.
  room.thumbRequest = null;
  room.thumbBakedAt = 0;
  for (const path of [snapshotFile(room.code), thumbFile(room.code)]) {
    try { rmSync(path, { force: true }); }
    catch (err) { if (requireRemoval) throw err; }
  }
}
// A room is worth snapshotting once it's big enough, and its snapshot is due
// for a refresh once enough ops have accumulated past the baked-in opId.
function snapshotDue(room) {
  if (room.animationEnabled || (room.frames && room.frames.length > 1)) return false;
  // A baked PNG is FLAT: it cannot say which layer a stroke belonged to, so a
  // multi-layer room must rebuild from its op stream instead (joiners replay
  // it through the same layer routing everyone else uses).
  if (roomHasLayers(room)) return false;
  if (!room.history || room.history.length <= SNAPSHOT_MIN_OPS) return false;
  if (!room.snapshotOpId) return true;
  const lastOpId = room.history.length ? (room.history[room.history.length - 1].opId || 0) : 0;
  return lastOpId - room.snapshotOpId > SNAPSHOT_STALE_OPS;
}
// Snapshot-capable rooms only: a single-frame, non-animation room.
function roomCanSnapshot(room) {
  return CLIENT_SNAPSHOTS_ENABLED && !room.animationEnabled && (!room.frames || room.frames.length <= 1) && !roomHasLayers(room);
}
// Does any frame carry more than its base layer?
function roomHasLayers(room) {
  return (room.frames || []).some((f) => Array.isArray(f.layers) && f.layers.length > 1);
}

// ---- Chat persistence -----------------------------------------------------
// Two stores, by purpose:
//  1) room.chat, a capped in-memory buffer (persisted in the room file) used to
//     give late joiners context + recent context for reports.
//  2) An append-only per-room audit log (.chatlog/<CODE>.jsonl), the durable
//     moderation/audit trail. Bounded per room so disk can't grow forever.
// Both store the display name + message + the opaque profileId (when signed in)
// so a future account-deletion scrub can redact by id.
const CHAT_BUFFER_MAX = 200; // messages kept in memory + the room file
// Tapback emoji a chat bubble can carry (iMessage-style), server allowlist;
// the client tray mirrors this. Keep small + universally readable.
const CHAT_TAPBACKS = ['❤️', '😂', '🔥', '👍', '😮', '🎨'];
// Big animated "hype" reactions, curated KINDS, rendered client-side as pure
// CSS celebrations (never external media; this is the kid-safe Giphy stand-in).
const HYPE_KINDS = ['confetti', 'fire', 'laugh', 'heart', 'clap', 'rainbow', 'star', 'mind', 'unicorn', 'hundred'];
const CHAT_LOG_DIR = process.env.CHAT_LOG_DIR || join(DATA_DIR, '.chatlog');
const CHAT_LOG_CAP_BYTES = 2 * 1024 * 1024; // ~2MB per room; trim oldest half past this
function chatLogFile(roomId) {
  return join(CHAT_LOG_DIR, `${String(roomId).replace(/[^A-Z0-9_-]/gi, '').slice(0, 32)}.jsonl`);
}
function appendChatAudit(roomId, entry) {
  try {
    mkdirSync(CHAT_LOG_DIR, { recursive: true });
    const file = chatLogFile(roomId);
    appendFileSync(file, `${JSON.stringify(entry)}\n`);
    // Bound disk: once a room's log passes the cap, keep only the newer half.
    let size = 0;
    try { size = statSync(file).size; } catch { size = 0; }
    if (size > CHAT_LOG_CAP_BYTES) {
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      writeFileSync(file, `${lines.slice(Math.floor(lines.length / 2)).join('\n')}\n`);
    }
  } catch {
    // Best-effort, never let audit logging break a chat message.
  }
}

// Retention sweep: chat audit logs exist for moderation context and deletion
// scrubs, not forever. Guests can't be scrubbed by profileId (they have none),
// so time is the only eraser: drop any room log untouched for 90 days, and drop
// the lines older than 90 days from the rest, so a busy room's log keeps 90
// days too (server/chatLogRetention.js, chat spec 4.4). Defense-in-depth on top
// of the per-account scrub endpoint.
const CHAT_LOG_TTL_MS = Number(process.env.CHAT_LOG_TTL_DAYS || 90) * 86_400_000;
async function sweepChatLogs() {
  try { await sweepChatLogDir(CHAT_LOG_DIR, Date.now() - CHAT_LOG_TTL_MS); } catch { /* best effort: the next sweep */ }
}
setInterval(() => { sweepChatLogs(); }, 6 * 3_600_000).unref();
sweepChatLogs();

function loadRoom(roomId) {
  let data = null;
  try { data = JSON.parse(readFileSync(roomFile(roomId), 'utf8')); } catch { data = null; }
  // Recover files written by the experimental settings-once transport.
  // Each op must stand alone when moderation, previews or paging select
  // only part of a stroke. Never borrow settings from another author/cel.
  // Same audience default + multi-frame test getRoom applies, so a big film
  // (animation, or frames preserved with the toggle off) is never front-trimmed:
  // films are capped at INGEST (per-frame caps + the anim op budget), so a
  // persisted history that exceeds a REDUCED budget/config still loads whole -
  // a front trim would silently erase the first frames' artwork. Single-canvas
  // rooms keep the rolling mural cap.
  const loadAudience = (data && data.audience) || (roomId === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends');
  const loadMultiFrame = ANIMATION_ROOM_CODES.has(roomId)
    || (loadAudience !== 'kid_safe' && !!(data && data.animation))
    || (Array.isArray(data && data.frames) && data.frames.length > 1);
  const stored = loadRoomHistory(roomId, data ? data.history : null, loadMultiFrame ? Infinity : historyCeiling(loadAudience, false));
  const history = hydrateHistorySettings(stored.history);
  try {
    if (!data) throw new Error('no room file');
    return {
      history,
      historyOnDisk: stored.onDisk, // false → first save migrates it into .history.json
      featuredVersion: typeof data.featuredVersion === 'string' ? data.featuredVersion : null,
      featuredContributors: Array.isArray(data.featuredContributors) ? data.featuredContributors.filter((id) => typeof id === 'string') : [],
      sheetId: typeof data.sheetId === 'string' ? data.sheetId || null : null,
      // Only the opaque profile id is persisted, never a human-readable name -
      // so a deleted account leaves no identifying data on disk. Display names
      // come live from the connected roster.
      ownerProfileId: data.ownerProfileId || null,
      coHosts: Array.isArray(data.coHosts) ? data.coHosts : [],
      mutedProfileIds: Array.isArray(data.mutedProfileIds) ? data.mutedProfileIds : [],
      locked: !!data.locked,
      title: typeof data.title === 'string' ? data.title : null,
      // Audience gate + discovery flag + moderation-hidden op ids. Null audience
      // means "not yet decided", getRoom applies a per-room default.
      audience: typeof data.audience === 'string' ? data.audience : null,
      listed: typeof data.listed === 'boolean' ? data.listed : null,
      hiddenOpIds: Array.isArray(data.hiddenOpIds) ? data.hiddenOpIds : [],
      // Fills hidden because an op they lean on is hidden: [fillOpId, [rootOpId, ...]].
      hiddenWith: Array.isArray(data.hiddenWith) ? data.hiddenWith : [],
      userSeconds: Number(data.userSeconds) || 0,
      chat: Array.isArray(data.chat) ? data.chat.slice(-CHAT_BUFFER_MAX) : [],
      chatSeq: Number(data.chatSeq) || 0,
      wipeAt: Number(data.wipeAt) || 0,
      // Paint bots: the host's doodle toggle and the Messy Bots room marks (server/roomBots.js).
      botPrefs: normalizeBotPrefs(data.botPrefs),
      // Wet-canvas toggle + the last theme-vote winner both survive restarts.
      wetCanvas: !!data.wetCanvas,
      // Brush mode (realistic | fun) survives restarts too; see set_brush_mode.
      brushMode: data.brushMode === 'fun' ? 'fun' : 'realistic',
      customPrompt: typeof data.customPrompt === 'string' ? data.customPrompt : null,
      // The calendar event that held this room when it was saved: a theme-vote winner
      // cast before a calendar event is cleared when the event begins, even across a restart.
      calendarEventId: typeof data.calendarEventId === 'string' ? data.calendarEventId : null,
      // Shared-animation state: the frame list, its scenes, and whether the
      // room has the film strip enabled (private rooms opt in; FLIPBOOK is on).
      frames: Array.isArray(data.frames) ? data.frames : null,
      scenes: Array.isArray(data.scenes) ? data.scenes : null,
      animation: !!data.animation,
      game: !!data.game, // private-room Draw & Guess opt-in survives restarts
      phone: !!data.phone, // private-room Draw Phone opt-in survives restarts
      dailyDate: /^\d{4}-\d{2}-\d{2}$/.test(String(data.dailyDate || '')) ? data.dailyDate : null,
      productionId: typeof data.productionId === 'string' ? data.productionId.slice(0, 32) : null,
      symmetry: data.symmetry && typeof data.symmetry === 'object' ? data.symmetry : null,
      quests: data.quests && typeof data.quests === 'object' ? data.quests : null,
      storybook: data.storybook && typeof data.storybook === 'object' ? data.storybook : null,
      remixSource: data.remixSource && typeof data.remixSource === 'object' ? data.remixSource : null,
      soundtrack: sanitizeSoundtrack(data.soundtrack),
      // Server-side capability secrets for cross-room @mention watching.
      mentionKeys: Array.isArray(data.mentionKeys) ? data.mentionKeys : [],
      // Artist studios (audience 'artist_public'): the approved-painter ACL
      // (opaque verified account ids only, never names/emails), the gallery
      // publication block, and the Inktober opt-in all survive restarts.
      painters: normalizePainters(data.painters),
      gallery: normalizeGallery(data.gallery),
      inktober: data.inktober === true,
      // Sketchbook page back-reference (server/sketchbooks.js): the book id +
      // immutable server-stamped day/prompt/date for this page's room.
      sketchbook: normalizeSketchbookRef(data.sketchbook),
      // Bookkeeping for retention + the admin console: a room loaded from disk
      // keeps its real idle clock instead of looking brand new after a restart.
      fromDisk: true,
      createdAt: Number(data.createdAt) || 0,
      lastSaved: roomLastSavedMs(roomId, data),
    };
  } catch {
    return { history, historyOnDisk: stored.onDisk, sheetId: null, ownerProfileId: null, coHosts: [], mutedProfileIds: [], locked: false, title: null, audience: null, listed: null, hiddenOpIds: [], hiddenWith: [], userSeconds: 0, chat: [], botPrefs: normalizeBotPrefs(null), wetCanvas: false, brushMode: 'realistic', customPrompt: null, frames: null, scenes: null, animation: false, game: false, phone: false, dailyDate: null, productionId: null, symmetry: null, quests: null, storybook: null, remixSource: null, soundtrack: null, mentionKeys: [], painters: [], gallery: defaultGallery(), inktober: false, sketchbook: null };
  }
}
// Write-behind saves: rooms currently mid-write, and rooms whose save fired
// while a write was in flight (they re-run once the current write settles).
// Keeps a busy room's ~16MB JSON write off the event loop so op relay never
// stalls behind disk I/O; loadRoom stays sync (startup only).
const persistInFlight = new Set();
const persistDirty = new Set();
async function saveRoomNow(roomId) {
  if (persistInFlight.has(roomId)) {
    persistDirty.add(roomId); // a write is already on the wire, re-queue
    return;
  }
  const room = rooms.get(roomId);
  if (!room) {
    return;
  }
  persistInFlight.add(roomId);
  try {
    mkdirSync(ROOM_DIR, { recursive: true });
    // Three files per room, split by how often each changes and how big it is:
    //  - <CODE>.ops.jsonl     draw ops appended since the history base, a few
    //                         KB per save; the common case while people draw.
    //  - <CODE>.history.json  the history base, rewritten only when the history
    //                         was REASSIGNED (clear/wipe/restore/moderation) or
    //                         the log passed OPLOG_COMPACT_OPS (compaction).
    //  - <CODE>.json          everything else (owner, title, chat buffer, frames,
    //                         …), small, rewritten on any meta change.
    // Before the split a chat line, a join (mention key) or a leave (engagement
    // seconds) re-stringified and rewrote the whole multi-MB mural.
    const pending = room.pendingOps || [];
    const needsHistory = !room.historyBaseOk || room.persistedGen !== room.historyGen
      || (room.opLogCount || 0) + pending.length > OPLOG_COMPACT_OPS;
    const needsMeta = room.baseDirty !== false || needsHistory;
    if (needsHistory) {
      const gen = room.historyGen;
      room.pendingOps = []; // every pending op is inside room.history already
      await writeAtomic(historyFile(roomId), JSON.stringify({ history: room.history }));
      // The base now holds everything → the op log restarts empty. (A crash
      // between these two steps just leaves stale lines that mergeOpLog skips.)
      await fsp.writeFile(opLogFile(roomId), '');
      room.persistedGen = gen;
      room.opLogCount = 0;
      room.historyBaseOk = true;
    } else if (pending.length) {
      room.pendingOps = [];
      let lines = '';
      for (const op of pending) lines += `${JSON.stringify(op)}\n`;
      try {
        await fsp.appendFile(opLogFile(roomId), lines);
        room.opLogCount = (room.opLogCount || 0) + pending.length;
      } catch (err) {
        room.historyBaseOk = false; // the ops are still in room.history, next save rewrites the base
        throw err;
      }
    }
    if (needsMeta) {
      room.baseDirty = false;
      // Note: room.lastCleared is intentionally in-memory only, never persisted.
      await writeAtomic(roomFile(roomId), JSON.stringify({
        sheetId: room.sheetId || null,
        ownerProfileId: room.ownerProfileId || null,
        coHosts: Array.isArray(room.coHosts) ? room.coHosts : [],
        mutedProfileIds: Array.from(room.mutedProfileIds || []),
        locked: !!room.locked,
        title: room.title || null,
        audience: room.audience || null,
        featuredVersion: room.featuredVersion,
        featuredContributors: Array.from(room.featuredContributors || []),
        listed: typeof room.listed === 'boolean' ? room.listed : null,
        hiddenOpIds: Array.from(room.hiddenOpIds || []),
        hiddenWith: Array.from(room.hiddenWith || [], ([opId, roots]) => [opId, Array.from(roots)]),
        userSeconds: room.userSeconds || 0,
        chat: (room.chat || []).slice(-CHAT_BUFFER_MAX),
        chatSeq: room.chatSeq || 0,
        wipeAt: room.wipeAt || 0,
        botPrefs: normalizeBotPrefs(room.botPrefs),
        wetCanvas: !!room.wetCanvas,
        brushMode: room.brushMode === 'fun' ? 'fun' : 'realistic',
        customPrompt: room.customPrompt || null,
        calendarEventId: room.calendarEventId || null,
        frames: room.frames,
        scenes: room.scenes,
        animation: !!room.animationEnabled,
        game: !!room.gameEnabled,
        phone: !!room.phoneEnabled,
        dailyDate: room.dailyDate || null,
        productionId: room.productionId || null,
        symmetry: room.symmetry,
        quests: room.quests ? {
          setId: room.quests.setId,
          missionIds: room.quests.missionIds,
          completedIds: Array.from(room.quests.completedIds || []),
        } : null,
        storybook: room.storybook || null,
        remixSource: room.remixSource || null,
        soundtrack: room.soundtrack || null,
        // Mention-watch capability keys (see issueMentionKey). Server-side only:
        // this file never leaves the host, and keys never appear in any API.
        mentionKeys: room.mentionKeys instanceof Map ? Array.from(room.mentionKeys.entries()) : [],
        // Artist-studio state: approved painters (opaque ids), the gallery
        // publication block, and the Inktober opt-in.
        painters: Array.isArray(room.painters) ? room.painters : [],
        gallery: normalizeGallery(room.gallery),
        inktober: room.inktober === true,
        // Sketchbook page back-reference: which book this room is a page of,
        // with the page's immutable prompt metadata.
        sketchbook: room.sketchbook && typeof room.sketchbook === 'object' ? room.sketchbook : null,
        // The idle sweep sizes a room's TTL by this. People's ops only: a paint
        // bot can never lengthen a room's life.
        opCount: peopleOpCount(room),
        createdAt: room.createdAt || 0,
        savedAt: Date.now(),
      }));
    }
  } catch {
    // Non-fatal, persistence is best-effort. Whatever failed, the next attempt
    // re-evaluates every file so disk can never lag memory by more than one save.
    room.baseDirty = true;
    if (shuttingDown) shutdownPersistenceFailed = true;
  } finally {
    persistInFlight.delete(roomId);
    if (persistDirty.delete(roomId)) saveRoomNow(roomId);
  }
}
function schedulePersist(roomId) {
  if (persistTimers.has(roomId)) {
    return;
  }
  persistTimers.set(roomId, setTimeout(() => {
    persistTimers.delete(roomId);
    saveRoomNow(roomId);
  }, 2500));
}
// Something other than a plain op push changed: the next save rewrites the file.
// Only permission/moderation changes invalidate frozen selections; drawing
// appends never call this signature with a changed generation.
function featuredPermission(room) {
  const gallery = normalizeGallery(room.gallery);
  return JSON.stringify([room.audience, room.listed, !!room.sketchbook,
    gallery.listed, gallery.moderationHidden, room.hiddenGen || 0]);
}
function legacyFeaturedVersion(room, code) {
  // Legacy dormant metadata can be checked without loading or creating a room.
  // Once materialized, this same epoch is persisted as featuredVersion. New
  // rooms always mint random epochs, including recreation of legacy codes.
  if (!(Number(room.createdAt) > 0)) return null;
  return createHash('sha256').update(JSON.stringify([code, room.createdAt,
    featuredPermission(room), Array.from(room.hiddenOpIds || []),
    normalizeGallery(room.gallery).publishedAt])).digest('hex');
}
function featuredSource(code) {
  if (!/^[A-Z0-9_-]{1,16}$/.test(code) || RETIRED_ROOM_CODES.has(code)) return null;
  let room = rooms.get(code);
  if (!room) {
    // Metadata only: no getRoom(), history loading, or absent-room creation.
    try { room = JSON.parse(readFileSync(roomFile(code), 'utf8')); } catch { return null; }
  }
  const gallery = normalizeGallery(room.gallery);
  const artist = room.audience === ARTIST_AUDIENCE;
  return { exists: true, audience: room.audience,
    listed: artist ? gallery.listed === true : room.listed === true,
    hidden: gallery.moderationHidden === true,
    // The book reservation remains authoritative when dormant room metadata
    // loses its back-reference; frozen selections must fail closed there too.
    sketchbook: !!(storedSketchbookRef(code) || room.sketchbook),
    published: artist && gallery.listed === true && !!gallery.publishedAt,
    version: room.featuredVersion || legacyFeaturedVersion(room, code),
    get profileIds() {
      // Publication-only private provenance; public list/raster eligibility
      // checks do not scan the analytics store.
      return [...new Set([room.ownerProfileId, ...(room.painters || []),
        ...(room.coHosts || []), ...Array.from(room.featuredContributors || []),
        ...Object.entries(analytics.users).filter(([id, record]) => id.startsWith('pb:') && Object.hasOwn(record.rooms || {}, code)).map(([id]) => id.slice(3)),
      ].filter(Boolean))];
    } };
}
function persistRoom(roomId) {
  const room = rooms.get(roomId);
  if (room) {
    const permission = featuredPermission(room);
    if (room.featuredPermission !== permission) {
      // Durable removal precedes the debounced room save: crash/restore must
      // never resurrect artwork withdrawn by privacy or moderation changes.
      featuredRooms?.scrubSources((code) => code === roomId);
      room.featuredVersion = randomBytes(24).toString('hex');
      room.featuredPermission = permission;
    }
  }
  if (room) room.baseDirty = true;
  if (room) notePrivateCode(roomId, room.audience); // an audience change moves it in or out (chat spec 5.9)
  schedulePersist(roomId);
}
// A draw op landed: queue it for the append-only log.
function persistOp(roomId, op) {
  const room = rooms.get(roomId);
  if (!room) return;
  (room.pendingOps || (room.pendingOps = [])).push(op);
  schedulePersist(roomId);
}

// The one legacy room that is public by default; everything else reached by an
// invite code is a private ("friends") room unless explicitly created public.
const DEFAULT_PUBLIC_ROOM = 'MAIN';

// Always-open, always-listed public "prompt rooms" that anchor the lobby so it
// never looks empty: each is a kid-safe themed room anyone can drop into, shown
// in /api/rooms/public even at 0 users and never auto-closed (like MAIN). Each
// carries a small pool of kid-friendly prompts; the one shown rotates daily so
// the lobby feels fresh. Codes MUST be <=8 uppercase-alnum chars (the /join path
// normalizer uppercases + strips + slices to 8).
// Event Jam (EVENTS) is featured only while its code is free: a private room someone
// made at /join/EVENTS before this deploy is never taken over (server/eventCalendar.js).
const EVENTS_ROOM_FREE = eventsRoomCodeFree(ROOM_DIR);
if (!EVENTS_ROOM_FREE) console.warn('[events] The room code EVENTS belongs to someone else\'s room; the Event Jam room is off.');
const FEATURED_ROOMS = [
  { code: 'MAIN', title: 'Open Studio', emoji: '🎨', prompts: ['Draw anything you like!', 'Free draw, make something awesome', 'Your canvas, your rules'] },
  // Ink & Pencil: the Inktober room (independent participation, no official
  // affiliation or endorsement). One shared mural across the whole event: the
  // daily prompt rotates (server/inktober.js), the art is NEVER wiped. Ink and
  // pencil ops only, enforced at ingest. Seasonal: also off the 3-day refresh.
  { code: 'INKTOBER', title: 'Ink & Pencil', emoji: '🖋️', inktober: true, prompts: ['(inktober prompt)'] },
  { code: 'DOODLE', title: 'Doodle Jam', emoji: '✏️', prompts: ['Fill the page with doodles', 'Squiggles, swirls & shapes', 'One big group scribble'] },
  // Friendly Halloween room, replaces DINOS in public discovery for the
  // season. DINOS itself is retired (RETIRED_ROOM_CODES): files preserved,
  // still joinable by code, just no longer listed.
  { code: 'SPOOKY', title: 'Spooky Cute', emoji: '🎃', prompts: ['Draw a friendly ghost', 'A pumpkin with the biggest smile', 'A witch’s cat stirring soup', 'Not-scary monster parade'] },
  { code: 'SPACE', title: 'Outer Space', emoji: '🚀', prompts: ['Rockets, planets & friendly aliens', 'Build a space station', 'Your own little galaxy'] },
  { code: 'OCEAN', title: 'Under the Sea', emoji: '🐙', prompts: ['Fish, mermaids & sea monsters', 'A coral reef party', 'Deep-sea treasure hunt'] },
  { code: 'PETS', title: 'Pet Parade', emoji: '🐶', prompts: ['Draw the cutest pet', 'A puppy and a kitten', 'Your dream pet'] },
  { code: 'RAINBOW', title: 'Rainbow Lab', emoji: '🌈', prompts: ['Make the brightest rainbow', 'An explosion of color', 'Rainbow everything!'] },
  { code: 'CASTLE', title: 'Castles & Dragons', emoji: '🏰', prompts: ['Knights, castles & dragons', 'A magic kingdom', 'Build the tallest tower'] },
  { code: 'MEMEWALL', title: 'Meme Wall', emoji: '🎭', prompts: ['Redraw a meme from memory', 'Draw a meme-worthy face', 'Your pet as a meme', 'Invent a brand-new meme'] },
  { code: 'VIBES', title: 'Aesthetic Board', emoji: '✨', prompts: ['Draw your current vibe', 'A moodboard in one color', 'Cozy things only', 'Sunset gradient anything'] },
  { code: 'OCCORNER', title: 'OC Corner', emoji: '🐲', prompts: ['Draw your OC, friends add theirs', 'Your OC in a new outfit', 'Two OCs team up', 'Give your OC a sidekick'] },
  { code: 'GRAFFITI', title: 'Graffiti Wall', emoji: '🧱', prompts: ['Tag the wall, keep it kind', 'Bubble-letter your name', 'Sticker-style doodles', 'Paint a mini mural piece'] },
  // The ONE public animation room. Everywhere else, the film strip is a
  // private-room setting (set_animation), never on in public drawing rooms.
  { code: 'FLIPBOOK', title: 'Animation Studio', emoji: '🎬', animation: true, prompts: ['Animate a bouncing ball', 'Make a flower bloom frame by frame', 'A stick figure does a trick', 'Loop some rain falling'] },
  // The little-kids room: finger painting only. Wet canvas is always on,
  // smudging is the whole point, and there is NO chat (pre-readers).
  { code: 'FINGERS', title: 'Finger Paints', emoji: '🖐️', fingerPaint: true, prompts: ['Squish some colors together!', 'Paint with all ten fingers', 'Make the biggest rainbow smudge', 'Squishy squishy paint!'] },
  // Draw & Guess: one player draws a secret word, everyone else races to guess
  // it in chat. Always-on public game room; private rooms can flip it on too.
  { code: 'GUESS', title: 'Draw & Guess', emoji: '🎮', game: true, prompts: ['Guess what everyone is drawing!', 'Draw your word, no letters or numbers!', 'Race to guess it first'] },
  // Draw Phone: the telephone game. Everyone draws a secret prompt at once, then
  // passes it on, the next player guesses, the next draws the guess, and so on
  // until the whole silly chain reveals. Always-on public room; private rooms opt in.
  { code: 'PHONE', title: 'Draw Phone', emoji: '📞', phone: true, prompts: ['Draw the prompt, then pass it on!', 'Guess the drawing, then watch it drift', 'Telephone, but with doodles'] },
  // The Daily Challenge room: its prompt IS the day's challenge (see
  // server/dailyChallenges.js) and its canvas wipes fresh at UTC midnight -
  // the homepage's "come back tomorrow" loop. Wall posts made from this room
  // are auto-tagged into today's gallery.
  { code: 'DAILY', title: "Today's Challenge", emoji: '🗓️', daily: true, prompts: ['(daily challenge)'] },
  // Event Jam: a plain canvas whose prompt follows Drawesome's events calendar
  // (server/eventCalendar.js); these prompts show when no event is near. No event wipe.
  { code: 'EVENTS', title: 'Event Jam', emoji: '📅', calendar: true, prompts: ['Invent a brand-new holiday and draw its decorations', 'Draw a poster for your favorite day of the year', 'Draw a parade for something worth celebrating'] },
  { code: 'KALEIDO', title: 'Kaleido Jam', emoji: '🌀', symmetry: 'quad', prompts: ['Build a shared mandala', 'Turn one line into a magical pattern', 'Make a creature from symmetry'] },
  { code: 'QUEST', title: 'Canvas Quests', emoji: '🧭', quests: true, prompts: ['Complete three creative missions together', 'Team up on today’s art quests', 'Every artist helps finish the quest'] },
  { code: 'ORCHSTRA', title: 'Paint Orchestra', emoji: '🎵', orchestra: true, prompts: ['Paint a song together', 'Make color sound like music', 'Jam with brushes and shapes'] },
];
// A plain splice, not a conditional spread: test/room-bots-pure.test.mjs reads the list line by line.
if (!EVENTS_ROOM_FREE) FEATURED_ROOMS.splice(FEATURED_ROOMS.findIndex((r) => r.code === 'EVENTS'), 1);
const FEATURED_CODES = new Set(FEATURED_ROOMS.map((r) => r.code));
const FEATURED_INDEX = new Map(FEATURED_ROOMS.map((r, i) => [r.code, i]));
// Retired seasonal rooms: excluded from public discovery (forced unlisted) but
// their files are PROTECTED, the idle sweep must never delete the old mural,
// and the room stays joinable by its code. Also off the 3-day wipe cycle.
const RETIRED_ROOM_CODES = new Set(['DINOS']);

// ---- Flag rooms (the painted planet) ---------------------------------------
// /planet lets anyone click a country and color its flag together. Each flag
// is a public, kid-safe room whose code is FLAG + the ISO-3166 alpha-2 code
// (FLAGUS, FLAGMX: 6 chars, inside the 8-char code rule) and whose coloring
// sheet is PINNED to that flag's line-art (`flag:XX`, served from
// dist/flags-lineart). Nobody can swap or drop the sheet: the flag IS the room.
// They materialise on first visit (no boot seeding: 250 empty rooms would bury
// the lobby), survive the idle sweep like the featured rooms, and still take
// the ordinary 3-day public refresh so the flag comes back blank for the next
// class. The valid set is whatever line-art shipped in the build.
const FLAG_LINEART_DIR = join(__dirname, 'dist', 'flags-lineart');
let flagCodesCache = null;
function flagCodes() {
  if (flagCodesCache) return flagCodesCache;
  try {
    flagCodesCache = new Set(readdirSync(FLAG_LINEART_DIR).filter((f) => /^[A-Z]{2}\.png$/.test(f)).map((f) => f.slice(0, 2)));
  } catch {
    flagCodesCache = new Set();
  }
  return flagCodesCache;
}
function flagCodeOf(roomId) {
  const m = /^FLAG([A-Z]{2})$/.exec(String(roomId || ''));
  return m && flagCodes().has(m[1]) ? m[1] : null;
}
function isFlagRoom(roomId) { return flagCodeOf(roomId) !== null; }
// Display names for flag-room titles. Loaded from the same table /planet uses
// so the lobby card and the map agree; the code is the fallback.
let flagNamesCache = null;
function flagName(code) {
  if (!flagNamesCache) {
    try { flagNamesCache = JSON.parse(readFileSync(join(__dirname, 'src', 'data', 'world-paths.json'), 'utf8')).names || {}; } catch { flagNamesCache = {}; }
  }
  return flagNamesCache[code] || code;
}
function flagEmoji(code) {
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
function flagRoomTitle(code) { return `${flagEmoji(code)} ${flagName(code)} flag`; }
function flagRoomPrompt(code) { return `${flagEmoji(code)} Color in the flag of ${flagName(code)}, together!`; }
// Re-assert the invariants a flag room can never lose (boot, wipe, sheet ops).
function pinFlagRoom(room, roomId) {
  const code = flagCodeOf(roomId);
  if (!code) return false;
  room.audience = 'kid_safe';
  room.listed = true;
  room.title = flagRoomTitle(code);
  room.sheetId = `flag:${code}`;
  return true;
}
const ANIMATION_ROOM_CODES = new Set(FEATURED_ROOMS.filter((r) => r.animation).map((r) => r.code));
const FINGER_PAINT_CODES = new Set(FEATURED_ROOMS.filter((r) => r.fingerPaint).map((r) => r.code));
const GAME_ROOM_CODES = new Set(FEATURED_ROOMS.filter((r) => r.game).map((r) => r.code));
const PHONE_ROOM_CODES = new Set(FEATURED_ROOMS.filter((r) => r.phone).map((r) => r.code));

const SYMMETRY_MODES = Object.freeze({
  none: { mode: 'none', copies: 1 },
  mirror: { mode: 'mirror', copies: 2 },
  quad: { mode: 'quad', copies: 4 },
  radial: { mode: 'radial', copies: 8 },
});

function normalizeRoomSymmetry(value) {
  const mode = typeof value === 'string' ? value : value?.mode;
  return SYMMETRY_MODES[mode] || SYMMETRY_MODES.none;
}

function normalizeQuestState(value, roomId) {
  const daily = questSetFor(roomId);
  const currentValue = roomId === 'QUEST' && value?.setId !== daily.setId ? null : value;
  const ids = Array.isArray(currentValue?.missionIds) ? currentValue.missionIds.slice(0, 3) : daily.missions.map((mission) => mission.id);
  const valid = questMissions(ids);
  const missionIds = valid.length === 3 ? valid.map((mission) => mission.id) : daily.missions.map((mission) => mission.id);
  return {
    setId: typeof currentValue?.setId === 'string' ? currentValue.setId.slice(0, 48) : daily.setId,
    missionIds,
    completedIds: new Set(Array.isArray(currentValue?.completedIds) ? currentValue.completedIds.filter((id) => missionIds.includes(id)) : []),
    nominations: new Map(),
  };
}

function questPayload(room) {
  if (!room.quests) return null;
  const counts = {};
  for (const id of room.quests.missionIds) counts[id] = room.quests.nominations.get(id)?.size || 0;
  return {
    setId: room.quests.setId,
    missions: questMissions(room.quests.missionIds),
    completedIds: Array.from(room.quests.completedIds),
    counts,
    needed: Math.max(1, Math.floor(room.users.size / 2) + 1),
  };
}

function storybookPayload(room) {
  if (!room.storybook?.enabled) return null;
  return {
    ...room.storybook,
    pages: room.storybook.pages.map((page) => {
      const prompt = storybookPrompt(page.promptId);
      return { ...page, title: prompt.title, prompt: prompt.prompt };
    }),
  };
}

// ---- Shared animation frames -----------------------------------------------
// In an animation room the frames themselves are shared state (Google-Docs
// model): draw ops carry a frameId, frame add/remove/reorder/duration are
// relayed + persisted, and rejoiners replay the whole flipbook exactly like the
// mural. Caps REJECT at ingest (frame_full) rather than FIFO-trim, which would
// silently rot the earliest frames of an animation.
// Frame caps used to be a MEMORY budget (every client held a ~40MB full-res
// canvas per frame, so 8 frames). Every server-synced animation room, the
// public FLIPBOOK included, now keeps only the active frame (+ neighbors) as
// live canvases and the rest as ops + a ~100KB WebP raster
// (src/utils/frameRasters.js), so the ceiling is the OP budget below instead.
// Public: 240 frames ≈ 30s at the default 120ms (~8fps), 24s at 10fps, a real
// short film. FLIPBOOK is hostless, so it is one scene: this IS its length.
const MAX_ANIM_FRAMES_PUBLIC = Number(process.env.MAX_ANIM_FRAMES_PUBLIC || 240);
// Private rooms: 60 frames a scene (5s at 12fps), minutes with scenes, holds
// and loops. (A fork of a longer FLIPBOOK film copies whole, this caps adding.
// Per-scene length for private rooms is a pricing-tier lever: see
// docs/pricing-tiers.md before raising it.)
const MAX_ANIM_FRAMES_PRIVATE = Number(process.env.MAX_ANIM_FRAMES_PRIVATE || 60);
// Bound a single op's serialized weight (image ops embed dataURLs, a photo
// import is a few MB; nothing legitimate approaches this).
const MAX_OP_DATAURL_CHARS = Number(process.env.MAX_OP_DATAURL_CHARS || 8_000_000);
const JOIN_MISS_PER_MIN = Number(process.env.JOIN_MISS_PER_MIN || 40);
const MAX_OP_STAMP_CHARS = 96_000; // = the client's MAX_INLINE_STAMP_CHARS (brushes.js)
const MAX_DRAW_MESSAGE_CHARS = Number(process.env.MAX_DRAW_MESSAGE_CHARS || 128_000);
// A fill op is a handful of numbers and a colour (src/utils/fill.js).
const MAX_FILL_MESSAGE_CHARS = 1024;
const MAX_DRAW_POINTS_PER_OP = Number(process.env.MAX_DRAW_POINTS_PER_OP || 2048);
const FRAME_OP_CAP = Number(process.env.FRAME_OP_CAP || 1500);
// Scenes break the per-room frame ceiling without breaking the memory budget:
// an animation room is one SEGMENT of up to MAX_SCENES scenes (each capped by
// MAX_ANIM_FRAMES_*), but clients only ever HYDRATE one scene's frames (and
// only the active few as canvases), so RAM stays small. Scene creation is
// host-only, which also means the public FLIPBOOK playground (hostless by
// design) stays single-scene. Multi-segment "productions" (several linked
// rooms stitched into one film) build on top of this: see
// docs/animation-rooms-spec.md.
const MAX_SCENES = Number(process.env.MAX_SCENES || 40);
// A whole segment's op budget (protects the room file + join/fetch payloads;
// per-frame caps alone would allow 160 x 1500 = 240k ops ≈ 260MB JSON).
const MAX_ANIM_ROOM_OPS = Number(process.env.MAX_ANIM_ROOM_OPS || 120000);
// The public FLIPBOOK's whole-film budget. A public joiner downloads every op
// of the (single) scene, so this is sized for a phone on school wifi: ~100 ops
// a frame across 240 frames (real FLIPBOOK frames average ~20; an op is ~1.5KB
// raw and the socket deflates ~10x). Rejected at ingest like the private cap.
const MAX_PUBLIC_ANIM_OPS = Number(process.env.MAX_PUBLIC_ANIM_OPS || 24000);
function animOpBudget(audience) {
  return audience === 'kid_safe' ? MAX_PUBLIC_ANIM_OPS : MAX_ANIM_ROOM_OPS;
}
// The most ops a room may hold after a reload. Multi-frame rooms are capped at
// INGEST (per frame + animOpBudget) and must never be FIFO-trimmed on load: a
// front trim deletes the FIRST frames' drawings. Single-canvas rooms keep the
// rolling mural cap.
function historyCeiling(audience, multiFrame) {
  if (multiFrame) return animOpBudget(audience);
  return audience === 'kid_safe' ? MAX_PUBLIC_HISTORY : MAX_HISTORY;
}
// Film timing (mirrors src/utils/filmPlan.js): a frame can HOLD up to 10s, a
// scene can LOOP up to 20x and carry a camera move, minutes of film without
// minutes of frames.
const MAX_FRAME_HOLD_MS = 10000;
const MAX_SCENE_LOOPS = 20;
const CAMERA_PRESETS = new Set(['none', 'pan-right', 'pan-left', 'pan-down', 'pan-up', 'zoom-in', 'zoom-out']);
// Phase-4 timing handshake (PHASE4-CONTRACT.md): the public FLIPBOOK room
// holds each frame 1–3 SECONDS (default 1s); every other room, public,
// private animation, local, keeps the ordinary 40..10000ms range with the
// 120ms default. The server ENFORCES the FLIPBOOK band on new/duplicate
// frames, frame_duration and persisted loads; clients filter their hold
// steps inside it. Never 30s a frame.
const FLIPBOOK_ROOM_CODE = 'FLIPBOOK';
const ORDINARY_FRAME_TIMING = Object.freeze({ minMs: 40, maxMs: MAX_FRAME_HOLD_MS, defaultMs: 120 });
const FLIPBOOK_FRAME_TIMING = Object.freeze({ minMs: 1000, maxMs: 3000, defaultMs: 1000 });
function frameTimingFor(roomId) {
  const t = roomId === FLIPBOOK_ROOM_CODE ? FLIPBOOK_FRAME_TIMING : ORDINARY_FRAME_TIMING;
  return { minMs: t.minMs, maxMs: t.maxMs, defaultMs: t.defaultMs };
}
function clampHold(value) {
  return Math.max(40, Math.min(MAX_FRAME_HOLD_MS, Number(value) || 120));
}
// Room-aware hold clamp: FLIPBOOK frames are pinned to the 1–3s band
// (malicious or legacy values normalize into it), everything else is the
// ordinary clamp above.
function clampHoldFor(roomId, value) {
  if (roomId !== FLIPBOOK_ROOM_CODE) return clampHold(value);
  return Math.max(FLIPBOOK_FRAME_TIMING.minMs, Math.min(FLIPBOOK_FRAME_TIMING.maxMs, Number(value) || FLIPBOOK_FRAME_TIMING.defaultMs));
}
function clampLoops(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(1, Math.min(MAX_SCENE_LOOPS, n)) : 1;
}
function sceneRuntimeMs(room, scene) {
  return framesOfScene(room, scene.id).reduce((sum, f) => sum + (f.durationMs || 120), 0) * clampLoops(scene.loops);
}

// ---- Shared layer stacks ---------------------------------------------------
// Layer STRUCTURE is room state (order, name, visibility, opacity, lock) and
// every op records the layer it was drawn on (op.layerId). Pixels never travel:
// a client rebuilds a layer by replaying that layer's ops in server order, which
// is what makes a reload, a rejoin and a collaborator all agree on the stack.
//
// Each layer is a full-size canvas in EVERY client, so the cap is a memory
// contract as much as a moderation one, animation frames multiply frames x
// layers, hence the smaller animation cap (matches the client's MAX_LAYERS /
// ANIM_MAX_LAYERS in src/App.jsx).
const MAX_ROOM_LAYERS = Number(process.env.MAX_ROOM_LAYERS || 6);
const MAX_ROOM_LAYERS_ANIM = Number(process.env.MAX_ROOM_LAYERS_ANIM || 3);
const LAYER_NAME_MAX = 40;
const LAYER_ID_MAX = 24;
// The base layer a legacy room's untagged ops already live on.
const BASE_LAYER_ID = 'L0';

function clampOpacity(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

// Layer meta in, layer meta out: ids are server-minted (so every client agrees
// on them), names bounded, order preserved, duplicates dropped, capped.
function sanitizeLayers(list, cap = MAX_ROOM_LAYERS) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  const layers = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' ? raw.id.slice(0, LAYER_ID_MAX) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    layers.push({
      id,
      name: typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim().slice(0, LAYER_NAME_MAX)
        : `Layer ${layers.length + 1}`,
      visible: raw.visible !== false,
      opacity: clampOpacity(raw.opacity),
      locked: !!raw.locked,
    });
    if (layers.length >= cap) break;
  }
  return layers.length ? layers : null;
}

// Every frame always owns at least one layer, so "no layer list", every room
// written before shared layers existed, is not a special case anywhere
// downstream: its ops are untagged and land on layers[0], exactly where they
// went before.
function defaultLayers() {
  return [{ id: BASE_LAYER_ID, name: 'Canvas', visible: true, opacity: 1, locked: false }];
}

function layerCapFor(room) {
  return room.animationEnabled ? MAX_ROOM_LAYERS_ANIM : MAX_ROOM_LAYERS;
}

// Frame + layer ids share the room's op counter (frame ids already did), so an
// id is unique and monotonic regardless of which one minted it.
function mintLayerId(room) {
  room.opSeq = (room.opSeq || 0) + 1;
  return `L${room.opSeq}`;
}

// Same power model as set_wet / set_symmetry: hosts only in public rooms, any
// member in a private one, and never while a host has the room locked.
function canEditLayers(room, user) {
  if (!user) return false;
  if (room.locked && !isHost(room, user)) return false;
  if (room.audience === 'kid_safe' && !isHost(room, user)) return false;
  // Fun mode (goo/smudge) is single-layer by contract: its renderers sample and
  // displace layer 0 directly, so a second layer would read the wrong pixels.
  if (room.brushMode === 'fun') return false;
  return true;
}

// The frame a layer message targets. frameId omitted = the room's first frame,
// matching how untagged ops resolve.
function layerTargetFrame(room, frameId) {
  if (!room || !Array.isArray(room.frames) || !room.frames.length) return null;
  if (frameId == null) return room.frames[0];
  const id = String(frameId).slice(0, LAYER_ID_MAX);
  return room.frames.find((f) => f.id === id) || null;
}

// The layer a frame's ops land on: the named one, else the base. A named layer
// that no longer exists (raced a delete) falls back to the base only for
// REPLAY; the live op path drops it instead (see case 'op').
function layerFor(frame, layerId) {
  if (!frame || !Array.isArray(frame.layers) || !frame.layers.length) return null;
  if (layerId == null) return frame.layers[0];
  return frame.layers.find((l) => l.id === layerId) || null;
}

// An op is a host? No, but a layer is: drop drawing on a locked layer unless
// the sender is a host. Belt to the client's braces (the canvas is disabled too).
function canDrawOnLayer(room, user, frame, layer) {
  if (!layer) return false;
  if (layer.locked && !isHost(room, user)) return false;
  return true;
}

// Collapse every other layer of a frame onto `intoId`: each dropped layer's ops
// are re-tagged onto the target (op order preserved, so the composite is what
// the stack showed) and the layers themselves are removed. Used by merge-down,
// the fun-mode toggle, and anything else that must stay single-layer for the
// layer-0-only renderers (goo / smudge / the wet-mix mirror).
//
// Caveat worth knowing: a re-tagged eraser op now cuts the target layer's ink
// too, which is exactly why merge-down refuses a layer that has erased strokes
// (see the layer_merge case), fun mode accepts it, because its contract is one
// layer and there is no eraser UI there.
function collapseFrameLayers(room, frame, intoId) {
  const into = frame.layers.find((l) => l.id === intoId);
  if (!into) return [];
  const dropped = frame.layers.filter((l) => l.id !== intoId).map((l) => l.id);
  if (!dropped.length) return [];
  const gone = new Set(dropped);
  for (const op of room.history) {
    if (gone.has(op.layerId) && opFrameId(room, op) === frame.id) op.layerId = intoId;
  }
  room.fillLedger = null; // ops changed layer in place: the ledger is built again on next use
  room.collapseMemo = null;
  // A wipe's undo buffer holds ops that are not in history, re-tag them too or
  // "bring it back" would resurrect a layer that no longer exists.
  if (Array.isArray(room.lastCleared)) {
    for (const op of room.lastCleared) {
      if (gone.has(op.layerId) && opFrameId(room, op) === frame.id) op.layerId = intoId;
    }
  }
  frame.layers = frame.layers.filter((l) => l.id === intoId);
  return dropped;
}

// Whether collapsing `frame`'s layers onto its base layer would change a
// fill: a fill floods whatever its own layer held at that moment, so a fill on
// an upper layer would then meet the base layer's ink, and a base-layer fill
// would meet the ink an upper layer had before it (layer_merge refuses the
// same two cases for one pair of layers).
//
// The answer is kept until the history or the frames change (a refused fun
// mode or flatten would otherwise read the whole history every time it is
// asked; fix round 3, D1).
function collapseMovesFill(room, frame) {
  if (!Array.isArray(frame.layers) || frame.layers.length <= 1) return false;
  const history = room.history;
  const key = `${room.historyGen}|${history.length}|${fillShapeKey(room)}`;
  let memo = room.collapseMemo;
  if (!memo || memo.key !== key || memo.head !== history[0] || memo.tail !== history[history.length - 1]) {
    memo = room.collapseMemo = { key, head: history[0], tail: history[history.length - 1], frames: new Map() };
  }
  if (!memo.frames.has(frame.id)) memo.frames.set(frame.id, readCollapseMovesFill(room, frame));
  return memo.frames.get(frame.id);
}
function readCollapseMovesFill(room, frame) {
  const base = frame.layers[0].id;
  let upperInkSeen = false;
  for (const op of room.history) {
    if (opFrameId(room, op) !== frame.id) continue;
    const onLayer = op.layerId || base;
    if (onLayer !== base) {
      if (op.kind === 'fill') return true;
      upperInkSeen = true;
    } else if (op.kind === 'fill' && upperInkSeen) {
      return true;
    }
  }
  return false;
}

function sanitizeFrames(list, layerCap = MAX_ROOM_LAYERS, roomId = null) {
  if (!Array.isArray(list)) return null;
  const frames = list
    .filter((f) => f && typeof f.id === 'string' && f.id.length <= 24)
    .map((f) => ({
      id: f.id,
      // Legacy FLIPBOOK films persisted out-of-band holds: the canonical
      // server meta normalizes them into the 1–3s band on load.
      durationMs: clampHoldFor(roomId, f.durationMs),
      sceneId: typeof f.sceneId === 'string' && f.sceneId.length <= 24 ? f.sceneId : null,
      layers: sanitizeLayers(f.layers, layerCap) || defaultLayers(),
    }));
  return frames.length ? frames : null;
}

function sanitizeScenes(list) {
  if (!Array.isArray(list)) return null;
  const scenes = list
    .filter((s) => s && typeof s.id === 'string' && s.id.length <= 24)
    .map((s) => ({
      id: s.id,
      name: typeof s.name === 'string' ? s.name.slice(0, 30) : 'Scene',
      loops: clampLoops(s.loops),
      camera: CAMERA_PRESETS.has(s.camera) ? s.camera : 'none',
    }));
  return scenes.length ? scenes : null;
}

// The frame an op belongs to (legacy untagged ops live on the first frame).
function opFrameId(room, op) {
  return op.frameId || (room.frames[0] && room.frames[0].id) || 'f0';
}

// The layer an op paints on, as clients route it: its frame, and the layer it
// names or else the frame's first layer. One key per (frame, layer).
function opLayerKeyFn(room) {
  const firstLayer = new Map(room.frames.map((frame) => [frame.id, frame.layers?.[0]?.id || '']));
  return (op) => {
    const frameId = opFrameId(room, op);
    return `${frameId}|${op.layerId || firstLayer.get(frameId) || ''}`;
  };
}

// Saved hiddenWith pairs back into a Map, keeping only fills that are still hidden.
function loadHiddenWith(pairs, hiddenOpIds) {
  const hidden = new Set(Array.isArray(hiddenOpIds) ? hiddenOpIds : []);
  const map = new Map();
  for (const entry of Array.isArray(pairs) ? pairs : []) {
    if (!Array.isArray(entry) || !hidden.has(entry[0]) || !Array.isArray(entry[1]) || !entry[1].length) continue;
    map.set(entry[0], new Set(entry[1]));
  }
  return map;
}

// Hide ops, and every fill that leans on them (server/fillDeps.js): a fill
// poured into an outline goes when the outline goes, instead of flooding its
// box with colour on the next rebuild. Only ops not hidden yet count (a fill
// made after an op was hidden was made without it). Returns the ids that
// became hidden.
function hideOpsAndTheirFills(room, ids) {
  if (!room.hiddenWith) room.hiddenWith = new Map();
  const fresh = new Set(ids.filter((opId) => !room.hiddenOpIds.has(opId)));
  const added = [];
  for (const opId of ids) {
    if (!room.hiddenOpIds.has(opId)) added.push(opId);
    room.hiddenOpIds.add(opId);
    room.hiddenWith.delete(opId); // hidden on its own now: only a restore of it brings it back
  }
  if (!fresh.size) return added;
  const leaning = fillDependents([room.history], (op) => fresh.has(op.opId), opLayerKeyFn(room));
  for (const [fillId, roots] of leaning) {
    if (room.hiddenOpIds.has(fillId) && !room.hiddenWith.has(fillId)) continue; // already hidden on its own
    if (!room.hiddenOpIds.has(fillId)) added.push(fillId);
    room.hiddenOpIds.add(fillId);
    const known = room.hiddenWith.get(fillId) || new Set();
    for (const root of roots) known.add(root);
    room.hiddenWith.set(fillId, known);
  }
  return added;
}

// Restore ops; a fill hidden only with them comes back once nothing it leans
// on is still hidden. Returns how many ops became visible.
function restoreOpsAndTheirFills(room, ids) {
  let restored = 0;
  for (const opId of ids) {
    if (room.hiddenOpIds.delete(opId)) restored += 1;
    room.hiddenWith?.delete(opId);
  }
  if (room.hiddenWith?.size) {
    for (const [fillId, roots] of room.hiddenWith) {
      for (const opId of ids) roots.delete(opId);
      if (roots.size) continue;
      room.hiddenWith.delete(fillId);
      if (room.hiddenOpIds.delete(fillId)) restored += 1;
    }
  }
  return restored;
}

// A scene's frames, in flat-array order (scene blocks stay contiguous).
function framesOfScene(room, sceneId) {
  return room.frames.filter((f) => f.sceneId === sceneId);
}

// Light scene metadata for pagers: ids, names, and per-frame timing (durations
// ride along so a stitched film export knows every frame's length up front,
// and layer meta rides along so an offline export can rebuild each layer).
function scenesMeta(room) {
  return room.scenes.map((s) => ({
    id: s.id,
    name: s.name,
    loops: clampLoops(s.loops),
    camera: CAMERA_PRESETS.has(s.camera) ? s.camera : 'none',
    frames: framesOfScene(room, s.id).map((f) => ({ id: f.id, durationMs: f.durationMs, layers: f.layers })),
  }));
}

// ---- Productions: several segment rooms tied into one film -----------------
// A production is a tiny manifest, { id, title, segments: [roomCode…] } -
// stored under DATA_DIR/.productions. Segment rooms are ordinary private
// animation rooms (all moderation/host machinery untouched); the storyboard
// UI pages between them and the film export walks them client-side. Access
// model matches invites: knowing a segment's room code is being in the crew.
const PRODUCTIONS_DIR = join(DATA_DIR, '.productions');
const MAX_PRODUCTION_SEGMENTS = Number(process.env.MAX_PRODUCTION_SEGMENTS || 6);
const productions = new Map(); // id -> manifest (lazily loaded)

function productionFile(id) {
  return join(PRODUCTIONS_DIR, `${String(id).replace(/[^a-z0-9]/gi, '').slice(0, 32)}.json`);
}

function getProduction(id) {
  if (!id) return null;
  if (!productions.has(id)) {
    try {
      const data = JSON.parse(readFileSync(productionFile(id), 'utf8'));
      if (data && Array.isArray(data.segments)) {
        productions.set(id, {
          id: String(data.id || id).slice(0, 32),
          title: typeof data.title === 'string' ? data.title.slice(0, 48) : 'Our Movie',
          segments: data.segments.map((c) => String(c).slice(0, 16)),
          createdAt: Number(data.createdAt) || Date.now(),
        });
      }
    } catch {
      return null;
    }
  }
  return productions.get(id) || null;
}

function saveProduction(production) {
  try {
    mkdirSync(PRODUCTIONS_DIR, { recursive: true });
    writeFileSync(productionFile(production.id), JSON.stringify(production));
  } catch {
    // best-effort, the in-memory manifest keeps the session working
  }
}

// The storyboard payload: per-segment title, live crew count, frame count and
// runtime, so the board reads like a call sheet ("Part 2 · 3 painting · 12s").
function productionSummary(production) {
  return {
    id: production.id,
    title: production.title,
    maxSegments: MAX_PRODUCTION_SEGMENTS,
    segments: production.segments.map((code, index) => {
      // LIVE rooms only, never getRoom() here, or every idle sibling segment
      // gets parsed off disk and pinned in the `rooms` map (the productionId
      // auto-close exemption then never evicts it). Dead segments report
      // disk-free defaults; their real title/frames restore when someone joins.
      const room = rooms.get(code);
      return {
        code,
        index,
        title: (room && room.title) || `Part ${index + 1}`,
        users: room ? room.users.size : 0,
        // Live crew chips for the storyboard: LIVE rooms only (never getRoom
        // an idle segment). Just the already-public {name,color}, capped.
        crew: room ? Array.from(room.users.values()).slice(0, 6).map((u) => ({ name: u.name, color: u.color })) : [],
        frames: room ? room.frames.length : 0,
        scenes: room ? room.scenes.length : 0,
        runtimeMs: room ? room.scenes.reduce((sum, sc) => sum + sceneRuntimeMs(room, sc), 0) : 0,
      };
    }),
  };
}

// Fan a production update out to every LIVE member room of the film.
function broadcastProduction(production) {
  const message = { type: 'production_state', production: productionSummary(production) };
  for (const code of production.segments) {
    if (rooms.has(code)) {
      broadcast(code, message);
    }
  }
}

// One scene's shareable state: its frame list + the visible ops that live on
// those frames. This is what joins, scene switches, and resyncs deliver -
// never the whole movie, so client memory stays at one scene's worth.
function sceneHistoryMsg(room, sceneId) {
  const frames = framesOfScene(room, sceneId);
  const ids = new Set(frames.map((f) => f.id));
  return {
    type: 'history',
    sceneId,
    scenes: scenesMeta(room),
    frames,
    ops: visibleHistory(room).filter((op) => ids.has(opFrameId(room, op))),
  };
}

// Rebuild the per-frame op counts (after bulk history mutations: moderation
// removes, undo_clear restores, room load). O(history), moderation-frequency.
function recountFrameOps(room) {
  const counts = new Map(room.frames.map((f) => [f.id, 0]));
  for (const op of room.history) {
    const fid = opFrameId(room, op);
    counts.set(fid, (counts.get(fid) || 0) + 1);
  }
  room.frameOpCounts = counts;
}

function strokeHistoryKey(op) {
  return JSON.stringify([op.userId || '', op.frameId || '', op.strokeId]);
}

function hydrateHistorySettings(history) {
  const settingsByStroke = new Map();
  for (const op of history) {
    if (!op || op.kind !== 'draw' || !op.strokeId) continue;
    const key = strokeHistoryKey(op);
    if (op.settings && typeof op.settings === 'object' && !Array.isArray(op.settings)) {
      settingsByStroke.set(key, op.settings);
    } else if (settingsByStroke.has(key)) {
      op.settings = settingsByStroke.get(key);
    }
    if (op.end) settingsByStroke.delete(key);
  }
  return history;
}

// Keep counters accurate in O(removed ops), without recounting the full mural
// on every incoming point batch. Carry settings for older settings-once clients
// onto only their first surviving op; the author and cel scope prevent collisions.
function trimHistoryFront(room) {
  // A public room sheds every paint bot op before any person's op is trimmed
  // (server/roomBots.js). It may replace room.history, so it runs first.
  roomBots?.shedForCap(room);
  const history = room.history;
  const excess = history.length - historyCapFor(room);
  if (excess <= 0) return;
  // The fill ledger (if the room has one) is caught up first, then told what went.
  const ledger = room.fillLedger ? fillLedgerFor(room, { build: false }) : null;
  // splice in place (no throwaway slice allocations on the per-op hot path).
  const removed = history.splice(0, excess);
  noteFillTrim(room, ledger, removed);
  const carried = new Map();
  for (const op of removed) {
    const frameId = opFrameId(room, op);
    room.frameOpCounts.set(frameId, Math.max(0, (room.frameOpCounts.get(frameId) || 0) - 1));
    if (op && op.kind === 'draw' && op.strokeId && op.settings) {
      carried.set(strokeHistoryKey(op), op.settings);
    }
    // A completed stroke has no continuation to repair. Avoid scanning the
    // entire history after every ordinary one-op shape/brush stroke at the cap.
    if (op && op.kind === 'draw' && op.strokeId && op.end) carried.delete(strokeHistoryKey(op));
  }
  noteTrimmedOps(room, removed); // keeps the count of paint bot ops exact
  if (carried.size) {
    for (const op of history) {
      if (!op || op.kind !== 'draw' || !op.strokeId) continue;
      const key = strokeHistoryKey(op);
      if (!carried.has(key)) continue;
      if (!op.settings) op.settings = carried.get(key);
      carried.delete(key);
      if (!carried.size) break;
    }
  }
  dropFillsLeaningOn(room, removed);
  // A baked snapshot stays valid only while every op past its opId still
  // survives in history. If this trim cut into the tail (ops newer than the
  // snapshot were dropped), the snapshot no longer represents "everything
  // before the tail", drop it so joins fall back to full-history replay.
  if (room.snapshotOpId > 0 && history.length && (history[0].opId || 0) > room.snapshotOpId + 1) {
    invalidateRoomSnapshot(room);
  }
}

// ---- The room's fill ledger (server/fillLedger.js) ----------------------------
// What a frame's fills cost a replay and the last op on each layer, kept as
// running totals: the fill budget is checked for every fill a socket sends,
// and reading the history for each one let a few sockets stall the server
// (fix round 3, D1). One per room, built on first need, then caught up from
// the history itself as ops are appended and told what the front trim cuts
// off (trimHistoryFront). A new history generation, a change to the frames or
// layers (they route ops to layers), or a change to the ops themselves
// (collapseFrameLayers drops it) makes the next use build a new one.
function fillShapeKey(room) {
  let key = '';
  for (const frame of room.frames) {
    key += `${frame.id}:`;
    for (const layer of frame.layers || []) key += `${layer.id},`;
    key += '|';
  }
  return key;
}
function fillLedgerFor(room, { build = true } = {}) {
  const history = room.history;
  const shape = fillShapeKey(room);
  let entry = room.fillLedger;
  const inStep = !!entry && entry.gen === room.historyGen && entry.shape === shape
    && history.length >= entry.size
    && (entry.size === 0 || (history[0] === entry.head && history[entry.size - 1] === entry.tail));
  if (!inStep) {
    if (!build) {
      room.fillLedger = null;
      return null;
    }
    entry = {
      gen: room.historyGen, shape, size: 0, head: null, tail: null,
      ledger: createFillLedger(opLayerKeyFn(room), (op) => opFrameId(room, op)),
    };
    room.fillLedger = entry;
  }
  for (let i = entry.size; i < history.length; i += 1) entry.ledger.append(history[i]);
  entry.size = history.length;
  entry.head = history.length ? history[0] : null;
  entry.tail = history.length ? history[history.length - 1] : null;
  return entry.ledger;
}
// trimHistoryFront cut `removed` off the front; `ledger` was caught up just before.
function noteFillTrim(room, ledger, removed) {
  const entry = room.fillLedger;
  if (!ledger || !entry || entry.ledger !== ledger) return;
  ledger.trim(removed);
  const history = room.history;
  entry.size = history.length;
  entry.head = history.length ? history[0] : null;
  entry.tail = history.length ? history[history.length - 1] : null;
}

// Whether a new fill fits its frame's fill budget (big fills and small fills,
// src/utils/fill.js fillBudgetVerdict; recolours cost no pages but count
// against FILL_OPS_PER_FRAME like any fill), and whether it really is a
// recolour of the fill before it on its layer. Read off the room's fill
// ledger: no walk of the history, however long it is. Hidden fills count too
// (server/fillLedger.js says why).
function fillFitsFrame(room, fill, frameId) {
  const ledger = fillLedgerFor(room);
  const { counted, chained, fills } = ledger.plan([fill]);
  const verdict = { ...fillBudgetVerdict(ledger.cost(frameId), counted, fills), chain: chained > 0 };
  // Refused while the frame holds hidden fills: say they count too (a host
  // can remove them for good to make room).
  if (!verdict.ok && room.hiddenOpIds.size) {
    verdict.hidden = ledger.fillsOfFrame(frameId).some((op) => room.hiddenOpIds.has(op.opId));
  }
  return verdict;
}

// "Bring it back" after a frame's clear puts the cleared ops back in front of
// whatever was drawn on the frame since. Fills drawn since already use the
// frame's fill budget, so the cleared fills come back oldest first only while
// it allows; the rest stay cleared (fix round 3, D3: otherwise clear, fill,
// bring back, again and again, would grow a frame past any budget).
function clearedFillsThatFit(room, frameId, ops) {
  if (!ops.some((op) => op && op.kind === 'fill')) return { ops, dropped: [] };
  const base = fillLedgerFor(room).cost(frameId);
  const back = createFillLedger(opLayerKeyFn(room), (op) => opFrameId(room, op));
  const kept = [];
  const dropped = [];
  for (const op of ops) {
    if (op && op.kind === 'fill') {
      const { counted, fills } = back.plan([op]);
      const now = back.cost(frameId);
      if (fills && !fillBudgetVerdict({ total: base.total + now.total, big: base.big + now.big, fills: base.fills + now.fills }, counted, fills).ok) {
        dropped.push(op);
        continue;
      }
    }
    back.append(op);
    kept.push(op);
  }
  return { ops: kept, dropped };
}

// A fill poured into an outline the history cap just cut off would flood its
// whole box on every later rebuild (a square of colour nobody drew), so it
// goes with that outline (server/fillDeps.js says which fills lean on an op:
// only those inside it, never a background fill around a doodle). Live
// screens keep what they have, as for the trimmed ops themselves. An op that
// was already hidden took its fills with it when it was hidden. (Every replay
// also paints nothing for a fill whose outline has gone, src/utils/fill.js
// applyFillOp; this keeps such fills out of the stored history as well.)
//
// This runs on every op once a room is at its cap, so it stays cheap: nothing
// at all while the room holds no fill (room.fillScan, re-read only when the
// history is replaced or a fill arrives); a stroke is looked at when its
// first op is trimmed, and again at a later op only if a fill has arrived
// since (room.trimRoots: a fill poured after the stroke's first ops went);
// and it reads the rest of a trimmed stroke that is still stored (it follows
// soon after; at most TRIM_STROKE_WINDOW ops are read for it) and, from the
// fill ledger's grid, only the fills whose box lies inside a trimmed op's box
// (fix round 4, N1: reading every fill on the layer for each trimmed stroke
// let a room of ten thousand tiny fills stall the server), never the history.
// The fills it does drop leave the ledger in step (no rebuild), and a fill
// can be dropped only once, so drops happen no faster than fills arrive.
const TRIM_ROOTS_REMEMBERED = 1024;
const TRIM_STROKE_WINDOW = 4000;
function roomMayHoldFills(room) {
  const scan = room.fillScan;
  return !(scan && scan.gen === room.historyGen && !scan.any);
}
function dropFillsLeaningOn(room, removed) {
  if (!roomMayHoldFills(room)) return;
  if (!(room.trimRoots instanceof Map)) room.trimRoots = new Map();
  const seen = room.trimRoots;
  const epoch = `${room.historyGen}:${room.fillAppends || 0}`;
  const gone = [];
  for (const op of removed) {
    if (!op || op.kind === 'fill' || room.hiddenOpIds.has(op.opId)) continue;
    if (op.kind === 'draw' && typeof op.strokeId === 'string') {
      const key = strokeHistoryKey(op);
      if (seen.get(key) === epoch) continue;
      seen.delete(key);
      seen.set(key, epoch);
      if (seen.size > TRIM_ROOTS_REMEMBERED) seen.delete(seen.keys().next().value);
    }
    gone.push(op);
  }
  if (!gone.length) return;
  const ledger = fillLedgerFor(room);
  if (!ledger.fillCount) {
    room.fillScan = { gen: room.historyGen, any: false };
    return;
  }
  const layerKeyOf = opLayerKeyFn(room);
  const layers = new Set(gone.map(layerKeyOf));
  if (!ledger.hasFillsOn(layers)) return; // the per-op common case: no fill on that layer
  // The rest of each trimmed stroke that has not ended yet (in order, with
  // the fills on those layers among them, as fillDependents reads them).
  const goneStrokes = new Set();
  for (const op of gone) if (op.kind === 'draw' && typeof op.strokeId === 'string') goneStrokes.add(`${op.userId}:${op.strokeId}`);
  const open = new Set();
  for (const op of removed) {
    if (!op || op.kind !== 'draw' || typeof op.strokeId !== 'string') continue;
    const key = `${op.userId}:${op.strokeId}`;
    if (!goneStrokes.has(key)) continue;
    if (op.end) open.delete(key);
    else open.add(key);
  }
  const near = [];
  const byId = new Map(); // fill opId -> the stored fill op, for every fill that may lean
  if (open.size) {
    const history = room.history;
    const limit = Math.min(history.length, TRIM_STROKE_WINDOW);
    for (let i = 0; i < limit && open.size; i += 1) {
      const op = history[i];
      if (!op) continue;
      if (op.kind === 'fill') {
        if (layers.has(layerKeyOf(op))) {
          near.push(op);
          byId.set(op.opId, op);
        }
        continue;
      }
      if (op.kind !== 'draw' || typeof op.strokeId !== 'string') continue;
      const key = `${op.userId}:${op.strokeId}`;
      if (!open.has(key)) continue;
      near.push(op);
      if (op.end) open.delete(key);
    }
  }
  const goneSet = new Set(gone);
  // The later fills come from the ledger's grid: only those inside a trimmed
  // op's box (one box per symmetry copy) can lean on it.
  const fillsInside = (layer, boxes) => {
    const found = ledger.fillsInside(layer, boxes);
    for (const op of found) byId.set(op.opId, op);
    return found;
  };
  const leaning = fillDependentsAfter([removed, near], (op) => goneSet.has(op), layerKeyOf, fillsInside);
  if (!leaning.size) return;
  const dropped = new Set();
  for (const opId of leaning.keys()) {
    const op = byId.get(opId);
    if (op) dropped.add(op);
  }
  if (!dropped.size) return;
  for (const op of dropped) {
    const frameId = opFrameId(room, op);
    room.frameOpCounts.set(frameId, Math.max(0, (room.frameOpCounts.get(frameId) || 0) - 1));
  }
  // A copy without them: a new history generation, and the next save
  // rewrites the base. A few (the usual case: the fills poured into a trimmed
  // outline, near the front) are cut out of a plain copy; many are filtered.
  let next;
  if (dropped.size <= 8) {
    next = room.history.slice();
    for (const op of dropped) {
      const at = next.indexOf(op);
      if (at >= 0) next.splice(at, 1);
    }
  } else {
    next = room.history.filter((op) => !dropped.has(op));
  }
  room.history = next;
  // Keep the ledger in step with the new generation instead of rebuilding it
  // from the whole history on the next use.
  const entry = room.fillLedger;
  if (entry && entry.ledger === ledger) {
    ledger.remove(dropped);
    const history = room.history;
    entry.gen = room.historyGen;
    entry.size = history.length;
    entry.head = history.length ? history[0] : null;
    entry.tail = history.length ? history[history.length - 1] : null;
  }
  for (const op of dropped) {
    room.hiddenOpIds.delete(op.opId);
    room.hiddenWith?.delete(op.opId);
  }
  room.hiddenGen = (room.hiddenGen || 0) + 1;
}

// The shared tail of every accepted op: store it, count it, trim at the cap,
// relay it, log it. People (the socket's op case) and paint bots
// (server/roomBots.js) both end here, so the two paths can never drift apart.
function appendRoomOp(roomId, room, op, countKey, exceptId = null) {
  room.history.push(op);
  if (op.kind === 'fill') {
    if (room.fillScan) room.fillScan.any = true; // see dropFillsLeaningOn
    room.fillAppends = (room.fillAppends || 0) + 1;
  }
  room.frameOpCounts.set(countKey, (room.frameOpCounts.get(countKey) || 0) + 1);
  // Multi-frame rooms (animation on, or a preserved flipbook with the toggle
  // off) live under per-frame caps, the global FIFO trim would silently rot
  // early frames, so it only applies to single-frame rooms.
  const multiFrame = room.animationEnabled || room.frames.length > 1;
  if (!multiFrame && room.history.length > historyCapFor(room)) {
    // Trimming decrements just the removed counts; a full recount would
    // scan the entire mural for each batch after the cap is reached.
    trimHistoryFront(room);
  }
  broadcast(roomId, { type: 'op', op }, exceptId);
  persistOp(roomId, op);
  maybePrebuildHistoryCache(room); // keep the join frame warm (O(1) guard)
  checkpoints.noteOp(room, countKey); // same for the trusted-checkpoint frame(s)
}

// The prompt shown today for a featured room (deterministic daily rotation, UTC).
function dailyPromptFor(featured) {
  if (!featured || !featured.prompts || !featured.prompts.length) return null;
  // The DAILY room's prompt is the day's challenge itself. Evaluated ONCE, a
  // call pair straddling midnight would pair one day's emoji with another's prompt.
  if (featured.daily) {
    const c = dailyChallenge();
    return `${c.emoji} ${c.prompt}`;
  }
  // The Ink & Pencil room's prompt IS the Inktober event state (warm-up before
  // October, the official prompt of the UTC day during it), derived, so the
  // lobby card, the handshake and /api/inktober always agree.
  if (featured.inktober) {
    const s = inktoberState();
    return `${featured.emoji} ${s.prompt}`;
  }
  // A calendar room (EVENTS and a few plain rooms) shows the calendar event that
  // holds it, and Event Jam the next one within three weeks (server/eventCalendar.js).
  const fromCalendar = eventCalendar.roomPrompt(featured.code);
  if (fromCalendar) return fromCalendar;
  const day = Math.floor(Date.now() / 86400000);
  return featured.prompts[day % featured.prompts.length];
}

// The prompt a room shows right now, for the member handshake, the spectator
// handshake and the calendar push alike, so the three never disagree: a sketchbook
// page keeps its own pinned prompt, an Inktober studio the live event prompt, and
// otherwise a theme-vote winner beats a planned event's theme (private rooms only, see
// plannedEvents.liveTheme), which beats the featured (or calendar) or flag prompt.
function roomPromptNow(room, roomId) {
  if (room.sketchbook) return room.sketchbook.prompt;
  if (isArtistRoom(room) && room.inktober) return inktoberState().prompt;
  const featured = FEATURED_CODES.has(roomId) ? FEATURED_ROOMS[FEATURED_INDEX.get(roomId)] : null;
  return room.customPrompt
    || plannedEvents.liveTheme(roomId, eventsNow(), room.audience)
    || (featured ? dailyPromptFor(featured) : null)
    || (flagCodeOf(roomId) ? flagRoomPrompt(flagCodeOf(roomId)) : null);
}

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    // The book index is authoritative even when room metadata exists but is
    // corrupt, incomplete or stale. Keep retained history; reconstruct only ACL
    // and page identity before deriving the audience or sending any bytes.
    loadSketchbooks();
    const reservedBook = sketchbooks.get(bookPageIndex.get(roomId));
    const reservedPage = reservedBook?.pages.find((p) => p.room === roomId);
    const saved = loadRoom(roomId);
    {
      // A Messy Bots round the server never got to finish (a hard crash): take
      // its mess and its eraser strokes out, as the end of the round would have
      // (server/roomBots.js). This must run before the op-id counter is
      // recovered below.
      const kept = dropCrashedRoundOps(saved.history);
      if (kept !== saved.history) {
        // The dropped ops' ids will be handed out again: none may stay hidden.
        const still = new Set(kept.map((op) => op.opId));
        saved.hiddenOpIds = (saved.hiddenOpIds || []).filter((opId) => still.has(opId));
        saved.hiddenWith = (saved.hiddenWith || []).filter((entry) => Array.isArray(entry) && still.has(entry[0]));
        saved.history = kept;
        saved.historyOnDisk = false; // the first save rewrites a clean history base
      }
    }
    saved.sketchbook = storedSketchbookRef(roomId) || saved.sketchbook;
    if (reservedPage) {
      stampSketchbookPageRoom(saved, reservedBook, reservedPage);
      saved.animation = false;
      saved.game = false;
      saved.phone = false;
    }
    // Audience default: the legacy MAIN room is the public hall (kid_safe); a
    // room first reached by an invite code is private (friends). A room created
    // via POST /api/rooms persists its audience, which wins here.
    const audience = isFlagRoom(roomId) ? 'kid_safe' : (saved.audience || (roomId === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends'));
    const listed = (isFlagRoom(roomId) || (saved.listed != null ? saved.listed : audience === 'kid_safe'))
      && !RETIRED_ROOM_CODES.has(roomId); // retired seasonal rooms never list
    // Which frame/scene layer caps apply. Public rooms can never opt into the
    // film strip, so the animation cap only ever applies to a private room.
    const animEnabled = !saved.sketchbook && (ANIMATION_ROOM_CODES.has(roomId) || (audience !== 'kid_safe' && !!saved.animation));
    // Public rooms carry a lower cap than the global file cap, apply it on load
    // too, so a file written under the old cap doesn't reload oversized. Films
    // are capped at INGEST instead: a front trim would erase frame 1, so a
    // persisted film that exceeds a REDUCED budget/config loads whole.
    const filmLoad = animEnabled || (Array.isArray(saved.frames) && saved.frames.length > 1);
    const loadCap = filmLoad ? Infinity : historyCeiling(audience, false);
    if (saved.history.length > loadCap) saved.history = saved.history.slice(-loadCap);
    // Recover the op-id counter from persisted history so ids stay monotonic
    // across restarts (selective moderation hides/restores by opId).
    let opSeq = 0;
    for (const op of saved.history) {
      if (op && typeof op.opId === 'number' && op.opId > opSeq) opSeq = op.opId;
    }
    // Frame AND scene ids mint from the SAME counter (`f<opSeq>` / `s<opSeq>`)
    // and can outlive the highest history opId (blank frames, per-frame
    // clears), scan them too or a restart could mint a duplicate id.
    for (const f of Array.isArray(saved.frames) ? saved.frames : []) {
      const m = /^f(\d+)$/.exec((f && f.id) || '');
      if (m && Number(m[1]) > opSeq) opSeq = Number(m[1]);
    }
    for (const s of Array.isArray(saved.scenes) ? saved.scenes : []) {
      const m = /^s(\d+)$/.exec((s && s.id) || '');
      if (m && Number(m[1]) > opSeq) opSeq = Number(m[1]);
    }
    // Layer ids mint from the same counter (`L<opSeq>`) and outlive ops the same
    // way, a restart must not hand out an id a live frame already uses.
    for (const f of Array.isArray(saved.frames) ? saved.frames : []) {
      for (const l of Array.isArray(f && f.layers) ? f.layers : []) {
        const m = /^L(\d+)$/.exec((l && l.id) || '');
        if (m && Number(m[1]) > opSeq) opSeq = Number(m[1]);
      }
    }
    const fresh = trackHistory({
      code: roomId,
      featuredVersion: saved.featuredVersion || legacyFeaturedVersion(saved, roomId) || randomBytes(24).toString('hex'),
      featuredContributors: new Set(saved.featuredContributors || []),
      users: new Map(),
      history: saved.history,
      hiddenGen: 0, // bumps with every hiddenOpIds change (join cache key)
      historyCache: {}, // gzipped join frames per variant (see server/catchup.js)
      pendingOps: [], // ops awaiting the append-only log
      opLogCount: 0, // ops in the on-disk log since the last full write
      baseDirty: true, // the small meta file is (re)written on the first save
      historyBaseOk: !!saved.historyOnDisk, // false → first save writes .history.json (legacy migration)
      persistedGen: 0, // history generation the .history.json base was written at
      lastCleared: null,
      // Rendered-snapshot catch-up: {opId, dataUrl} loaded lazily from the
      // sidecar; snapshotOpId doubles as the "no snapshot yet" flag when 0.
      snapshot: null,
      snapshotOpId: CLIENT_SNAPSHOTS_ENABLED ? loadRoomSnapshot(roomId)?.opId || 0 : 0,
      snapshotRequestedAt: 0,
      snapshotRequest: null,
      sheetId: saved.sheetId?.startsWith('ai_') && !(audience === 'friends' && aiColoring.belongs(saved.sheetId, saved.ownerProfileId))
        ? null : saved.sheetId,
      // Featured anchor rooms (MAIN, DOODLE, …) are communal and must never be
      // owned. An older build let the first signed-in visitor claim them, which
      // host-gated Clear and let the mural stack up un-wipeable, strip any stale
      // owner/co-hosts on load so they self-heal on the next deploy.
      ownerProfileId: FEATURED_CODES.has(roomId) ? null : saved.ownerProfileId,
      coHosts: FEATURED_CODES.has(roomId) ? [] : saved.coHosts,
      mutedProfileIds: new Set(saved.mutedProfileIds),
      kickedProfiles: new Map(), // profileId -> expiry ts; in-memory short ban
      locked: saved.locked,
      title: saved.title,
      audience,
      listed,
      opSeq,
      hiddenOpIds: new Set(saved.hiddenOpIds), // moderation: reversibly hidden ops
      // Fills hidden only because an op they lean on is hidden (server/fillDeps.js):
      // fill opId -> Set of the hidden op ids it leans on. Restoring the last of
      // them restores the fill. A fill hidden on its own is never in here.
      hiddenWith: loadHiddenWith(saved.hiddenWith, saved.hiddenOpIds),
      flags: [], // recent moderation flags (in-memory, for corroboration)
      flaggedOps: new Set(), // op ids already alerted on (avoids duplicate Tier-1 alerts)
      chat: saved.chat || [], // recent chat buffer (late-joiner context, persisted)
      chatSeq: 0, // per-room chat message id counter (backfilled below; persisted)
      // Public canvas refresh: when this room's mural next resets (persisted,
      // so the deadline survives restarts) + who has voted to keep it going.
      wipeAt: Number(saved.wipeAt) || 0,
      keepVotes: new Set(), // ephemeral: gameKeys voting to extend this cycle
      watchers: new Set(), // elected client ids running the in-browser watcher
      spectators: new Set(), // read-only homepage viewers (not counted as users)
      // Admin moderator watchers ("glass room"): authenticated observer sockets
      // that are NOT in room.users, so the room can never see them in the roster,
      // presence, headcount or analytics. Ephemeral, like spectators.
      mods: new Set(),
      // Paint bots drawing here right now (server/roomBots.js): botId -> { id,
      // charId, name, color, role, x, y }. NOT in room.users, so a bot is never
      // in the roster, a head count, presence or analytics. Never persisted.
      bots: new Map(),
      // Ephemeral "who's on which cel" presence for animation rooms: userId ->
      // {sceneId, frameId, ts}. Never persisted (like cursors/spectators),
      // bounded by MAX_ROOM_USERS, cleared on disconnect + overwritten on hop.
      presence: new Map(),
      modLog: [], // recent moderation actions (in-memory, capped)
      // name(lower) -> capability key for cross-room mention watching (persisted).
      mentionKeys: new Map(Array.isArray(saved.mentionKeys) ? saved.mentionKeys : []),
      // Artist studios: the persisted approved-painter ACL (verified opaque
      // account ids), the gallery publication block, and the Inktober opt-in.
      // paintRequests is ephemeral: live access requests keyed by requester
      // profileId -> { userId, name, ts } (bounded + expiring).
      painters: Array.isArray(saved.painters) ? saved.painters : [],
      gallery: saved.gallery && typeof saved.gallery === 'object' ? saved.gallery : defaultGallery(),
      inktober: saved.inktober === true,
      sketchbook: saved.sketchbook && typeof saved.sketchbook === 'object' ? saved.sketchbook : null,
      paintRequests: new Map(),
      userSeconds: saved.userSeconds || 0, // cumulative engagement, for auto-close TTL
      botPrefs: normalizeBotPrefs(saved.botPrefs), // paint bots: doodle toggle + Messy Bots room marks (persisted)
      wetCanvas: !!saved.wetCanvas, // wet-canvas mixing toggle (persisted)
      brushMode: saved.brushMode === 'fun' ? 'fun' : 'realistic', // realistic | fun (persisted)
      customPrompt: saved.customPrompt, // theme-vote winner; beats the daily prompt
      calendarEventId: saved.calendarEventId || null, // calendar rooms: the event at the last save
      symmetry: roomId === 'KALEIDO' ? SYMMETRY_MODES.quad : normalizeRoomSymmetry(saved.symmetry),
      orchestraEnabled: roomId === 'ORCHSTRA',
      quests: roomId === 'QUEST' || saved.quests ? normalizeQuestState(saved.quests, roomId) : null,
      storybook: saved.storybook || null,
      remixSource: saved.remixSource || null,
      // Film soundtrack meta; the bytes are served from /api/audio/:id (a
      // missing file after a restart just means no music until re-added).
      soundtrack: saved.soundtrack && soundtracks.has(saved.soundtrack.id) ? saved.soundtrack : null,
      vote: null, // open theme vote: { options, votes: {userId: 0|1|2}, endsAt }
      voteTimer: null, // the vote-close timeout (cleared with the room)
      lastVoteAt: 0, // vote_start cooldown anchor (in-memory)
      // Shared-animation state. Every room carries a frames list (legacy
      // untagged ops live on frames[0]) grouped into scenes; only
      // animation-enabled rooms may grow either. Public rooms can NEVER opt
      // in, only FLIPBOOK ships the strip. Every frame also carries its own
      // shared layer stack; a room written before shared layers materializes
      // the single layer its ops already lived on.
      frames: sanitizeFrames(saved.frames, animEnabled ? MAX_ROOM_LAYERS_ANIM : MAX_ROOM_LAYERS, roomId)
        || [{ id: 'f0', durationMs: clampHoldFor(roomId, null), sceneId: null, layers: defaultLayers() }],
      scenes: sanitizeScenes(saved.scenes) || [{ id: 's0', name: 'Scene 1' }],
      animationEnabled: animEnabled,
      // Finger-paint mode: smudge allowed despite kid_safe, chat disabled,
      // wet canvas on. Only the featured FINGERS room carries it.
      fingerPaint: FINGER_PAINT_CODES.has(roomId),
      // Draw & Guess: the GUESS room always has it; private rooms opt in via
      // set_game. `game` is the ephemeral live round (never persisted).
      gameEnabled: GAME_ROOM_CODES.has(roomId) || (audience !== 'kid_safe' && !!saved.game),
      game: null, // live round: { phase, drawerId, word, endsAt, scores, guessed, ... }
      gameTimers: null, // { round, hint, intermission } setTimeout handles
      // Daily Challenge: which challenge date this room's canvas belongs to
      // (only meaningful for DAILY; drives the derived midnight wipe).
      dailyDate: saved.dailyDate || null,
      // Ink & Pencil (INKTOBER): ink/pencil-only ingest guard + the stroke
      // brush ledger that lets a settings-less continuation batch of a known
      // ink stroke through (same author + strokeId) while refusing orphans.
      inkOnly: roomId === INKTOBER_ROOM,
      inkStrokes: new Map(), // `${userId}:${strokeId}` -> allowed brush
      // Draw Phone (telephone): DRAWPHONE is always on; private rooms opt in via
      // set_phone. `phone` is the ephemeral live game (books/rounds; never persisted).
      phoneEnabled: PHONE_ROOM_CODES.has(roomId) || (audience !== 'kid_safe' && !!saved.phone),
      phone: null, // live game: { phase, round, totalRounds, players, books, ... }
      phoneTimers: null, // { round } setTimeout handle for the round deadline
      // Which multi-room production (film) this room is a segment of, if any.
      productionId: saved.productionId || null,
      lastClearedFrameId: null, // which frame the in-memory undo-clear backup belongs to
      // A room coming back from disk resumes its REAL idle clock (a join bumps
      // it to now anyway). Stamping "now" here meant every restart, film fetch
      // or moderator look silently extended a dead room's life.
      fromDisk: !!saved.fromDisk,
      createdAt: saved.fromDisk ? (saved.createdAt || 0) : Date.now(),
      lastActivity: (saved.fromDisk && saved.lastSaved) || Date.now(),
    });
    fresh.featuredPermission = featuredPermission(fresh);
    pinFlagRoom(fresh, roomId); // a flag room's title/sheet/audience are derived, never persisted state
    if (reservedPage) stampSketchbookPageRoom(fresh, reservedBook, reservedPage);
    rooms.set(roomId, fresh);
    notePrivateCode(roomId, fresh.audience); // the code mask in public chat (chat spec 5.9)
    const created = fresh;
    // Storybooks reuse the paged animation scene model: one scene is one page.
    // Preserve any pre-existing first scene/art, then add blank pages up to four.
    if (saved.storybook?.enabled) enableStorybookRoom(created);
    // Backfill: every frame belongs to a real scene (legacy files predate
    // scenes; a frame whose scene was deleted folds into the first one).
    const sceneIds = new Set(created.scenes.map((s) => s.id));
    for (const frame of created.frames) {
      if (!frame.sceneId || !sceneIds.has(frame.sceneId)) {
        frame.sceneId = created.scenes[0].id;
      }
    }
    // Backfill chat ids (tapbacks/replies key on them): legacy lines predate
    // ids. Resume the counter past the highest seen so ids never collide.
    let chatSeq = Number(saved.chatSeq) || 0;
    for (const line of created.chat) {
      if (typeof line.id === 'number' && Number.isFinite(line.id)) chatSeq = Math.max(chatSeq, line.id);
      else line.id = ++chatSeq;
    }
    created.chatSeq = chatSeq;
    recountFrameOps(created);
  }
  return rooms.get(roomId);
}

function enableStorybookRoom(room) {
  room.animationEnabled = true;
  while (room.scenes.length < 4) {
    room.opSeq += 1;
    const sceneId = `s${room.opSeq}`;
    room.scenes.push({ id: sceneId, name: `Page ${room.scenes.length + 1}` });
    room.opSeq += 1;
    room.frames.push({ id: `f${room.opSeq}`, durationMs: 120, sceneId, layers: defaultLayers() });
  }
  if (!room.storybook?.enabled || !Array.isArray(room.storybook.pages)) {
    room.storybook = defaultStorybook(room.scenes.slice(0, 4));
  }
}

// Materialize the featured prompt rooms so they always exist, stay kid_safe +
// listed, and carry their canonical title. Re-applied every boot so they can't
// drift; they're exempt from the idle auto-close sweep below.
function seedFeaturedRooms() {
  for (const f of FEATURED_ROOMS) {
    const room = getRoom(f.code);
    room.audience = 'kid_safe';
    room.listed = true;
    room.title = f.title;
    // Animation is a per-room capability: always on for FLIPBOOK, always OFF
    // for every other public room (re-asserted each boot so it can't drift).
    room.animationEnabled = ANIMATION_ROOM_CODES.has(f.code);
    room.fingerPaint = FINGER_PAINT_CODES.has(f.code);
    room.gameEnabled = GAME_ROOM_CODES.has(f.code);
    room.phoneEnabled = PHONE_ROOM_CODES.has(f.code);
    room.symmetry = f.symmetry ? normalizeRoomSymmetry(f.symmetry) : SYMMETRY_MODES.none;
    room.orchestraEnabled = !!f.orchestra;
    room.quests = f.quests ? (room.quests || normalizeQuestState(null, f.code)) : null;
    if (room.fingerPaint) {
      room.wetCanvas = true; // finger paints are ALWAYS wet, that's the toy
      room.brushMode = 'fun'; // ...and the toddler palette is always fun mode
    }
  }
}
seedFeaturedRooms();

// The op history minus moderation-hidden ops, what late joiners and post-hide
// rebuilds actually receive. Cheap no-op when nothing is hidden (the common case).
function visibleHistory(room) {
  if (!room.hiddenOpIds || room.hiddenOpIds.size === 0) return room.history;
  return room.history.filter((op) => !room.hiddenOpIds.has(op.opId));
}

// ---- Join catch-up cache ----------------------------------------------------
// Joining a big room used to cost one full JSON.stringify (~37ms at the cap)
// plus one per-message deflate (~55ms) of the whole history PER JOINER, on the
// single event-loop thread, a reconnect wave stalled every room on the box.
// Now each room keeps one gzipped history frame per variant (full / spectator)
// and joiners that opted in (`?gz=1`) get that buffer as a binary frame plus the
// few ops newer than it as ordinary text `op` messages (the client already
// defers live ops behind a replay). The frame is rebuilt lazily, on a join,
// once the tail passes HISTORY_CACHE_TAIL_MAX or the history changed shape.
function opIndexOf(history, opId) {
  let lo = 0;
  let hi = history.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = history[mid].opId || 0;
    if (v === opId) return mid;
    if (v < opId) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}
function spectatorOpsOf(room) {
  // Animation rooms: spectators watch the FIRST frame only (mirrors broadcast).
  const ops = room.animationEnabled
    ? visibleHistory(room).filter((op) => opFrameId(room, op) === room.frames[0].id)
    : visibleHistory(room);
  return ops.length > SPECTATOR_HISTORY_OPS ? ops.slice(-SPECTATOR_HISTORY_OPS) : ops;
}
function historyMessageFor(room, variant) {
  if (variant === 'spectator') return { type: 'history', ops: spectatorOpsOf(room) };
  return { type: 'history', ops: visibleHistory(room), frames: room.frames };
}
function framesKeyOf(room) {
  return JSON.stringify(room.frames);
}
// The ops newer than the cached frame that this variant would include, or null
// when the cache can't be extended (watermark gone, tail too long).
function historyTailAfter(room, variant, lastOpId) {
  const history = room.history;
  const at = opIndexOf(history, lastOpId);
  if (at < 0) return null;
  const firstFrameId = room.frames[0]?.id;
  const tail = [];
  for (let i = at + 1; i < history.length; i += 1) {
    const op = history[i];
    if (room.hiddenOpIds.size && room.hiddenOpIds.has(op.opId)) continue;
    if (variant === 'spectator' && room.animationEnabled && opFrameId(room, op) !== firstFrameId) continue;
    if (tail.length >= HISTORY_CACHE_TAIL_MAX) return null;
    tail.push(op);
  }
  return tail;
}
function historyCacheUsable(room, entry) {
  // The spectator exemption used to skip the framesKey check, but spectator
  // op SELECTION depends on frame structure (animation rooms filter to
  // frames[0]; untagged ops bind to it), a frame move/add mid-build would
  // otherwise serve ops filtered for a frame that is no longer first.
  return !!entry && entry.gen === room.historyGen && entry.hiddenGen === (room.hiddenGen || 0)
    && entry.framesKey === framesKeyOf(room);
}
function buildHistoryCache(room, variant) {
  const gen = room.historyGen;
  const hiddenGen = room.hiddenGen || 0;
  const framesKey = framesKeyOf(room);
  const msg = historyMessageFor(room, variant);
  // Sliced async stringify + threadpool gzip (server/historyFrame.js): the
  // frame bytes are identical to JSON.stringify(msg) but a cold rebuild of a
  // cap-full room no longer stalls the event loop. The ops array is
  // snapshotted inside the builder, ops appended (or a front-trim splice)
  // DURING the async build can't leak past the lastOpId watermark (which would
  // double-deliver them via the tail) or corrupt the frame.
  return buildGzippedHistoryFrame({ variant, gen, hiddenGen, framesKey, msg, budgetMs: HISTORY_CACHE_BUILD_BUDGET_MS });
}
// Proactive refresh: once the tail past a cached frame crosses
// HISTORY_CACHE_PREBUILD_TAIL, rebuild in the background so the NEXT joiner
// finds a warm frame instead of triggering (and awaiting) a cold rebuild.
// O(1) guard on the per-op hot path; correctness never depends on this, a
// stale or absent cache just falls back to the lazy join-time build.
function maybePrebuildHistoryCache(room) {
  if (!HISTORY_CACHE_PREBUILD_TAIL || room.animationEnabled) return;
  const cache = room.historyCache;
  if (!cache) return;
  for (const variant of ['full', 'spectator']) {
    const entry = cache[variant];
    if (!historyCacheUsable(room, entry)) continue;
    if (cache[`${variant}Building`]) continue;
    if ((room.opSeq || 0) - entry.lastOpId < HISTORY_CACHE_PREBUILD_TAIL) continue;
    const key = `${variant}Building`;
    // The promise must resolve to the ENTRY, joiners landing mid-build await
    // the same slot in the gated catch-up (server/catchup.js).
    cache[key] = buildHistoryCache(room, variant)
      .then((built) => {
        if (historyCacheUsable(room, built)) cache[variant] = built;
        return built;
      })
      .catch(() => null) // next join rebuilds lazily
      .finally(() => { cache[key] = null; });
  }
}
// Atomic catch-up delivery (server/catchup.js): while a join/scene-fetch
// baseline is being prepared, canvas/structure broadcasts to that socket are
// gated into a bounded queue and flushed in order AFTER the baseline lands -
// no live op can precede the history frame or repeat inside the tail.
// sendRoomCatchUp covers full/spectator joins; sendSceneCatchUp covers
// animation joins, scene_fetch and modwatch scene pushes.
const catchup = createCatchup({
  rooms,
  config: {
    HISTORY_CACHE_MIN_OPS, HISTORY_CACHE_TAIL_MAX, HISTORY_CACHE_BUILD_BUDGET_MS,
    SCENE_CACHE_MIN_OPS, SCENE_CACHE_MAX_ENTRIES, SCENE_CACHE_MAX_BYTES,
    CATCHUP_QUEUE_MAX_MESSAGES, CATCHUP_QUEUE_MAX_BYTES,
  },
  visibleHistory, historyMessageFor, historyCacheUsable, historyTailAfter, buildHistoryCache,
  sceneHistoryMsg, scenesMeta, framesOfScene, opFrameId, opIndexOf,
  sendReliable,
});

// Phase-3 trusted checkpoints (server/checkpoints.js): background prefix
// renders into a bounded memory-only cache; capable joiners get
// history.checkpoint + the exact tail, everyone else the ordinary catch-up.
const checkpoints = createCheckpointService({
  rooms,
  config: {
    enabled: TRUSTED_CHECKPOINTS_ENABLED,
    chromePath: CHECKPOINT_CHROME_PATH,
    minOps: CHECKPOINT_MIN_OPS,
    rebuildTail: CHECKPOINT_REBUILD_TAIL,
    tailMax: CHECKPOINT_TAIL_MAX,
    maxEntries: CHECKPOINT_CACHE_MAX_ENTRIES,
    maxBytes: CHECKPOINT_CACHE_MAX_BYTES,
    jobMaxOps: CHECKPOINT_JOB_MAX_OPS,
    jobMaxPoints: CHECKPOINT_JOB_MAX_POINTS,
    jobMaxBytes: CHECKPOINT_JOB_MAX_BYTES,
    jobTimeoutMs: CHECKPOINT_JOB_TIMEOUT_MS,
    serveMaxBytes: CHECKPOINT_SERVE_MAX_BYTES,
    buildBudgetMs: HISTORY_CACHE_BUILD_BUDGET_MS,
    frameMinOps: CHECKPOINT_FRAME_MIN_OPS,
    sceneMaxFrames: CHECKPOINT_SCENE_MAX_FRAMES,
    workerMaxQueue: CHECKPOINT_WORKER_MAX_QUEUE,
    // Test seam (integration corrupt-response fixture): the real renderer is
    // always server/checkpointRenderer.mjs in production.
    workerEntry: process.env.CHECKPOINT_WORKER_ENTRY || undefined,
  },
  visibleHistory, opIndexOf, catchup, sendReliable,
  opFrameId, framesOfScene, scenesMeta,
  log: (line) => console.log(line),
});

// Allowed idle time before an EMPTY room is auto-closed. Scales with complexity
// (op count) and engagement (cumulative user-seconds), capped, so a rich, busy
// mural lingers much longer than a quick scribble. Works on a live room or a
// plain {history,userSeconds,ownerProfileId} read from disk. An account-owned
// room runs on the longer owned scale (see AUTO_CLOSE_OWNED_BASE_MS).
function allowedIdleMs(room) {
  // People's ops only: paint bot ops never buy a room more time. (A plain
  // object read from disk has no historyGen; its saved opCount already
  // excludes bot ops.)
  const ops = Number.isFinite(room.opCount) ? room.opCount
    : (Array.isArray(room.history) ? (room.historyGen != null ? peopleOpCount(room) : room.history.length) : 0);
  const userSeconds = room.userSeconds || 0;
  const bonus = ops * AUTO_CLOSE_PER_OP_MS + userSeconds * AUTO_CLOSE_PER_USER_SEC_MS;
  // Sketchbook page rooms are chapters of a permanent book: the book's page
  // list references them forever, so the idle sweep must NEVER reap one
  // (a reaped page would silently lose its artwork). The only removal path
  // is admin delete, which drops the book's page reference first.
  if (room.sketchbook) return Infinity;
  // Artist studios are protected from the ordinary short sweeps: the room IS
  // the artist's posted work, so it runs on the long documented retention
  // scale (bounded by creation quotas + this TTL, never unbounded).
  if (room.audience === ARTIST_AUDIENCE) {
    return Math.min(AUTO_CLOSE_ARTIST_MAX_MS, AUTO_CLOSE_ARTIST_BASE_MS + bonus);
  }
  if (room.ownerProfileId) {
    return Math.min(Math.max(AUTO_CLOSE_OWNED_MAX_MS, AUTO_CLOSE_MAX_MS), AUTO_CLOSE_OWNED_BASE_MS + bonus);
  }
  return Math.min(AUTO_CLOSE_MAX_MS, AUTO_CLOSE_BASE_MS + bonus);
}
// A room file's real "last saved" moment. Ops appended after the last meta
// write live in the log, so its mtime can be newer than the meta's savedAt.
function roomLastSavedMs(roomId, data) {
  let lastSaved = Number(data && data.savedAt) || 0;
  try { lastSaved = Math.max(lastSaved, statSync(opLogFile(roomId)).mtimeMs); } catch { /* no log */ }
  return lastSaved;
}

// Tear a room down: disconnect anyone in it, drop it from memory, delete its file.
// Used by the admin "delete room" action, the idle auto-close sweep and an
// owner deleting their own board. keepEvidence leaves moderation's frozen flag
// images in place (an owner's delete must not wipe what a report points at);
// they still expire through the evidence TTL sweep once resolved.
function closeRoom(roomId, reason, { keepEvidence = false } = {}) {
  boards.drop(roomId); // a closed room is nobody's board any more
  plannedEvents.roomClosed(roomId); // its scheduled plans are cancelled ('room_closed')
  planThemeRooms.delete(roomId);
  featuredRooms?.scrubSources((code) => code === roomId);
  const room = rooms.get(roomId);
  if (!room || room.ownerProfileId) {
    try { aiColoring.closeRoom(roomId); }
    catch { console.warn('[ai-coloring] Could not finish closed-room file cleanup'); }
  }
  if (room) {
    room.users.forEach((u) => {
      try {
        if (u.ws.readyState === 1) {
          u.ws.send(JSON.stringify({ type: 'room_closed', reason: reason || 'closed' }));
          u.ws.close(1000, 'room closed');
        }
      } catch { /* ignore */ }
    });
    // Watchers hold sockets too, and they are deliberately NOT in room.users:
    // without this, homepage spectators and moderator watchers would sit on a
    // room that no longer exists (a deleted room would keep streaming nothing
    // and an admin's watch tab would look alive).
    const closeWatchers = (set) => {
      if (!set || !set.size) return;
      set.forEach((w) => {
        try {
          if (w.readyState === 1) {
            w.send(JSON.stringify({ type: 'room_closed', reason: reason || 'closed' }));
            w.close(1000, 'room closed');
          }
        } catch { /* ignore */ }
      });
      set.clear();
    };
    closeWatchers(room.spectators);
    closeWatchers(room.mods);
    const t = persistTimers.get(roomId);
    if (t) { clearTimeout(t); persistTimers.delete(roomId); }
    if (room.voteTimer) { clearTimeout(room.voteTimer); room.voteTimer = null; }
    clearGameTimers(room); // never leave a Draw & Guess round timer firing on a closed room
    clearPhoneTimers(room); // same for a Draw Phone round/intermission timer
    roomBots?.dropRoom(room); // paint bots forget a room that is going away
    dropRoomPhonePages(room); // free any Draw Phone page images
    dropRoomChatDoodles(room); // free the room's chat-doodle images
    dropRoomTracePhoto(room); // free any uploaded trace photo when the room dies
    dropRoomSoundtrack(room); // and its soundtrack file
    checkpoints.evictRoom(roomId); // derived checkpoint bytes die with the room
    rooms.delete(roomId);
  }
  privateRoomCodes.delete(roomId); // its code means nothing now (chat spec 5.9)
  try { unlinkSync(roomFile(roomId)); } catch { /* no file / already gone */ }
  try { unlinkSync(historyFile(roomId)); } catch { /* no history base */ }
  try { unlinkSync(opLogFile(roomId)); } catch { /* no op log */ }
  try { unlinkSync(snapshotFile(roomId)); } catch { /* no snapshot */ }
  try { unlinkSync(thumbFile(roomId)); } catch { /* no thumbnail */ }
  if (!keepEvidence) dropRoomEvidence(roomId); // frozen flag-evidence images die with their room
}

// Periodic cleanup of idle rooms: in-memory empties + abandoned files on disk.
// MAIN is never closed; disable entirely with AUTO_CLOSE=off.
function autoCloseSweep() {
  const now = Date.now();
  rooms.forEach((room, id) => {
    if (FEATURED_CODES.has(id) || isFlagRoom(id) || room.users.size > 0) return;
    if (room.mods && room.mods.size > 0) return; // a moderator is looking at it right now
    // Production segments are chapters of someone's FILM, an idle Part 3
    // getting reaped would put a hole in the movie. They outlive the sweep,
    // but only while the film still exists: an orphaned segment (manifest lost)
    // ages out normally instead of leaking forever.
    if (room.productionId && getProduction(room.productionId)) return;
    if (plannedEvents.holdsRoom(id, eventsNow())) return; // an upcoming planned event keeps its room
    if (now - (room.lastActivity || now) > allowedIdleMs(room)) {
      closeRoom(id, 'inactive');
    }
  });
  let files = [];
  try { files = readdirSync(ROOM_DIR).filter((f) => f.endsWith('.json')); } catch { return; }
  // The board index is rebuilt at the end from the facts this loop already
  // parses (no second read of any file; server/boards.js). Every file the
  // sweep keeps goes into it, the ones it never sweeps included, so the
  // rebuild holds what the boot build holds (a live film's dormant parts
  // were dropped here once, and with them from their owner's room list).
  const keptFiles = [];
  for (const f of files) {
    if (f.endsWith('.history.json')) continue; // a room's history base rides with its meta file below
    const id = f.replace(/\.json$/, '');
    if (rooms.has(id)) continue; // live rooms come from `rooms` below
    if (FEATURED_CODES.has(id) || RETIRED_ROOM_CODES.has(id) || isFlagRoom(id)) {
      const meta = dormantRoomMeta(id, join(ROOM_DIR, f)); // cached by mtime, as the boot build reads it
      if (meta) keptFiles.push(meta);
      continue;
    }
    try {
      const path = join(ROOM_DIR, f);
      // The meta file is small once a room has been saved by this build; only a
      // legacy file with the history still inline costs a big parse here.
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (data.productionId && getProduction(data.productionId)) { // only live films are exempt
        keptFiles.push({ id, ...dormantMetaOf(id, data) });
        continue;
      }
      if (plannedEvents.holdsRoom(id, eventsNow())) { // an upcoming planned event keeps its room
        keptFiles.push({ id, ...dormantMetaOf(id, data) });
        continue;
      }
      const lastSaved = roomLastSavedMs(id, data);
      const pseudo = { opCount: Number.isFinite(data.opCount) ? data.opCount : (data.history || []).length, userSeconds: Number(data.userSeconds) || 0, ownerProfileId: data.ownerProfileId || null, audience: typeof data.audience === 'string' ? data.audience : null, sketchbook: normalizeSketchbookRef(data.sketchbook) };
      if (now - lastSaved > allowedIdleMs(pseudo)) {
        if (data.ownerProfileId) aiColoring.closeRoom(id);
        unlinkSync(path);
        privateRoomCodes.delete(id);
        try { unlinkSync(historyFile(id)); } catch { /* no history base */ }
        try { unlinkSync(opLogFile(id)); } catch { /* no op log */ }
        try { unlinkSync(snapshotFile(id)); } catch { /* no snapshot */ }
        try { unlinkSync(thumbFile(id)); } catch { /* no thumbnail */ }
        boards.drop(id);
      } else {
        keptFiles.push({ id, ...dormantMetaOf(id, data) });
      }
    } catch { /* ignore unreadable file */ }
  }
  boards.rebuildFrom(rooms, keptFiles);
}
if (AUTO_CLOSE_ENABLED) {
  const sweepTimer = setInterval(autoCloseSweep, AUTO_CLOSE_SWEEP_MS);
  if (sweepTimer.unref) sweepTimer.unref();
}

// Phantom rooms: the socket handler has to materialize a room before it can
// read its audience, so a guest refused at a private room's door (or anyone
// probing codes) leaves an empty room behind that nobody ever entered. They are
// tiny, but they would sit in memory for the 12h idle floor and bury the real
// private rooms in the admin console. Reap the ones that are provably nothing:
// never joined, nothing drawn or said, nothing on disk, nothing being saved.
const PHANTOM_ROOM_GRACE_MS = Number(process.env.PHANTOM_ROOM_GRACE_MS || 5 * 60 * 1000);
function isPhantomRoom(room, id) {
  return !room.everJoined && !room.fromDisk && !FEATURED_CODES.has(id) && !room.sketchbook
    && room.users.size === 0 && room.history.length === 0 && !(room.chat && room.chat.length)
    && !room.ownerProfileId && !room.productionId
    && !(room.spectators && room.spectators.size) && !(room.mods && room.mods.size)
    && !persistTimers.has(id) && !persistInFlight.has(id) && !existsSync(roomFile(id));
}
function sweepPhantomRooms() {
  const now = Date.now();
  rooms.forEach((room, id) => {
    if (now - (room.createdAt || now) < PHANTOM_ROOM_GRACE_MS) return;
    if (isPhantomRoom(room, id)) closeRoom(id, 'inactive');
  });
}
const phantomTimer = setInterval(sweepPhantomRooms, Math.min(60_000, Math.max(1000, PHANTOM_ROOM_GRACE_MS)));
if (phantomTimer.unref) phantomTimer.unref();

// ---- Daily Challenge rollover ----------------------------------------------
// The DAILY room's canvas belongs to ONE challenge date, stamped on the room
// and persisted (room.dailyDate). Whenever the stamp disagrees with today the
// canvas is wiped and the fresh prompt pushed: DERIVED from the date exactly
// like the prompt itself, so a restart or downtime spanning midnight can never
// leave yesterday's mural under today's challenge (deploys restart this
// server!). Idempotent + cheap (one string compare), so it runs at boot, on
// every DAILY join, from /api/daily, and on a once-a-minute tick.
function ensureDailyFresh() {
  const room = rooms.get('DAILY');
  if (!room) return;
  const fresh = dailyChallenge();
  if (room.dailyDate === fresh.date) return;
  room.dailyDate = fresh.date;
  room.customPrompt = null; // a theme vote never outlives the day
  cancelWipeRequest(room, 'cleared'); // the new day already blanked it
  room.history = [];
  invalidateRoomSnapshot(room);
  recountFrameOps(room);
  room.sheetId = null;
  room.lastCleared = null;
  room.lastClearedFrameId = null;
  room.lastClearedSheet = null;
  room.lastClearedChat = null;
  // Yesterday's ops are gone, stale moderation state on them is pure liability
  // (recycled opIds would silently hide innocent new-day strokes).
  room.hiddenOpIds.clear(); room.hiddenWith?.clear(); room.hiddenGen = (room.hiddenGen || 0) + 1;
  room.flaggedOps.clear();
  broadcast('DAILY', { type: 'clear', userId: 'system', name: 'Daily Challenge', gameRound: true });
  broadcast('DAILY', { type: 'sheet', sheetId: null });
  // vote_result is the client's existing "here's the new prompt" path (toast +
  // un-hidden chip), reuse it rather than inventing a new message type.
  broadcast('DAILY', { type: 'vote_result', prompt: `${fresh.emoji} ${fresh.prompt}`, counts: [0, 0, 0] });
  persistRoom('DAILY');
}
ensureDailyFresh(); // boot: wipe a stale canvas loaded from disk (restart spanning midnight)
const dailyRolloverTimer = setInterval(ensureDailyFresh, 60_000);
if (dailyRolloverTimer.unref) dailyRolloverTimer.unref();

// ---- Inktober rollover -------------------------------------------------------
// The INKTOBER mural is ONE shared canvas across the whole event, a phase or
// day flip NEVER wipes it; only the prompt rotates. Derived from the UTC date
// (server/inktober.js), exactly like the daily challenge, so a restart can
// never lag the calendar. Connected members (and spectators) get the new
// prompt pushed as seasonal_prompt; the next handshake carries it too.
function ensureInktoberFresh() {
  const state = inktoberState();
  const key = `${state.phase}:${state.day == null ? '-' : state.day}`;
  const room = rooms.get(INKTOBER_ROOM);
  if (room) {
    if (room.inktoberKey !== key) {
      room.inktoberKey = key;
      broadcast(INKTOBER_ROOM, { type: 'seasonal_prompt', prompt: state.prompt, event: state });
    }
  }
  // Inktober-opted-in artist studios inherit the same rotating server-derived
  // prompt (their murals are likewise never wiped on rollover).
  rooms.forEach((artistRoom, artistCode) => {
    if (!isArtistRoom(artistRoom) || !artistRoom.inktober) return;
    if (artistRoom.inktoberKey !== key) {
      artistRoom.inktoberKey = key;
      broadcast(artistCode, { type: 'seasonal_prompt', prompt: state.prompt, event: state });
    }
  });
  return state;
}
ensureInktoberFresh(); // boot: settle the phase before the first join
const inktoberRolloverTimer = setInterval(ensureInktoberFresh, Number(process.env.INKTOBER_TICK_MS || 60_000));
if (inktoberRolloverTimer.unref) inktoberRolloverTimer.unref();

// ---- Calendar rooms ------------------------------------------------------------
// EVENTS and a few plain featured rooms (CALENDAR_ROOMS) follow the events calendar.
// When the event holding a room changes (to or from none), a theme-vote winner is
// cleared, as DAILY clears it at midnight, so a vote cast the day before never hides
// the holiday; the art is never wiped. Connected members and spectators get the new
// prompt as seasonal_prompt (with calendarEvent, never `event`, so the client's
// Inktober state is untouched). Settled on contact (join, spectate) and once a minute.
// A private room during a planned event (server/plannedEvents.js) gets the plan's theme
// the same way, from 30 minutes before it starts, and its usual prompt back at the end.
const CALENDAR_TICK_MS = process.env.NODE_ENV === 'test' && Number(process.env.EVENTS_TICK_MS) > 0
  ? Number(process.env.EVENTS_TICK_MS) : 60_000;
const planThemeRooms = new Set(); // rooms whose last pushed prompt carried a plan's theme
function refreshCalendarRoom(room, code) {
  if (!room) return;
  const calendarRoom = FEATURED_CODES.has(code) && CALENDAR_ROOMS.includes(code);
  const planLive = !calendarRoom && !!plannedEvents.liveTheme(code, eventsNow(), room.audience);
  if (!calendarRoom && !planLive && !planThemeRooms.has(code)) return;
  const calendarEvent = calendarRoom ? eventCalendar.roomEvent(code) : null;
  if (calendarRoom) {
    const eventId = calendarEvent ? calendarEvent.id : null;
    if (room.calendarEventId !== eventId) {
      room.calendarEventId = eventId;
      if (room.customPrompt) {
        room.customPrompt = null; // a theme vote never outlives the calendar event
        persistRoom(code);
      }
    }
  } else if (planLive) planThemeRooms.add(code);
  else planThemeRooms.delete(code);
  const prompt = roomPromptNow(room, code);
  if (room.calendarPushed === prompt) return;
  room.calendarPushed = prompt;
  broadcast(code, { type: 'seasonal_prompt', prompt, calendarEvent });
}
function ensureCalendarFresh() {
  const codes = new Set([...CALENDAR_ROOMS, ...plannedEvents.liveRooms(eventsNow()), ...planThemeRooms]);
  for (const code of codes) {
    const room = rooms.get(code);
    if (room && (room.users.size || room.spectators.size)) refreshCalendarRoom(room, code);
  }
}
const calendarTimer = setInterval(ensureCalendarFresh, CALENDAR_TICK_MS);
calendarTimer.unref?.();

// Ink/pencil-only enforcement: the shared INKTOBER room always; an artist
// studio that opted in only while the event is ACTIVE (its warm-up phase
// carries the banner/prompt but doesn't restrict tools, matching the
// settings copy: "during October this studio uses ink & pencil tools only").
function inkEnforcedFor(room) {
  if (!room) return false;
  if (room.inkOnly) return true; // the shared INKTOBER room
  if (room.inktober !== true || inktoberState().phase !== 'active') return false;
  // An Inktober artist studio, and every Inktober sketchbook page (saved or
  // unsaved): the page's prompt is an ink prompt, so ink & pencil is what it
  // is drawn with.
  return isArtistRoom(room) || !!room.sketchbook;
}

// ---- Public canvas refresh (3-day cycle) -----------------------------------
// A public room's mural is a commons: left alone it silts up until there's no
// blank space for the next kid, and the oldest art is also the least
// moderated. So every public room gets a rolling 3-day refresh, shown as a
// live countdown so nobody is surprised. Two escape hatches before it fires:
// the room can VOTE to keep the canvas (adds another 3 days), or anyone can
// fork the art into their own private room and keep going there.
//
// Like the daily wipe, the deadline is DERIVED from a persisted timestamp
// (room.wipeAt) rather than an in-memory timer, a deploy or crash must not
// silently skip or double-fire a wipe.
const ROOM_WIPE_MS = 3 * 24 * 3600_000;
const KEEP_VOTES_NEEDED = 2; // one person alone can't hold the commons open
// However many times a room votes to keep, the canvas can never be held more
// than this far ahead, otherwise repeat votes push the refresh out by months
// and the commons silts up exactly as before.
const MAX_WIPE_HORIZON_MS = 2 * ROOM_WIPE_MS;
// Forking copies the whole history into a new room + writes a room file, so
// cap it far below MAX_HISTORY (20k), this is a rescue, not a bulk export.
const FORK_MAX_OPS = 6000;

// Both wipe-panel buttons used to fail SILENTLY on every guard, the kid just
// saw nothing happen. Reply with a reason so the client can say why.
function denyWipe(user, reason) {
  if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'wipe_denied', reason }));
}
function denyFork(user, reason, extra = null) {
  if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ ...(extra || {}), type: 'fork_denied', reason }));
}

// The 3-day cycle covers listed public rooms EXCEPT those that already blank
// themselves faster: DAILY (midnight) and the game rooms (per round/game).
function wipesOnCycle(room, roomId) {
  if (!room || room.audience !== 'kid_safe' || !room.listed) return false;
  if (roomId === 'DAILY') return false;
  // Seasonal: the INKTOBER mural is one shared canvas across the whole event
  // (the prompt rotates; the art is never destroyed), and retired rooms keep
  // their old murals untouched.
  if (roomId === INKTOBER_ROOM || RETIRED_ROOM_CODES.has(roomId)) return false;
  if (GAME_ROOM_CODES.has(roomId) || PHONE_ROOM_CODES.has(roomId)) return false;
  return true;
}

function wipeState(room, roomId) {
  if (!wipesOnCycle(room, roomId)) return null;
  return {
    wipeAt: room.wipeAt || 0,
    keepVotes: room.keepVotes ? room.keepVotes.size : 0,
    keepNeeded: KEEP_VOTES_NEEDED,
  };
}

function broadcastWipeState(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const state = wipeState(room, roomId);
  if (state) broadcast(roomId, { type: 'wipe_state', wipe: state });
}

function pushSystemChat(room, roomId, message, name, color) {
  const line = {
    id: ++room.chatSeq,
    user: { id: 'system', name: name || 'Drawesome', color: color || '#0ea5e9' },
    message,
    ts: Date.now(),
    system: true,
  };
  room.chat.push(line);
  if (room.chat.length > CHAT_BUFFER_MAX) room.chat.splice(0, room.chat.length - CHAT_BUFFER_MAX);
  broadcast(roomId, { type: 'chat', msgId: line.id, user: line.user, message, ts: line.ts, system: true });
}

// Idempotent + cheap: safe to call on every join and on the sweep tick.
function ensureRoomFresh(roomId) {
  const room = rooms.get(roomId);
  if (!wipesOnCycle(room, roomId)) return;
  if (!room.wipeAt) {
    // First sight of an eligible room, start its clock.
    room.wipeAt = Date.now() + ROOM_WIPE_MS;
    persistRoom(roomId);
    return;
  }
  if (Date.now() < room.wipeAt) return;

  cancelWipeRequest(room, 'cleared'); // the refresh beat the countdown to it
  room.history = [];
  invalidateRoomSnapshot(room);
  // An uploaded trace photo belongs to the mural being retired, free the image
  // instead of orphaning it in memory (same contract as clear/replace/close).
  dropRoomTracePhoto(room);
  // A flipbook's frames/scenes are part of the artwork: leaving 8 empty frames
  // pinned at the cap would hand the next kids a blank film strip they can't
  // grow. Reset the structure the way a fresh room starts.
  if (room.animationEnabled) {
    room.frames = [{ id: 'f0', durationMs: clampHoldFor(roomId, null), sceneId: 's0', layers: defaultLayers() }];
    room.scenes = [{ id: 's0', name: 'Scene 1' }];
  }
  recountFrameOps(room);
  room.sheetId = null;
  pinFlagRoom(room, roomId); // a flag room refreshes to a blank FLAG, not a blank page
  room.lastCleared = null; // the refresh is not undoable, it IS the reset
  room.lastClearedFrameId = null;
  room.lastClearedSheet = null;
  room.lastClearedChat = null;
  // The old ops are gone; stale moderation state on recycled opIds would
  // silently hide innocent new strokes (same reasoning as the daily wipe).
  room.hiddenOpIds.clear(); room.hiddenWith?.clear(); room.hiddenGen = (room.hiddenGen || 0) + 1;
  room.flaggedOps.clear();
  if (room.keepVotes) room.keepVotes.clear();
  room.wipeAt = Date.now() + ROOM_WIPE_MS;

  // gameRound:true suppresses the "someone cleared it" blame banner (nobody
  // did this), and wipeRefresh lets the client explain what actually happened
  //, including in FINGERS, which has no chat to read.
  broadcast(roomId, { type: 'clear', userId: 'system', name: 'Fresh canvas', gameRound: true, wipeRefresh: true });
  broadcast(roomId, { type: 'sheet', sheetId: room.sheetId || null });
  if (!room.fingerPaint) {
    pushSystemChat(room, roomId, 'Fresh canvas! This room refreshes every 3 days, pin art to the Fridge Wall to keep it forever. 🧽');
  }
  broadcastWipeState(roomId);
  persistRoom(roomId);
}

function sweepRoomWipes() {
  for (const code of [...rooms.keys()]) ensureRoomFresh(code);
}
sweepRoomWipes(); // boot: a deadline that passed while we were down fires now
const roomWipeTimer = setInterval(sweepRoomWipes, 60_000);
const roomThumbTimer = setInterval(sweepRoomThumbs, THUMB_SWEEP_MS);
roomThumbTimer.unref?.();
if (roomWipeTimer.unref) roomWipeTimer.unref();

// ---- Member wipes: a countdown, and a room vote at 3+ ----------------------
// Wiping the shared mural is the most destructive thing a member can do, so a
// member's Clear is a REQUEST, never an instant wipe:
//   alone          -> a 10s countdown
//   two people     -> a 30s countdown (no vote, the pair just get warned)
//   three or more  -> a 30s room vote; it wipes only if MORE THAN HALF of the
//                     people in the room say yes. Not voting is not a yes: the
//                     kids busy drawing are exactly who this protects.
// The asker can cancel until the last WIPE_CANCEL_LOCK_MS. The countdown IS the
// undo window, so members can't "Bring it back" afterwards (one kid could
// overturn the room's vote); a moderator's Undo still can. The chat stays -
// only a moderator's reset (moderateResetRoom) starts a room over completely.
//
// A host's Clear (host panel) and the Draw & Guess drawer scrapping their own
// turn stay instant, see the `clear` case. In-memory only on purpose: a
// restart mid-countdown drops the request, which fails safe (nothing wiped).
const WIPE_SOLO_MS = 10_000;
const WIPE_COUNTDOWN_MS = 30_000;
const WIPE_CANCEL_LOCK_MS = 3_000; // the client grays Cancel for the last 3s
const WIPE_VOTE_MIN_PEOPLE = 3;
const WIPE_VOTE_COOLDOWN_MS = 30_000; // a room that just said no isn't re-asked at once

// A person, not a tab: two tabs of one browser (or one account) are one head
// and one vote. Falls back to the socket, never the IP, which would fold a
// whole classroom behind one NAT into a single "person".
function wipePersonKey(user) {
  if (user.profileId) return `pb_${user.profileId}`;
  if (user.deviceKey) return `dk:${user.deviceKey}`;
  return `u:${user.id}`;
}

function wipePeople(room) {
  const keys = new Set();
  room.users.forEach((u) => keys.add(wipePersonKey(u)));
  return keys;
}

// Only people still in the room count, a voter who leaves takes their vote
// with them, and a joiner raises the bar (and gets a vote).
function wipeTally(room) {
  const req = room.wipeReq;
  const people = wipePeople(room);
  let yes = 0;
  let no = 0;
  for (const k of req.yes) if (people.has(k)) yes += 1;
  for (const k of req.no) if (people.has(k)) no += 1;
  return { yes, no, people: people.size, needed: Math.floor(people.size / 2) + 1 };
}

// Why a wipe can't be asked for (or carried out) right now; null = it can.
// Re-checked when the countdown fires, so a game round, phone game or
// flipbook that started meanwhile is never wiped by a stale request.
function wipeRequestBlock(room, user) {
  // Protected murals: the shared INKTOBER event canvas and retired seasonal
  // rooms (DINOS) are never on a member wipe countdown, the whole point is
  // that the art accumulates across the event and beyond, so one visitor
  // (solo countdowns included) must not be able to erase everyone else's
  // mural. Moderation wipes stay available through the admin surface
  // (/api/admin/rooms/:id/clear and the glass-room wipe), which never goes
  // through startWipeRequest.
  if (room.code === INKTOBER_ROOM || RETIRED_ROOM_CODES.has(room.code)) return 'protected';
  if (phoneActive(room)) return 'game';
  if (room.gameEnabled && room.game && room.game.phase === 'playing') return 'game';
  if (roomBots?.roundActive(room)) return 'game'; // a Messy Bots round (server/messyBots.js)
  if (room.animationEnabled) return 'animation'; // flipbooks clear one frame at a time
  if (user.muted) return 'muted';
  const host = isHost(room, user);
  if (room.ownerProfileId && !host) return 'host_only';
  if (room.storybook?.enabled && !host) return 'host_only';
  if (room.locked && !host) return 'locked';
  return null;
}

function denyWipeRequest(user, reason) {
  if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'wipe_req_denied', reason }));
}

// What one member sees. Clocks travel as ms-left (never a server timestamp),
// so a kid's skewed device clock can't make the countdown lie.
function wipeReqPayload(room, user) {
  const req = room.wipeReq;
  if (!req) return null;
  const payload = {
    id: req.id,
    byId: req.byId,
    byName: req.byName,
    mode: req.mode,
    msLeft: Math.max(0, req.endsAt - Date.now()),
    totalMs: req.totalMs,
    cancelLockMs: WIPE_CANCEL_LOCK_MS,
    sheet: !!req.sheetId,
  };
  if (req.mode === 'vote') {
    Object.assign(payload, wipeTally(room));
    const key = wipePersonKey(user);
    payload.myVote = req.yes.has(key) ? 'yes' : req.no.has(key) ? 'no' : null;
  }
  return payload;
}

// One send per member (not a broadcast) because each copy carries that
// member's own vote. Members only, homepage spectators never see it.
function sendWipeReq(room, ended = null) {
  room.users.forEach((u) => {
    if (u.ws.readyState !== 1) return;
    u.ws.send(JSON.stringify({ type: 'wipe_req', req: wipeReqPayload(room, u), ...(ended ? { ended } : {}) }));
  });
}

function endWipeRequest(room, outcome, detail = {}) {
  const req = room.wipeReq;
  if (!req) return;
  clearTimeout(req.timer);
  room.wipeReq = null;
  sendWipeReq(room, { id: req.id, outcome, byId: req.byId, byName: req.byName, mode: req.mode, ...detail });
}

// Anything else that blanks the mural first (a host's Clear, a moderator, the
// daily/3-day refresh, a game round) calls off a pending request.
function cancelWipeRequest(room, reason) {
  if (room && room.wipeReq) endWipeRequest(room, reason);
}

function scheduleWipeRequest(room) {
  const req = room.wipeReq;
  clearTimeout(req.timer);
  const reqId = req.id;
  req.timer = setTimeout(() => resolveWipeRequest(room.code, reqId), Math.max(0, req.endsAt - Date.now()));
  req.timer.unref?.();
}

function startWipeRequest(room, id, user, sheetId) {
  const block = wipeRequestBlock(room, user);
  if (block) return denyWipeRequest(user, block);
  if (room.wipeReq) return denyWipeRequest(user, 'busy');
  const key = wipePersonKey(user);
  if (!rateOk(`wipereq:${room.code}:${key}`, 4, 5 * 60_000)) return denyWipeRequest(user, 'slow_down');
  const people = wipePeople(room).size;
  // A host runs their own room: they get the countdown (nobody is surprised)
  // but not a vote.
  const mode = people <= 1 ? 'solo' : people < WIPE_VOTE_MIN_PEOPLE || isHost(room, user) ? 'countdown' : 'vote';
  if (mode === 'vote' && Date.now() < (room.wipeVoteCooldownUntil || 0)) return denyWipeRequest(user, 'cooldown');
  const totalMs = mode === 'solo' ? WIPE_SOLO_MS : WIPE_COUNTDOWN_MS;
  room.wipeReqSeq = (room.wipeReqSeq || 0) + 1;
  room.wipeReq = {
    id: room.wipeReqSeq,
    byId: id,
    byName: user.name,
    mode,
    totalMs,
    endsAt: Date.now() + totalMs,
    sheetId: sheetId || null, // "fresh page with this coloring sheet"
    yes: new Set([key]), // asking is a yes
    no: new Set(),
    timer: null,
  };
  scheduleWipeRequest(room);
  sendWipeReq(room);
}

function failWipeVote(room, tally) {
  room.wipeVoteCooldownUntil = Date.now() + WIPE_VOTE_COOLDOWN_MS;
  if (!room.fingerPaint) {
    pushSystemChat(room, room.code, `The room voted to keep the canvas (${tally.yes} of ${tally.needed} yes votes needed). 🎨`);
  }
  endWipeRequest(room, 'failed', { yes: tally.yes, no: tally.no, needed: tally.needed });
}

// Settle a vote early once its outcome is fixed: yes can no longer reach a
// majority (fail now), or EVERYONE has voted and it passed (skip to the final
// locked seconds rather than make the room sit out the clock). A plain
// majority with people still undecided waits, the countdown is their warning.
function settleWipeVote(room) {
  const req = room.wipeReq;
  if (!req || req.mode !== 'vote') return;
  const tally = wipeTally(room);
  const undecided = tally.people - tally.yes - tally.no;
  if (tally.yes + undecided < tally.needed) return failWipeVote(room, tally);
  if (undecided === 0 && req.endsAt - Date.now() > WIPE_CANCEL_LOCK_MS) {
    req.endsAt = Date.now() + WIPE_CANCEL_LOCK_MS;
    scheduleWipeRequest(room);
  }
  sendWipeReq(room);
}

function voteWipeRequest(room, user, reqId, yes) {
  const req = room.wipeReq;
  if (!req || req.mode !== 'vote' || req.id !== reqId) return denyWipeRequest(user, 'no_request');
  if (user.muted) return denyWipeRequest(user, 'muted');
  const key = wipePersonKey(user);
  // One vote per person, and final: no flip-flopping, so an early "can't
  // pass" really can't pass.
  if (req.yes.has(key) || req.no.has(key)) return denyWipeRequest(user, 'already_voted');
  (yes ? req.yes : req.no).add(key);
  settleWipeVote(room);
}

function cancelOwnWipeRequest(room, id, user, reqId) {
  const req = room.wipeReq;
  if (!req || req.id !== reqId) return denyWipeRequest(user, 'no_request');
  if (req.byId !== id) return denyWipeRequest(user, 'not_yours');
  // The last seconds are locked (the client grays the button); one second of
  // grace covers a tap that was already in flight when the lock started.
  if (req.endsAt - Date.now() < WIPE_CANCEL_LOCK_MS - 1000) return denyWipeRequest(user, 'too_late');
  endWipeRequest(room, 'canceled');
}

function resolveWipeRequest(roomId, reqId) {
  const room = rooms.get(roomId);
  const req = room && room.wipeReq;
  if (!req || req.id !== reqId) return;
  const asker = room.users.get(req.byId);
  if (!asker) return endWipeRequest(room, 'left');
  if (wipeRequestBlock(room, asker) || (req.sheetId?.startsWith('ai_') && !mayInstallAiSheet(room, asker, req.sheetId))) {
    return endWipeRequest(room, 'blocked');
  }
  let tally = null;
  if (req.mode === 'vote') {
    tally = wipeTally(room);
    if (tally.yes < tally.needed) return failWipeVote(room, tally);
    if (!room.fingerPaint) {
      pushSystemChat(room, roomId, `The room voted to wipe the canvas (${tally.yes} of ${tally.people} said yes). 🧽`);
    }
  }
  clearTimeout(req.timer);
  room.wipeReq = null;
  // Everyone gets the clear, the asker included, their canvas waited for the room.
  wipeMural(room, memberActor(req.byId, asker), {
    undoable: false,
    message: { final: true, wipeMode: req.mode },
    nextSheet: req.sheetId,
    note: req.mode === 'vote' ? 'wipe_vote' : 'wipe_countdown',
    detail: tally ? `${tally.yes}/${tally.people} yes` : null,
  });
  sendWipeReq(room, { id: req.id, outcome: 'wiped', byId: req.byId, byName: req.byName, mode: req.mode });
}

// Op ids in the (sinceOpId, toOpId] window, the "delta that turned the canvas
// lewd" that an image flag implicates.
function opIdsInRange(room, sinceOpId, toOpId) {
  const ids = [];
  for (const op of room.history) {
    if (op.opId > sinceOpId && op.opId <= toOpId) ids.push(op.opId);
  }
  return ids;
}

// Elect up to MAX_WATCHERS capable clients to run the in-browser NSFW watcher in
// a public room (prefer signed-in, then earliest joined). Only the elected few
// scan, so the cost never multiplies across everyone painting. Idempotent, only
// emits watcher_role when a client's status actually changes.
// TRUST LEVEL: capability is SELF-DECLARED (watcher_ack) and guests are
// eligible, election is a resource/abuse-control decision (who spends CPU
// scanning, who may deposit quota-bounded evidence), never an identity or
// integrity guarantee. Everything an elected watcher can do is validated and
// quota-bounded server-side on that basis.
function electWatchers(room) {
  if (!room) return;
  for (const wid of Array.from(room.watchers)) {
    if (!room.users.has(wid)) room.watchers.delete(wid);
  }
  // Only the disabled adult tier skips image scanning. Public AND private rooms
  // elect a capable client to watch the canvas when one is present.
  if (room.audience === 'adult_18') {
    room.watchers.forEach((wid) => {
      const u = room.users.get(wid);
      if (u && u.ws.readyState === 1) u.ws.send(JSON.stringify({ type: 'watcher_role', active: false }));
    });
    room.watchers.clear();
    return;
  }
  const candidates = Array.from(room.users.values()).filter((u) => u.watcherCapable);
  candidates.sort((a, b) => (Number(Boolean(b.profileId)) - Number(Boolean(a.profileId))) || (a.connectedAt - b.connectedAt));
  const chosen = new Set(candidates.slice(0, MAX_WATCHERS).map((u) => u.id));
  room.users.forEach((u) => {
    const isWatcher = room.watchers.has(u.id);
    if (chosen.has(u.id) && !isWatcher) {
      room.watchers.add(u.id);
      if (u.ws.readyState === 1) {
        u.ws.send(JSON.stringify({ type: 'watcher_role', active: true, intervalMs: WATCH_INTERVAL_MS, maxDim: WATCH_MAX_DIM }));
      }
    } else if (!chosen.has(u.id) && isWatcher) {
      room.watchers.delete(u.id);
      if (u.ws.readyState === 1) u.ws.send(JSON.stringify({ type: 'watcher_role', active: false }));
    }
  });
  // Tell the room whether a watcher is currently active (drives the client's
  // "a grown-up watcher isn't active right now" safety note), only on change.
  const watched = room.watchers.size > 0;
  if (room._watched !== watched) {
    room._watched = watched;
    broadcast(room.code, { type: 'room_watch_state', watched });
  }
}

const ANIMAL_NAMES = [
  'Fox', 'Otter', 'Panda', 'Robin', 'Koala', 'Tiger', 'Bunny', 'Whale',
  'Lynx', 'Finch', 'Newt', 'Wren', 'Yak', 'Lark', 'Seal', 'Crow',
];
const GUEST_ADJECTIVES = [
  'Neon', 'Pixel', 'Turbo', 'Cosmic', 'Mango', 'Disco', 'Ninja', 'Doodle',
  'Retro', 'Zesty', 'Lucky', 'Shadow', 'Crispy', 'Mellow', 'Rocket', 'Velvet',
  'Snazzy', 'Breezy', 'Frosty', 'Groovy', 'Sunny', 'Wobbly', 'Zippy', 'Nova',
];
const USER_COLORS = [
  '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#F8961E',
  '#DDA0DD', '#118AB2', '#06D6A0', '#EF476F', '#9B5DE5',
  '#F15BB5', '#00BBF9', '#FEE440', '#8AC926', '#FF924C',
];

let userSeed = 0;
function nextUserId() {
  userSeed += 1;
  return `u${Date.now().toString(36)}${userSeed}`;
}
function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Fun "Adjective Animal" guest names ("Neon Fox", "Snazzy Bunny"). Retries a few
// times to dodge anyone already in the room, then falls back to a digit suffix.
// Longest combo is 13 chars, comfortably inside the 20-char rename cap.
function guestNameFor(room) {
  const taken = new Set(Array.from(room.users.values()).map((u) => u.name));
  for (let i = 0; i < 10; i += 1) {
    const name = `${pick(GUEST_ADJECTIVES)} ${pick(ANIMAL_NAMES)}`;
    if (!taken.has(name)) return name;
  }
  return `${pick(GUEST_ADJECTIVES)} ${pick(ANIMAL_NAMES)}${Math.floor(Math.random() * 10)}`;
}

// A user hosts a room if they're the owner (the first signed-in grown-up to
// claim it) or a promoted co-host. Anonymous users (no profileId) never host.
function isHost(room, user) {
  if (!user) return false;
  // Guest host: the first person in an ownerless PRIVATE room moderates it, so a
  // private room is never left with nobody able to mute/kick/hide/lock.
  if (!room.ownerProfileId && room.hostUserId && room.hostUserId === user.id) return true;
  if (!user.profileId) return false;
  return user.profileId === room.ownerProfileId || (room.coHosts || []).includes(user.profileId);
}

// ---- Artist-studio paint access (docs/ARTIST-ROOMS-CONTRACT.md) ------------
// Requests are session-targeted (the owner approves a LIVE verified account by
// its session user id), bounded per room, and expire, a stale queue entry can
// never become a standing invitation. Approvals land in the persisted
// room.painters ACL (opaque account ids only); the owner manages offline
// entries through the owner-only REST ACL (see /api/rooms/:code/artist).
function paintRequestsMsg(room) {
  const now = Date.now();
  const entries = [];
  for (const [pid, request] of room.paintRequests || []) {
    if (now - request.ts > ARTIST_REQUEST_TTL_MS) { room.paintRequests.delete(pid); continue; }
    entries.push({ userId: request.userId, name: request.name, ts: request.ts });
  }
  entries.sort((a, b) => a.ts - b.ts);
  return { type: 'paint_requests', requests: entries };
}
function sendPaintRequestsToOwner(room) {
  if (!isArtistRoom(room)) return;
  const msg = JSON.stringify(paintRequestsMsg(room));
  room.users.forEach((u) => {
    if (u.profileId && u.profileId === room.ownerProfileId && u.ws.readyState === 1) u.ws.send(msg);
  });
}
function sendRoleChanged(room, target) {
  if (target.ws.readyState !== 1) return;
  target.ws.send(JSON.stringify({
    type: 'role_changed', isHost: isHost(room, target), canPaint: target.canPaint !== false,
    // Promote / demote changes who may plan an event for this room (same rule as the handshake).
    canPlan: plannedEvents.enabled && !!target.profileId && canPlanFor(room.code, target.profileId).ok,
  }));
}

function userListOf(room) {
  return Array.from(room.users.values()).map((u) => ({
    id: u.id,
    name: u.name,
    color: u.color,
    signedIn: Boolean(u.profileId),
    isOwner: Boolean(u.profileId && u.profileId === room.ownerProfileId),
    isHost: isHost(room, u),
    muted: !!u.muted,
  }));
}

// The recent-chat catch-up sent to anyone joining (or spectating) a room, so
// they see who's been talking. Capped to the last 50. Projection rules:
// profileId stays server-side, and tapback membership lists (gameKeys) reduce
// to COUNTS, who reacted is never exposed, only how many.
function chatHistoryMsg(room) {
  return {
    type: 'chat_history',
    messages: (room.chat || []).slice(-50).map((c) => ({
      msgId: c.id,
      user: c.user,
      message: c.message,
      ts: c.ts,
      ...(c.system ? { system: true } : {}),
      ...(c.replyTo ? { replyTo: c.replyTo } : {}),
      ...(c.doodle ? { doodle: c.doodle } : {}),
      ...(c.reactions
        ? { reactions: Object.fromEntries(Object.entries(c.reactions).map(([e, l]) => [e, l.length])) }
        : {}),
    })),
  };
}

// True wire size of an outbound frame (UTF-8 bytes for text, length for binary).
function wireBytes(data) {
  return typeof data === 'string' ? Buffer.byteLength(data) : (data ? data.length : 0);
}
// Drain a stalled socket's durable outbox while its send buffer has room.
function flushOutbox(ws) {
  const outbox = ws.outbox;
  if (!outbox) return;
  outbox.timer = null;
  if (ws.readyState !== 1) { ws.outbox = null; return; }
  // Below the soft limit, drain freely. Above it, keep draining only while the
  // socket makes PROGRESS (bufferedAmount shrinks between ticks, a recovering
  // consumer), in bounded 256KB bursts; a still-stalled socket gets nothing
  // more, so recovery never costs one message per tick and a dead consumer
  // never grows memory past the (bounded) queue.
  const progress = outbox.lastBuffered == null || ws.bufferedAmount < outbox.lastBuffered;
  let sentBytes = 0;
  while (outbox.queue.length
    && (ws.bufferedAmount <= WS_SEND_SOFT_LIMIT_BYTES || (progress && sentBytes < 256 * 1024))) {
    const next = outbox.queue.shift();
    outbox.bytes -= next.size;
    sentBytes += next.size;
    try { ws.send(next.data, next.opts); } catch { ws.outbox = null; return; }
  }
  outbox.lastBuffered = ws.bufferedAmount;
  if (outbox.queue.length) {
    outbox.timer = setTimeout(() => flushOutbox(ws), 50);
    if (outbox.timer.unref) outbox.timer.unref();
  } else {
    ws.outbox = null;
  }
}
// Bounded reliable send. Below the soft buffer limit (and with nothing
// queued) this is a plain ws.send. Above it, DURABLE traffic queues in order
// (bounded, overflow bounces the socket with 1013 so the client resyncs from
// durable history instead of silently losing messages); EPHEMERAL traffic
// drops. Returns false when the message was NOT put on the wire now (dropped,
// queued, or socket gone), callers that only care about delivery don't need
// the distinction.
function sendReliable(ws, data, { binary = false, compress, durable = true } = {}) {
  if (ws.readyState !== 1) return false;
  const opts = binary ? { binary: true, compress: compress === undefined ? false : compress } : undefined;
  if (!ws.outbox && ws.bufferedAmount <= WS_SEND_SOFT_LIMIT_BYTES) {
    try { ws.send(data, opts); } catch { return false; }
    return true;
  }
  if (!durable) return false; // ephemeral: droppable under backpressure
  const size = wireBytes(data);
  const outbox = ws.outbox || (ws.outbox = { queue: [], bytes: 0, timer: null });
  if (outbox.queue.length >= WS_SEND_QUEUE_MAX_MESSAGES || outbox.bytes + size > WS_SEND_QUEUE_MAX_BYTES) {
    // Never discard durable traffic silently: bounce the socket; the client's
    // reconnect re-runs the catch-up against the durable history.
    ws.outbox = null;
    try { ws.close(1013, 'send queue overflow'); } catch { /* already gone */ }
    return false;
  }
  outbox.queue.push({ data, opts, size });
  outbox.bytes += size;
  if (!outbox.timer) {
    outbox.timer = setTimeout(() => flushOutbox(ws), 50);
    if (outbox.timer.unref) outbox.timer.unref();
  }
  return true;
}

function broadcast(roomId, message, exceptId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const data = JSON.stringify(message);
  room.users.forEach((u) => {
    if (u.id !== exceptId && u.ws.readyState === 1) {
      // A socket mid-catch-up gets canvas/structure traffic queued (flushed in
      // order after its baseline), never ahead of it, never duplicated.
      // Ungated sends still respect the bounded outgoing queue: durable
      // traffic queues (overflow = 1013 resync), ephemeral may drop.
      if (!catchup.routeGatedBroadcast(u.ws, room, message, data)) {
        sendReliable(u.ws, data, { durable: !EPHEMERAL_BROADCAST_TYPES.has(message.type) });
      }
    }
  });
  // Read-only homepage viewers see the live mural too, but never draw/count.
  // ALLOWLIST, not blocklist: spectators get the mural (ops, clears, sheet
  // swaps), moderation history rebuilds, AND the room's live conversation -
  // chat, tapback counts, hype. The talk IS the show (Twitch model): a visitor
  // watching the homepage viewport reads the banter and taps in to join it.
  // Display names in chat are pseudonymous and moderated; the ROSTER stays
  // count-only (userList never reaches spectators), and every other message
  // type stays inside the room by default. [Owner-approved stance change from
  // the earlier no-social-to-spectators rule.]
  // Animation rooms: spectators watch the FIRST frame only (mirrors the join
  // filter), ops/clears for other frames would smear onto their one canvas.
  if (room.spectators && room.spectators.size) {
    const t = message.type;
    // (chat_history rides only a moderator's reset/undo, the same projection
    // a spectator already gets on join.)
    // A flag, not an early return: whatever spectators may not see, the
    // moderator watchers below still get. (A /watch page opens a spectator
    // preview of its own room, so a return here left moderators of a public
    // room without roster, lock and paint-bot updates.)
    let show = t === 'op' || t === 'clear' || t === 'sheet' || t === 'history'
      || t === 'chat' || t === 'chat_history' || t === 'chat_react' || t === 'hype' || t === 'chat_doodle_removed'
      || t === 'seasonal_prompt'; // seasonal_prompt: server-authored, safe for previews
    if (show && room.animationEnabled) {
      // A history rebuild carries every frame's ops, a spectator's single
      // canvas would smear them together. Skip it; the tile catches up on hop.
      const firstId = room.frames[0] && room.frames[0].id;
      if (t === 'history') show = false;
      else if (t === 'op' && message.op && opFrameId(room, message.op) !== firstId) show = false;
      else if (t === 'clear' && message.frameId && message.frameId !== firstId) show = false;
    }
    if (show) {
      room.spectators.forEach((sws) => {
        if (sws.readyState === 1 && !catchup.routeGatedBroadcast(sws, room, message, data)) {
          sendReliable(sws, data, { durable: !EPHEMERAL_BROADCAST_TYPES.has(message.type) });
        }
      });
    }
  }
  // Moderator watchers ("glass room") are the operator's eyes: they get everything
  // a member would, roster, chat, alerts, the mural, because seeing it is the
  // job. The only cut is the one-canvas rule: an animation room pages by scene,
  // so a watcher follows the FIRST SCENE and is handed that scene back after a
  // history/resync rebuild it could not receive whole.
  if (room.mods && room.mods.size) {
    const t = message.type;
    let deliver = true;
    if (room.animationEnabled) {
      const firstScene = room.scenes[0] && room.scenes[0].id;
      const frameInFirstScene = (frameId) => {
        const f = room.frames.find((x) => x.id === frameId);
        return !!f && f.sceneId === firstScene;
      };
      if (t === 'history') deliver = false;
      else if (t === 'op' && message.op) deliver = frameInFirstScene(opFrameId(room, message.op));
      else if (t === 'clear' && message.frameId) deliver = frameInFirstScene(message.frameId);
    }
    if (deliver) {
      room.mods.forEach((mws) => {
        if (mws.readyState === 1 && !catchup.routeGatedBroadcast(mws, room, message, data)) {
          sendReliable(mws, data, { durable: !EPHEMERAL_BROADCAST_TYPES.has(message.type) });
        }
      });
    }
    if (room.animationEnabled && (t === 'history' || t === 'resync')) {
      const sceneId = room.scenes[0] && room.scenes[0].id;
      // The watcher follows the first scene: hand it back through the gated
      // scene cache (shared build, a moderation refetch wave of watchers
      // costs one build, not one stringify per watcher on the hot path).
      if (sceneId) {
        room.mods.forEach((mws) => {
          if (mws.readyState === 1) void catchup.sendSceneCatchUp(mws, room, sceneId);
        });
      }
    }
  }
}

function roomHasFamilyEntitlement(room) {
  return Boolean(
    ACCOUNTS_CONFIGURED && room?.audience === 'friends' &&
    room.ownerProfileId &&
    billing.isProfileEntitled(room.ownerProfileId)
  );
}

function liveColoringMember(room, profileId) {
  if (!profileId || room?.audience !== 'friends') return null;
  for (const user of room.users.values()) {
    if (user.profileId === profileId && user.ws.readyState === 1) return user;
  }
  return null;
}

function roomHasPaidColoring(room) {
  return Boolean(ACCOUNTS_CONFIGURED && room?.audience === 'friends' && billing.isProfilePaidForAiColoring(room.ownerProfileId));
}

// The member and mode half of making an AI page: the signed-in owner, able to
// paint, in a room that is not in a game, Draw Phone, storybook, animation or
// sketchbook mode.
function aiPageModesOk(room, user) {
  return Boolean(user?.profileId && user.profileId === room?.ownerProfileId && !user.muted && user.canPaint &&
    !room.gameEnabled && !room.phoneEnabled && !room.storybook?.enabled && !room.animationEnabled && !room.sketchbook);
}

// A Jam Pass page (the paint buddy uses this too).
function eligibleColoringOwner(room, user) {
  return aiPageModesOk(room, user) && roomHasPaidColoring(room);
}

// A page paid for with a credit: any signed-in owner of a private room.
function eligibleCreditOwner(room, user) {
  return Boolean(coloringCreditsEnabled && ACCOUNTS_CONFIGURED && room?.audience === 'friends' && aiPageModesOk(room, user));
}

// May this private room show this ai_ page at all? Credit pages always (the
// owner bought them); Jam Pass pages while the owner's pass is paid.
function aiSheetAccessible(room, sheetId) {
  return Boolean(ACCOUNTS_CONFIGURED && room?.audience === 'friends' && aiColoring.belongs(sheetId, room.ownerProfileId) &&
    (aiColoring.fundingOf(sheetId) === 'credit' || roomHasPaidColoring(room)));
}

function mayInstallAiSheet(room, user, sheetId) {
  return aiPageModesOk(room, user) && aiColoring.belongs(sheetId, user.profileId) && aiSheetAccessible(room, sheetId);
}

// Expiry closes an open owner preview and hides shared outlines even when
// Stripe sends no new webhook. Annual subscriptions can outlast a Node timer.
function watchPaidColoringExpiry(profileId) {
  if (!profileId || !ACCOUNTS_CONFIGURED) return false;
  const until = billing.aiColoringPaidUntil(profileId);
  // An HTTP/WS access check can observe expiry before the queued timer gets
  // its turn. Let that timer notify every other member of the owner's rooms.
  if (!until) return false;
  const current = paidColoringTimers.get(profileId);
  if (current?.until === until) return true;
  if (current) clearTimeout(current.timer);
  const timer = setTimeout(() => {
    paidColoringTimers.delete(profileId);
    refreshFamilyRoomEntitlement(profileId);
  }, Math.min(2_147_483_647, Math.max(1, until - Date.now())));
  timer.unref();
  paidColoringTimers.set(profileId, { until, timer });
  return true;
}

function visibleRoomSheet(room) {
  if (room.sheetId?.startsWith('ai_') && !aiSheetAccessible(room, room.sheetId)) return null;
  return room.sheetId;
}

function refreshSharedColoringAccess(room) {
  if (room.wipeReq?.sheetId?.startsWith('ai_') && !aiSheetAccessible(room, room.wipeReq.sheetId)) cancelWipeRequest(room, 'blocked');
  if (!room.sheetId?.startsWith('ai_')) {
    room.aiSheetSuspended = false;
    return false;
  }
  // A credit page needs no pass; a Jam Pass page follows the owner's paid period.
  const suspended = room.audience !== 'friends' || !ACCOUNTS_CONFIGURED ||
    (aiColoring.fundingOf(room.sheetId) !== 'credit' && !watchPaidColoringExpiry(room.ownerProfileId));
  if (suspended === Boolean(room.aiSheetSuspended)) return false;
  room.aiSheetSuspended = suspended;
  // Keep the sheet selection for renewal. Neither the rendered join snapshot
  // nor a pending thumbnail from the prior entitlement can be reused.
  invalidateRoomSnapshot(room);
  broadcast(room.code, { type: 'sheet', sheetId: suspended ? null : room.sheetId });
  return true;
}

function familyBenefits(room, user) {
  const familyRoom = roomHasFamilyEntitlement(room);
  return {
    familyRoom, adFree: familyRoom || billing.isProfileEntitled(user.profileId), aiColoringPaid: watchPaidColoringExpiry(user.profileId),
    // Page credits can be spent: the spend flag is on and this socket is signed in.
    coloringCredits: Boolean(coloringCreditsEnabled && ACCOUNTS_CONFIGURED && user.profileId),
    aiPages: ownsCreditPages(room, user),
  };
}

// The owner of this private room already holds credit pages. Their book, a
// requested outline and Keep this version stay open even with spending off,
// as the routes allow (bookHandler, mayInstallAiSheet).
function ownsCreditPages(room, user) {
  if (!ACCOUNTS_CONFIGURED || !user.profileId || room?.audience !== 'friends' || room.ownerProfileId !== user.profileId) return false;
  try { return aiColoring.hasCreditPages(user.profileId); } catch { return false; }
}

// The host's private room benefit applies to every invitee. A member's own
// ad-free pass follows their authenticated sockets into other rooms.
function refreshFamilyRoomEntitlement(profileId) {
  for (const room of rooms.values()) {
    const ownerChanged = room.audience === 'friends' && room.ownerProfileId === profileId;
    if (ownerChanged) refreshSharedColoringAccess(room);
    for (const user of room.users.values()) {
      if (ownerChanged || user.profileId === profileId) {
        sendReliable(user.ws, JSON.stringify({ type: 'billing_entitlement', ...familyBenefits(room, user) }));
      }
    }
  }
}

// ---- Draw & Guess game engine ---------------------------------------------
// One drawer per round gets a secret word; everyone else races to type it in
// chat. The WORD is the only secret, draw ops relay as normal ops, so replay
// stays deterministic. All live state is on room.game (ephemeral, NEVER
// persisted, like room.vote); timers on room.gameTimers.
const GAME_ROUND_MS = 75_000; // drawing time per round
const GAME_INTERMISSION_MS = 6_000; // reveal + scoreboard pause between rounds
const GAME_MIN_PLAYERS = 2;
const GAME_MATCH_ROUNDS = 5; // rounds per match, then the podium + score reset
const GAME_PODIUM_MS = 11_000; // podium celebration pause before the next match

function normalizeGuess(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
// Space-stripped form for the LEAK guard: "c a t" / "c-a-t" / "cats" all
// collapse so a message can't smuggle the word past the suppressor.
function squishGuess(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}
// Stable scoring identity: a signed-in player keeps their score across
// reconnects (session ids are minted per socket); anonymous falls back to the
// session id.
function gameKey(user) {
  return user.profileId ? `pb_${user.profileId}` : user.id;
}
function gamePlayers(room) {
  return [...room.users.values()]; // join order (Map preserves insertion) = drawer rotation
}
function clearGameTimers(room) {
  if (!room.gameTimers) return;
  for (const t of Object.values(room.gameTimers)) if (t) clearTimeout(t);
  room.gameTimers = null;
}
// Length + revealed hint letters as "_ a _ _" (spaces preserved).
function maskWord(word, revealed) {
  return word.split('').map((ch, i) => (ch === ' ' ? '  ' : revealed.has(i) ? ch : '_')).join(' ');
}
// The PUBLIC snapshot, never carries the word for guessers.
function publicGame(room) {
  const g = room.game;
  if (!g) return null;
  const scores = gamePlayers(room)
    .map((u) => ({ id: u.id, name: u.name, score: (g.scores && g.scores[gameKey(u)]) || 0, guessed: g.guessed ? g.guessed.has(gameKey(u)) : false }))
    .sort((a, b) => b.score - a.score);
  return {
    phase: g.phase,
    roundNo: g.roundNo,
    drawerId: g.drawerId,
    drawerName: g.drawerName,
    endsAt: g.endsAt,
    wordMask: g.wordMask || '',
    wordLen: g.word ? g.word.length : 0,
    scores,
  };
}
function broadcastGame(roomId) {
  const room = rooms.get(roomId);
  if (room) broadcast(roomId, { type: 'game_state', game: publicGame(room) });
}
function pushGameChat(room, roomId, message, color) {
  const line = { id: ++room.chatSeq, user: { id: 'system', name: 'Draw & Guess', color: color || '#7c3aed' }, message, ts: Date.now(), system: true };
  room.chat.push(line);
  if (room.chat.length > CHAT_BUFFER_MAX) room.chat.splice(0, room.chat.length - CHAT_BUFFER_MAX);
  broadcast(roomId, { type: 'chat', msgId: line.id, user: line.user, message, ts: line.ts, system: true });
}

function startGameRound(roomId) {
  const room = rooms.get(roomId);
  if (!room || !room.gameEnabled) return;
  clearGameTimers(room);
  const players = gamePlayers(room);
  if (players.length < GAME_MIN_PLAYERS) {
    room.game = { phase: 'waiting', roundNo: room.game ? room.game.roundNo : 0, scores: (room.game && room.game.scores) || {}, guessed: new Set(), drawerId: null, drawerName: '', word: null, wordMask: '', endsAt: 0 };
    broadcastGame(roomId);
    return;
  }
  // Rotate drawer round-robin by join order (prev not found → first player).
  const prevIdx = players.findIndex((u) => u.id === (room.game && room.game.drawerId));
  const drawer = players[(prevIdx + 1) % players.length];
  const word = pickWordChoices(Math.random, 1)[0];
  const now = Date.now();
  room.game = {
    phase: 'playing',
    roundNo: (room.game ? room.game.roundNo : 0) + 1,
    drawerId: drawer.id,
    drawerKey: gameKey(drawer), // stable identity for the drawer's per-guess bonus
    drawerName: drawer.name,
    word,
    revealed: new Set(),
    wordMask: maskWord(word, new Set()),
    endsAt: now + GAME_ROUND_MS,
    scores: (room.game && room.game.scores) || {},
    guessed: new Set(),
  };
  // Blank the canvas for the fresh drawing (reuse the clear semantics). Reset
  // the undo-clear backup too, or "Bring it back" would resurrect a previous
  // round's drawing onto the live canvas.
  cancelWipeRequest(room, 'cleared');
  room.history = [];
  invalidateRoomSnapshot(room);
  recountFrameOps(room);
  room.sheetId = null;
  room.lastCleared = null;
  room.lastClearedFrameId = null;
  room.lastClearedSheet = null;
  room.lastClearedChat = null;
  broadcast(roomId, { type: 'clear', userId: 'system', name: 'Draw & Guess', gameRound: true });
  broadcast(roomId, { type: 'sheet', sheetId: null });
  // Secret word to the DRAWER ONLY (send-to-one); everyone else gets guesser.
  if (drawer.ws.readyState === 1) {
    drawer.ws.send(JSON.stringify({ type: 'game_role', role: 'drawer', word, roundNo: room.game.roundNo }));
  }
  broadcast(roomId, { type: 'game_role', role: 'guesser', roundNo: room.game.roundNo }, drawer.id);
  pushGameChat(room, roomId, `${drawer.name} is drawing! Guess the word.`, '#7c3aed');
  broadcastGame(roomId);
  room.gameTimers = {
    round: setTimeout(() => endGameRound(roomId, 'timeup'), GAME_ROUND_MS),
    hint: setTimeout(() => revealHint(roomId), Math.round(GAME_ROUND_MS * 0.55)),
    intermission: null,
  };
  persistRoom(roomId); // the blanked canvas must survive a restart mid-round
}

function revealHint(roomId) {
  const room = rooms.get(roomId);
  const g = room && room.game;
  if (!g || g.phase !== 'playing' || !g.word) return;
  const candidates = [];
  for (let i = 0; i < g.word.length; i += 1) {
    if (g.word[i] !== ' ' && !g.revealed.has(i)) candidates.push(i);
  }
  if (candidates.length <= 1) return; // never reveal the last letter
  g.revealed.add(candidates[Math.floor(Math.random() * candidates.length)]);
  g.wordMask = maskWord(g.word, g.revealed);
  broadcastGame(roomId);
}

function endGameRound(roomId, reason) {
  const room = rooms.get(roomId);
  const g = room && room.game;
  if (!g || g.phase !== 'playing') return;
  clearGameTimers(room);
  g.phase = 'intermission';
  broadcast(roomId, { type: 'game_end', word: g.word, reason, game: publicGame(room) });
  // Every MATCH_ROUNDS rounds the match ends on a podium: top three by
  // cumulative score get their moment (confetti client-side), then scores
  // reset and a fresh match begins. Turns an endless round-carousel into
  // something you can WIN, and a reason to stay for "one more match".
  const matchOver = g.roundNo >= GAME_MATCH_ROUNDS;
  let pauseMs = GAME_INTERMISSION_MS;
  if (matchOver) {
    const standings = gamePlayers(room)
      .map((u) => ({ name: u.name, score: (g.scores && g.scores[gameKey(u)]) || 0 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    if (standings.length && standings[0].score > 0) {
      broadcast(roomId, { type: 'game_podium', standings, rounds: g.roundNo });
      pushGameChat(room, roomId, `🏆 Match over, ${standings[0].name} takes the crown with ${standings[0].score} points!`, '#b45309');
      pauseMs = GAME_PODIUM_MS;
    }
    g.roundNo = 0;
    g.scores = {};
    pushGameChat(room, roomId, `The word was "${g.word}". New match starting…`, '#7c3aed');
  } else {
    pushGameChat(room, roomId, `The word was "${g.word}". Next round starting…`, '#7c3aed');
  }
  broadcastGame(roomId);
  room.gameTimers = { round: null, hint: null, intermission: setTimeout(() => startGameRound(roomId), pauseMs) };
}

function stopGame(roomId, reason) {
  const room = rooms.get(roomId);
  if (!room) return;
  clearGameTimers(room);
  room.game = null;
  broadcast(roomId, { type: 'game_state', game: null, stopped: reason || true });
}

// Auto-run the featured game room / opted-in private rooms: start when a 2nd
// player arrives and the game is idle; otherwise show a "waiting" HUD so even a
// solo joiner sees the game exists and knows a friend is needed.
function maybeStartGame(roomId) {
  const room = rooms.get(roomId);
  if (!room || !room.gameEnabled) return;
  const enough = gamePlayers(room).length >= GAME_MIN_PLAYERS;
  const idle = !room.game || room.game.phase === 'waiting';
  if (enough && idle) {
    startGameRound(roomId);
  } else if (!enough && (!room.game || room.game.phase !== 'waiting')) {
    room.game = { phase: 'waiting', roundNo: room.game ? room.game.roundNo : 0, scores: (room.game && room.game.scores) || {}, guessed: new Set(), drawerId: null, drawerName: '', word: null, wordMask: '', endsAt: 0 };
    broadcastGame(roomId);
  }
}

// End the round early once every remaining guesser has solved it. Called both
// on a correct guess AND when a not-yet-guessed guesser leaves (their departure
// can complete the "everyone guessed" condition).
function checkAllGuessed(roomId) {
  const room = rooms.get(roomId);
  const g = room && room.game;
  if (!g || g.phase !== 'playing') return;
  const guessers = gamePlayers(room).filter((u) => u.id !== g.drawerId);
  if (guessers.length > 0 && guessers.every((u) => g.guessed.has(gameKey(u)))) {
    endGameRound(roomId, 'allguessed');
  }
}

// A chat line during a live round. Returns 'correct' | 'spoiler' | null.
//  - 'correct': an exact/token match from a fresh guesser → scored + announced.
//  - 'spoiler': the message CONTAINS the word (letter-spaced "c a t", a
//    superstring "cats", or the drawer/an already-correct guesser typing it) →
//    suppressed with no score, so the answer never reaches the room.
//  - null: ordinary chat → broadcast normally.
function handleGuess(room, roomId, user, rawMessage) {
  const g = room.game;
  if (!g || g.phase !== 'playing' || !g.word) return null;
  const guess = normalizeGuess(rawMessage);
  const target = normalizeGuess(g.word);
  if (!target) return null;
  const exact = guess === target || guess.split(' ').includes(target) || (target.includes(' ') && guess.includes(target));
  // Leak guard: any message whose letters contain the word (spaces stripped)
  // must not be echoed, even if it isn't an exact scoring match.
  const targetSquished = squishGuess(g.word);
  const contains = !!targetSquished && squishGuess(rawMessage).includes(targetSquished);
  if (!exact && !contains) return null;
  const gk = gameKey(user);
  // Not a fresh scoring guess (drawer, already-correct, or a non-exact
  // word-containing message) → suppress it, award nothing.
  if (!exact || user.id === g.drawerId || g.guessed.has(gk)) return 'spoiler';
  const frac = Math.max(0, Math.min(1, (g.endsAt - Date.now()) / GAME_ROUND_MS));
  const points = 50 + Math.round(50 * frac);
  g.scores[gk] = (g.scores[gk] || 0) + points;
  if (g.drawerKey) g.scores[g.drawerKey] = (g.scores[g.drawerKey] || 0) + 25; // drawer earns per correct guesser
  g.guessed.add(gk);
  broadcast(roomId, { type: 'game_correct', userId: user.id, name: user.name, points });
  pushGameChat(room, roomId, `${user.name} guessed it! +${points}`, '#16a34a');
  broadcastGame(roomId);
  checkAllGuessed(roomId);
  return 'correct';
}

// ---- Draw Phone (telephone / Gartic) --------------------------------------
// Everyone gets a secret prompt "book". Each round the books rotate one seat
// around the circle, alternating DRAW (draw the text at the top of your held
// book) and GUESS (describe the drawing at the top). After N rounds the books
// reveal, showing the drift. Unlike Draw & Guess this uses NO shared canvas -
// each player draws PRIVATELY on their own local canvas and submits a finished
// PNG page, so draw ops are suppressed while a game runs (see the `op` case).
// All live state is on room.phone (ephemeral, NEVER persisted); the round timer
// on room.phoneTimers. Only room.phoneEnabled (the opt-in) persists.
const PHONE_MIN_PLAYERS = 3;
const PHONE_MAX_PLAYERS = 8;
const PHONE_MAX_ROUNDS = 8; // books never grow past this even with a huge room
const PHONE_DRAW_MS = 80_000; // draw-a-page time per round
const PHONE_GUESS_MS = 45_000; // describe-the-drawing time per round
const PHONE_INTERMISSION_MS = 45_000; // reveal pause before a public room re-starts
const PHONE_GUESS_MAX = 120; // per-guess character cap (chat caps at 300)

function clearPhoneTimers(room) {
  if (!room.phoneTimers) return;
  for (const t of Object.values(room.phoneTimers)) if (t) clearTimeout(t);
  room.phoneTimers = null;
}
// True while a Draw Phone game owns the canvas (pages are private). During these
// phases the shared canvas is OFF: draw ops, clears, restores, sheet-swaps and
// live cursors are all suppressed so one player can't see or wreck another's page.
function phoneActive(room) {
  const p = room && room.phone;
  return !!p && (p.phase === 'starting' || p.phase === 'drawing' || p.phase === 'guessing');
}
// The frozen players who are still connected (by stable game key), in seat order.
function phonePresentKeys(room) {
  if (!room.phone) return [];
  const live = new Set([...room.users.values()].map(gameKey));
  return room.phone.players.filter((k) => live.has(k));
}
function phoneUniquePresent(room) {
  return new Set([...room.users.values()].map(gameKey)).size;
}
// Which book (index) a seat holds this round: books shift one seat per round.
function phoneBookForSeat(seat, round, n) {
  return ((seat - round) % n + n) % n;
}
// PUBLIC snapshot, no page contents, no raw keys (names only).
function publicPhone(room) {
  const p = room.phone;
  if (!p) return null;
  return {
    phase: p.phase,
    round: p.round,
    totalRounds: p.totalRounds,
    deadline: p.deadline || 0,
    players: p.players.map((k) => p.names[k] || 'Someone'),
    submittedCount: p.submitted ? p.submitted.size : 0,
    // While waiting/revealing there's no frozen roster yet, show how many are
    // actually in the room (that's the "need 3 to start" count).
    presentCount: (p.phase === 'waiting' || p.phase === 'reveal')
      ? phoneUniquePresent(room)
      : phonePresentKeys(room).length,
    minPlayers: PHONE_MIN_PLAYERS,
    hostControlled: !PHONE_ROOM_CODES.has(room.code),
  };
}
function broadcastPhone(roomId) {
  const room = rooms.get(roomId);
  if (room) broadcast(roomId, { type: 'phone_state', phone: publicPhone(room) });
}
function pushPhoneChat(room, roomId, message) {
  const line = { id: ++room.chatSeq, user: { id: 'system', name: 'Draw Phone', color: '#0ea5e9' }, message, ts: Date.now(), system: true };
  room.chat.push(line);
  if (room.chat.length > CHAT_BUFFER_MAX) room.chat.splice(0, room.chat.length - CHAT_BUFFER_MAX);
  broadcast(roomId, { type: 'chat', msgId: line.id, user: line.user, message, ts: line.ts, system: true });
}
// Park a "need more players" waiting HUD (mirrors Draw & Guess's waiting state).
function phoneWaiting(room) {
  room.phone = { phase: 'waiting', round: 0, totalRounds: 0, players: [], names: {}, books: [], deadline: 0, submitted: new Set() };
}

function startPhoneGame(roomId) {
  const room = rooms.get(roomId);
  if (!room || !room.phoneEnabled) return;
  clearPhoneTimers(room);
  // Freeze the roster (unique by stable key, capped, join order) at kickoff.
  const seen = new Set();
  const players = [];
  const names = {};
  for (const u of room.users.values()) {
    const k = gameKey(u);
    if (seen.has(k)) continue;
    seen.add(k);
    players.push(k);
    names[k] = u.name;
    if (players.length >= PHONE_MAX_PLAYERS) break;
  }
  if (players.length < PHONE_MIN_PLAYERS) {
    phoneWaiting(room);
    broadcastPhone(roomId);
    return;
  }
  const totalRounds = Math.min(players.length, PHONE_MAX_ROUNDS);
  const books = players.map((k) => {
    const seed = pickWordChoices(Math.random, 1)[0];
    return { ownerKey: k, ownerName: names[k], pages: [{ type: 'prompt', by: 'system', byName: 'Prompt', content: seed }] };
  });
  room.phone = { phase: 'starting', round: 0, totalRounds, players, names, books, deadline: 0, submitted: new Set() };
  cancelWipeRequest(room, 'blocked'); // the game owns the canvas now
  // The shared canvas is off for the whole game, clear its server state so any
  // pre-game doodles don't resurrect for a late joiner (ops are dropped while
  // the game runs; see the `op` case).
  room.history = [];
  invalidateRoomSnapshot(room);
  recountFrameOps(room);
  room.sheetId = null;
  room.lastCleared = null;
  room.lastClearedFrameId = null;
  room.lastClearedSheet = null;
  pushPhoneChat(room, roomId, `Draw Phone! ${players.length} playing, draw your secret prompt, then pass it on. 📞`);
  startPhoneRound(roomId);
}

function startPhoneRound(roomId) {
  const room = rooms.get(roomId);
  const p = room && room.phone;
  if (!p) return;
  const n = p.players.length;
  p.phase = p.round % 2 === 0 ? 'drawing' : 'guessing';
  p.submitted = new Set();
  const dur = p.phase === 'drawing' ? PHONE_DRAW_MS : PHONE_GUESS_MS;
  p.roundStartedAt = Date.now();
  p.deadline = p.roundStartedAt + dur;
  // Blank every player's local canvas for a fresh page (drawing rounds only).
  // The client `clear` handler already suppresses its banner on `gameRound`.
  if (p.phase === 'drawing') {
    broadcast(roomId, { type: 'clear', userId: 'system', name: 'Draw Phone', gameRound: true });
    broadcast(roomId, { type: 'sheet', sheetId: null });
  }
  // Hand each present player their PRIVATE task: the top page of their held book.
  for (const u of room.users.values()) {
    const seat = p.players.indexOf(gameKey(u));
    if (seat < 0) continue; // spectator / late joiner, watches, no task
    const book = p.books[phoneBookForSeat(seat, p.round, n)];
    const top = book.pages[book.pages.length - 1];
    const task = p.phase === 'drawing'
      ? { type: 'phone_task', phase: 'drawing', round: p.round, totalRounds: p.totalRounds, deadline: p.deadline, prompt: String(top.content || '') }
      : { type: 'phone_task', phase: 'guessing', round: p.round, totalRounds: p.totalRounds, deadline: p.deadline, image: String(top.content || '') };
    if (u.ws.readyState === 1) u.ws.send(JSON.stringify(task));
  }
  broadcastPhone(roomId);
  clearPhoneTimers(room);
  room.phoneTimers = { round: setTimeout(() => fillMissingAndAdvance(roomId), dur) };
  persistRoom(roomId);
}

// End of round: any book missing this round's page (holder absent or idle) gets
// a placeholder, then advance, to the next round or the reveal.
function fillMissingAndAdvance(roomId) {
  const room = rooms.get(roomId);
  const p = room && room.phone;
  if (!p || (p.phase !== 'drawing' && p.phase !== 'guessing')) return;
  clearPhoneTimers(room);
  const n = p.players.length;
  const want = p.round + 2; // pages a book should have AFTER this round
  for (let seat = 0; seat < n; seat += 1) {
    const book = p.books[phoneBookForSeat(seat, p.round, n)];
    if (book.pages.length >= want) continue;
    const holderKey = p.players[seat];
    if (p.phase === 'drawing') {
      book.pages.push({ type: 'draw', by: holderKey, byName: p.names[holderKey] || '?', content: null, skipped: true });
    } else {
      book.pages.push({ type: 'guess', by: holderKey, byName: p.names[holderKey] || '?', content: '(ran out of time)', skipped: true });
    }
  }
  p.round += 1;
  if (p.round >= p.totalRounds) {
    startPhoneReveal(roomId);
  } else {
    startPhoneRound(roomId);
  }
}

// Advance early once every present player has submitted this round.
function checkPhoneRoundComplete(roomId) {
  const room = rooms.get(roomId);
  const p = room && room.phone;
  if (!p || (p.phase !== 'drawing' && p.phase !== 'guessing')) return;
  const present = phonePresentKeys(room);
  if (present.length && present.every((k) => p.submitted.has(k))) {
    fillMissingAndAdvance(roomId);
  }
}

function startPhoneReveal(roomId) {
  const room = rooms.get(roomId);
  const p = room && room.phone;
  if (!p) return;
  clearPhoneTimers(room);
  p.phase = 'reveal';
  p.deadline = 0;
  const books = p.books.map((b) => ({
    ownerName: b.ownerName,
    pages: b.pages.map((pg) => ({ type: pg.type, byName: pg.byName, content: pg.content, skipped: !!pg.skipped })),
  }));
  broadcast(roomId, { type: 'phone_reveal', books });
  broadcastPhone(roomId);
  pushPhoneChat(room, roomId, 'The books are in! See how your prompt drifted. 🎉');
  // Public rooms auto-start a fresh game after a reading pause; private rooms
  // wait for the host to hit "Play again".
  if (PHONE_ROOM_CODES.has(roomId)) {
    room.phoneTimers = { round: setTimeout(() => maybePhoneStart(roomId), PHONE_INTERMISSION_MS) };
  }
  persistRoom(roomId);
}

function stopPhone(roomId, reason) {
  const room = rooms.get(roomId);
  if (!room) return;
  clearPhoneTimers(room);
  dropRoomPhonePages(room);
  room.phone = null;
  broadcast(roomId, { type: 'phone_state', phone: null, stopped: reason || true });
}

// Auto-run the featured room / opted-in private room: start when enough players
// are present and the game is idle; otherwise park a waiting HUD.
function maybePhoneStart(roomId) {
  const room = rooms.get(roomId);
  if (!room || !room.phoneEnabled) return;
  const active = room.phone && !['waiting', 'reveal'].includes(room.phone.phase);
  if (active) return; // a game is mid-flight
  // Reveal pages are freed once we leave the reveal (a new game or a waiting park).
  if (room.phone && room.phone.phase === 'reveal') dropRoomPhonePages(room);
  if (phoneUniquePresent(room) >= PHONE_MIN_PLAYERS) {
    startPhoneGame(roomId);
  } else {
    phoneWaiting(room);
    broadcastPhone(roomId);
  }
}

// Fan a chat message out to cross-room "notifier" sockets watching this room
// whose display name is @mentioned in the message. Lets a painter get pinged
// about mentions in OTHER rooms they're in without a heavy full connection.
// Does `message` contain "@name" as a whole token (not a prefix of a longer
// name, so "@sam" doesn't fire for a watcher named "sa")? Handles multi-word
// names since the '@name' target includes any spaces.
function nameMentioned(lower, name) {
  const target = '@' + name;
  let from = 0;
  for (;;) {
    const idx = lower.indexOf(target, from);
    if (idx === -1) return false;
    const after = lower[idx + target.length];
    if (after === undefined || !/[a-z0-9_]/.test(after)) return true;
    from = idx + 1;
  }
}

// Cross-room @mention notifications are CAPABILITY-gated: joining a room hands
// the client a per-(room,name) secret (`mentionKey` in the connected payload).
// The notify socket must present that key to subscribe, so the channel can't
// be probed by guessing room codes, and the mention body is never sent (only
// "you were mentioned in <room>"). The key is bound to the display NAME, not a
// person, so it proves "was present under this name" rather than identity; the
// rename throttle + duplicate/authority checks bound name recycling, and since
// the payload carries no content the residual is a metadata-only signal. Keys
// persist with the room (server-side only, never shown to other users) so a
// watch survives restarts; the map is bounded and oldest names age out.
function issueMentionKey(room, name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  if (!(room.mentionKeys instanceof Map)) room.mentionKeys = new Map();
  let key = room.mentionKeys.get(n);
  if (!key) {
    key = randomBytes(9).toString('base64url');
    room.mentionKeys.set(n, key);
    while (room.mentionKeys.size > 300) {
      room.mentionKeys.delete(room.mentionKeys.keys().next().value);
    }
    persistRoom(room.code);
  }
  return key;
}

function mentionKeyValid(room, name, key) {
  const n = String(name || '').trim().toLowerCase();
  if (!n || !key || !(room.mentionKeys instanceof Map)) return false;
  return room.mentionKeys.get(n) === key;
}

function notifyMentions(room, roomId, senderName, message, ts) {
  if (!room.notifiers || room.notifiers.size === 0) return;
  const lower = message.toLowerCase();
  const sender = (senderName || '').toLowerCase();
  const now = Date.now();
  for (const ws of room.notifiers) {
    const entry = ws.watch instanceof Map ? ws.watch.get(roomId) : null;
    const name = (entry?.name || '').trim().toLowerCase();
    if (!name || name === sender) continue; // no self-pings
    // Re-verify the capability at delivery time (keys can rotate/expire).
    if (!mentionKeyValid(room, name, entry.key)) continue;
    if (!nameMentioned(lower, name)) continue;
    // Per-watcher rate limit: at most 6 mention deliveries per rolling 60s.
    const bucket = ws.mentionTimes || (ws.mentionTimes = []);
    while (bucket.length && now - bucket[0] > 60000) bucket.shift();
    if (bucket.length >= 6) continue;
    bucket.push(now);
    if (ws.readyState === 1) {
      // NOTE: message text is deliberately NOT included, the notify channel is
      // cross-room, so leaking chat content (esp. from private rooms) would be
      // a privacy hole. Recipients get "you were mentioned in <room>", never
      // the message body.
      ws.send(JSON.stringify({
        type: 'mention',
        room: roomId,
        roomTitle: room.title || null,
        from: senderName || 'someone',
        ts,
      }));
    }
  }
}

// ---- Theme voting (mad-libs prompts, 3 options, room votes) -----------------
// buildTopicOptions() rolls three distinct "Draw a {adj} {subject}" strings,
// each with a 50% chance of a ", {twist}" tail. Rooms vote for 45s; the
// winner becomes room.customPrompt (persisted, beats the daily rotation).
const TOPIC_ADJ = [
  'sleepy', 'giant', 'tiny', 'neon', 'grumpy', 'dancing', 'robot', 'magical',
  'upside-down', 'super speedy', 'invisible', 'sparkly', 'squishy', 'ancient',
  'glow-in-the-dark', 'banana-flavored', 'mysterious', 'fluffy', 'pixelated', 'gigantic',
];
const TOPIC_SUBJECT = [
  'dragon breakfast', 'cat concert', 'space picnic', 'underwater city', 'dino disco',
  'pizza planet', 'haunted treehouse', 'robot bakery', 'penguin parade', 'candy volcano',
  'wizard school bus', 'monster truck rally', 'jellyfish ballet', 'sock puppet band',
  'moon garden', 'ninja tea party', 'cloud castle', 'bug circus', 'taco spaceship',
  'mermaid arcade', 'yeti sleepover', 'donut factory', 'skateboarding turtle', 'library of secrets',
];
const TOPIC_TWIST = [
  'but everything is made of candy', 'during a thunderstorm', 'in the year 3000',
  'but gravity is off', 'with too many googly eyes', 'at the bottom of the ocean',
  'but everyone is a potato', 'in the middle of the night', 'made entirely of spaghetti',
  'while it rains glitter', 'but it keeps melting', 'seen through a keyhole',
];
const VOTE_DURATION_MS = 45_000;
const VOTE_COOLDOWN_MS = 120_000;

function buildTopicOptions() {
  const options = [];
  let guard = 0;
  while (options.length < 3 && guard < 60) {
    guard += 1;
    const adj = pick(TOPIC_ADJ);
    const article = /^[aeiou]/i.test(adj) ? 'an' : 'a';
    let option = `Draw ${article} ${adj} ${pick(TOPIC_SUBJECT)}`;
    if (Math.random() < 0.5) option += `, ${pick(TOPIC_TWIST)}`;
    if (!options.includes(option)) options.push(option);
  }
  return options;
}

function voteCounts(vote) {
  const counts = [0, 0, 0];
  for (const choice of Object.values(vote.votes)) {
    if (choice >= 0 && choice <= 2) counts[choice] += 1;
  }
  return counts;
}

// Close a room's vote: winner (tie -> lowest index) becomes the room prompt.
// Guarded per room, the timeout may outlive the room or a superseded vote.
function finishVote(roomId) {
  const room = rooms.get(roomId);
  if (!room || !room.vote) return;
  const counts = voteCounts(room.vote);
  let winner = 0;
  for (let i = 1; i < 3; i += 1) {
    if (counts[i] > counts[winner]) winner = i;
  }
  const prompt = room.vote.options[winner];
  room.customPrompt = prompt;
  room.vote = null;
  room.voteTimer = null;
  broadcast(roomId, { type: 'vote_result', prompt, counts });
  persistRoom(roomId);
}

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // Canonical room id: same alphabet the persistence layer enforces
  // (roomFile strips anything outside [A-Z0-9_-]). Without this, `A..B` and
  // `AB` resolve to the SAME file but DIFFERENT in-memory map keys, alias
  // forks of one room with diverging state. Invalid-only input has no
  // canonical id, so the socket is refused rather than aliased.
  const roomId = (url.searchParams.get('room') || 'MAIN').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  if (!roomId) {
    ws.close(1008, 'bad room');
    return;
  }
  // Presence key for this socket (server/presence.js): the device behind it,
  // never the person. Marked on join/spectate and re-marked by sweepPresence.
  ws.visitorHash = presence.hash(rawClientIp(req), req.headers['user-agent'] || '');
  // Clients that can inflate a binary gzip frame (DecompressionStream) opt in;
  // everything else, old builds, the test harness by default, gets text.
  ws.acceptsGzip = url.searchParams.get('gz') === '1';
  // Trusted-checkpoint capability: the client's compile-time renderer
  // fingerprint (Vite define). Anything but a 64-hex string is no capability
  // at all, legacy clients and garbage params take the ordinary path.
  const cpParam = url.searchParams.get('cp') || '';
  ws.checkpointVersion = /^[a-f0-9]{64}$/.test(cpParam) ? cpParam : null;
  ws.checkpointsDisabled = false; // per-connection, set by checkpoint_nack

  // Notify mode: a lightweight cross-room mention watcher. It joins NO room for
  // drawing/presence, it just subscribes to a set of rooms' chat and receives
  // 'mention' events when the given name is @mentioned there. The client sends
  // {type:'watch', rooms:[{code, name, key}]} to (re)subscribe, where `key` is
  // the mentionKey the room's join handshake issued for that name, a watch
  // subscription without a valid capability key is silently dropped, so this
  // channel cannot be used to probe rooms or impersonate names.
  if (url.searchParams.get('notify') === '1') {
    ws.isNotifier = true;
    ws.watch = new Map(); // code -> { name, key }
    const unwatchAll = () => {
      for (const code of ws.watch.keys()) {
        const r = rooms.get(code);
        if (r && r.notifiers) r.notifiers.delete(ws);
      }
      ws.watch.clear();
    };
    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return;
      }
      if (!data || data.type !== 'watch') return; // 'ping' etc. just keep it alive
      unwatchAll();
      const list = Array.isArray(data.rooms) ? data.rooms.slice(0, 12) : [];
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue; // legacy bare-code watches are gone
        const code = String(entry.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
        const name = String(entry.name || '').trim().slice(0, 40);
        const key = String(entry.key || '').slice(0, 32);
        // Attach only to rooms that actually exist (don't resurrect idle-closed
        // rooms just to watch them); the client re-asserts the watch periodically
        // so a room that (re)opens later still gets picked up.
        const r = code ? rooms.get(code) : null;
        if (!r || !name || !key) continue;
        if (!mentionKeyValid(r, name, key)) continue; // no capability, no watch
        if (!r.notifiers) r.notifiers = new Set();
        r.notifiers.add(ws);
        ws.watch.set(code, { name, key });
      }
    });
    ws.on('close', unwatchAll);
    ws.on('error', unwatchAll);
    presence.mark(ws.visitorHash, KIND_PAGE);
    ws.send(JSON.stringify({ type: 'notify_ready' }));
    return;
  }

  // Spectator mode: a homepage viewer watches the live mural read-only. It is a
  // PUBLIC-room privilege: private rooms are never watchable (a friends-room
  // code is an invite to draw, not a window for silent strangers), a spectate
  // probe never lazily creates a room, and viewers are capped per room.
  // Artist studios (artist_public) ARE watchable by code, the gallery is
  // discoverability, not authorization, and materialize from disk on demand.
  if (url.searchParams.get('spectate') === '1') {
    let live = rooms.get(roomId);
    // Book access is enforced BEFORE any materialization or handshake: a
    // PRIVATE or moderation-hidden book's pages have NO public spectator
    // surface, spectators are anonymous and can never prove book membership
    // (the book's owner/artists watch through ordinary member joins, gated
    // below). Reads the persisted back-reference without getRoom.
    const skbRef = storedSketchbookRef(roomId) || live?.sketchbook;
    if (skbRef) {
      const book = sketchbookById(skbRef.book);
      if (!book || book.moderationHidden || book.public !== true) {
        ws.send(JSON.stringify({ type: 'room_blocked', reason: book?.moderationHidden ? 'moderation_hidden' : 'book_private' }));
        ws.close(1008, 'book not public');
        return;
      }
    }
    // Sketchbook page rooms are watchable by anyone while their book is public:
    // a SAVED page is an artist studio, an UNSAVED page is a public mural room
    // kept out of the lobby listing (listed:false). Watching a page is the
    // BOOK's discovery, never the room list's.
    const watchableBook = skbRef ? sketchbookById(skbRef.book) : null;
    if (!live && existsSync(roomFile(roomId))
      && (storedRoomAudience(roomId) === ARTIST_AUDIENCE
        || (storedRoomAudience(roomId) === 'kid_safe' && watchableBook && watchableBook.public === true))) {
      // Only an artist studio or a public sketchbook page materializes for a
      // viewer, a private room file is never pulled into the live map by a
      // spectate probe.
      live = getRoom(roomId); // audience already confirmed server-persisted
    }
    if (!live || (live.audience === 'kid_safe' && !live.listed && !live.sketchbook)
      || (live.audience !== 'kid_safe' && live.audience !== ARTIST_AUDIENCE)) {
      ws.send(JSON.stringify({ type: 'room_blocked', reason: 'not_watchable' }));
      ws.close(1008, 'not watchable');
      return;
    }
    if (live.spectators.size >= MAX_SPECTATORS) {
      ws.send(JSON.stringify({ type: 'room_full', max: MAX_SPECTATORS }));
      ws.close(1008, 'spectators full');
      return;
    }
    if (roomId === 'DAILY') ensureDailyFresh();
    if (roomId === INKTOBER_ROOM) ensureInktoberFresh();
    refreshCalendarRoom(live, roomId);
    const specPrompt = roomPromptNow(live, roomId);
    // Gate canvas traffic BEFORE the socket joins the spectator set: its
    // catch-up build is async, and no live op may precede (or repeat after)
    // the history frame it is about to receive.
    catchup.beginGate(ws);
    live.spectators.add(ws);
    ws.isSpectator = true;
    ws.roomId = roomId;
    presence.mark(ws.visitorHash, KIND_WATCH);
    presence.notePeak(onlineTotal());
    ws.send(JSON.stringify({
      type: 'connected', userId: 'spectator', userName: 'viewer', userColor: '#9aa6b2',
      roomId, spectator: true, locked: !!live.locked, roomTitle: live.title || null, audience: live.audience,
      prompt: specPrompt,
      calendarEvent: eventCalendar.roomEvent(roomId),
      canPaint: false,
      roomProfile: roomProfileFor(live, isArtistRoom(live) && live.inktober ? inktoberState() : null),
      inkOnly: inkEnforcedFor(live),
      event: (live.inkOnly || (isArtistRoom(live) && live.inktober)) ? inktoberState() : null,
      wetCanvas: !!live.wetCanvas,
      moderated: live.audience === 'kid_safe',
      watched: live.watchers.size > 0,
      frameTiming: frameTimingFor(roomId),
    }));
    // Spectators (homepage viewers) get a headcount only, never painter names,
    // so a leaked/guessed room code can't be used to harvest who's in a room.
    // (broadcast() enforces the same rule afterwards with an allowlist.)
    ws.send(JSON.stringify({ type: 'userList', count: live.users.size }));
    // Always send history (even empty) so the spectator view resets cleanly when
    // it hops rooms in the homepage carousel. Capped to the newest 1500 visible
    // ops, plenty for a homepage preview, a fraction of a big room's payload.
    // Animation rooms: spectators watch the FIRST frame only (their single
    // canvas would otherwise overdraw the whole flipbook into one smear).
    // (Chat catch-up rides along below, the banter is part of the show.)
    void catchup.sendRoomCatchUp(ws, live, 'spectator');
    // Don't point a spectator at a trace-photo id whose in-memory image is gone
    // (e.g. after a restart), same guard as the member join path.
    if (visibleRoomSheet(live) && (!live.sheetId.startsWith('trace_') || tracePhotos.has(live.sheetId))) {
      ws.send(JSON.stringify({ type: 'sheet', sheetId: live.sheetId }));
    }
    // The room's recent banter, the conversation is the draw (Twitch model).
    // Same projection members get: counts, never reaction membership.
    if (live.chat.length && !live.fingerPaint) {
      ws.send(JSON.stringify(chatHistoryMsg(live)));
    }
    ws.on('message', () => { /* spectators are read-only, ignore anything they send */ });
    const dropSpectator = () => live.spectators.delete(ws);
    ws.on('close', dropSpectator);
    ws.on('error', dropSpectator);
    return;
  }

  // Moderator watch ("glass room"): the owner inspects a room WITHOUT being seen.
  // This socket is neither a member nor a homepage spectator, it never enters
  // room.users, so it is absent from the roster, presence, headcount, colors,
  // analytics and every broadcast the room's own members receive. It is the ONE
  // watcher allowed into private rooms, which is exactly where abuse hides.
  //
  // The admin key arrives in the FIRST FRAME, never in the URL: a WS query string
  // lands in proxy/CDN access logs and browser history, the same leak class the
  // HTTP admin guard avoids by taking a header.
  if (url.searchParams.get('modwatch') === '1') {
    ws.isModWatch = true; // staff glass-room socket: never counted as a visitor
    presence.markStaff(ws.visitorHash);
    let watched = null; // the live room, once the key has checked out
    let moderatorCredential = '';
    let credentialExpiryTimer;
    const credentialTimer = setInterval(() => {
      if (watched && !adminCredentialValid(moderatorCredential)) deny('auth_expired');
    }, 1000);
    ws.once('close', () => { clearInterval(credentialTimer); clearTimeout(credentialExpiryTimer); });
    const deny = (reason) => {
      try {
        ws.send(JSON.stringify({ type: 'mod_denied', reason }));
        ws.close(1008, reason);
      } catch { /* ignore */ }
    };
    const authTimer = setTimeout(() => {
      if (!watched) deny('auth_timeout');
    }, MOD_WATCH_AUTH_MS);

    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;

      if (!watched) {
        if (data.type !== 'mod_auth') return;
        // The key is short, so guessing has to cost something even over a socket.
        if (!rateOk(`modauth:${rawClientIp(req)}`, 8, 60_000)) return deny('rate_limited');
        if (typeof data.key !== 'string' || !adminCredentialValid(data.key)) return deny('bad_key');
        // Watch rooms that EXIST: a probe must never lazily materialize one. The
        // key has already checked out here, so a DORMANT room (saved on disk, not
        // in memory, every private room after a restart) is loaded for the
        // moderator: what was drawn in an empty private room is exactly what
        // /admin's private-room list exists to inspect. Loading keeps the room's
        // real idle clock (getRoom), so looking never extends its life.
        const live = rooms.get(roomId) || (existsSync(roomFile(roomId)) ? getRoom(roomId) : null);
        if (!live) return deny('no_room');
        if (live.mods.size >= MAX_MOD_WATCHERS) return deny('too_many');
        clearTimeout(authTimer);
        moderatorCredential = data.key;
        const authorization = adminAuth.sessionValid(data.key);
        if (authorization) credentialExpiryTimer = setTimeout(() => deny('auth_expired'), Math.max(0, authorization.expiresAt - Date.now()));
        watched = live;
        // Gate canvas traffic before the watcher joins the mod set: its
        // history catch-up is async and must stay atomically ordered.
        catchup.beginGate(ws);
        live.mods.add(ws);
        // Handshake, the same facts a member gets, minus an identity of our own.
        ws.send(JSON.stringify({
          type: 'connected',
          moderator: true,
          ghost: true, // never listed, never counted, never announced
          userId: 'admin',
          userName: 'moderator',
          roomId,
          roomTitle: live.title || null,
          audience: live.audience,
          moderated: live.audience === 'kid_safe',
          locked: !!live.locked,
          wetCanvas: !!live.wetCanvas,
          prompt: live.customPrompt || null,
          wipe: wipeState(live, roomId),
          animation: !!live.animationEnabled,
          frameTiming: frameTimingFor(roomId),
        }));
        // The full roster, names included. This is the moderation job, and the
        // socket is authenticated as the owner; the count-only rule that protects
        // homepage spectators exists to stop strangers harvesting a room.
        ws.send(JSON.stringify({ type: 'userList', users: userListOf(live) }));
        // The mural as members see it (animation rooms page by scene, like a
        // member's join), plus the conversation and the moderation trail.
        if (live.animationEnabled) {
          void catchup.sendSceneCatchUp(ws, live, live.scenes[0].id);
        } else {
          void catchup.sendRoomCatchUp(ws, live, 'full');
        }
        if (visibleRoomSheet(live) && (!live.sheetId.startsWith('trace_') || tracePhotos.has(live.sheetId))) {
          ws.send(JSON.stringify({ type: 'sheet', sheetId: live.sheetId }));
        }
        if (live.chat.length) ws.send(JSON.stringify(chatHistoryMsg(live)));
        ws.send(JSON.stringify({ type: 'mod_log', entries: live.modLog.slice(0, 40) }));
        roomBots?.onWatcherJoin(ws, live); // which paint bots are here (never part of the roster above)
        return;
      }

      if (!adminCredentialValid(moderatorCredential)) return deny('auth_expired');

      // An attached watcher may MODERATE, never CREATE. The allowlist is the
      // enforcement: op / chat / cursor / rename / vote / game messages are
      // dropped right here, so an observer socket can't paint, talk or
      // impersonate anyone, the client hides those tools too, but this is the
      // boundary that counts.
      switch (data.type) {
        case 'clear':
          // A moderator's Wipe resets the room, mural AND chat, as if new.
          // The Draw Phone engine owns the canvas mid-game; don't fight it.
          if (!phoneActive(watched)) moderateResetRoom(watched, MOD_ACTOR);
          break;
        case 'undo_clear':
          if (!phoneActive(watched)) moderateUndoClear(watched, MOD_ACTOR);
          break;
        case 'mod_hide':
          moderateHideOps(watched, MOD_ACTOR, data.opIds);
          break;
        case 'mod_restore':
          moderateRestoreOps(watched, MOD_ACTOR, data.opIds);
          break;
        case 'mod_remove':
          moderateRemoveOps(watched, MOD_ACTOR, data.opIds);
          break;
        // The admin outranks a room's host: during an abuse report they must be
        // able to stop the person causing it, host or not.
        case 'kick':
          moderateKick(watched, MOD_ACTOR, String(data.targetId || ''), true);
          break;
        case 'mute':
          moderateMute(watched, MOD_ACTOR, String(data.targetId || ''), data.muted !== false, true);
          break;
        case 'lock':
        case 'unlock':
          moderateLock(watched, MOD_ACTOR, data.type === 'lock');
          break;
        case 'ping':
          ws.send(JSON.stringify({ type: 'pong' }));
          break;
        default:
          break;
      }
    });

    const dropModWatch = () => {
      clearTimeout(authTimer);
      if (watched) {
        watched.mods.delete(ws);
        watched = null;
      }
    };
    ws.on('close', dropModWatch);
    ws.on('error', dropModWatch);
    return;
  }

  // Code guessing. A join to a code that is neither live nor on disk is either a
  // brand-new private room (clients mint their own codes) or a guess at someone
  // else's, and a guesser makes thousands of them. Nobody makes 40 new rooms a
  // minute, not even a classroom behind one address.
  if (!rooms.has(roomId) && !FEATURED_CODES.has(roomId) && !existsSync(roomFile(roomId))
    && !rateOk(`joinmiss:${rawClientIp(req)}`, JOIN_MISS_PER_MIN, 60_000)) {
    try { ws.send(JSON.stringify({ type: 'rate_limited', reason: 'too_many_rooms' })); } catch { /* gone */ }
    ws.close(1013, 'slow down');
    return;
  }

  const room = getRoom(roomId);

  // DAILY: flip the day on first contact, not the next 60s tick, otherwise a
  // just-past-midnight joiner would see yesterday's mural under today's prompt
  // and then lose their first strokes to the delayed wipe.
  if (roomId === 'DAILY') ensureDailyFresh();
  // INKTOBER: same contact-settle for the seasonal prompt (never wipes art).
  if (roomId === INKTOBER_ROOM) ensureInktoberFresh();
  // Public rooms refresh on a 3-day cycle, settle it on contact, not on the
  // next sweep tick, so a joiner never lands on a canvas that is already due.
  ensureRoomFresh(roomId);
  if (roomId === 'QUEST') {
    const fresh = questSetFor(roomId);
    if (room.quests?.setId !== fresh.setId) {
      room.quests = normalizeQuestState(null, roomId);
      persistRoom(roomId);
      broadcast(roomId, { type: 'quest_state', quest: questPayload(room), reset: true });
    }
  }

  // The prompt shown in the handshake: a theme-vote winner (customPrompt)
  // beats the daily rotation; featured rooms otherwise carry the same daily
  // prompt the lobby shows; ad-hoc rooms have none until they vote one in.
  // A calendar room settles its event first (it may clear a stale theme-vote winner).
  refreshCalendarRoom(room, roomId);
  const roomPrompt = roomPromptNow(room, roomId);

  // adult_18 is a defined-but-disabled audience: real adult verification doesn't
  // exist in this stack, so no normal user can create one (POST /api/rooms 403s)
  // and nobody can join one. The gate exists so the model is complete + safe.
  if (room.audience === 'adult_18') {
    ws.send(JSON.stringify({ type: 'room_blocked', reason: 'adult_disabled' }));
    ws.close(1008, 'adult disabled');
    return;
  }

  if (room.users.size >= MAX_ROOM_USERS) {
    ws.send(JSON.stringify({ type: 'room_full', max: MAX_ROOM_USERS }));
    ws.close(1008, 'room full');
    return;
  }

  // Optional identity. A signed-in user proves who they are with their access
  // token; we validate it with the public anon key (no secrets) and learn their
  // profile. Anonymous users stay anonymous, sign-in only unlocks ownership/
  // host powers, never the ability to draw.
  //
  // Transport (task #40): the web client's FIRST frame is {type:'auth', token}
  // (token:null for guests) so the JWT never rides the URL query string, where
  // proxy/CDN access logs and browser history would capture it. A non-auth
  // first frame (legacy client) is replayed into the normal handler after join.
  //
  // The real message handler is only attached once the join completes, after
  // the awaits below. The client sends {type:'auth'} and then client_info
  // back-to-back; when both land in one TCP chunk, `ws` emits the second
  // 'message' synchronously, before any awaiting continuation runs, so a
  // one-shot first-frame listener would leave it with NO listener and it was
  // silently dropped (user.deviceKey stayed null and per-person identity fell
  // back to IP). So one early listener owns the socket for the whole pre-join
  // window: it hands the first frame to the auth wait and queues the rest, in
  // order, for replay through the real handler. Small and bounded, a client
  // has no business sending more than a hello before it is joined.
  //
  // The query-string token is no longer read at all: a JWT in a URL is a JWT in
  // every proxy / CDN access log on the way here. Every shipped client (web and
  // mobile) authenticates with the first frame.
  let token = null;
  let deviceKey = null;
  let caps = []; // what the client bundle can show (chat spec 4.2: 'chat2' = the chat strip and notes)
  let earlyFrames = [];
  let earlyBytes = 0;
  let firstFrameWaiter = null;
  const onEarlyFrame = (raw) => {
    if (firstFrameWaiter) { firstFrameWaiter(raw); return; }
    if (!earlyFrames) return;
    const size = raw ? (raw.length ?? raw.byteLength ?? 0) : 0;
    if (earlyFrames.length >= MAX_EARLY_FRAMES || earlyBytes + size > MAX_EARLY_FRAME_BYTES) return;
    earlyFrames.push(raw);
    earlyBytes += size;
  };
  ws.on('message', onEarlyFrame);
  // Every bail-out below closes the socket; drop whatever was queued with it.
  ws.once('close', () => { earlyFrames = null; });
  {
    const first = await new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        firstFrameWaiter = null;
        ws.off('close', onGone);
        ws.off('error', onGone);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 1500);
      const onGone = () => finish(null);
      firstFrameWaiter = finish;
      ws.on('close', onGone);
      ws.on('error', onGone);
    });
    if (first != null) {
      let hello = null;
      try { hello = JSON.parse(first); } catch { hello = null; }
      if (hello && hello.type === 'auth') {
        token = typeof hello.token === 'string' && hello.token ? hello.token : null;
        // The device key is what makes an ANONYMOUS block possible: without it a
        // guest is only an ip: key. It is the same random per-device id the
        // client already uses for its gallery, never a name or an email, and it
        // is optional so older clients keep working (they just fall back to IP).
        if (typeof hello.userKey === 'string' && hello.userKey) deviceKey = sanitizeKey(hello.userKey);
        if (Array.isArray(hello.caps)) caps = hello.caps.filter((cap) => typeof cap === 'string').slice(0, 8).map((cap) => cap.slice(0, 16));
      } else if (earlyFrames) {
        // Legacy client_info etc., process after join, ahead of anything that
        // queued up behind it. It was already accepted as the first frame, so
        // it sits outside the queue's frame/byte budget.
        earlyFrames.unshift(first);
      }
    }
  }
  const identity = token ? await verifyAccessToken(token) : null;
  if (ws.readyState !== 1) return; // user disconnected during validation
  // The room object was fetched BEFORE the awaits above. If it was reaped in
  // between (sweepPhantomRooms / auto-close), joining the stale object would
  // build a room nobody else can reach, bounce; the client reconnects.
  if (rooms.get(roomId) !== room) {
    ws.close(1013, 'try again');
    return;
  }

  // Global block: one decision from the moderation console, enforced everywhere
  // and before any state is created. Checked against every identity this
  // connection can be matched by (account, device key, IP) so a blocked person
  // can't simply drop their account or open a new tab.
  const blockHit = blockFor([
    identity && identity.profileId ? `pb:${sanitizeKey(identity.profileId)}` : null,
    deviceKey ? `dev:${deviceKey}` : null,
    `ip:${String(rawClientIp(req)).replace(/[^a-zA-Z0-9:._-]/g, '')}`,
  ]);
  if (blockHit) {
    ws.send(JSON.stringify({ type: 'blocked', reason: blockHit.reason || null }));
    ws.close(1008, 'blocked');
    return;
  }

  // Book access gate, ahead of any handshake state: a moderation-HIDDEN or
  // PRIVATE book's page rooms admit the book's owner + artists ONLY, guests
  // and non-artist accounts can no longer join-and-watch. Public books keep
  // the ordinary artist-studio model (anyone watches, the ACL draws), the
  // book's own team is never locked out of moderation/management, and
  // everything reopens cleanly on restore/republish.
  if (room.sketchbook) {
    const book = sketchbookById(room.sketchbook.book);
    if (!book || book.moderationHidden || book.public !== true) {
      const pid = identity && identity.profileId ? String(identity.profileId) : null;
      const teamMember = book
        ? isBookOwner(book, pid) || isBookArtist(book, pid)
        : false; // A missing parent cannot delegate its privacy decision to stale room ACLs.
      if (!teamMember) {
        ws.send(JSON.stringify({ type: 'room_blocked', reason: book?.moderationHidden ? 'moderation_hidden' : 'book_private' }));
        ws.close(1008, 'book not public');
        return;
      }
    }
  }

  // Private (invite-only) rooms require a registered account when this deploy
  // has accounts configured. The door is the only enforceable point: the studio
  // mints a private room by generating a code client-side and navigating to
  // /join/<CODE> (App.jsx createPrivateRoom), so there is no creation call to
  // gate. Requiring an account to ENTER also gives moderation a durable handle
  // (profileId) on an invite-only room, which a guest code cannot.
  // Where accounts are not configured there is nothing to sign in to, so the
  // rule is skipped and private rooms keep working anonymously.
  //
  // One exception, a solo Messy Bots room (POST /api/bots/messy-room, in
  // server/roomBots.js): it admits only the device that opened it, signed in
  // or not, so an anonymous visitor can play alone. Everyone else is told the
  // room isn't available, never to sign in: signing in would not open this
  // door. Only where accounts exist: without them every private room is open
  // to guests anyway, and a stored solo key is ignored.
  const soloDoor = ACCOUNTS_CONFIGURED ? soloGuestDoor(room, deviceKey) : null; // null | 'open' | 'closed'
  if (soloDoor === 'closed') {
    ws.send(JSON.stringify({ type: 'room_blocked', reason: 'solo_room' }));
    ws.close(1008, 'solo room');
    return;
  }
  if (room.audience === 'friends' && !identity && ACCOUNTS_CONFIGURED && soloDoor !== 'open') {
    // tokenRejected: a token WAS sent but didn't check out (expired, revoked,
    // or PocketBase unreachable). The browser still believes it's signed in,
    // so without this it sent the person to /signup, which said "signed in",
    // which sent them back here, the sign-in loop.
    ws.send(JSON.stringify({ type: 'signin_required', reason: 'private_room', audience: room.audience, tokenRejected: !!token }));
    ws.close(1008, 'signin required');
    return;
  }

  // Saved boards (docs/specs/site.md 4.1): a signed-in account at its board
  // limit cannot START a new board. Only a brand-new room is refused (nobody
  // in it, nothing drawn, never joined, not on disk); a room that already has
  // art or people in it is entered as today but not claimed, so nobody is
  // locked out of a friend's canvas. Rooms that never count (game rooms,
  // friend-pair rooms, sketchbook pages) are not touched. A film counts as one
  // board: an unowned part of a film this account has no part of yet is entered
  // without claiming it when full. No await between here and the claim below,
  // so two tabs cannot both pass.
  let boardClaimAllowed = true;
  if (identity && identity.profileId && !room.ownerProfileId && room.audience === 'friends'
    && boards.enforced() && boards.wouldCount(room, roomId, identity.profileId)) {
    const quota = boards.quota(identity.profileId);
    if (quota.full) {
      if (boards.isBrandNewBoard(room, roomId)) {
        ws.send(JSON.stringify({ type: 'room_blocked', reason: 'board_limit', owned: quota.owned, limit: quota.limit, plan: quota.plan }));
        ws.close(1008, 'board limit');
        return;
      }
      boardClaimAllowed = false;
    }
  }

  // Re-check capacity AFTER the first-frame auth wait: the pre-wait check can
  // pass for many concurrent joiners who then all self-add, so the authoritative
  // gate is here, immediately before room.users grows.
  if (room.users.size >= MAX_ROOM_USERS) {
    ws.send(JSON.stringify({ type: 'room_full', max: MAX_ROOM_USERS }));
    ws.close(1008, 'room full');
    return;
  }

  // Honor a recent host kick (signed-in users only; short in-memory ban). A
  // kicked anonymous user can't be reliably blocked behind the tunnel, but the
  // client tears its own socket down so it won't silently auto-rejoin.
  if (identity && room.kickedProfiles.size) {
    const expiry = room.kickedProfiles.get(identity.profileId);
    if (expiry && expiry > Date.now()) {
      ws.send(JSON.stringify({ type: 'kicked', by: 'a host' }));
      ws.close(1008, 'kicked');
      return;
    }
    if (expiry) room.kickedProfiles.delete(identity.profileId);
  }

  const id = nextUserId();
  const friendNickname = identity && friendDirectory.memberName(roomId, identity.profileId);
  // A name that reads like a paint bot's is never shown for a person: they get
  // a generated guest name instead (src/utils/botIdentity.js).
  const wantedName = friendNickname || (identity && identity.displayName);
  const name = wantedName && !isReservedBotName(wantedName) ? wantedName : guestNameFor(room);
  const color = pick(USER_COLORS);
  const user = {
    id,
    name,
    color,
    ws,
    profileId: identity ? identity.profileId : null,
    verified: Boolean(identity),
    // Mute follows the signed-in identity across reconnects (anonymous = per-session).
    muted: identity ? room.mutedProfileIds.has(identity.profileId) : false,
    connectedAt: Date.now(),
    lastActivity: Date.now(),
    // Survives reload/extra tabs, unlike the per-socket id, used where a
    // limit or a vote must not be resettable by reconnecting.
    ip: rawClientIp(req),
    // Sent in the auth frame by the client; the handle a moderation block uses
    // for a guest who has no account. Null for older clients.
    deviceKey: deviceKey || null,
    caps,
  };
  // Gate canvas-mutating broadcasts BEFORE the socket enters the roster: the
  // history catch-up below is async (shared gz build), and no live op, clear
  // or structure change may reach this socket ahead of its baseline or repeat
  // inside the computed tail. The gate queue flushes in order once the
  // catch-up lands (server/catchup.js).
  refreshSharedColoringAccess(room);
  catchup.beginGate(ws);
  room.users.set(id, user);
  inbox.noteJoined(room, user); // back in the room: no longer away there (server/inbox.js)
  room.lastActivity = Date.now();
  room.everJoined = true; // no longer a phantom (see sweepPhantomRooms)
  // Artist studios: whether THIS member may draw (verified owner or approved
  // painter). Other audiences leave the existing guards in charge (true here
  // only means "not view-only", never an override of lock/host rules).
  user.canPaint = canPaintIn(room, user);
  // UNSAVED sketchbook pages are public rooms anyone may watch, but only the
  // device that started the book may draw on them until the book is saved. The
  // page carries the book's back-reference; the connection carries the same
  // per-browser device key the client already sends in its auth frame (no new
  // handshake field, no new secret). A saved book is an ordinary artist studio
  // and is decided by canPaintIn alone.
  if (room.sketchbook) {
    const pageBook = sketchbookById(room.sketchbook.book);
    if (pageBook && isGuestBook(pageBook)) user.canPaint = guestOwnsBook(pageBook, deviceKey);
  }
  notePeak();
  presence.mark(ws.visitorHash, KIND_PAINT);
  analyticsStartSession(roomId, user, req);
  ws.roomId = roomId;
  ws.userId = id;

  // First signed-in grown-up to enter an unowned PRIVATE room claims & hosts it.
  // Guard on still-unowned so two simultaneous joiners can't both claim.
  // PUBLIC rooms are never auto-claimed here: the always-open featured anchors
  // (MAIN, DOODLE, …) are communal free-for-all, and a user-created public room
  // already got its owner at creation time (POST /api/rooms). Without this guard
  // the first signed-in visitor silently "owned" MAIN, so the host-gated Clear
  // dropped everyone else's wipe and the shared mural stacked up un-clearable.
  // Artist studios are NEVER claimable: ownership is assigned by the server at
  // creation and survives even account deletion (no ownership takeover).
  if (
    user.profileId &&
    !room.ownerProfileId &&
    room.audience !== 'kid_safe' &&
    room.audience !== ARTIST_AUDIENCE &&
    !FEATURED_CODES.has(roomId) &&
    boardClaimAllowed // a full account enters a room with art without claiming it
  ) {
    room.ownerProfileId = user.profileId;
    boards.add(user.profileId, roomId, room); // counted only when it is a board (server/boards.js)
    persistRoom(roomId);
  }
  // "Rooms you've been in" (server/recentRooms.js), after the claim above: a
  // room this account owns goes in the store's own bucket, so its boards and
  // Messy Bots games never push a room it visited out of the 30 visit slots.
  if (user.profileId) {
    const pid = String(user.profileId);
    recentRooms.note(pid, roomId, Date.now(), { owned: String(room.ownerProfileId || '') === pid });
    myRoomsCache.delete(pid);
  }
  // Private rooms don't require a signed-in owner, but SOMEONE must be able to
  // moderate, the first person in an ownerless, non-public room becomes its
  // (session-scoped) guest host; reassigned to a present user if the host left.
  // Artist studios never get a guest/first-arrival host, even orphaned ones:
  // moderation there belongs to the verified owner (and admin), nobody else.
  if (!room.ownerProfileId && room.audience !== 'kid_safe' && room.audience !== ARTIST_AUDIENCE && (!room.hostUserId || !room.users.has(room.hostUserId))) {
    room.hostUserId = id;
  }

  ws.send(JSON.stringify({
    type: 'connected',
    userId: id,
    userName: name,
    userColor: color,
    roomId,
    profileId: user.profileId,
    isOwner: Boolean(user.profileId && user.profileId === room.ownerProfileId),
    isHost: isHost(room, user),
    locked: !!room.locked,
    muted: !!user.muted,
    roomTitle: room.title || null,
    hasSheet: Boolean(visibleRoomSheet(room)),
    friendNickname: Boolean(friendNickname),
    audience: room.audience,
    // Artist studios: view vs paint, plus the public room profile (gallery
    // description/tags + the server-derived event state). roomProfile is null
    // in every other audience; canPaint is true there (existing guards rule).
    canPaint: user.canPaint !== false,
    roomProfile: roomProfileFor(room, isArtistRoom(room) && room.inktober ? inktoberState() : null, studioHandles(room)),
    // A sketchbook page keeps its OWN pinned prompt (the shared Ink & Pencil
    // room and artist studios carry the live event prompt).
    prompt: roomPrompt,
    // The calendar event holding this room now (calendar rooms only), or null.
    calendarEvent: eventCalendar.roomEvent(roomId),
    // May this person plan an event for this room (its signed-in host, planning on)?
    canPlan: plannedEvents.enabled && !!user.profileId && canPlanFor(roomId, user.profileId).ok,
    // Ink & Pencil room: the client restricts itself to ink/pencil tools, and
    // the same derived event state /api/inktober serves rides the handshake.
    // An Inktober-opted-in artist studio reports the same state and enforces
    // ink-only only while the event is active (see inkEnforcedFor).
    inkOnly: inkEnforcedFor(room),
    // Sketchbook page rooms (saved or unsaved). The studio mounts the page
    // banner for BOTH: an UNSAVED page is a kid_safe room, which the audience
    // alone cannot tell apart from an ordinary public mural.
    sketchbook: !!room.sketchbook,
    sketchbookUnsaved: !!(room.sketchbook && isGuestBook(sketchbookById(room.sketchbook.book))),
    event: (room.inkOnly || (room.inktober === true && (isArtistRoom(room) || !!room.sketchbook))) ? inktoberState() : null,
    wetCanvas: !!room.wetCanvas,
    brushMode: room.brushMode === 'fun' ? 'fun' : 'realistic',
    moderated: room.audience === 'kid_safe',
    ...familyBenefits(room, user),
    watched: room.watchers.size > 0,
    // Capability key for cross-room @mention notifications: proves to the
    // notify channel that this client really held this name in this room, so
    // nobody can subscribe to a room's mentions by guessing names/codes.
    mentionKey: issueMentionKey(room, name),
    // Shared animation: whether this room has the film strip, and its frames.
    animation: !!room.animationEnabled,
    // Per-room frame-hold band (FLIPBOOK pins 1000–3000ms/default 1000; every
    // other room keeps 40–10000/default 120). Server-enforced either way.
    frameTiming: frameTimingFor(roomId),
    // The per-scene frame cap the strip should enforce locally (server-authoritative).
    animMaxFrames: room.audience === 'kid_safe' ? MAX_ANIM_FRAMES_PUBLIC : MAX_ANIM_FRAMES_PRIVATE,
    // Finger-paint room: smudge-friendly, always wet, chat-free (pre-readers).
    fingerPaint: !!room.fingerPaint,
    // If this room is a segment of a film, the whole storyboard rides along.
    production: room.productionId && getProduction(room.productionId)
      ? productionSummary(getProduction(room.productionId))
      : null,
    // Any vote already running rides the handshake so late joiners can vote.
    vote: room.vote ? { options: room.vote.options, endsAt: room.vote.endsAt, counts: voteCounts(room.vote) } : null,
    // Draw & Guess: whether this room plays the game (HUD, start button, etc.).
    game: !!room.gameEnabled,
    // Draw Phone: whether this room plays the telephone game.
    phone: !!room.phoneEnabled,
    // Public canvas refresh countdown (null in rooms not on the cycle).
    wipe: wipeState(room, roomId),
    symmetry: room.symmetry,
    orchestra: !!room.orchestraEnabled,
    quests: questPayload(room),
    storybook: storybookPayload(room),
    remixSource: room.remixSource || null,
    soundtrack: room.soundtrack || null,
    // Chat checks (chat spec 4.2): the strip shows while the gate or the AI check
    // runs, and the server answers each message's clientId with chat_settled. Both
    // follow the server's settings, so they are constant for this process.
    chatNotice: CHAT_GATE_ON ? CHAT_NOTICE_ON : null,
    chatSettles: CHAT_GATE_ON,
  }));
  ws.send(JSON.stringify({ type: 'userList', users: userListOf(room) }));
  // An artist-studio owner is handed the live paint-request queue on join.
  if (isArtistRoom(room) && user.profileId && user.profileId === room.ownerProfileId) {
    ws.send(JSON.stringify(paintRequestsMsg(room)));
  }
  // ALWAYS send a history frame on join, even an empty one. The client treats it
  // as the authoritative shared state and clears its canvas before applying it, so
  // joining an empty room reliably shows a blank canvas instead of whatever the
  // client had locally. `frames` makes the flipbook part of that same catch-up:
  // leave, come back, and you see everything your friends did (Google-Docs model).
  // Animation rooms deliver ONE scene at a time (the first, on join), clients
  // page between scenes with scene_fetch, keeping memory at a scene's worth.
  if (room.animationEnabled) {
    // Trusted checkpoints: a capable joiner gets the first scene's history
    // with per-frame checkpoint assets for the frames that have them (plus
    // full ops for the rest); everyone else, and every failure mode, takes
    // the ordinary scene catch-up inside the same gate.
    void checkpoints.sendSceneCatchUp(ws, room, room.scenes[0].id);
    // Catch the joiner up on WHERE everyone already is (presence is otherwise
    // only broadcast at send-time, so a late joiner would see no pips).
    if (room.presence.size) {
      const entries = [];
      room.presence.forEach((p, uid) => {
        const u = room.users.get(uid);
        if (u && uid !== id) entries.push({ userId: uid, name: u.name, color: u.color, sceneId: p.sceneId, frameId: p.frameId });
      });
      if (entries.length) ws.send(JSON.stringify({ type: 'presence_snapshot', entries }));
    }
  } else if (roomCanSnapshot(room)) {
    // Rendered-snapshot catch-up: send the baked PNG plus only the ops drawn
    // since it (usually a tiny tail), instead of stringifying the whole
    // history. The snapshot dataURL is loaded from its sidecar on first use.
    if (room.snapshotOpId && !room.snapshot) {
      room.snapshot = loadRoomSnapshot(room.code);
    }
    if (room.snapshot && !snapshotWatermarkInHistory(room, room.snapshot.opId)) invalidateRoomSnapshot(room);
    if (room.snapshot && room.snapshot.opId === room.snapshotOpId && room.snapshot.dataUrl) {
      sendReliable(ws, JSON.stringify({ type: 'snapshot', opId: room.snapshotOpId, dataUrl: room.snapshot.dataUrl }));
      sendReliable(ws, JSON.stringify({
        type: 'history',
        ops: visibleHistory(room).filter((op) => (op.opId || 0) > room.snapshotOpId),
        frames: room.frames,
      }));
      // Synchronous complete baseline, close the join gate with a fresh outcome.
      catchup.finishSyncCatchUp(ws, room);
    } else {
      void catchup.sendRoomCatchUp(ws, room, 'full');
    }
    // Elect one connected member to refresh the snapshot if it's due (the room
    // crossed the min-op threshold, or enough new ops landed since the last one).
    if (snapshotDue(room) && Date.now() - (room.snapshotRequestedAt || 0) > SNAPSHOT_REQUEST_COOLDOWN_MS) {
      // Elect an ESTABLISHED member (never the just-joined socket, its mural
      // is still replaying, so it would bake a half-empty snapshot).
      let candidate = null;
      room.users.forEach((u) => {
        if (u.id !== id && !u.muted && (!room.locked || isHost(room, u)) && u.ws.readyState === 1
          && u.canPaint !== false && (!candidate || u.id < candidate.id)) candidate = u;
      });
      if (candidate && candidate.ws.readyState === 1) {
        room.snapshotRequestedAt = Date.now();
        room.snapshotRequest = {
          userId: candidate.id,
          minOpId: room.history[room.history.length - 1]?.opId || 0,
          expiresAt: Date.now() + SNAPSHOT_REQUEST_TTL_MS,
        };
        candidate.ws.send(JSON.stringify({ type: 'snapshot_request' }));
      }
    }
  } else {
    // Trusted checkpoints: a capable joiner (cp=<renderer fingerprint>) with a
    // ready cached frame gets history.checkpoint + the exact tail; everyone
    // else, and any failure mode, takes the ordinary full catch-up inside.
    void checkpoints.sendJoinCatchUp(ws, room);
  }
  // A persisted trace-photo id whose in-memory image is gone (server restart)
  // resolves to nothing, drop it rather than pointing joiners at a 404.
  if (room.sheetId && room.sheetId.startsWith('trace_') && !tracePhotos.has(room.sheetId)) {
    room.sheetId = null;
  }
  if (visibleRoomSheet(room)) {
    ws.send(JSON.stringify({ type: 'sheet', sheetId: room.sheetId }));
  }
  if (room.chat.length) {
    ws.send(JSON.stringify(chatHistoryMsg(room))); // catch the late joiner up on the conversation
  }
  // Lines this account or device sent from a socket it has lost settle here (replayChatSettles).
  if (CHAT_GATE_ON && user.caps.includes(CHAT_CAPS)) replayChatSettles(roomId, user);
  // An old cached bundle never renders the chat strip: it is told on joining instead.
  if (CHAT_GATE_ON && !room.sketchbook && !room.fingerPaint && !user.caps.includes(CHAT_CAPS)) sendPersonalChatLine(user, CHAT_OLD_BUNDLE_JOIN_LINE);
  broadcast(roomId, { type: 'userJoined', user: { id, name, color }, userList: userListOf(room) }, id);
  // A wipe counting down: the joiner sees it (and gets a vote); everyone's
  // tally gains a head.
  if (room.wipeReq) sendWipeReq(room);
  if (room.quests) {
    broadcast(roomId, { type: 'quest_state', quest: questPayload(room) });
  }
  // If this room is a film segment, refresh every member's storyboard so the
  // new painter's crew chip appears on this Part right away.
  if (room.productionId) {
    const joinProduction = getProduction(room.productionId);
    if (joinProduction) broadcastProduction(joinProduction);
  }
  // Draw & Guess: catch the joiner up on any live round, then (if the room was
  // idle and now has enough players) kick a round off.
  if (room.gameEnabled) {
    if (room.game) ws.send(JSON.stringify({ type: 'game_state', game: publicGame(room) }));
    maybeStartGame(roomId);
  }
  // Draw Phone: catch the joiner up on state (+ the reveal if one's showing so
  // they can watch), then start/park a game now that a player may have arrived.
  // A mid-game joiner spectates until the current game reaches its reveal.
  if (room.phoneEnabled) {
    if (room.phone) ws.send(JSON.stringify({ type: 'phone_state', phone: publicPhone(room) }));
    if (room.phone && room.phone.phase === 'reveal') {
      const books = room.phone.books.map((b) => ({
        ownerName: b.ownerName,
        pages: b.pages.map((pg) => ({ type: pg.type, byName: pg.byName, content: pg.content, skipped: !!pg.skipped })),
      }));
      ws.send(JSON.stringify({ type: 'phone_reveal', books }));
    }
    // A seated player who refreshed / dropped mid-round re-enters with no task
    // (the client clears it on 'connected'). Re-deliver their private task so
    // they can still submit, otherwise they're locked out AND their un-submitted
    // seat stalls the whole round to the deadline. If they already submitted,
    // the public phone_state alone renders the "waiting" HUD (no task needed).
    if (phoneActive(room)) {
      const p = room.phone;
      const seat = p.players.indexOf(gameKey(user));
      if (seat >= 0 && !p.submitted.has(gameKey(user))) {
        const book = p.books[phoneBookForSeat(seat, p.round, p.players.length)];
        const top = book.pages[book.pages.length - 1];
        const task = p.phase === 'drawing'
          ? { type: 'phone_task', phase: 'drawing', round: p.round, totalRounds: p.totalRounds, deadline: p.deadline, prompt: String(top.content || '') }
          : { type: 'phone_task', phase: 'guessing', round: p.round, totalRounds: p.totalRounds, deadline: p.deadline, image: String(top.content || '') };
        ws.send(JSON.stringify(task));
      }
    }
    // Only kick off from idle/waiting, never cut a live game or a reveal short.
    if (!room.phone || room.phone.phase === 'waiting') maybePhoneStart(roomId);
  }
  // Paint bots: tell the joiner which bots are here (bots are never in the roster).
  roomBots?.onJoin(room, user);

  ws.on('message', (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }
    // JSON primitives (especially null) are valid JSON but not protocol frames.
    // Reject them before property access so one socket cannot crash the relay.
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    user.lastActivity = Date.now();
    room.lastActivity = Date.now();

    // checkpoint_nack is read-only (it only re-requests THIS socket's full
    // baseline) and must stay open to read-only roles, so it is handled before
    // the artist-viewer allowlist gate below. It disables checkpoints for this
    // connection only, no retry loop, and resends the ordinary full history.
    if (data.type === 'checkpoint_nack') {
      checkpoints.handleNack(ws, room);
      return;
    }

    // Artist studios, broad defense: a member without canPaint (guests,
    // strangers, revoked painters) may ONLY use the explicit read/social/
    // request allowlist, every mutation message (ops, clears, sheets,
    // imports, layers, frames, scenes, animation, votes, helper setters,
    // moderation, room management) is dropped BEFORE the switch, so no
    // bypass exists through any of those paths. Painters then pass through
    // the ordinary host/layer/frame/lock guards below: EXCEPT room
    // management: approval grants drawing, not the studio's controls, so
    // set_wet / set_brush_mode / set_symmetry / vote_start and their peers
    // stay host-only even for an approved painter.
    if (isArtistRoom(room)) {
      if (user.canPaint === false && !ARTIST_VIEWER_ALLOWLIST.has(data.type)) return;
      if (!isHost(room, user) && ARTIST_MANAGE_HOST_ONLY.has(data.type)) return;
    } else if (room.sketchbook && user.canPaint === false && !ARTIST_VIEWER_ALLOWLIST.has(data.type)) {
      // UNSAVED sketchbook page: the same read/social/request allowlist decides
      // for the watchers of a public mural whose drawing right belongs to the
      // device that started the book, mutations are dropped BEFORE the switch,
      // so no draw/clear/sheet/import bypass exists on the page either.
      return;
    }

    switch (data.type) {
      case 'client_info':
        // Browser-local id (localStorage): survives reload, differs between two
        // kids on one school network. Spoofable, so it only ever gates
        // low-stakes per-person actions like the keep-vote, never moderation.
        if (typeof data.deviceKey === 'string' && /^[a-z0-9_]{6,48}$/i.test(data.deviceKey)) {
          user.deviceKey = data.deviceKey;
        }
        analyticsUpdateClientInfo(user, data);
        break;
      case 'op': {
        if (!data.op || typeof data.op !== 'object' || Array.isArray(data.op)) break;
        // The only unguarded mutation path until now: every other WS action has
        // a rateOk; ops had size caps but no rate cap. Silently dropped, like
        // every other rejected op (a human never gets near this bucket).
        if (!opRateOk(user)) break;
        // When a host locks the room, only hosts may keep drawing. This is the
        // real boundary, clients also disable the canvas, but this enforces it.
        if (room.locked && !isHost(room, user)) break;
        // Draw Phone: while a game is running the shared canvas is OFF, every
        // player draws their own PRIVATE page. Drop (never relay) draw ops so
        // pages can't collide or leak before their guess round. This is the
        // authoritative boundary; the client also suppresses sending.
        if (room.phone && (room.phone.phase === 'starting' || room.phone.phase === 'drawing' || room.phone.phase === 'guessing')) break;
        // Drawn-text moderation: SEVERE text is blocked in EVERY room, same
        // contract as chat (a private room is no reason to relay slurs painted
        // as text ops). Imagery is handled by the watcher/flag path. O(small),
        // synchronous, adds no latency to the normal draw-op relay below.
        if (data.op.kind === 'text' && typeof data.op.text === 'string') {
          const verdict = scan(data.op.text);
          if (verdict.severity === 'severe') {
            autoModerate(room, user, `drawn text: ${verdict.terms.join(', ')}`);
            break;
          }
        }
        // Smudge + goo are private-room brushes: never let their ops land in a
        // public room: EXCEPT the finger-paint room, where smearing is the toy.
        if (room.audience === 'kid_safe' && !room.fingerPaint && data.op.kind === 'draw' && data.op.settings && (data.op.settings.brush === 'smudge' || data.op.settings.brush === 'goo')) break;
        // Imported stamp tips are arbitrary user media. Keep public kid-safe
        // rooms on reviewed catalog brushes until brush assets have moderation.
        if (room.audience === 'kid_safe' && data.op.kind === 'draw' && data.op.settings?.dab?.shape === 'stamp') break;
        // A fill (src/utils/fill.js): one point in document space, flooded on
        // each client's own raster of the op's layer. Stored as its canonical
        // form only, so nothing but the drawing fields (and the layerId /
        // frameId checked below) is kept or relayed.
        // The painter's own number for a fill, echoed in a fill_denied so the
        // studio takes back exactly the refused fill. Never stored or relayed.
        let fillRef = null;
        if (data.op.kind === 'fill') {
          if (Number.isInteger(data.op.ref) && data.op.ref >= 0 && data.op.ref <= 0x7fffffff) fillRef = data.op.ref;
          // Public rooms are brush-only (the studio hides Fill there), and every
          // fill costs each joiner a read of the whole layer.
          if (room.audience === 'kid_safe') break;
          // A Messy Bots round takes its mess out of the history when it ends;
          // a fill made against the mess would then flood a different shape.
          if (roomBots?.roundActive(room)) break;
          if (raw.length > MAX_FILL_MESSAGE_CHARS) break;
          const fill = normalizeFillOp(data.op);
          if (!fill) break;
          if (data.op.layerId != null) fill.layerId = data.op.layerId;
          if (data.op.frameId != null) fill.frameId = data.op.frameId;
          data.op = fill;
        }
        // Draw ops should stay tiny: brush settings plus a short point batch.
        // This protects v3 inline brush params from becoming a history/memory
        // abuse vector while still allowing large image imports via image ops.
        if (data.op.kind === 'draw') {
          if (raw.length > MAX_DRAW_MESSAGE_CHARS) break;
          if (!Array.isArray(data.op.points) || data.op.points.length > MAX_DRAW_POINTS_PER_OP) break;
          if (typeof data.op.strokeId !== 'string' || !data.op.strokeId || data.op.strokeId.length > 128) break;
          // A paint bot's stroke ids are a bot's alone (src/utils/botIdentity.js).
          // Clients key the strokes they are receiving by stroke id, so a
          // person's op under a bot's open stroke id would come down as more
          // of the bot's stroke, in its brush, across whatever the points
          // cross, and be listed under the bot's name on the watch page.
          if (isBotStrokeId(data.op.strokeId)) break;
          if (data.op.points.some((point) => !point || typeof point !== 'object' || !Number.isFinite(point.x) || !Number.isFinite(point.y))) break;
          if (data.op.settings != null && (typeof data.op.settings !== 'object' || Array.isArray(data.op.settings))) break;
          if (data.op.settings?.symmetry) {
            data.op = {
              ...data.op,
              settings: { ...data.op.settings, symmetry: normalizeRoomSymmetry(data.op.settings.symmetry) },
            };
          }
        }
        // A Line / Rectangle / Ellipse made in a symmetry room names the room's
        // symmetry in its opts (src/utils/shapes.js drawShapeSymmetric), the
        // way a draw op does in its settings: stored in the canonical form
        // every client expands the same way, and dropped when it means none.
        if (data.op.kind === 'shape' && data.op.opts && typeof data.op.opts === 'object' && !Array.isArray(data.op.opts) && data.op.opts.symmetry != null) {
          const symmetry = normalizeRoomSymmetry(data.op.opts.symmetry);
          const opts = { ...data.op.opts };
          if (symmetry.copies > 1) opts.symmetry = symmetry;
          else delete opts.symmetry;
          data.op = { ...data.op, opts };
        }
        // Ink & Pencil room (INKTOBER): ink/pencil ops ONLY, the server is the
        // boundary, so a patched client cannot self-attest its way around the
        // room's rules. Draw ops must be ink, pencil, or the eraser; a v3
        // inline dab must describe the DECLARED brush's native dab (forged
        // non-ink dab settings are refused; legitimate native dabs pass).
        // Every other op kind (shape/text/image/…) is a bypass and dropped.
        if (inkEnforcedFor(room)) {
          if (data.op.kind !== 'draw') break;
          const strokeKey = `${id}:${String(data.op.strokeId)}`;
          if (data.op.settings != null) {
            if (!inkDrawSettingsAllowed(data.op.settings)) break;
            room.inkStrokes.set(strokeKey, data.op.settings.brush);
            if (room.inkStrokes.size > 400) room.inkStrokes.clear();
          } else {
            // Settings-less continuation batch (older client): only allowed as
            // part of a stroke this member already opened with ink/pencil -
            // same author + strokeId, mirroring the server's repair contract.
            if (!INK_BRUSHES.has(room.inkStrokes.get(strokeKey))) break;
          }
          if (data.op.end) room.inkStrokes.delete(strokeKey);
        }
        // Bound single-op weight: image ops embed dataURLs; nothing legitimate
        // approaches this cap, and unbounded ops multiply across history/joins.
        if (typeof data.op.dataUrl === 'string' && data.op.dataUrl.length > MAX_OP_DATAURL_CHARS) break;
        // …and whatever an op carries that a browser will load as an image must
        // BE an image, inline. `dataUrl` (image ops) and `stampDataUrl` (imported
        // brush tips) both end up in `new Image().src` on every current and
        // future member of the room, see rasterDataUrlOk for why a URL is fatal.
        if (data.op.dataUrl != null && !rasterDataUrlOk(data.op.dataUrl, MAX_OP_DATAURL_CHARS)) break;
        if (data.op.kind === 'image' && data.op.dataUrl == null) break;
        {
          const dab = data.op.settings && data.op.settings.dab;
          if (dab && typeof dab === 'object' && dab.stampDataUrl != null
            && !rasterDataUrlOk(dab.stampDataUrl, MAX_OP_STAMP_CHARS)) break;
        }
        // Animation frames: an op may target a specific shared frame. Validate
        // the frame exists (stale clients race frame deletes) and enforce the
        // per-frame cap by REJECTING: FIFO-trimming would rot early frames.
        let frameId = null;
        if (data.op.frameId != null) {
          frameId = String(data.op.frameId).slice(0, 24);
          if (!room.frames.some((f) => f.id === frameId)) break;
          // Rooms without animation only ever accept ops for their first frame.
          if (!room.animationEnabled && frameId !== room.frames[0].id) break;
        }
        if (room.storybook?.enabled) {
          const targetFrame = room.frames.find((item) => item.id === (frameId || room.frames[0].id));
          const targetPage = room.storybook.pages.find((item) => item.sceneId === targetFrame?.sceneId);
          if (targetPage?.locked && !isHost(room, user)) break;
        }
        // Shared layers: an op records the layer it was drawn on. A layer that no
        // longer exists (a stale client racing a delete) is dropped rather than
        // re-homed onto layer 0, which would resurrect deleted ink. The ONE
        // exception is a frame with a single layer: there is nothing ambiguous
        // about where the ink belongs, so a racing client's stroke still lands
        // (that is exactly what the untagged path did before layers existed).
        if (data.op.layerId != null) {
          const targetFrame = layerTargetFrame(room, frameId);
          let layer = targetFrame ? layerFor(targetFrame, String(data.op.layerId).slice(0, LAYER_ID_MAX)) : null;
          if (!layer && targetFrame?.layers?.length === 1) layer = targetFrame.layers[0];
          if (!layer || !canDrawOnLayer(room, user, targetFrame, layer)) break;
          data.op = { ...data.op, layerId: layer.id };
        }
        // Multi-frame rooms (animation on, or a preserved flipbook with the
        // toggle off) live under per-frame caps, the global FIFO trim would
        // silently rot early frames, so it only applies to single-frame rooms.
        const multiFrame = room.animationEnabled || room.frames.length > 1;
        const countKey = frameId || room.frames[0].id;
        const frameCount = room.frameOpCounts.get(countKey) || 0;
        if (multiFrame && (frameCount >= FRAME_OP_CAP || room.history.length >= animOpBudget(room.audience))) {
          if (data.op.kind === 'draw' && data.op.end) {
            // Relay the end marker so peers close their stroke buffers, but
            // don't grow history/counts, the cap is a hard ceiling for EVERY
            // op kind (shape/text/image included), or history is unbounded.
            broadcast(roomId, { type: 'op', op: { ...data.op, userId: id } }, id);
          } else {
            ws.send(JSON.stringify({ type: 'frame_full', frameId: countKey }));
          }
          break;
        }
        // A frame holds a bounded amount of fill boxes, with room kept for
        // small fills (every join replays them all; src/utils/fill.js). A recolour of the
        // fill just before it on its layer is free; a `chain` claim that is
        // not one is dropped, so the stored op says only what is true.
        if (data.op.kind === 'fill') {
          // Fills have their own budget on top of the op rate (src/utils/fill.js
          // says why). Every fill that gets this far spends it, refused or
          // not, so nothing a socket sends can make the room weigh fills more
          // often than that (fix round 3, D1). The studio's own budget is
          // stricter and spent by every fill it sends, so a fill it shows is
          // never one the room drops here.
          if (!(user.fillBudget || (user.fillBudget = createFillBudget(FILL_RATE_SERVER))).spend()) break;
          const fit = fillFitsFrame(room, data.op, countKey);
          if (!fit.ok) {
            ws.send(JSON.stringify({ type: 'fill_denied', reason: fit.reason, ref: fillRef, ...(fit.hidden ? { hidden: true } : {}) }));
            break;
          }
          if (data.op.chain && !fit.chain) {
            data.op = { ...data.op };
            delete data.op.chain;
          }
        }
        // Tag with the author so replay/cursors can attribute it, plus a stable
        // monotonic opId so moderation can hide/restore individual ops later.
        // Animation rooms also stamp the resolved frameId so ops never re-bind
        // to "whichever frame is first" if frame 1 is later moved or deleted.
        const op = { ...data.op, userId: id, opId: (room.opSeq = (room.opSeq || 0) + 1) };
        if (room.animationEnabled && !op.frameId) {
          op.frameId = room.frames[0].id;
        }
        analyticsRecordDraw(roomId, user, op);
        // Private provenance only, never added to the public op/wire payload.
        // Keep attribution for future frozen selections even after logs trim.
        if (user.profileId && !room.featuredContributors.has(user.profileId)) {
          room.featuredContributors.add(user.profileId);
          room.baseDirty = true;
        }
        // Paint bots first, and the order is load-bearing: a bot stroke this op
        // reaches into is closed (and stored) BEFORE the op itself, so a
        // person's paint always lands on top of a bot's (server/roomBots.js).
        // The hook answers false for exactly one kind of op, which is then not
        // stored: the tail of an eraser stroke from a Messy Bots round that has
        // just ended (the whole stroke was taken out with the round).
        if (roomBots?.onPeopleOp(room, user, op) === false) break;
        appendRoomOp(roomId, room, op, countKey, id);
        break;
      }
      // Only the elected member may answer one live request. Never accept a
      // future watermark: it would omit every subsequent real op for joiners.
      case 'snapshot': {
        if (!roomCanSnapshot(room) || user.muted || (room.locked && !isHost(room, user))) break;
        const request = room.snapshotRequest;
        if (!request || request.userId !== id || request.expiresAt < Date.now()) break;
        const opId = data.opId;
        const dataUrl = typeof data.dataUrl === 'string' ? data.dataUrl : '';
        if (!snapshotWatermarkInHistory(room, opId) || opId < request.minOpId) break;
        if (opId < (room.snapshotOpId || 0)) break;
        if (!validSnapshotImage(dataUrl)) break;
        room.snapshotRequest = null; // consume before the disk write; no repeats
        room.snapshotOpId = opId;
        room.snapshot = { opId, dataUrl };
        saveRoomSnapshot(roomId, room.snapshot);
        break;
      }
      case 'thumb': {
        // Only the member the sweep asked, within its window (see sweepRoomThumbs).
        const request = room.thumbRequest;
        if (!request || request.userId !== id || request.expiresAt < Date.now()) break;
        room.thumbRequest = null;
        const bytes = validThumbImage(data.dataUrl);
        if (!bytes) break;
        try {
          mkdirSync(THUMB_DIR, { recursive: true });
          const file = thumbFile(roomId);
          writeFileSync(`${file}.tmp`, bytes);
          renameSync(`${file}.tmp`, file);
          room.thumbBakedAt = Date.now();
        } catch { /* best-effort: the next sweep tries again */ }
        break;
      }
      case 'cursor':
        // Draw Phone: cursors are private too, don't telegraph where a player
        // is drawing their secret page.
        if (phoneActive(room)) break;
        broadcast(roomId, {
          type: 'cursor', userId: id, name: user.name, color: user.color,
          x: data.x, y: data.y, drawing: !!data.drawing,
        }, id);
        break;
      case 'set_sheet': {
        // The Ink & Pencil room takes no coloring sheet, ink and pencil on a
        // blank shared page is the whole event; a sheet underlay is a bypass.
        // Same for an Inktober-opted-in artist studio while the event is live.
        if (inkEnforcedFor(room)) break;
        if (isFlagRoom(roomId)) break; // the flag IS the room: the sheet is pinned
        // Setting the shared coloring sheet is a host decision once the room is
        // owned. Legacy unowned rooms stay open so existing behavior is unchanged.
        if (room.ownerProfileId && !isHost(room, user)) {
          // Either artist may start their shared blank canvas with a sheet.
          // Existing art or a sheet still goes through the usual wipe request.
          if (room.sheetId || room.history.length || room.locked || user.muted
              || !friendDirectory.member(roomId, user.profileId)) break;
        }
        if (phoneActive(room)) break; // the sheet is locked while a phone game runs
        if (room.storybook?.enabled) break;
        const nextSheet = data.sheetId ? String(data.sheetId).slice(0, 200) : null;
        // Trace photos and Draw Phone pages can ONLY be set by their own minting
        // handlers (each binds an id to this room). Rejecting trace_/pp_ ids here
        // stops re-broadcasting another room's, or another player's, private image.
        if (nextSheet && (nextSheet.startsWith('trace_') || nextSheet.startsWith('pp_'))) break;
        // An advent page only once it is released, published and not hidden (no peeking via a room).
        if (nextSheet?.startsWith('advent:') && !advent.sheetUsable(nextSheet)) break;
        if (nextSheet?.startsWith('ai_')) {
          if (!mayInstallAiSheet(room, user, nextSheet) || room.sheetId === nextSheet) break;
          // Someone could start painting between the preview and the owner's
          // click. Honor the ordinary countdown for that newly occupied canvas.
          if (room.history.length || room.sheetId) {
            startWipeRequest(room, id, user, nextSheet);
            break;
          }
        }
        dropRoomTracePhoto(room); // replacing/clearing frees the old photo
        room.sheetId = nextSheet;
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'sheet', sheetId: room.sheetId });
        persistRoom(roomId);
        break;
      }
      // Upload a user PHOTO as the room's traced underlay for everyone. SAFETY
      // GATE: a photo shows on every screen instantly, so it needs an
      // accountable uploader, allowed only in PRIVATE rooms (a known friend
      // group) or when the sender is the HOST of an owned public room; the
      // hostless public drawing rooms can NEVER accept one. The client also
      // runs an NSFW pre-check, but the gate is the real control.
      // Film soundtrack (one per animation room). Same accountability gate as
      // a trace photo: private rooms, any member; public rooms, the host of
      // an OWNED room only; never muted members, nor non-hosts in a locked room.
      // `audio: null` removes it. The server can't listen, so the name goes
      // through the text filter and the bytes through a magic-byte sniff.
      case 'set_soundtrack': {
        if (!room.animationEnabled) break;
        if (user.muted) break;
        if (room.locked && !isHost(room, user)) break;
        if (room.audience === 'kid_safe' && (!room.ownerProfileId || !isHost(room, user))) break;
        if (!rateOk(`sound:${id}`, 6, 60_000)) break;
        if (data.audio == null) {
          dropRoomSoundtrack(room);
          broadcast(roomId, { type: 'soundtrack', soundtrack: null, byUserId: id });
          persistRoom(roomId);
          break;
        }
        if (typeof data.audio !== 'string' || data.audio.length > AUDIO_MAX_CHARS) {
          ws.send(JSON.stringify({ type: 'soundtrack_rejected', reason: 'too_big' }));
          break;
        }
        const stored = storeSoundtrack(data.audio);
        if (!stored) {
          ws.send(JSON.stringify({ type: 'soundtrack_rejected', reason: 'not_audio' }));
          break;
        }
        dropRoomSoundtrack(room);
        const rawName = typeof data.name === 'string' ? data.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 60).trim() : '';
        const nameVerdict = rawName ? scan(rawName) : { hit: false };
        room.soundtrack = {
          id: stored.id,
          mime: stored.mime,
          name: rawName && !nameVerdict.hit ? rawName : 'Soundtrack',
          durationMs: Math.max(0, Math.min(3_600_000, Number(data.durationMs) || 0)),
        };
        broadcast(roomId, { type: 'soundtrack', soundtrack: room.soundtrack, byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'set_trace_photo': {
        if (room.storybook?.enabled) break;
        if (user.muted) break; // a muted member can't push a photo either
        if (room.locked && !isHost(room, user)) break; // locked room = host-only
        if (room.audience === 'kid_safe') {
          // Public room: must be owned AND the sender must be its host.
          if (!room.ownerProfileId || !isHost(room, user)) break;
        }
        // (Private "friends" rooms: any member may set it.)
        // Rate-limit: each accepted photo is a synchronous decode + a fan-out to
        // every user AND spectator, so cap it hard per uploader.
        if (!rateOk(`trace:${id}`, 6, 60_000)) break;
        const clean = validateTracePhoto(data.image);
        if (!clean) {
          if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'trace_rejected' }));
          break;
        }
        dropRoomTracePhoto(room); // free the photo this one replaces
        const traceId = storeTracePhoto(roomId, clean);
        room.sheetId = traceId;
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'sheet', sheetId: traceId });
        persistRoom(roomId);
        break;
      }
      case 'rename': {
        // Throttle renames: unbounded renaming lets one socket mint/evict
        // mention-watch keys and spam "X is now Y" system lines. 8 per minute
        // is generous for a real person fiddling with their name.
        if (!rateOk(`rename:${id}`, 8, 60_000)) break;
        if (typeof data.name === 'string' && data.name.trim()) {
          const proposed = data.name.trim().slice(0, 20);
          const lower = proposed.toLowerCase();
          // Names are a social-engineering surface: block slurs, authority-figure
          // impersonation, and copying another person already in the room.
          const severe = scan(proposed).severity === 'severe';
          const impersonates = /\b(teacher|coach|parent|mom|dad|mum|admin|moderator|mod|officer|police|staff|owner|host)\b/i.test(proposed);
          let duplicate = false;
          for (const u of room.users.values()) {
            if (u !== user && (u.name || '').trim().toLowerCase() === lower) { duplicate = true; break; }
          }
          // Bot names are saved for the paint bots, so a person can never pass as one.
          const botName = isReservedBotName(proposed);
          if (severe || impersonates || botName || duplicate) {
            if (user.ws.readyState === 1) {
              user.ws.send(JSON.stringify({
                type: 'rename_rejected',
                reason: severe ? "that name isn't allowed" : impersonates ? "that name could impersonate a grown-up" : botName ? "that name is saved for the paint bots" : "someone here already uses that name",
                name: user.name,
              }));
            }
          } else {
            const old = user.name;
            user.name = proposed;
            if (old && old !== proposed) {
              broadcast(roomId, { type: 'system', text: `${old} is now ${proposed}` });
            }
            // A new name needs its own mention-watch capability for this room.
            if (user.ws.readyState === 1) {
              user.ws.send(JSON.stringify({ type: 'mention_key', room: roomId, name: proposed, key: issueMentionKey(room, proposed) }));
            }
          }
        }
        if (typeof data.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(data.color)) {
          user.color = data.color;
        }
        broadcast(roomId, { type: 'userList', users: userListOf(room) });
        break;
      }
      case 'reaction': {
        // Ephemeral emoji reactions floated over the canvas. Never persisted, never
        // in history, just relayed so friends can cheer each other on.
        const REACTS = ['👍', '🔥', '❤️', '😂', '🎨', '⭐', '👏', '🌈'];
        if (!REACTS.includes(data.emoji)) break;
        if (!Number.isFinite(data.x) || !Number.isFinite(data.y)) break;
        const nowR = Date.now();
        const times = user.reactionTimes || (user.reactionTimes = []);
        while (times.length && nowR - times[0] > 1000) times.shift();
        if (times.length >= 5) break; // ~5/sec per user
        times.push(nowR);
        broadcast(roomId, { type: 'reaction', emoji: data.emoji, x: data.x, y: data.y, userId: id, name: user.name });
        break;
      }
      // ---- Crew presence: who's painting which cel (animation rooms) --------
      // COLD path only, the client fires this on frame-select / scene-switch /
      // join, never per stroke or cursor-move. Purely ephemeral: relayed +
      // remembered in room.presence, never touches history or the draw path.
      case 'frame_presence': {
        if (!room.animationEnabled) break;
        const pSceneId = data.sceneId != null ? String(data.sceneId).slice(0, 24) : null;
        const pFrameId = data.frameId != null ? String(data.frameId).slice(0, 24) : null;
        // Drop stale ids (raced a delete) rather than advertising a ghost cel.
        if (pFrameId && !room.frames.some((f) => f.id === pFrameId)) break;
        if (pSceneId && !room.scenes.some((s) => s.id === pSceneId)) break;
        const nowP = Date.now();
        const pt = user.presenceTimes || (user.presenceTimes = []);
        while (pt.length && nowP - pt[0] > 1000) pt.shift();
        if (pt.length >= 5) break; // ~5/sec per user, cold path, generous
        pt.push(nowP);
        room.presence.set(id, { sceneId: pSceneId, frameId: pFrameId, ts: nowP });
        broadcast(roomId, { type: 'frame_presence', userId: id, name: user.name, color: user.color, sceneId: pSceneId, frameId: pFrameId }, id);
        break;
      }
      // "Come look at my frame!", a location beacon (room+scene+frame), never
      // free text. Peers get a tap-to-jump toast; honoring it is opt-in.
      case 'beacon': {
        if (!room.animationEnabled) break;
        const bSceneId = data.sceneId != null ? String(data.sceneId).slice(0, 24) : null;
        const bFrameId = data.frameId != null ? String(data.frameId).slice(0, 24) : null;
        if (bFrameId && !room.frames.some((f) => f.id === bFrameId)) break;
        const nowB = Date.now();
        const bt = user.beaconTimes || (user.beaconTimes = []);
        while (bt.length && nowB - bt[0] > 3000) bt.shift();
        if (bt.length >= 1) break; // 1 per 3s, a summon, not a spam toy
        bt.push(nowB);
        // roomCode = the SENDER's room, so peers in other Parts hop via /join
        // while same-room peers land locally.
        const beaconMsg = { type: 'beacon', fromUserId: id, name: user.name, color: user.color, roomCode: roomId, sceneId: bSceneId, frameId: bFrameId };
        const beaconProd = room.productionId && getProduction(room.productionId);
        if (beaconProd) {
          // Summon the WHOLE crew across every Part of the film, not just this
          // room: "come see my frame in Part 3" is the point.
          for (const code of beaconProd.segments) {
            if (rooms.has(code)) broadcast(code, beaconMsg, code === roomId ? id : null);
          }
        } else {
          broadcast(roomId, beaconMsg, id);
        }
        break;
      }
      // Confetti cheer on a specific frame, pure celebration. Curated emoji
      // only (no text), ephemeral, echoed to the cheerer too so they see it pop.
      case 'cheer': {
        if (!room.animationEnabled) break;
        const CHEERS = ['⭐', '❤️', '🎉', '👏', '🌟', '🥳'];
        if (!CHEERS.includes(data.emoji)) break;
        const cheerFrameId = data.frameId != null ? String(data.frameId).slice(0, 24) : null;
        if (cheerFrameId && !room.frames.some((f) => f.id === cheerFrameId)) break;
        const nowC = Date.now();
        const ct = user.cheerTimes || (user.cheerTimes = []);
        while (ct.length && nowC - ct[0] > 1000) ct.shift();
        if (ct.length >= 4) break; // ~4/sec per user
        ct.push(nowC);
        broadcast(roomId, { type: 'cheer', frameId: cheerFrameId, emoji: data.emoji, userId: id, name: user.name });
        break;
      }
      case 'clear': {
        // Draw Phone: each player's page is private and independent, a shared
        // clear would wipe everyone's in-progress drawing. Only the engine blanks.
        if (phoneActive(room)) break;
        const host = isHost(room, user);
        // Artist studios: clearing the artist's work is a moderation action -
        // hosts only. A painter's clear must NOT degrade into a wipe request
        // (paint-only approval grants no clear-other-art power, and there is
        // no commons countdown in a studio).
        if (room.audience === ARTIST_AUDIENCE && !host) break;
        const clearFrameId = data.frameId != null ? String(data.frameId).slice(0, 24) : null;
        // One shared FRAME of a flipbook: instant, as ever, it's one cel, not
        // the room. In an owned room only a host may clear it.
        if (clearFrameId && room.animationEnabled && room.frames.some((f) => f.id === clearFrameId)) {
          if (room.ownerProfileId && !host) break;
          if (room.storybook?.enabled && !host) break;
          moderateClear(room, memberActor(id, user), clearFrameId);
          break;
        }
        // The whole mural. A host's Clear is a moderation action and stays
        // instant (and undoable); so does the Draw & Guess drawer scrapping
        // their own turn's drawing. Anyone else's Clear, including an older
        // client still sending this bare message, becomes a wipe REQUEST, so
        // the countdown/vote can't be skipped by speaking the old protocol.
        const drawerScrap = room.gameEnabled && room.game && room.game.phase === 'playing' && room.game.drawerId === id;
        if (host || drawerScrap) {
          moderateClear(room, memberActor(id, user), clearFrameId);
          break;
        }
        startWipeRequest(room, id, user, null);
        break;
      }
      case 'undo_clear':
        if (room.ownerProfileId && !isHost(room, user)) break;
        if (phoneActive(room)) break; // no resurrecting the pre-game canvas mid-game
        // A countdown/vote wipe or a moderator's reset is final for members -
        // the countdown was the undo window (see startWipeRequest).
        if (room.clearUndoable === false) break;
        moderateUndoClear(room, memberActor(id, user));
        break;
      // ---- Member wipes: ask / vote / call it off (see startWipeRequest) ----
      case 'wipe_request': {
        // Artist studios have no commons wipe cycle, a non-host wipe request
        // would put the artist's posted work on a countdown.
        if (room.audience === ARTIST_AUDIENCE && !isHost(room, user)) break;
        const nextSheet = typeof data.sheetId === 'string' && data.sheetId ? data.sheetId.slice(0, 200) : null;
        // No sheet substitutions in the Ink & Pencil room (same bypass class
        // as set_sheet). A plain member wipe request still follows the normal
        // countdown/vote path.
        if (inkEnforcedFor(room) && nextSheet) break;
        if (isFlagRoom(roomId) && nextSheet) break; // pinned flag sheet (same class as ink rooms)
        // Same rule as set_sheet: trace photos and Draw Phone pages are only
        // ever set by their own minting handlers.
        if (nextSheet && (nextSheet.startsWith('trace_') || nextSheet.startsWith('pp_'))) break;
        if (nextSheet?.startsWith('advent:') && !advent.sheetUsable(nextSheet)) {
          denyWipeRequest(user, 'blocked');
          break;
        }
        if (nextSheet?.startsWith('ai_') && !mayInstallAiSheet(room, user, nextSheet)) {
          denyWipeRequest(user, 'blocked');
          break;
        }
        startWipeRequest(room, id, user, nextSheet);
        break;
      }
      case 'wipe_vote':
        voteWipeRequest(room, user, Number(data.id), data.yes === true);
        break;
      case 'wipe_cancel':
        cancelOwnWipeRequest(room, id, user, Number(data.id));
        break;
      case 'chat': {
        // Sketchbook page rooms are canvas-only: no chat book-wide: 31-page
        // books stay light, and a page has nothing social to moderate. The
        // sender is told why; nothing is buffered, audited or relayed.
        if (room.sketchbook) {
          if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_blocked', reason: 'book_page' }));
          break;
        }
        if (room.fingerPaint) break; // no chat in the toddler room (pre-readers)
        // The chat gate or the AI check runs: the message goes through the
        // chat pipeline (server/chatPipeline.js). Otherwise today's path below.
        const chatState = chatCheckState();
        if (chatState.mode !== 'legacy') {
          submitRoomChat(room, roomId, user, data, chatState);
          break;
        }
        if (user.muted) break; // a host muted this user
        // A message is text, a doodle reply, or both, never neither.
        const rawText = typeof data.message === 'string' ? data.message : '';
        const wantsDoodle = typeof data.doodle === 'string' && data.doodle.length > 0;
        if (!rawText.trim() && !wantsDoodle) break;
        // Doodles are heavier than text: validate strictly (raster-only, tiny)
        // and rate-limit separately. A bad doodle rejects the whole message
        // with feedback rather than silently sending half of it.
        let cleanDoodle = null;
        if (wantsDoodle) {
          const now = Date.now();
          user.doodleTimes = (user.doodleTimes || []).filter((t) => now - t < 60_000);
          if (user.doodleTimes.length >= 4) {
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_blocked', reason: 'slow_down' }));
            break;
          }
          cleanDoodle = validateChatDoodle(data.doodle);
          if (!cleanDoodle) {
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_blocked', reason: 'doodle' }));
            break;
          }
          // Quota is consumed at STORE time (below), a message the moderation
          // or guess gates reject shouldn't burn a kid's doodle allowance.
        }
        let message = String(rawText).slice(0, 300);
        // Chat moderation. SEVERE content is blocked in EVERY room (public AND
        // private), a private room being "for friends" is no reason to relay
        // slurs/explicit terms. The softer MILD masking stays public-only so
        // private rooms aren't over-filtered on ordinary words.
        {
          const verdict = scan(message);
          if (verdict.severity === 'severe') {
            autoModerate(room, user, `chat: ${verdict.terms.join(', ')}`);
            // The attempt goes in the audit log too (flagged, never relayed):
            // for policing, who TRIED to say what matters as much as what got
            // through.
            appendChatAudit(roomId, { ts: Date.now(), room: roomId, userId: id, profileId: user.profileId || null, name: user.name, message, blocked: 'severe', terms: verdict.terms.slice(0, 6) });
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_blocked' }));
            break;
          }
          if (verdict.hit && (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE)) message = maskMessage(message);
          // Connect: a 12-character friend code typed into public chat is masked. A speed
          // bump only (spaces, drawing or a display name get around it): no public page may
          // promise it. Without accounts there are no friend codes, so nothing is masked.
          if (ACCOUNTS_CONFIGURED && (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE)) message = maskFriendCodes(message);
          if (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE) message = maskGiftCodesWhileLive(message);
        }
        // Draw & Guess: a message that is (or contains) the secret word is a
        // guess, score it and SUPPRESS the raw text so the word never leaks to
        // the room. Non-matching chat falls through and shows normally.
        if (room.gameEnabled && room.game && room.game.phase === 'playing') {
          const outcome = handleGuess(room, roomId, user, message);
          if (outcome === 'correct') break; // scored + announced; don't echo the word
          if (outcome === 'spoiler') {
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'game_spoiler' }));
            break; // drawer / already-correct typed the word, swallow it
          }
          // A doodle can DRAW the secret word where typing it is swallowed -
          // block doodles from anyone who knows it (the drawer + solved guessers).
          if (cleanDoodle && (id === room.game.drawerId || room.game.guessed.has(gameKey(user)))) {
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'game_spoiler' }));
            break;
          }
        }
        // Flood guard: AFTER the guess intercept, so a correct guess is never
        // throttled. Wrong guesses still echo as chat, so the cap loosens
        // during a live round (machine-gun guessing IS the game). Feedback on drop.
        {
          const now = Date.now();
          const cap = room.gameEnabled && room.game && room.game.phase === 'playing' ? 20 : 8;
          user.chatTimes = (user.chatTimes || []).filter((t) => now - t < 10_000);
          if (user.chatTimes.length >= cap) {
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_blocked', reason: 'slow_down' }));
            break;
          }
          user.chatTimes.push(now);
        }
        deliverChat(room, roomId, user, message, data, { cleanDoodle });
        break;
      }

      // iMessage-style tapback on one chat bubble: toggles the sender's emoji
      // on/off. Allowlisted emoji only; membership stored by stable gameKey
      // (so a reconnect can still un-react) but only COUNTS ever leave the
      // server, see the chat_history projection.
      case 'chat_react': {
        if (room.sketchbook) break; // page rooms have no chat to react to
        if (room.fingerPaint) break;
        if (user.muted) break;
        const emoji = String(data.emoji || '');
        if (!CHAT_TAPBACKS.includes(emoji)) break;
        {
          const now = Date.now();
          user.tapbackTimes = (user.tapbackTimes || []).filter((t) => now - t < 2000);
          if (user.tapbackTimes.length >= 8) break;
          user.tapbackTimes.push(now);
        }
        const msgId = Number(data.msgId);
        const line = Number.isFinite(msgId) ? room.chat.find((c) => c.id === msgId) : null;
        if (!line) break; // expired out of the buffer or never existed
        if (!line.reactions) line.reactions = {};
        const key = gameKey(user);
        const list = line.reactions[emoji] || [];
        const at = list.indexOf(key);
        if (at >= 0) list.splice(at, 1);
        else {
          if (list.length >= 40) break; // a bubble can only get so loved
          list.push(key);
        }
        if (list.length) line.reactions[emoji] = list;
        else delete line.reactions[emoji];
        // The room learns COUNTS only, never who reacted. The reactor alone
        // gets a private ack so their own chip can highlight.
        broadcast(roomId, { type: 'chat_react', msgId, emoji, count: list.length });
        if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'chat_react_self', msgId, emoji, on: at < 0 }));
        persistRoom(roomId);
        break;
      }

      // Big animated "hype" reaction over the canvas (the Twitch-alert moment).
      // Curated kinds only, the client renders each as a pure-CSS celebration,
      // so no external content ever reaches a kid-safe room. Ephemeral.
      case 'hype': {
        if (room.fingerPaint) break;
        if (user.muted) break;
        const kind = String(data.kind || '');
        if (!HYPE_KINDS.includes(kind)) break;
        {
          const now = Date.now();
          user.hypeTimes = (user.hypeTimes || []).filter((t) => now - t < 5000);
          if (user.hypeTimes.length >= 3) break; // big effects stay special
          user.hypeTimes.push(now);
        }
        broadcast(roomId, { type: 'hype', kind, userId: id, name: user.name });
        break;
      }

      // ---- Wet canvas (paint mixing) toggle ---------------------------------
      case 'set_wet': {
        // Hosts flip it in public rooms; in a private room any member may.
        if (room.audience === 'kid_safe' && !isHost(room, user)) break;
        room.wetCanvas = !!data.wet;
        broadcast(roomId, { type: 'wet_state', wet: room.wetCanvas });
        persistRoom(roomId);
        break;
      }

      // ---- Paint bots (server/roomBots.js): one message, an `action` inside ----
      case 'bots': roomBots?.onMessage(room, user, data); break;

      // ---- Brush mode (realistic | fun) toggle ------------------------------
      case 'set_brush_mode': {
        // Same power model as set_wet: host-only in public rooms, any member
        // in private. A pure palette + wetness affordance, the mode is NOT in
        // any op, so toggling it never repaints history.
        if (room.audience === 'kid_safe' && !isHost(room, user)) break;
        // A person toggles this a few times; nothing more is needed (and a
        // refused toggle answers with a message).
        if (!rateOk(`brushmode:${id}`, 20, 10_000)) break;
        // Fun mode puts every layer onto the base layer (below); a fill would
        // flood a different shape there, so the room stays as it is.
        if (data.brushMode === 'fun' && room.brushMode !== 'fun' && room.frames.some((frame) => collapseMovesFill(room, frame))) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'Fun mode puts all layers on one, and that would change the fills here, so it stays off' }));
          break;
        }
        room.brushMode = data.brushMode === 'fun' ? 'fun' : 'realistic';
        // Fun mode's renderers (goo / smudge) read and displace LAYER 0, so the
        // room has to BE single-layer: collapse every frame's stack onto its base
        // layer (op order preserved), then make everyone repaint.
        let collapsed = false;
        if (room.brushMode === 'fun') {
          for (const frame of room.frames) {
            if (Array.isArray(frame.layers) && frame.layers.length > 1) {
              collapseFrameLayers(room, frame, frame.layers[0].id);
              frame.layers[0].visible = true;
              frame.layers[0].opacity = 1;
              collapsed = true;
            }
          }
          if (collapsed) {
            recountFrameOps(room);
            room.hiddenGen = (room.hiddenGen || 0) + 1;
            invalidateRoomSnapshot(room);
            broadcast(roomId, room.animationEnabled
              ? { type: 'resync' }
              : { type: 'history', ops: visibleHistory(room), frames: room.frames });
          }
        }
        broadcast(roomId, { type: 'brush_mode_state', brushMode: room.brushMode, frames: room.frames });
        persistRoom(roomId);
        break;
      }

      // ---- Creative room capabilities --------------------------------------
      case 'set_symmetry': {
        // The featured room is deliberately predictable: every visitor sees
        // the same four-way mandala. Private-room hosts can choose other modes.
        if (room.audience === 'kid_safe' || !isHost(room, user)) break;
        if (!rateOk(`symmetry:${id}`, 12, 60_000)) break;
        room.symmetry = normalizeRoomSymmetry(data.mode);
        broadcast(roomId, { type: 'symmetry_state', symmetry: room.symmetry });
        persistRoom(roomId);
        break;
      }
      case 'quest_nominate': {
        if (!room.quests || user.muted) break;
        const missionId = String(data.missionId || '').slice(0, 48);
        if (!room.quests.missionIds.includes(missionId) || room.quests.completedIds.has(missionId)) break;
        let voters = room.quests.nominations.get(missionId);
        if (!voters) {
          voters = new Set();
          room.quests.nominations.set(missionId, voters);
        }
        voters.add(id);
        const needed = Math.max(1, Math.floor(room.users.size / 2) + 1);
        let justCompleted = false;
        if (voters.size >= needed) {
          room.quests.completedIds.add(missionId);
          justCompleted = true;
          persistRoom(roomId);
        }
        broadcast(roomId, { type: 'quest_state', quest: questPayload(room), justCompleted: justCompleted ? missionId : null });
        break;
      }
      case 'quest_reset': {
        if (!room.quests || !isHost(room, user)) break;
        room.quests = normalizeQuestState(null, roomId);
        broadcast(roomId, { type: 'quest_state', quest: questPayload(room), reset: true });
        persistRoom(roomId);
        break;
      }
      case 'storybook_caption': {
        if (!room.storybook?.enabled || user.muted) break;
        const sceneId = String(data.sceneId || '').slice(0, 24);
        const page = room.storybook.pages.find((item) => item.sceneId === sceneId);
        if (!page || (page.locked && !isHost(room, user))) break;
        const caption = typeof data.caption === 'string' ? data.caption.trim().slice(0, 160) : '';
        if (caption && scan(caption).hit) {
          ws.send(JSON.stringify({ type: 'storybook_rejected', reason: 'text' }));
          break;
        }
        // While the chat gate (or the AI check) runs, a caption every member reads is
        // checked like a chat line before it is stored (submitStorybookCaption).
        const captionState = chatCheckState();
        if (caption && captionState.mode !== 'legacy' && roomChat.gate) {
          submitStorybookCaption(room, roomId, user, sceneId, caption, captionState);
          break;
        }
        page.caption = caption;
        broadcast(roomId, { type: 'storybook_state', storybook: storybookPayload(room) });
        persistRoom(roomId);
        break;
      }
      case 'storybook_lock': {
        if (!room.storybook?.enabled || !isHost(room, user)) break;
        const sceneId = String(data.sceneId || '').slice(0, 24);
        const page = room.storybook.pages.find((item) => item.sceneId === sceneId);
        if (!page) break;
        page.locked = !!data.locked;
        broadcast(roomId, { type: 'storybook_state', storybook: storybookPayload(room) });
        persistRoom(roomId);
        break;
      }
      case 'storybook_move': {
        if (!room.storybook?.enabled || !isHost(room, user)) break;
        const sceneId = String(data.sceneId || '').slice(0, 24);
        const from = room.storybook.pages.findIndex((item) => item.sceneId === sceneId);
        const to = Math.max(0, Math.min(room.storybook.pages.length - 1, Number(data.toIndex) || 0));
        if (from < 0 || from === to) break;
        const [page] = room.storybook.pages.splice(from, 1);
        room.storybook.pages.splice(to, 0, page);
        const order = new Map(room.storybook.pages.map((item, index) => [item.sceneId, index]));
        room.scenes.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
        room.frames.sort((a, b) => (order.get(a.sceneId) ?? 999) - (order.get(b.sceneId) ?? 999));
        broadcast(roomId, { type: 'storybook_state', storybook: storybookPayload(room), scenes: scenesMeta(room) });
        persistRoom(roomId);
        break;
      }

      // ---- Shared animation frames ------------------------------------------
      // Frame structure is shared state exactly like strokes: mutations are
      // validated here, applied to the room, and broadcast to EVERYONE
      // (including the sender) so all clients apply them in server order.
      case 'set_animation': {
        // The film strip is a PRIVATE-room setting (host flips it). Public
        // rooms can never opt in: FLIPBOOK is the one public animation room.
        // Artist studios are public-viewable too: no film strip there either.
        if (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE) break;
        if (inkEnforcedFor(room)) break; // no animation bypass in the Ink & Pencil room
        if (!isHost(room, user)) break;
        if (room.storybook?.enabled) break;
        room.animationEnabled = !!data.enabled;
        invalidateRoomSnapshot(room);
        // Animation and Draw & Guess are mutually exclusive: the game blanks
        // the canvas frame-agnostically each round, which would desync a
        // multi-frame flipbook. Enabling one turns the other off.
        if (room.animationEnabled && room.gameEnabled) {
          room.gameEnabled = false;
          stopGame(roomId, 'animation_on');
          broadcast(roomId, { type: 'room_game', enabled: false });
        }
        // Draw Phone likewise blanks the canvas per round, same exclusivity.
        if (room.animationEnabled && room.phoneEnabled) {
          room.phoneEnabled = false;
          stopPhone(roomId, 'animation_on');
          broadcast(roomId, { type: 'room_phone', enabled: false });
        }
        // Scenes ride along so the strip knows its active scene (and its
        // timing) the moment it unlocks, before any frame/scene mutation lands.
        broadcast(roomId, { type: 'room_animation', enabled: room.animationEnabled, scenes: scenesMeta(room), frameTiming: frameTimingFor(roomId) });
        persistRoom(roomId);
        break;
      }
      // ---- Draw & Guess -----------------------------------------------------
      // Private-room host toggles game mode (the featured GUESS room is always
      // on and can't be toggled off). Turning it on auto-starts if enough
      // players are present; off stops any live round.
      case 'set_game': {
        if (GAME_ROOM_CODES.has(roomId)) break; // featured game room is fixed on
        if (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE) break; // public drawing rooms never opt in
        if (!isHost(room, user)) break;
        room.gameEnabled = !!data.enabled;
        // Mutually exclusive with animation (see set_animation): the per-round
        // canvas wipe would desync a flipbook.
        if (room.gameEnabled && room.animationEnabled) {
          room.animationEnabled = false;
          broadcast(roomId, { type: 'room_animation', enabled: false, frameTiming: frameTimingFor(roomId) });
        }
        // Only one game mode at a time: turning Draw & Guess on stops Draw Phone.
        if (room.gameEnabled && room.phoneEnabled) {
          room.phoneEnabled = false;
          stopPhone(roomId, 'game_on');
          broadcast(roomId, { type: 'room_phone', enabled: false });
        }
        broadcast(roomId, { type: 'room_game', enabled: room.gameEnabled });
        if (room.gameEnabled) maybeStartGame(roomId);
        else stopGame(roomId, 'host_off');
        persistRoom(roomId); // the opt-in must survive a restart (like animation)
        break;
      }
      // End the current round now → reveal + rotate. Allowed by the drawer
      // (skip my turn) or a host. No-op when nothing's playing.
      case 'game_skip': {
        if (!room.gameEnabled || !room.game || room.game.phase !== 'playing') break;
        if (user.id !== room.game.drawerId && !isHost(room, user)) break;
        endGameRound(roomId, 'skipped');
        break;
      }
      // ---- Public canvas refresh: keep it going ------------------------------
      // Any member can vote to keep the current canvas. Reaching the threshold
      // buys another full cycle. Votes are per-person (stable gameKey) so one
      // kid reconnecting can't extend the commons alone.
      case 'wipe_keep': {
        if (!wipesOnCycle(room, roomId)) break;
        if (user.muted) { denyWipe(user, 'muted'); break; }
        if (!rateOk(`keep:${user.ip}`, 10, 60_000)) { denyWipe(user, 'slow_down'); break; }
        if (!room.keepVotes) room.keepVotes = new Set();
        // Identity must survive a reload and two tabs, or one kid alone clears
        // the "2 distinct people" bar, but it must NOT merge a whole classroom
        // behind one NAT, or a school could never reach two votes at all.
        // Account > device key (localStorage, shared by a browser's tabs) > IP.
        // The device key is spoofable; the horizon cap above is what actually
        // bounds the damage, so this only needs to stop casual double-voting.
        const voteKey = user.profileId
          ? `pb_${user.profileId}`
          : (user.deviceKey ? `dk:${user.deviceKey}` : `ip:${user.ip}`);
        if (room.keepVotes.has(voteKey)) { denyWipe(user, 'already_voted'); break; }
        // A room can only be held open so far ahead: without a ceiling two
        // devices could push the refresh out by months, one vote at a time.
        // Tolerance, not an exact compare: a successful extension lands the
        // deadline a hair UNDER the horizon (the clock moves between the two
        // calculations), so an exact >= would let one more vote sneak in.
        if ((room.wipeAt || 0) - Date.now() >= MAX_WIPE_HORIZON_MS - 60_000) {
          denyWipe(user, 'already_extended');
          break;
        }
        room.keepVotes.add(voteKey);
        if (room.keepVotes.size >= KEEP_VOTES_NEEDED) {
          // Extend from NOW (not from a deadline that may already be in the
          // past), so a late rescue still buys a full cycle, but never past
          // the horizon.
          room.wipeAt = Math.min(
            Date.now() + MAX_WIPE_HORIZON_MS,
            Math.max(room.wipeAt || 0, Date.now()) + ROOM_WIPE_MS,
          );
          room.keepVotes.clear();
          pushSystemChat(room, roomId, 'The room voted to keep this canvas: 3 more days! 🎉');
          persistRoom(roomId);
        }
        broadcastWipeState(roomId);
        break;
      }
      // "Continue in a private room": copy this canvas into a fresh private
      // room the asker owns, so a refresh never destroys work someone still
      // wants. The public room is left exactly as it was.
      case 'fork_private': {
        // This is the escape hatch for the PUBLIC refresh, not a universal
        // "copy any room I can see" button. Without this gate it would let a
        // member duplicate a locked private room's canvas into a room they own.
        if (!wipesOnCycle(room, roomId)) { denyFork(user, 'not_forkable'); break; }
        if (user.muted) { denyFork(user, 'muted'); break; }
        if (room.locked && !isHost(room, user)) { denyFork(user, 'locked'); break; }
        // A private copy is a new board: refused at the board limit (before the
        // rate limit, so a full account does not use up its fork budget).
        if (user.profileId) {
          const quota = boards.quota(user.profileId);
          if (quota.full) { denyFork(user, 'board_limit', { limit: quota.limit, plan: quota.plan }); break; }
        }
        // Keyed on IP, not the per-socket user.id: reconnecting must not mint a
        // fresh budget. Each fork copies a full history and writes a room file
        // (a synchronous stringify), so this is a real amplifier.
        if (!rateOk(`fork:${user.ip}`, 3, 10 * 60_000)) { denyFork(user, 'slow_down'); break; }
        const source = visibleHistory(room);
        if (!source.length) { denyFork(user, 'empty'); break; }
        // A public FILM may run to its whole budget, rescuing a 30-second
        // FLIPBOOK short before the 3-day refresh is exactly what this is for.
        if (source.length > (room.animationEnabled ? MAX_PUBLIC_ANIM_OPS : FORK_MAX_OPS)) { denyFork(user, 'too_big'); break; }
        const forkCode = genRoomCode();
        const fork = getRoom(forkCode);
        fork.audience = 'friends';
        fork.listed = false;
        // Clamp like every other title, and don't stack "(copy) (copy)".
        const baseTitle = String(room.title || roomId).replace(/\s*\(copy\)\s*$/i, '');
        fork.title = `${baseTitle} (copy)`.slice(0, 40);
        fork.frames = room.frames.map((f) => ({ ...f }));
        fork.scenes = room.scenes.map((sc) => ({ ...sc }));
        fork.history = source.map((op) => ({ ...op }));
        // Carry the room's CAPABILITIES, not just its pixels: without this a
        // forked FLIPBOOK keeps all 8 frames but renders no film strip, so the
        // rescue silently strands every frame after the first.
        fork.animationEnabled = !!room.animationEnabled;
        // Continue the sequence past every copied id, opIds AND the numeric
        // suffixes of copied f<n>/s<n> ids, which share the same counter
        // (mirrors the same recovery getRoom does on load).
        let seq = 0;
        for (const op of fork.history) if (typeof op.opId === 'number' && op.opId > seq) seq = op.opId;
        for (const f of fork.frames) {
          const m = /^f(\d+)$/.exec(f.id || '');
          if (m) seq = Math.max(seq, Number(m[1]));
        }
        for (const sc of fork.scenes) {
          const m = /^s(\d+)$/.exec(sc.id || '');
          if (m) seq = Math.max(seq, Number(m[1]));
        }
        fork.opSeq = seq;
        fork.sheetId = room.sheetId && !/^(?:trace_|pp_|ai_)/.test(room.sheetId)
          ? room.sheetId
          : null;
        recountFrameOps(fork);
        if (user.profileId) fork.ownerProfileId = user.profileId;
        if (user.profileId) boards.add(user.profileId, forkCode, fork); // a private copy is a board
        persistRoom(forkCode);
        if (user.ws.readyState === 1) {
          user.ws.send(JSON.stringify({ type: 'fork_ready', code: forkCode, title: fork.title }));
        }
        break;
      }
      // ---- Draw Phone -------------------------------------------------------
      // Private-room host toggles the telephone game (featured DRAWPHONE is
      // fixed on). Turning it on parks a waiting HUD / auto-starts if enough
      // players are present; off stops any live game and frees its pages.
      case 'set_phone': {
        if (PHONE_ROOM_CODES.has(roomId)) break; // featured phone room is fixed on
        if (room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE) break; // public drawing rooms never opt in
        if (!isHost(room, user)) break;
        room.phoneEnabled = !!data.enabled;
        if (room.phoneEnabled && room.animationEnabled) {
          room.animationEnabled = false;
          broadcast(roomId, { type: 'room_animation', enabled: false, frameTiming: frameTimingFor(roomId) });
        }
        if (room.phoneEnabled && room.gameEnabled) {
          room.gameEnabled = false;
          stopGame(roomId, 'phone_on');
          broadcast(roomId, { type: 'room_game', enabled: false });
        }
        broadcast(roomId, { type: 'room_phone', enabled: room.phoneEnabled });
        if (room.phoneEnabled) maybePhoneStart(roomId);
        else stopPhone(roomId, 'host_off');
        persistRoom(roomId);
        break;
      }
      // A host kicks off / restarts a Draw Phone game (private rooms). The
      // hostless featured PHONE room auto-runs via maybePhoneStart + the
      // intermission timer, so it needs no client start, and isHost is false
      // there, which is exactly what blocks a stranger from driving it.
      case 'phone_start': {
        if (!room.phoneEnabled) break;
        if (!isHost(room, user) || user.muted) break;
        if (room.phone && !['waiting', 'reveal'].includes(room.phone.phase)) break; // already running
        if (room.phone && room.phone.phase === 'reveal') dropRoomPhonePages(room);
        if (phoneUniquePresent(room) < PHONE_MIN_PLAYERS) { maybePhoneStart(roomId); break; }
        startPhoneGame(roomId);
        break;
      }
      // A player submits their page for the current round: a drawn PNG (drawing
      // round) or a text guess (guessing round). One per player per round.
      case 'phone_submit': {
        if (!room.phoneEnabled || !room.phone) break;
        const p = room.phone;
        if (p.phase !== 'drawing' && p.phase !== 'guessing') break;
        if (user.muted) break;
        const key = gameKey(user);
        const seat = p.players.indexOf(key);
        if (seat < 0) break; // not a player in this game (spectator/late joiner)
        if (Number(data.round) !== p.round) break; // stale client (previous round)
        if (p.submitted.has(key)) break; // already submitted this round
        const n = p.players.length;
        const book = p.books[phoneBookForSeat(seat, p.round, n)];
        if (book.pages.length !== p.round + 1) break; // integrity: exactly one page behind
        if (p.phase === 'drawing') {
          if (!rateOk(`phone:${user.id}`, 16, 60_000)) break;
          const clean = validatePhonePage(data.image);
          if (!clean) { if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'phone_rejected', reason: 'image' })); break; }
          const pid = storePhonePage(roomId, clean);
          book.pages.push({ type: 'draw', by: key, byName: p.names[key] || user.name, content: pid });
        } else {
          // Strip control chars (intentional) → collapse to a space, then cap.
          // eslint-disable-next-line no-control-regex
          let text = String(data.text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, PHONE_GUESS_MAX).trim();
          const verdict = scan(text);
          if (verdict.severity === 'severe') {
            autoModerate(room, user, `phone guess: ${verdict.terms.join(', ')}`);
            if (user.ws.readyState === 1) user.ws.send(JSON.stringify({ type: 'phone_rejected', reason: 'text' }));
            break;
          }
          // While the chat gate (or the AI check) runs, a guess other players will
          // read is checked like a chat line before it is stored (submitPhoneGuess).
          const guessState = chatCheckState();
          if (guessState.mode !== 'legacy' && roomChat.gate) {
            submitPhoneGuess(room, roomId, user, key, text, guessState);
            break;
          }
          if (verdict.hit) text = maskMessage(text);
          if (!text) text = '(no guess)';
          book.pages.push({ type: 'guess', by: key, byName: p.names[key] || user.name, content: text });
        }
        p.submitted.add(key);
        broadcastPhone(roomId);
        checkPhoneRoundComplete(roomId);
        break;
      }
      // A host force-advances the current round (private rooms; hostless
      // featured rooms rely on the deadline timer). Debounced so a double-click
      // can't cascade through several rounds in one burst.
      case 'phone_skip': {
        if (!room.phoneEnabled || !room.phone) break;
        if (!isHost(room, user) || user.muted) break;
        if (room.phone.phase !== 'drawing' && room.phone.phase !== 'guessing') break;
        if (Date.now() - (room.phone.roundStartedAt || 0) < 1000) break; // ignore a rapid second skip
        fillMissingAndAdvance(roomId);
        break;
      }
      // Clients page between scenes: send them ONE scene's frames + ops.
      case 'scene_fetch': {
        if (!room.animationEnabled) break;
        const fetchId = String(data.sceneId || '').slice(0, 24);
        if (!room.scenes.some((s) => s.id === fetchId)) break;
        // Storm backstop: the shared cache makes repeat fetches cheap, but a
        // scripted socket churning scenes could still force rebuilds. Normal
        // paging, resync refetches and whole-film export bursts fit the window.
        // Never drop SILENTLY: the client holds a scene waiter per fetch, so a
        // quiet discard wedges a scene switch (or an export) until its 30s
        // timeout. Answer with `resync`, the existing client handler refetches
        // its pending/active scene; retryAfterMs lets it back off bounded
        // instead of looping at RTT pace until the token window has room.
        if (!rateOk(`scenefetch:${user.id}`, SCENE_FETCH_MAX, SCENE_FETCH_WINDOW_MS)) {
          sendReliable(ws, JSON.stringify({
            type: 'resync',
            reason: 'rate_limited',
            retryAfterMs: rateRetryAfterMs(`scenefetch:${user.id}`, SCENE_FETCH_MAX, SCENE_FETCH_WINDOW_MS),
          }));
          break;
        }
        // Optional preferred frame: its checkpoint build jumps the worker
        // queue (PHASE4-CONTRACT.md). Old clients without frameId are valid -
        // the scene's first frame takes priority instead. Trusted-checkpoint
        // capable fetches get per-frame assets + tails; everyone else the
        // ordinary scene gzip path, both gated + superseding, so ops/
        // structure queue behind the new baseline and a newer fetch cancels
        // delivery of an in-flight older one.
        let fetchFrameId = null;
        if (data.frameId != null) {
          const fid = String(data.frameId).slice(0, 24);
          if (framesOfScene(room, fetchId).some((f) => f.id === fid)) fetchFrameId = fid;
        }
        void checkpoints.sendSceneCatchUp(ws, room, fetchId, { frameId: fetchFrameId });
        break;
      }
      // Scenes are HOST-only: the host directs the film's structure ("you take
      // scene 2"); members animate within scenes. FLIPBOOK has no host, so the
      // public playground stays single-scene by design.
      case 'scene_add': {
        if (!room.animationEnabled) break;
        if (room.storybook?.enabled) break;
        if (!isHost(room, user)) break;
        if (room.scenes.length >= MAX_SCENES) {
          ws.send(JSON.stringify({ type: 'frame_denied', reason: `Films are capped at ${MAX_SCENES} scenes` }));
          break;
        }
        const scene = { id: `s${(room.opSeq = (room.opSeq || 0) + 1)}`, name: `Scene ${room.scenes.length + 1}`, loops: 1, camera: 'none' };
        const firstFrame = { id: `f${(room.opSeq = (room.opSeq || 0) + 1)}`, durationMs: clampHoldFor(roomId, null), sceneId: scene.id, layers: defaultLayers() };
        room.scenes.push(scene);
        room.frames.push(firstFrame); // scene blocks stay contiguous: appended at the end
        room.frameOpCounts.set(firstFrame.id, 0);
        broadcast(roomId, { type: 'scene_add', scene, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'scene_set': {
        if (!room.animationEnabled) break;
        if (room.storybook?.enabled) break;
        if (!isHost(room, user)) break;
        const setId = String(data.sceneId || '').slice(0, 24);
        const target = room.scenes.find((sc) => sc.id === setId);
        if (!target) break;
        if (data.loops != null) target.loops = clampLoops(data.loops);
        if (data.camera != null) target.camera = CAMERA_PRESETS.has(data.camera) ? data.camera : 'none';
        broadcast(roomId, { type: 'scene_set', sceneId: setId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'scene_del': {
        if (!room.animationEnabled) break;
        if (room.storybook?.enabled) break;
        if (!isHost(room, user)) break;
        if (room.scenes.length <= 1) break;
        const delSceneId = String(data.sceneId || '').slice(0, 24);
        const sceneIndex = room.scenes.findIndex((s) => s.id === delSceneId);
        if (sceneIndex < 0) break;
        // Resolve doomed ops BEFORE mutating (untagged ops bind to frames[0]).
        const doomedFrames = new Set(framesOfScene(room, delSceneId).map((f) => f.id));
        const removeOpIds = new Set(
          room.history.filter((op) => doomedFrames.has(opFrameId(room, op))).map((op) => op.opId),
        );
        // If this scene owns the CURRENT first frame, pin any untagged ops in
        // the full-mural undo backup to it now, restoring later must not
        // re-bind them to whichever frame becomes first (same guard as
        // frame_move).
        if (room.lastCleared && !room.lastClearedFrameId && room.frames[0] && doomedFrames.has(room.frames[0].id)) {
          const firstId = room.frames[0].id;
          for (const op of room.lastCleared) {
            if (!op.frameId) op.frameId = firstId;
          }
        }
        room.scenes.splice(sceneIndex, 1);
        room.frames = room.frames.filter((f) => !doomedFrames.has(f.id));
        room.history = room.history.filter((op) => !removeOpIds.has(op.opId));
        invalidateRoomSnapshot(room);
        doomedFrames.forEach((fid) => room.frameOpCounts.delete(fid));
        // Drop crew presence parked in the deleted scene so a stale cel-pip
        // never re-advertises (presence_snapshot would otherwise re-send it).
        room.presence.forEach((p, uid) => {
          if (p.sceneId === delSceneId || doomedFrames.has(p.frameId)) room.presence.delete(uid);
        });
        if (doomedFrames.has(room.lastClearedFrameId)) {
          room.lastCleared = null;
          room.lastClearedFrameId = null;
        }
        broadcast(roomId, { type: 'scene_del', sceneId: delSceneId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'frame_add': {
        if (!room.animationEnabled) break;
        if (room.storybook?.enabled) break;
        if (room.locked && !isHost(room, user)) break;
        const afterId = data.afterFrameId != null ? String(data.afterFrameId).slice(0, 24) : null;
        const afterFrame = afterId ? room.frames.find((f) => f.id === afterId) : null;
        const dupId = data.duplicateOf != null ? String(data.duplicateOf).slice(0, 24) : null;
        const dupFrame = dupId ? room.frames.find((f) => f.id === dupId) : null;
        // Which scene does the new frame join? Its anchor's scene, else the
        // requested scene, else the first, and caps apply PER SCENE now.
        const requestedScene = data.sceneId != null ? String(data.sceneId).slice(0, 24) : null;
        const sceneId =
          (afterFrame && afterFrame.sceneId) ||
          (dupFrame && dupFrame.sceneId) ||
          (requestedScene && room.scenes.some((s) => s.id === requestedScene) ? requestedScene : room.scenes[0].id);
        const maxFrames = room.audience === 'kid_safe' ? MAX_ANIM_FRAMES_PUBLIC : MAX_ANIM_FRAMES_PRIVATE;
        if (framesOfScene(room, sceneId).length >= maxFrames) {
          ws.send(JSON.stringify({ type: 'frame_denied', reason: `Scenes are capped at ${maxFrames} frames, add a new scene!` }));
          break;
        }
        const frame = { id: `f${(room.opSeq = (room.opSeq || 0) + 1)}`, durationMs: clampHoldFor(roomId, null), sceneId, layers: dupFrame ? dupFrame.layers.map((l) => ({ ...l })) : defaultLayers() };
        // Duplicate: copy the source frame's visible ops under fresh opIds so
        // rejoiners replay the copy identically (the engine is deterministic -
        // same ops, same seeds, same pixels). Clients clone pixels locally.
        if (dupFrame) {
          const copies = visibleHistory(room)
            .filter((op) => opFrameId(room, op) === dupId)
            .map((op) => ({ ...op, frameId: frame.id, opId: (room.opSeq = (room.opSeq || 0) + 1) }));
          // Duplicates count against the room's op budget too, otherwise
          // repeated Duplicate taps grow history past the ceiling ordinary
          // draws are already being rejected at.
          if (room.history.length + copies.length > animOpBudget(room.audience)) {
            ws.send(JSON.stringify({ type: 'frame_denied', reason: 'This segment is out of drawing space, start a new one!' }));
            break;
          }
          room.history = room.history.concat(copies);
          room.frameOpCounts.set(frame.id, copies.length);
          frame.durationMs = dupFrame.durationMs;
        } else {
          room.frameOpCounts.set(frame.id, 0);
        }
        // Insert after the anchor, else at the END of the scene's block (keeps
        // scene blocks contiguous in the flat array).
        let insertAt = room.frames.length;
        if (afterFrame) {
          insertAt = room.frames.indexOf(afterFrame) + 1;
        } else {
          for (let i = room.frames.length - 1; i >= 0; i -= 1) {
            if (room.frames[i].sceneId === sceneId) {
              insertAt = i + 1;
              break;
            }
          }
        }
        room.frames.splice(insertAt, 0, frame);
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'frame_add', frame, afterFrameId: afterId, duplicateOf: dupId, sceneId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'frame_del': {
        if (room.storybook?.enabled) break;
        if (!room.animationEnabled) break;
        if (room.locked && !isHost(room, user)) break;
        const delId = String(data.frameId || '').slice(0, 24);
        const delIndex = room.frames.findIndex((f) => f.id === delId);
        if (delIndex < 0) break;
        // Every scene keeps at least one frame (delete the SCENE to drop it).
        if (framesOfScene(room, room.frames[delIndex].sceneId).length <= 1) break;
        // Resolve which ops belong to this frame BEFORE the splice, untagged
        // legacy ops resolve to the CURRENT first frame, and mutating the list
        // first would silently migrate them to whichever frame becomes first.
        const removeOpIds = new Set(
          room.history.filter((op) => opFrameId(room, op) === delId).map((op) => op.opId),
        );
        const delSceneId = room.frames[delIndex].sceneId;
        room.frames.splice(delIndex, 1);
        // The frame's ops leave history for good (this is not undo-clearable).
        room.history = room.history.filter((op) => !removeOpIds.has(op.opId));
        invalidateRoomSnapshot(room);
        room.frameOpCounts.delete(delId);
        // Clear any crew presence parked on the deleted cel (else a stale pip
        // re-advertises to later joiners via presence_snapshot).
        room.presence.forEach((p, uid) => {
          if (p.frameId === delId) room.presence.delete(uid);
        });
        if (room.lastClearedFrameId === delId) {
          room.lastCleared = null;
          room.lastClearedFrameId = null;
        }
        broadcast(roomId, { type: 'frame_del', frameId: delId, sceneId: delSceneId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'frame_move': {
        if (room.storybook?.enabled) break;
        if (!room.animationEnabled) break;
        if (room.locked && !isHost(room, user)) break;
        const moveId = String(data.frameId || '').slice(0, 24);
        const movedFrame = room.frames.find((f) => f.id === moveId);
        if (!movedFrame) break;
        // toIndex is SCENE-relative (clients only see their scene's frames);
        // map it into the flat array while keeping the scene block contiguous.
        const sceneFrames = framesOfScene(room, movedFrame.sceneId);
        const sceneFrom = sceneFrames.indexOf(movedFrame);
        const sceneTo = Math.max(0, Math.min(sceneFrames.length - 1, Number(data.toIndex) || 0));
        if (sceneFrom === sceneTo) break;
        const fromIndex = room.frames.indexOf(movedFrame);
        const toIndex = room.frames.indexOf(sceneFrames[sceneTo]);
        // Untagged legacy ops resolve to "whichever frame is first", if this
        // move changes frames[0], pin them to the frame they belong to NOW or
        // they'd silently migrate onto the new first frame.
        if (fromIndex === 0 || toIndex === 0) {
          const firstId = room.frames[0].id;
          for (const op of room.history) {
            if (!op.frameId) op.frameId = firstId;
          }
          if (room.lastCleared && !room.lastClearedFrameId) {
            for (const op of room.lastCleared) {
              if (!op.frameId) op.frameId = firstId;
            }
          }
        }
        const [moved] = room.frames.splice(fromIndex, 1);
        room.frames.splice(toIndex, 0, moved);
        broadcast(roomId, { type: 'frame_move', frameId: moveId, toIndex: sceneTo, sceneId: movedFrame.sceneId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'frame_duration': {
        if (room.storybook?.enabled) break;
        if (!room.animationEnabled) break;
        if (room.locked && !isHost(room, user)) break;
        const durId = String(data.frameId || '').slice(0, 24);
        const target = room.frames.find((f) => f.id === durId);
        if (!target) break;
        target.durationMs = clampHoldFor(roomId, data.durationMs);
        broadcast(roomId, { type: 'frame_duration', frameId: durId, durationMs: target.durationMs, sceneId: target.sceneId, scenes: scenesMeta(room), byUserId: id });
        persistRoom(roomId);
        break;
      }

      // ---- Shared layer stack -----------------------------------------------
      // Layer STRUCTURE is room state (order, name, visibility, opacity, lock);
      // the pixels never travel, every client rebuilds a layer by replaying the
      // ops tagged with its id (see case 'op'). The server mints the ids and
      // echoes the CANONICAL list to everyone including the sender, so every
      // client converges in server order exactly like the frame_* mutations
      // above. These work in EVERY room (single-layer rooms only ever see one
      // layer), not just animation ones.
      case 'layer_add': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        const cap = layerCapFor(room);
        if (target.layers.length >= cap) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: `This canvas keeps ${cap} layers` }));
          break;
        }
        const afterId = data.afterLayerId != null ? String(data.afterLayerId).slice(0, LAYER_ID_MAX) : null;
        const layer = {
          id: mintLayerId(room),
          name: typeof data.name === 'string' && data.name.trim()
            ? data.name.trim().slice(0, LAYER_NAME_MAX)
            : `Layer ${target.layers.length + 1}`,
          visible: true,
          opacity: 1,
          locked: false,
        };
        const at = afterId ? target.layers.findIndex((l) => l.id === afterId) : -1;
        if (at >= 0) target.layers.splice(at + 1, 0, layer);
        else target.layers.push(layer); // append = the new top layer
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'layer_add', frameId: target.id, layerId: layer.id, layers: target.layers, byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'layer_del': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        if (target.layers.length <= 1) break; // a frame always keeps one layer
        const delId = String(data.layerId || '').slice(0, LAYER_ID_MAX);
        if (!target.layers.some((l) => l.id === delId)) break;
        // The BASE layer is load-bearing: the wet-mix mirror, goo/smudge and the
        // fun-mode contract all read layer 0, and it is where legacy untagged ops
        // live. It can be renamed/reordered, never removed.
        if (target.layers[0].id === delId) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'The bottom layer can’t be deleted' }));
          break;
        }
        // A deleted layer takes its ops with it: leaving them behind would
        // resurrect the layer's ink on the base layer at the next replay.
        const removeIds = new Set(
          room.history.filter((op) => op.layerId === delId && opFrameId(room, op) === target.id).map((op) => op.opId),
        );
        if (removeIds.size) {
          room.history = room.history.filter((op) => !removeIds.has(op.opId));
          room.hiddenGen = (room.hiddenGen || 0) + 1; // join cache is stale
          recountFrameOps(room);
        }
        target.layers = target.layers.filter((l) => l.id !== delId);
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'layer_del', frameId: target.id, layerId: delId, layers: target.layers, removedOpIds: [...removeIds], byUserId: id });
        // Cold frames on other clients hold a stale op list; make them refetch.
        if (room.animationEnabled) broadcast(roomId, { type: 'resync' });
        persistRoom(roomId);
        break;
      }
      case 'layer_move': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        const moveId = String(data.layerId || '').slice(0, LAYER_ID_MAX);
        const from = target.layers.findIndex((l) => l.id === moveId);
        if (from < 0) break;
        const to = Math.max(0, Math.min(target.layers.length - 1, Math.round(Number(data.toIndex)) || 0));
        if (from === to) break;
        const [moved] = target.layers.splice(from, 1);
        target.layers.splice(to, 0, moved);
        broadcast(roomId, { type: 'layer_move', frameId: target.id, layerId: moveId, layers: target.layers, byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'layer_patch': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        const patchId = String(data.layerId || '').slice(0, LAYER_ID_MAX);
        const patched = target.layers.find((l) => l.id === patchId);
        if (!patched) break;
        const patch = data.patch && typeof data.patch === 'object' && !Array.isArray(data.patch) ? data.patch : {};
        if (typeof patch.name === 'string' && patch.name.trim()) patched.name = patch.name.trim().slice(0, LAYER_NAME_MAX);
        if (typeof patch.visible === 'boolean') patched.visible = patch.visible;
        if (patch.opacity != null) patched.opacity = clampOpacity(patch.opacity);
        if (typeof patch.locked === 'boolean') patched.locked = patch.locked;
        // Fun mode's renderers read and displace LAYER 0 only, so the base layer
        // can never be hidden or faded while a room is in fun mode.
        if (room.brushMode === 'fun' && patched.id === target.layers[0].id) {
          patched.visible = true;
          patched.opacity = 1;
        }
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'layer_patch', frameId: target.id, layerId: patchId, layers: target.layers, byUserId: id });
        persistRoom(roomId);
        break;
      }
      case 'layer_dup': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        const cap = layerCapFor(room);
        if (target.layers.length >= cap) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: `This canvas keeps ${cap} layers` }));
          break;
        }
        const srcId = String(data.layerId || '').slice(0, LAYER_ID_MAX);
        const srcIndex = target.layers.findIndex((l) => l.id === srcId);
        if (srcIndex < 0) break;
        const src = target.layers[srcIndex];
        const copy = { id: mintLayerId(room), name: `${src.name} copy`.slice(0, LAYER_NAME_MAX), visible: src.visible, opacity: src.opacity, locked: false };
        // Duplicate the CONTENT the way a duplicated frame does: the source
        // layer's visible ops are copied under fresh opIds (deterministic, same
        // ops, same seeds, same pixels) and tagged with the new layer, so a
        // rejoin replays the copy. Live clients clone the canvas locally.
        const copies = visibleHistory(room)
          .filter((op) => opFrameId(room, op) === target.id && (op.layerId || target.layers[0].id) === srcId)
          .map((op) => ({ ...op, layerId: copy.id, opId: (room.opSeq = (room.opSeq || 0) + 1) }));
        if (room.history.length + copies.length > (room.animationEnabled ? animOpBudget(room.audience) : historyCapFor(room))) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'This canvas is out of room to duplicate a layer' }));
          break;
        }
        // Copied fills count against the frame's fill budget like new ones
        // (every join replays them all; src/utils/fill.js).
        if (copies.some((op) => op.kind === 'fill')) {
          const ledger = fillLedgerFor(room);
          const { counted, fills } = ledger.plan(copies);
          if (!fillBudgetVerdict(ledger.cost(target.id), counted, fills).ok) {
            ws.send(JSON.stringify({ type: 'layer_denied', reason: 'That layer has too many fills to copy' }));
            break;
          }
        }
        target.layers.splice(srcIndex + 1, 0, copy);
        if (copies.length) {
          room.history = room.history.concat(copies);
          recountFrameOps(room);
          room.hiddenGen = (room.hiddenGen || 0) + 1;
        }
        invalidateRoomSnapshot(room);
        broadcast(roomId, { type: 'layer_dup', frameId: target.id, layerId: copy.id, sourceLayerId: srcId, layers: target.layers, byUserId: id });
        // Cold frames on other clients hold a stale op list (the copies are new).
        if (room.animationEnabled) broadcast(roomId, { type: 'resync' });
        persistRoom(roomId);
        break;
      }
      case 'layer_merge': {
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        const upId = String(data.layerId || '').slice(0, LAYER_ID_MAX);
        const upIndex = target.layers.findIndex((l) => l.id === upId);
        if (upIndex <= 0) break; // nothing below the base layer
        const upper = target.layers[upIndex];
        const lower = target.layers[upIndex - 1];
        // Merging re-tags the upper layer's ops onto the lower one. That is only
        // the same picture when both layers composite plainly: an eraser on the
        // upper layer would start cutting the lower layer's ink, and a layer
        // opacity would vanish (strokes keep their own opacity).
        const upOps = room.history.filter((op) => op.layerId === upId && opFrameId(room, op) === target.id);
        const hasEraser = upOps.some((op) => op.kind === 'draw' && op.settings && op.settings.brush === 'eraser');
        if (hasEraser) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'That layer has erased strokes, merging can’t be shared safely' }));
          break;
        }
        // A fill floods whatever its own layer held at that moment. Merged, a
        // fill on the upper layer would meet the lower layer's ink, and a fill
        // on the lower layer would meet the upper layer's earlier ink: either
        // would flood a different shape on the next replay.
        let upperInkSeen = false;
        let fillMoves = false;
        for (const op of room.history) {
          if (opFrameId(room, op) !== target.id) continue;
          const onLayer = op.layerId || target.layers[0].id;
          if (onLayer === upId) {
            if (op.kind === 'fill') { fillMoves = true; break; }
            upperInkSeen = true;
          } else if (onLayer === lower.id && op.kind === 'fill' && upperInkSeen) {
            fillMoves = true;
            break;
          }
        }
        if (fillMoves) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'That layer has fills, merging would change them' }));
          break;
        }
        if (upper.opacity !== 1 || lower.opacity !== 1 || !upper.visible || !lower.visible) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'Set both layers to 100% and visible before merging' }));
          break;
        }
        collapseFrameLayers(room, target, lower.id);
        invalidateRoomSnapshot(room);
        recountFrameOps(room);
        room.hiddenGen = (room.hiddenGen || 0) + 1;
        broadcast(roomId, { type: 'layer_merge', frameId: target.id, layerId: upId, intoLayerId: lower.id, layers: target.layers, byUserId: id });
        // Ink moved between canvases: every client must rebuild from the ops
        // (the re-tagged ones now belong to the lower layer).
        broadcast(roomId, room.animationEnabled
          ? { type: 'resync' }
          : { type: 'history', ops: visibleHistory(room), frames: room.frames });
        persistRoom(roomId);
        break;
      }
      case 'layer_flatten': {
        // Fun mode (goo / smudge): its renderers sample and displace layer 0
        // directly, so the room must be single-layer. Everything collapses onto
        // the base layer, op order preserved.
        if (!canEditLayers(room, user)) break;
        const target = layerTargetFrame(room, data.frameId);
        if (!target) break;
        if (target.layers.length <= 1) break;
        if (collapseMovesFill(room, target)) {
          ws.send(JSON.stringify({ type: 'layer_denied', reason: 'This picture has fills on its layers, flattening would change them' }));
          break;
        }
        collapseFrameLayers(room, target, target.layers[0].id);
        target.layers[0].visible = true;
        target.layers[0].opacity = 1;
        invalidateRoomSnapshot(room);
        recountFrameOps(room);
        room.hiddenGen = (room.hiddenGen || 0) + 1;
        broadcast(roomId, { type: 'layer_flatten', frameId: target.id, layers: target.layers, byUserId: id });
        broadcast(roomId, room.animationEnabled
          ? { type: 'resync' }
          : { type: 'history', ops: visibleHistory(room), frames: room.frames });
        persistRoom(roomId);
        break;
      }

      // ---- Productions: tie segment rooms into one film ---------------------
      // Host-only, private animation rooms only (like scenes). Everyone in any
      // member room gets production_state updates so all storyboards stay live.
      case 'production_create': {
        if (!room.animationEnabled || room.audience === 'kid_safe') break;
        if (!isHost(room, user)) break;
        if (room.productionId && getProduction(room.productionId)) break; // already part of a film
        const production = {
          id: randomBytes(8).toString('hex'),
          title: typeof data.title === 'string' && data.title.trim() ? data.title.trim().slice(0, 48) : 'Our Movie',
          segments: [roomId],
          createdAt: Date.now(),
        };
        productions.set(production.id, production);
        saveProduction(production);
        room.productionId = production.id;
        // A board turned into a film is still one board: the film counts once,
        // all its parts together (server/boards.js).
        if (room.ownerProfileId) boards.add(room.ownerProfileId, roomId, room);
        if (!room.title) room.title = 'Part 1';
        persistRoom(roomId);
        broadcastProduction(production);
        break;
      }
      case 'production_add_segment': {
        if (!room.productionId) break;
        if (!isHost(room, user)) break;
        const production = getProduction(room.productionId);
        if (!production) break;
        if (production.segments.length >= MAX_PRODUCTION_SEGMENTS) {
          ws.send(JSON.stringify({ type: 'frame_denied', reason: `Films are capped at ${MAX_PRODUCTION_SEGMENTS} parts, that's a feature-length kid flick!` }));
          break;
        }
        if (!rateOk(`prod:${user.profileId || id}`)) break; // reuse the room-creation limiter
        const code = genRoomCode();
        const segmentRoom = getRoom(code);
        segmentRoom.audience = 'friends';
        segmentRoom.listed = false;
        segmentRoom.animationEnabled = true;
        segmentRoom.title = `Part ${production.segments.length + 1}`;
        segmentRoom.productionId = production.id;
        // The creating host directs the new part too (session-scoped until
        // someone joins it; ownership rules unchanged). A film counts as one
        // board (server/boards.js), so a part of a film the host already has a
        // part of costs nothing; a host whose boards are full is not given a
        // part of a film it has no part of yet (the part stays unowned, as one
        // an anonymous host adds does).
        const partOwner = user.profileId && (!boards.enforced() || boards.ownsFilm(user.profileId, production.id)
          || !boards.quota(user.profileId).full) ? user.profileId : null;
        if (partOwner) segmentRoom.ownerProfileId = partOwner;
        if (partOwner) boards.add(partOwner, code, segmentRoom); // one board per film
        persistRoom(code);
        production.segments.push(code);
        saveProduction(production);
        broadcastProduction(production);
        break;
      }
      case 'production_rename': {
        if (!room.productionId) break;
        if (!isHost(room, user)) break;
        const production = getProduction(room.productionId);
        if (!production) break;
        const title = typeof data.title === 'string' ? data.title.trim().slice(0, 48) : '';
        if (!title) break;
        if (scan(title).severity === 'severe') break; // film titles are shared surfaces
        production.title = title;
        saveProduction(production);
        broadcastProduction(production);
        break;
      }

      // ---- Theme voting ------------------------------------------------------
      case 'vote_start': {
        // Same power model as set_wet: host-only in public rooms, open in private.
        if (room.audience === 'kid_safe' && !isHost(room, user)) break;
        // The DAILY room's theme IS the daily challenge, no voting it away.
        if (roomId === 'DAILY') {
          ws.send(JSON.stringify({ type: 'vote_denied', reason: "Today's Challenge is the theme, new one tomorrow!" }));
          break;
        }
        // The INKTOBER room's theme is the official event prompt, a vote must
        // not spoof it in the handshake or the lobby card. Same for an
        // Inktober-opted-in artist studio (any phase).
        if (room.inkOnly || (isArtistRoom(room) && room.inktober)) {
          ws.send(JSON.stringify({ type: 'vote_denied', reason: 'The Inktober prompt is the theme, new one each day of October!' }));
          break;
        }
        const now = Date.now();
        if (room.vote) {
          ws.send(JSON.stringify({ type: 'vote_denied', reason: 'A vote is already running!' }));
          break;
        }
        const wait = VOTE_COOLDOWN_MS - (now - (room.lastVoteAt || 0));
        if (wait > 0) {
          ws.send(JSON.stringify({ type: 'vote_denied', reason: `Next vote unlocks in ${Math.ceil(wait / 1000)}s` }));
          break;
        }
        room.lastVoteAt = now;
        room.vote = { options: buildTopicOptions(), votes: {}, endsAt: now + VOTE_DURATION_MS };
        if (room.voteTimer) clearTimeout(room.voteTimer);
        room.voteTimer = setTimeout(() => finishVote(roomId), VOTE_DURATION_MS);
        broadcast(roomId, { type: 'vote_open', options: room.vote.options, endsAt: room.vote.endsAt });
        break;
      }
      case 'vote': {
        if (!room.vote) break;
        const choice = Number(data.choice);
        if (!Number.isInteger(choice) || choice < 0 || choice > 2) break;
        room.vote.votes[id] = choice; // one vote per user, changeable until close
        broadcast(roomId, { type: 'vote_tally', counts: voteCounts(room.vote) });
        break;
      }

      // ---- Host-only room controls (require a verified host) ----------------
      case 'lock':
      case 'unlock': {
        if (!isHost(room, user)) break;
        moderateLock(room, memberActor(id, user), data.type === 'lock');
        break;
      }
      case 'rename_room': {
        if (!isHost(room, user)) break;
        const title = typeof data.name === 'string' ? data.name.trim().slice(0, 40) : '';
        room.title = title || null;
        broadcast(roomId, { type: 'room_renamed', title: room.title });
        persistRoom(roomId);
        break;
      }
      case 'mute': {
        if (!isHost(room, user)) break;
        moderateMute(room, memberActor(id, user), data.targetId, data.muted !== false);
        break;
      }
      case 'kick': {
        if (!isHost(room, user)) break;
        moderateKick(room, memberActor(id, user), data.targetId);
        break;
      }
      case 'promote':
      case 'demote': {
        // Only the room owner can hand out / take back co-host.
        if (!user.profileId || user.profileId !== room.ownerProfileId) break;
        const target = room.users.get(data.targetId);
        if (!target || !target.profileId || target.profileId === room.ownerProfileId) break;
        const set = new Set(room.coHosts || []);
        if (data.type === 'promote') set.add(target.profileId);
        else set.delete(target.profileId);
        room.coHosts = Array.from(set);
        target.canPaint = canPaintIn(room, target); // co-hosting never grants paint in an artist studio
        sendRoleChanged(room, target);
        broadcast(roomId, { type: 'userList', users: userListOf(room) });
        persistRoom(roomId);
        break;
      }

      // ---- Moderation: reversible hide / restore / permanent remove --------
      // Operate on stable op ids. Hiding is reversible (op stays in history but
      // is filtered out of replay); removing is permanent. Reuses the existing
      // `history` rebuild on clients, so no extra client canvas logic is needed.
      case 'mod_hide': {
        if (!isHost(room, user)) break;
        moderateHideOps(room, memberActor(id, user), data.opIds);
        break;
      }
      case 'mod_restore': {
        if (!isHost(room, user)) break;
        moderateRestoreOps(room, memberActor(id, user), data.opIds);
        break;
      }
      case 'mod_remove': {
        if (!isHost(room, user)) break;
        moderateRemoveOps(room, memberActor(id, user), data.opIds);
        break;
      }

      // ---- Image moderation: watcher election + flag corroboration ---------
      case 'watcher_ack': {
        // A client self-reports whether it can run the in-browser watcher; the
        // server decides who actually scans (election keeps it to a capable few).
        user.watcherCapable = data.capable !== false;
        electWatchers(room);
        break;
      }
      case 'flag': {
        // A watcher (or any client) flags a region as possibly lewd. Acted on in
        // every room, private rooms elect watchers too, and a flag there alerts
        // the room's host instead of vanishing. Conservative ladder: a lone flag
        // is Tier-1 (alert the hosts, destroy nothing); corroboration is required
        // before the reversible auto-hide; a kick is NEVER automatic.
        const kind = data.kind === 'text' ? 'text' : 'image';
        const score = Number(data.score) || 0;
        const sinceOpId = Math.max(0, Number(data.sinceOpId) || 0);
        const toOpId = Number(data.toOpId) || 0;
        if (toOpId <= sinceOpId) break;
        const now = Date.now();
        // Per-user flag throttle so a single client can't machine-gun flags.
        const fTimes = (user.flagTimes = (user.flagTimes || []).filter((t) => now - t < FLAG_WINDOW_MS));
        if (fTimes.length >= 6) break;
        fTimes.push(now);
        // Corroboration counts DISTINCT PEOPLE, not distinct sockets: key by
        // profileId when signed in, else by client IP. Two tabs / two sockets
        // from one machine can no longer self-corroborate a reversible auto-hide.
        const flaggerKey = user.profileId || `ip:${rawClientIp(req)}`;
        // Never take a watermark beyond the room's real history: clamp to the
        // newest op the server has actually seen so every recorded op range
        // (flag overlap, evidence watermark) is a REAL range.
        const roomLastOpId = room.history.length ? room.history[room.history.length - 1].opId : 0;
        const toOpIdEff = Math.min(toOpId, roomLastOpId);
        // A watermark entirely beyond the room's history clamps to an
        // empty/inverted range, reject it outright instead of recording a
        // non-range that would still count toward Tier-2 corroboration.
        if (toOpIdEff <= sinceOpId) break;
        room.flags = room.flags.filter((f) => now - f.ts < FLAG_WINDOW_MS);
        room.flags.push({ clientId: id, flaggerKey, kind, sinceOpId, toOpId: toOpIdEff, ts: now });

        const implicated = opIdsInRange(room, sinceOpId, toOpIdEff);
        if (!implicated.length) break;
        // A flag is never pinned on a paint bot: the author named is the first
        // PERSON whose op is in the range, and only people's ops are ever
        // auto-hidden. (The report below still lists every implicated op.)
        const flagged = splitBotOps(room, implicated);
        const culpritOp = flagged.people.length ? room.history.find((op) => op.opId === flagged.people[0]) : null;
        const offender = culpritOp ? room.users.get(culpritOp.userId) : null;

        // Tier 1: alert hosts once per implicated op (non-destructive).
        const firstAlert = implicated.some((opId) => !room.flaggedOps.has(opId));
        implicated.forEach((opId) => room.flaggedOps.add(opId));
        if (firstAlert) {
          const report = autoModerate(room, offender, `possible lewd image (score ${score.toFixed(2)})`, implicated);
          // Name the implicated ops on the report itself, before this, an
          // image-flag report couldn't even say which ops it concerned.
          report.opIds = implicated.slice(0, 200);
          // Frozen classifier pixels ride the flag frame as `evidence`. They
          // are accepted ONLY bound to this real moderation event, ONLY from a
          // server-elected watcher, and ONLY as a validated small PNG/JPEG.
          // TRUST LEVEL, stated plainly: watcher election is a capability
          // election, not an identity check, the election input is the
          // client's own watcher_ack, any guest is eligible, and MAX_WATCHERS
          // prefers signed-in then earliest-joined, so a tampered client that
          // joins early CAN be elected and CAN deposit forged (validated)
          // pixels. That is bounded abuse, not anonymous image hosting: the
          // 6/window flag throttle, firstAlert-only binding, per-room/global
          // count + byte quotas, admin-only re-sniffed retrieval, and the
          // recorded trust:'client-captured' marker all hold regardless.
          if (kind === 'image' && data.evidence != null) {
            if (!room.watchers.has(id)) {
              report.evidence = { refused: 'not-watcher' };
            } else {
              const decoded = decodeEvidenceImage(data.evidence);
              if (!decoded) {
                report.evidence = { refused: 'invalid' };
              } else {
                try {
                  attachEvidence(report, decoded, data.evidence, {
                    score, sinceOpId, toOpId: toOpIdEff,
                    // Keyed identity, never a raw IP, and (since SEC-1) never
                    // a reversible unsalted hash either. See watcherIpIdentity.
                    watcher: user.profileId
                      ? `profile:${user.profileId}`
                      : watcherIpIdentity(rawClientIp(req)),
                  });
                } catch {
                  report.evidence = { refused: 'store' };
                }
              }
            }
          }
          persistReports();
        }

        // Owner-managed artwork is never changed by untrusted classifier claims
        // or viewer reports (even several accounts/addresses). Preserve the review
        // evidence above; only an authorized host/moderator can hide its strokes.
        // Shared collaborative murals retain their existing moderation policy.
        if (isArtistRoom(room) || room.sketchbook) break;

        // Tier 2: corroborated (>=2 independent flaggers, or 1 flag + 1 human
        // report) -> reversible auto-hide of the implicated ops + mute author.
        // Overlap is judged on the CLAMPED range (toOpIdEff): a forged raw
        // toOpId of 1e9 must not overlap flags it has no real history behind.
        const overlapping = room.flags.filter((f) => f.kind === kind && f.sinceOpId < toOpIdEff && sinceOpId < f.toOpId);
        const flaggers = new Set(overlapping.map((f) => f.flaggerKey || `c:${f.clientId}`));
        const humanReports = reports.filter(
          (r) => r.room === roomId && r.source === 'user' && r.status === 'open' && now - r.ts < FLAG_WINDOW_MS,
        ).length;
        const corroborated = flaggers.size >= 2 || (flaggers.size >= 1 && humanReports >= 1);
        if (corroborated) {
          // Paint bots leave for ten minutes whenever a flag is corroborated,
          // even when nothing of a person's ends up hidden.
          roomBots?.rest(room, 'flag');
          // Looked up again after the rest: that ends a Messy Bots round, which
          // takes the round's eraser strokes out of the history. Only an op
          // that is still in the room is marked hidden (see moderateHideOps).
          const toHide = splitBotOps(room, flagged.people).people.filter((opId) => !room.hiddenOpIds.has(opId));
          if (toHide.length) {
            hideOpsAndTheirFills(room, toHide); room.hiddenGen = (room.hiddenGen || 0) + 1;
            invalidateRoomSnapshot(room); // baked pixels may include the hidden ops
            const authorIds = new Set(room.history.filter((op) => toHide.includes(op.opId)).map((op) => op.userId));
            authorIds.forEach((uid) => { const au = room.users.get(uid); if (au) au.muted = true; });
            if (room.animationEnabled) {
              broadcast(roomId, { type: 'resync' });
            } else {
              broadcast(roomId, { type: 'history', ops: visibleHistory(room), frames: room.frames });
            }
            alertHosts(room, {
              level: 'warn', reason: 'auto-hidden pending review', opIds: toHide,
              author: offender ? offender.name : null, source: 'auto', hidden: true,
            });
            persistRoom(roomId);
          }
        }
        break;
      }

      // ---- Artist studios: paint access requests -----------------------------
      // An AUTHENTICATED viewer asks the owner for paint access. Guests can
      // watch but can never request (no verified account = no durable ACL id).
      case 'paint_request': {
        if (!isArtistRoom(room)) break;
        if (!user.profileId || !user.verified) break;
        if (user.profileId === room.ownerProfileId) break; // the owner paints already
        if ((room.painters || []).includes(user.profileId)) {
          ws.send(JSON.stringify({ type: 'paint_requested', status: 'already' }));
          break;
        }
        if (!rateOk(`paintreq:${user.profileId}`, 5, 60_000)) break;
        if (!room.paintRequests) room.paintRequests = new Map();
        // Sweep expired entries before the bound check so a stale queue can't
        // lock real requesters out.
        for (const [pid, request] of room.paintRequests) {
          if (Date.now() - request.ts > ARTIST_REQUEST_TTL_MS) room.paintRequests.delete(pid);
        }
        if (room.paintRequests.size >= ARTIST_REQUEST_MAX) break;
        // A re-request from a fresher session re-points the session target id.
        room.paintRequests.set(user.profileId, { userId: id, name: user.name, ts: Date.now() });
        ws.send(JSON.stringify({ type: 'paint_requested', status: 'pending' }));
        sendPaintRequestsToOwner(room);
        break;
      }
      // The owner grants paint access to a LIVE verified account, resolved by
      // its session id, never by a client-supplied name, email or profile id.
      case 'paint_approve': {
        if (!isArtistRoom(room)) break;
        if (!user.profileId || user.profileId !== room.ownerProfileId) break;
        const target = room.users.get(String(data.targetId || ''));
        if (!target || !target.verified || !target.profileId || target.profileId === room.ownerProfileId) break;
        // Sketchbook page rooms: the direct room approval must not bypass the
        // BOOK's invitation model or its 6-artist cap, the grant goes through
        // the book (and lands on every page at once) instead of this room
        // alone. The check → mutate → persist is synchronous: two approves in
        // flight cannot overflow the cap.
        if (room.sketchbook) {
          const book = sketchbookById(room.sketchbook.book);
          // Fail CLOSED when the book record is missing: a direct-room grant
          // here would bypass the invitation model + 6-artist cap in exactly
          // the state that lost its enforcement data, refuse, change nothing.
          if (!book) {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'paint_requested', status: 'book_missing' }));
            break;
          }
          if (isBookArtist(book, target.profileId)) {
            applyBookArtistsToPages(book, target.profileId, true); // self-heal drift
            break;
          }
          if (!bookHasCapacity(book)) {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'paint_requested', status: 'book_full', max: SKETCHBOOK_MAX_ARTISTS }));
            break;
          }
          book.artists.push(String(target.profileId));
          persistSketchbook(book);
          applyBookArtistsToPages(book, target.profileId, true);
          if (room.paintRequests) room.paintRequests.delete(target.profileId);
          sendPaintRequestsToOwner(room);
          break;
        }
        room.painters = normalizePainters([...(room.painters || []), target.profileId]);
        if (room.paintRequests) room.paintRequests.delete(target.profileId);
        // The ACL is account-wide, so EVERY live session of that account
        // flips, a second tab must not sit on a stale canPaint/role while its
        // sibling gets the grant.
        room.users.forEach((member) => {
          if (member.profileId !== target.profileId) return;
          member.canPaint = canPaintIn(room, member);
          sendRoleChanged(room, member);
          if (member.ws.readyState === 1) member.ws.send(JSON.stringify({ type: 'paint_requested', status: 'approved' }));
        });
        sendPaintRequestsToOwner(room);
        persistRoom(roomId);
        break;
      }
      // Live revocation: immediate (the target's very next op is denied) and
      // persisted. Offline approvals are revoked through the REST ACL.
      case 'paint_revoke': {
        if (!isArtistRoom(room)) break;
        if (!user.profileId || user.profileId !== room.ownerProfileId) break;
        const target = room.users.get(String(data.targetId || ''));
        if (!target || !target.profileId) break;
        // Sketchbook page rooms: revoking goes through the BOOK, so the artist
        // loses access on every page at once (every connected tab notified,
        // offline page files rewritten) and future joins find no grant.
        if (room.sketchbook) {
          const book = sketchbookById(room.sketchbook.book);
          // Same fail-closed rule as approve: with the book record missing, a
          // direct-room revoke would desynchronize the page from the book the
          // moment the book returns, the existing grant stands untouched.
          if (!book) break;
          if (target.profileId !== book.ownerProfileId) {
            book.artists = book.artists.filter((a) => a !== target.profileId);
            persistSketchbook(book);
            applyBookArtistsToPages(book, target.profileId, false);
            if (room.paintRequests) room.paintRequests.delete(target.profileId);
            sendPaintRequestsToOwner(room);
          }
          break;
        }
        room.painters = (room.painters || []).filter((pid) => pid !== target.profileId);
        if (room.paintRequests) room.paintRequests.delete(target.profileId);
        // Same account-wide rule as approve: every connected session of the
        // revoked account is recomputed and told, a second tab keeping a
        // stale canPaint would keep drawing after the revoke.
        room.users.forEach((member) => {
          if (member.profileId !== target.profileId) return;
          member.canPaint = canPaintIn(room, member);
          sendRoleChanged(room, member);
          if (member.ws.readyState === 1) member.ws.send(JSON.stringify({ type: 'paint_requested', status: 'revoked' }));
        });
        sendPaintRequestsToOwner(room);
        persistRoom(roomId);
        break;
      }

      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;
      default:
        break;
    }
  });

  // Frames that arrived during the pre-join window (a legacy client's non-auth
  // first frame, or the client_info sent right behind the auth frame), replay
  // them in order through the real handler now that it's attached. Everything
  // from the join's last await to here is synchronous, so no live frame can
  // slip in ahead of the replayed ones.
  ws.off('message', onEarlyFrame);
  if (earlyFrames) {
    const queued = earlyFrames;
    earlyFrames = null;
    for (const raw of queued) ws.emit('message', raw);
  }

  ws.on('close', () => {
    // Accrue this user's time in the room, engagement extends the auto-close TTL.
    room.userSeconds = (room.userSeconds || 0) + Math.max(0, (Date.now() - user.connectedAt) / 1000);
    analyticsEndSession(user);
    room.users.delete(id);
    inbox.noteLeft(room, user); // a private room's away roster, for inbox mentions (server/inbox.js)
    if (room.snapshotRequest?.userId === id) room.snapshotRequest = null;
    // The asker leaving calls their wipe off; anyone else leaving may settle a vote.
    if (room.wipeReq) {
      if (room.wipeReq.byId === id) endWipeRequest(room, 'left');
      else if (room.wipeReq.mode === 'vote') settleWipeVote(room);
    }
    room.presence.delete(id); // drop their cel-presence so no dot ghosts on a frame
    if (room.quests) {
      for (const voters of room.quests.nominations.values()) voters.delete(id);
    }
    broadcast(roomId, { type: 'cursor_leave', userId: id });
    broadcast(roomId, { type: 'userLeft', userId: id, userList: userListOf(room) });
    // Paint bots stop the moment the last person leaves: a bot never keeps a
    // room company, or alive, on its own.
    roomBots?.onLeave(room, user);
    if (room.quests) {
      broadcast(roomId, { type: 'quest_state', quest: questPayload(room) });
    }
    // Draw & Guess: if the drawer bailed mid-round, end the round now (it'll
    // rotate to the next player). If the room dropped below the minimum, park
    // the game in "waiting" so it resumes when someone rejoins.
    if (room.gameEnabled && room.game) {
      if (room.game.phase === 'playing' && id === room.game.drawerId) {
        endGameRound(roomId, 'drawer_left');
      } else if (gamePlayers(room).length < GAME_MIN_PLAYERS && room.game.phase !== 'waiting') {
        clearGameTimers(room);
        room.game.phase = 'waiting';
        room.game.drawerId = null;
        broadcastGame(roomId);
      } else if (room.game.phase === 'playing') {
        // A guesser left, if the remaining guessers have all solved it, the
        // round is done (their departure completed the "everyone guessed"
        // condition, which is otherwise only checked on a guess).
        checkAllGuessed(roomId);
        broadcastGame(roomId); // refresh the scoreboard without the departed player
      }
    }
    // Draw Phone: a leaver's book gets a placeholder at round-advance. Their
    // departure may complete the "everyone submitted" check; if too few remain
    // to make a game, jump to the reveal so nobody's stuck waiting.
    if (room.phoneEnabled && room.phone) {
      const phase = room.phone.phase;
      if (phase === 'drawing' || phase === 'guessing') {
        // Count SEATED players still present, not spectators, else a room with
        // a couple of watchers grinds every remaining round out to its deadline.
        if (phonePresentKeys(room).length < 2) startPhoneReveal(roomId);
        else { broadcastPhone(roomId); checkPhoneRoundComplete(roomId); }
      } else if (phase === 'waiting') {
        broadcastPhone(roomId);
      }
    }
    // A film's storyboard shows live crew chips per Part, refresh so this
    // painter's chip vanishes from the board the moment they leave.
    if (room.productionId) {
      const production = getProduction(room.productionId);
      if (production) broadcastProduction(production);
    }
    persistRoom(roomId); // persist engagement once they leave
    // If a watcher left, promote another capable client so coverage continues.
    if (room.watchers.has(id) || room.watchers.size < MAX_WATCHERS) {
      room.watchers.delete(id);
      electWatchers(room);
    }
    // Never leave a room locked with no host present, otherwise an owner who
    // leaves (or deletes their account) could brick the canvas for everyone.
    if (room.locked && !Array.from(room.users.values()).some((u) => isHost(room, u))) {
      room.locked = false;
      broadcast(roomId, { type: 'room_state', locked: false, by: 'auto' });
      persistRoom(roomId);
    }
    // Keep history so a room that empties and refills still shows the mural.
  });

  ws.on('error', () => { /* close handler does cleanup */ });
});

// ---- Saved artwork (per device key; account-ready) ------------------------
// Each device gets an anonymous user key (stored client-side). Artworks are
// persisted on disk keyed by that key, capped per user. This is the storage the
// future sign-in will adopt, swap the key for an authenticated user id.
const ARTWORK_DIR = process.env.ARTWORK_DIR || join(DATA_DIR, '.artworks');
const MAX_SAVES = Number(process.env.MAX_SAVES || 12);

function sanitizeKey(key) {
  return String(key || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}
function userArtFile(key) {
  return join(ARTWORK_DIR, `${sanitizeKey(key)}.json`);
}
function loadUserArt(key) {
  try {
    const arr = JSON.parse(readFileSync(userArtFile(key), 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function saveUserArt(key, arr) {
  mkdirSync(ARTWORK_DIR, { recursive: true });
  writeFileSync(userArtFile(key), JSON.stringify(arr));
}

// Resolve the owner key for an artwork request, preventing IDOR. A signed-in
// caller's account key is derived from their bearer token (never trusting a
// client-supplied userKey), so nobody can read/overwrite/delete another
// account's gallery by spoofing `userKey=pb_<theirId>`.
//   - valid token            → `pb_<profileId>` (client userKey ignored)
//   - token present, invalid → null (reject with 401)
//   - no token               → the client userKey, but ONLY device keys
//                              (anything starting with `pb_` is rejected →
//                              null, since account keys require auth)
async function resolveArtOwner(req) {
  const token = bearerToken(req);
  if (token) {
    let identity = null;
    try {
      identity = await verifyAccessToken(token);
    } catch {
      identity = null; // network hiccup → treat as invalid token
    }
    if (!identity || !identity.profileId) return null;
    return sanitizeKey(`pb_${identity.profileId}`);
  }
  // No token: only allow anonymous device keys, never account keys.
  const raw = req.body && req.body.userKey != null
    ? req.body.userKey
    : req.get('X-Drawesome-Device-Key') ?? req.query.userKey;
  const key = sanitizeKey(raw);
  if (!key || key.startsWith('pb_')) return null;
  return key;
}

// Public calendar and admin schedule routes, and planned events; their own small JSON
// parsers, above the 16 MB one.
eventCalendar.registerRoutes(app, { adminGuard, rateOk, clientIp, planning: () => plannedEvents.enabled });
plannedEvents.registerRoutes(app, {
  identity: (req) => verifyAccessToken(bearerToken(req)), isBlocked: accountBlocked, ip: clientIp, rateOk, fileReport, adminGuard,
  canPlanFor, roomInfo: planRoomInfo, myRooms: myRoomsFor, roomLookupsPerMin: JOIN_MISS_PER_MIN,
  friends: { friend: (id, code) => friendDirectory.friend(id, code, accountBlocked), friendsOf: (id) => friendDirectory.friendsOf(id, accountBlocked) },
  calendarLabel: (id) => eventCalendar.postLabel(id),
});
const curator = createCurator({ dataDir: DATA_DIR });
curator.registerRoutes(app, adminGuard);
featuredRooms = createFeaturedRooms({ dataDir: DATA_DIR, getRoomEligibility: featuredSource });
featuredRooms.registerRoutes(app, adminGuard);
const contactInbox = createContactInbox(DATA_DIR);
contactInbox.registerRoutes(app, { adminGuard, clientIp, rateOk, contactEmail: process.env.CONTACT_EMAIL });
// Email through Resend (server/email.js, docs/specs/email.md): the welcome email for new accounts and the
// /admin Email card. Off unless EMAIL_ENABLED=true and RESEND_API_KEY is set; off, nothing is sent or
// recorded and the welcome listener is never installed. Its admin routes carry their own small JSON parser.
const emailService = createEmail({
  dataDir: DATA_DIR,
  env: process.env,
  accountsConfigured: ACCOUNTS_CONFIGURED,
  origin: process.env.PUBLIC_ORIGIN || 'https://drawesome.art',
  boardLimits: () => (boards.enforced() ? { free: FREE_BOARD_LIMIT, pass: JAM_PASS_BOARD_LIMIT } : null),
  signInProviders: lookupSignInProviders,
});
emailService.registerRoutes(app, { adminGuard, rateOk });
if (emailService.enabled) {
  onVerifiedRecord((record, token, profile) => emailService.noteAccount(record, token, profile));
  console.log(`[email] on: welcome emails${ACCOUNTS_CONFIGURED ? '' : ' (no accounts configured, so none to send)'} and /admin sends through Resend`);
} else if (/^(1|true|yes|on)$/i.test(String(process.env.EMAIL_ENABLED || '').trim())) {
  console.warn(`[email] EMAIL_ENABLED is set but email stays off: ${emailService.reason}`);
}
// Friend messages: their own store and routes, small JSON bodies, above the 16 MB parser.
const messageStore = createMessages(DATA_DIR); // 100 messages a thread, 90 days, 2,000 threads: constants in the module
const messageRoutes = registerMessages(app, {
  store: messageStore, friends: friendDirectory,
  configured: ACCOUNTS_CONFIGURED, enabled: FRIEND_MESSAGES_ENABLED, handles: SOCIAL_HANDLES_ENABLED,
  identity: (req) => verifyAccessToken(bearerToken(req)), ip: clientIp, isBlocked: accountBlocked,
  rateOk, fileReport, updateReport, maskMessage,
  // Called by the daily sweep, first 60 s after start, so `reports` (declared further down) is ready.
  expireReports: (cutoff) => { if (expireMessageReports(reports, cutoff) > 0) persistReports(); },
});
// My sketchbook: its own store, check service and routes, small JSON bodies and a raw
// image parser, above the 16 MB parser. Inert (every route 404 except /config) unless
// SKETCHBOOK_ENABLED=true; `reports` and the evidence helpers are declared further down
// and only used at request time.
const mySketchbookStore = createMySketchbookStore({ dataDir: DATA_DIR, maxPages: envPositive('SKETCHBOOK_MAX_PAGES', 300) });
const mySketchbookCheck = createMySketchbookCheck({
  dataDir: DATA_DIR, store: mySketchbookStore, toJpeg: (bytes) => jpegCopy(bytes),
  onSevereBlock: ({ page, category }) => {
    // A person must see the worst blocks (7.4): an urgent report with a server copy.
    const report = fileReport({ room: '@SKETCHBOOK', reason: `[sketchbook-check:${page.id}] ${category}`, reporterName: 'sketchbook-check', source: 'auto', urgent: true });
    annotateSketchbookReport(report, { sketchbook: { pageId: page.id }, evidenceBytes: mySketchbookStore.readImage(page.image.id, 'view') })
      .catch(() => {});
  },
});
const mySketchbookRoutes = registerMySketchbook(app, {
  enabled: MY_SKETCHBOOK_ENABLED, accountsConfigured: ACCOUNTS_CONFIGURED,
  identity: (req) => verifyAccessToken(bearerToken(req)), isBlocked: accountBlocked, rateOk, clientIp, adminGuard,
  fileReport, annotateReport: (report, extra) => annotateSketchbookReport(report, extra),
  dropEvidenceForPages: (pageIds) => dropSketchbookEvidence(pageIds),
  loadAccountArt: (profileId) => loadUserArt(`pb_${profileId}`), artImageMaxChars: 16 * 1024 * 1024,
  inktoberBookFor: (profileId) => {
    loadSketchbooks();
    const id = bookByOwnerEvent.get(`${profileId}:${SKETCHBOOK_EVENT}`);
    const book = id ? sketchbooks.get(id) : null;
    return book && book.public === true && !book.moderationHidden && !isGuestBook(book) ? { url: `/sketchbook/${book.id}` } : null;
  },
  store: mySketchbookStore, check: mySketchbookCheck, siteOrigin: process.env.PUBLIC_ORIGIN || 'https://drawesome.art',
  // Tests only: the 30-day name-change wait, so the quarantine after a change can be exercised.
  ...(process.env.NODE_ENV === 'test' && process.env.SKETCHBOOK_TEST_HANDLE_CHANGE_MS ? { handleChangeMs: Number(process.env.SKETCHBOOK_TEST_HANDLE_CHANGE_MS) } : {}),
  limits: {
    maxPages: envPositive('SKETCHBOOK_MAX_PAGES', 300),
    maxAccountBytes: Math.round(envPositive('SKETCHBOOK_MAX_ACCOUNT_MB', 300) * 1024 * 1024),
    storeBytes: Math.round(envPositive('SKETCHBOOK_STORE_MB', 8192) * 1024 * 1024),
    uploadsPerDay: envPositive('SKETCHBOOK_UPLOADS_PER_DAY', 20),
  },
});
if (MY_SKETCHBOOK_ENABLED) mySketchbookCheck.resumePending();
console.log(`[sketchbook] enabled=${MY_SKETCHBOOK_ENABLED} check=${mySketchbookCheck.configured ? 'configured' : 'off'}`);
app.use(express.json({ limit: '16mb' }));
billing.registerRoutes(app);
// A moderator checks a payment's gift before refunding it (gift spec 7.10). Admin only.
gifts.registerAdmin(app, adminGuard);
economy.registerRoutes(app);

// ---- Paint bots: doodle bots, Messy Bots, admin switches (server/roomBots.js) ----
// ROOM_BOTS=off switches the whole engine off. The engine is created even
// then: the hooks that keep counts honest must work for bot ops already in a
// room. The test knobs (BOT_TICK_MS and friends) are read under NODE_ENV=test only.
// The two admin switches (doodle bots in public rooms, off by default; pause
// every bot) live in DATA_DIR/.site-settings.json and reach the engine live.
// Only the two bot switches reach the bot engine: its onSettings() re-announces the bot
// status in featured rooms, and flipping the advent season must post nothing in rooms.
const siteSettings = createSiteSettings({
  dataDir: DATA_DIR,
  onChange: (settings, changed) => {
    if (changed.some((key) => key === 'publicRoomBots' || key === 'botsPaused')) roomBots?.onSettings(settings);
  },
});
roomBots = createRoomBots({
  rooms,
  enabled: process.env.ROOM_BOTS !== 'off',
  env: process.env.NODE_ENV === 'test' ? process.env : {},
  settings: () => siteSettings.get(),
  appendRoomOp, catchup,
  broadcast: (roomId, message, exceptId) => { noteBotBroadcast(roomId, message); broadcast(roomId, message, exceptId); },
  visibleHistory, historyCapFor, recountFrameOps, invalidateRoomSnapshot, persistRoom,
  isHost, inkEnforcedFor, isFlagRoom, wipePersonKey, rateOk,
  isFeatured: (code) => FEATURED_CODES.has(code),
  isShuttingDown: () => shuttingDown,
});
// GET and PUT /api/admin/bots, and POST /api/bots/messy-room ("Play Messy
// Bots": a fresh private room, in memory until its first join). They sit after
// the JSON body parser above. The room route reads no token and saves nothing.
roomBots.registerRoutes(app, {
  adminGuard, siteSettings, rateOk, clientIp, sanitizeKey, blockFor,
  genRoomCode, getRoom, accountsConfigured: ACCOUNTS_CONFIGURED,
});

// ---- Advent Calendar 2026 (server/advent.js, docs/specs/advent.md) ----
// /api/advent + /api/admin/advent, DATA_DIR/advent/. A day is never served before Dec N
// 00:00 in UTC+14. Generation needs ADVENT_AI_ENABLED=true and the OpenRouter key (no
// accounts needed: the pages are site-authored); off, released days without a page show
// "coming soon". ADVENT_PLACEHOLDERS=on is for tests and staging only. The season
// override (auto/on/off) lives in the site settings and is written onto <html>.
function adventBudgetMicroUsd(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 15_000_000;
  const usd = Number(value);
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : 15_000_000;
}
const adventTestEnv = process.env.NODE_ENV === 'test';
const adventTickMs = adventTestEnv && Number(process.env.ADVENT_TICK_MS) > 0 ? Number(process.env.ADVENT_TICK_MS) : 15 * 60_000;
const advent = createAdvent({
  dataDir: DATA_DIR,
  now: adventTestEnv && process.env.ADVENT_CLOCK_FILE ? clockFromFile(process.env.ADVENT_CLOCK_FILE) : Date.now,
  content: loadAdventContent(),
  generationEnabled: process.env.ADVENT_AI_ENABLED === 'true' && Boolean(process.env.OPENROUTER_API_KEY?.trim()),
  apiKey: process.env.OPENROUTER_API_KEY?.trim() || '',
  model: process.env.ADVENT_MODEL?.trim() || aiColoringModel,
  secondReviewModel: aiColoringSecondReviewModel,
  budgetMicroUsd: adventBudgetMicroUsd(process.env.ADVENT_BUDGET_USD),
  placeholders: process.env.ADVENT_PLACEHOLDERS === 'on',
  autoPublish: process.env.ADVENT_AUTO_PUBLISH !== 'off',
  tickMs: adventTickMs,
  firstTickMs: Math.min(60_000, adventTickMs),
  scan,
  seasonOverride: () => siteSettings.get().seasonOverride,
  setSeasonOverride: (value) => siteSettings.set({ seasonOverride: value }),
  siteOrigin: () => SITE_ORIGIN,
});
advent.registerRoutes(app, { adminGuard, rateOk, clientIp });
advent.start();

// ---- AI paint buddy for Jam Pass hosts (server/aiBuddy.js) ----
aiBuddy = createAiBuddy({
  dataDir: DATA_DIR, enabled: aiBuddyEnabled, env: process.env,
  rooms, billing, roomBots,
  botsPaused: () => siteSettings.get().botsPaused,
  botOpsIn,
  botBlockReason: (room) => botBlockReason(room, { isFeatured: (code) => FEATURED_CODES.has(code), isFlagRoom, inkEnforcedFor }),
  isSkinLikeHex,
  accountsConfigured: ACCOUNTS_CONFIGURED,
  identity: (req) => verifyAccessToken(bearerToken(req)),
  eligibleOwner: eligibleColoringOwner, liveMember: liveColoringMember,
  historyCapFor, broadcast, pushSystemChat, rateOk, clientIp, adminGuard,
});
aiBuddy.registerRoutes(app);

app.get('/api/artworks', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const key = await resolveArtOwner(req);
  if (key === null) {
    return res.status(401).json({ error: 'auth_required' });
  }
  if (!key) {
    return res.json({ items: [], max: MAX_SAVES });
  }
  const items = loadUserArt(key).map((a) => ({ id: a.id, name: a.name, createdAt: a.createdAt, thumb: a.thumb }));
  res.json({ items, max: MAX_SAVES });
});

app.get('/api/artworks/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const key = await resolveArtOwner(req);
  if (key === null) {
    return res.status(401).json({ error: 'auth_required' });
  }
  const item = loadUserArt(key).find((a) => a.id === req.params.id);
  if (!item) {
    return res.status(404).json({ error: 'not found' });
  }
  res.json({ id: item.id, name: item.name, image: item.image });
});

// The gallery is the one place an anonymous caller writes megabytes to disk
// under a key THEY choose: every fresh userKey is another 12 × 16MB. Three
// fences, outermost last: a per-visitor rate (a class behind one school NAT all
// saving at the bell still fits), real image bytes only (it used to take any
// "data:image…" prefix, SVG included), and a ceiling on the whole directory so
// the worst a flood can do is fill the GALLERY, never the volume that room
// persistence and billing writes share.
const ARTWORK_DIR_MAX_BYTES = Number(process.env.ARTWORK_DIR_MAX_BYTES || 4 * 1024 * 1024 * 1024);
const ART_IMAGE_MAX_CHARS = 16 * 1024 * 1024;
const ART_THUMB_MAX_CHARS = 400_000;
let artworkDirBytes = -1; // -1 = not measured yet
let artworkDirMeasuredAt = 0;
function artworkDirUsage() {
  const now = Date.now();
  if (artworkDirBytes < 0 || now - artworkDirMeasuredAt > 5 * 60_000) {
    let total = 0;
    try {
      for (const f of readdirSync(ARTWORK_DIR)) {
        try { total += statSync(join(ARTWORK_DIR, f)).size; } catch { /* raced a delete */ }
      }
    } catch { /* no gallery yet */ }
    artworkDirBytes = total;
    artworkDirMeasuredAt = now;
  }
  return artworkDirBytes;
}

app.post('/api/artworks', async (req, res) => {
  const ip = clientIp(req);
  if (!rateOk(`art:${ip}`, 40, 10 * 60_000) || !rateOk(`art-day:${ip}`, 300, 24 * 3_600_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const key = await resolveArtOwner(req);
  if (key === null) {
    return res.status(401).json({ error: 'auth_required' });
  }
  const { name, image, thumb } = req.body || {};
  if (!key || !rasterDataUrlOk(image, ART_IMAGE_MAX_CHARS)) {
    return res.status(400).json({ error: 'bad request' });
  }
  // One gallery can't be machine-gunned either (the 12-save cap bounds its size;
  // this bounds the rewrite churn of save → delete → save).
  if (!rateOk(`art-key:${key}`, 12, 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  if (artworkDirUsage() + image.length > ARTWORK_DIR_MAX_BYTES) {
    return res.status(507).json({ error: 'storage_full' });
  }
  const arr = loadUserArt(key);
  if (arr.length >= MAX_SAVES) {
    return res.status(409).json({ error: 'limit', max: MAX_SAVES });
  }
  const item = {
    id: 'art_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: String(name || 'My drawing').slice(0, 60),
    createdAt: Date.now(),
    thumb: rasterDataUrlOk(thumb, ART_THUMB_MAX_CHARS) ? thumb : '',
    image,
  };
  arr.unshift(item);
  saveUserArt(key, arr);
  if (artworkDirBytes >= 0) artworkDirBytes += image.length + item.thumb.length;
  analyticsRecordGallerySave(key, req);
  res.json({ ok: true, id: item.id, count: arr.length, max: MAX_SAVES });
});

app.delete('/api/artworks/:id', async (req, res) => {
  const key = await resolveArtOwner(req);
  if (key === null) {
    return res.status(401).json({ error: 'auth_required' });
  }
  const arr = loadUserArt(key);
  const next = arr.filter((a) => a.id !== req.params.id);
  saveUserArt(key, next);
  res.json({ ok: true, count: next.length, max: MAX_SAVES });
});

// ---- Admin + moderation ---------------------------------------------------
// Admin key: prefer ADMIN_KEY from the environment; otherwise a persisted random
// key in a 0600 file. It is NEVER printed to logs (stdout ends up in shared
// deploy/CI logs) and never ships in the client bundle, read it from the file
// on this machine if you need it. The parent enters it once at /admin.
const ADMIN_KEY_FILE = join(DATA_DIR, '.admin-key');
let ADMIN_KEY = process.env.ADMIN_KEY || '';
if (!ADMIN_KEY) {
  try { ADMIN_KEY = readFileSync(ADMIN_KEY_FILE, 'utf8').trim(); } catch { ADMIN_KEY = ''; }
}
if (!ADMIN_KEY) {
  ADMIN_KEY = randomBytes(12).toString('hex');
  try { writeFileSync(ADMIN_KEY_FILE, ADMIN_KEY, { mode: 0o600 }); } catch { /* ignore */ }
}

const REPORTS_FILE = join(DATA_DIR, '.reports.json');
// Reports are a bounded queue; the cap is env-tunable so tests can exercise
// eviction without filing hundreds of reports.
const REPORTS_MAX = Number(process.env.REPORTS_MAX || 500);
let reports = [];
try {
  const parsed = JSON.parse(readFileSync(REPORTS_FILE, 'utf8'));
  reports = Array.isArray(parsed) ? parsed : [];
} catch {
  reports = [];
}
function persistReports() {
  // Atomic via tmp+rename: a crash mid-write must never truncate the store -
  // a corrupted .reports.json would orphan EVERY evidence file at once.
  try {
    writeFileSync(`${REPORTS_FILE}.tmp`, JSON.stringify(reports.slice(0, REPORTS_MAX)));
    renameSync(`${REPORTS_FILE}.tmp`, REPORTS_FILE);
    return true;
  } catch {
    return false;
  }
}

// Watcher identity for unsigned-in (guest) watchers is an HMAC of the client
// IP keyed by a PERSISTED server secret, never a bare sha256: the ~2^32 IPv4
// space is trivially brute-forceable against an unsalted hash, so the old
// `ip-sha256:` identity was pseudonymous-but-reversible for anyone who could
// read the reports store. The key lives only in a 0600 file next to the
// reports (env-overridable for deploys that manage secrets themselves), is
// never logged and never shipped to clients. Being keyed, the identity is
// irreversible without the server secret, and it carries no account link,
// so the account-deletion scrub has nothing further to erase for guests.
const EVIDENCE_KEY_FILE = join(DATA_DIR, '.evidence-key');
let EVIDENCE_HMAC_KEY = process.env.EVIDENCE_HMAC_KEY || '';
if (!EVIDENCE_HMAC_KEY) {
  try { EVIDENCE_HMAC_KEY = readFileSync(EVIDENCE_KEY_FILE, 'utf8').trim(); } catch { EVIDENCE_HMAC_KEY = ''; }
}
if (!EVIDENCE_HMAC_KEY) {
  EVIDENCE_HMAC_KEY = randomBytes(32).toString('hex');
  try { writeFileSync(EVIDENCE_KEY_FILE, EVIDENCE_HMAC_KEY, { mode: 0o600 }); } catch { /* ignore */ }
}
function watcherIpIdentity(ip) {
  return `ip-hmac:${createHmac('sha256', EVIDENCE_HMAC_KEY).update(String(ip)).digest('hex').slice(0, 16)}`;
}

// ---- Immutable moderation evidence -----------------------------------------
// When an elected watcher's NSFW scan crosses the flag threshold, the client
// encodes the EXACT downscaled bitmap the classifier read (PNG, lossless, so
// the stored pixels are bit-identical to the analyzed ones) and attaches it to
// the flag frame. The server binds those bytes to the resulting auto-report,
// frozen: a later repaint changes the live room and its rotating thumbnail,
// but never this snapshot. Trust posture: the pixels are CLIENT-SUPPLIED
// corroboration, never proof, a tampered client can forge them (recorded as
// trust:'client-captured'). The hard boundary here is abuse control: only an
// elected watcher may deposit evidence, it must decode to a real small
// PNG/JPEG whose bytes match their claimed type and declared dimensions, and
// storage is quota-bounded per room and globally.
const EVIDENCE_DIR = join(DATA_DIR, '.evidence');
const EVIDENCE_MAX_CHARS = Number(process.env.EVIDENCE_MAX_CHARS || 220_000); // ~160KB decoded ceiling
const EVIDENCE_MAX_BYTES = Number(process.env.EVIDENCE_MAX_BYTES || 160 * 1024);
const EVIDENCE_PER_ROOM_MAX = Number(process.env.EVIDENCE_PER_ROOM_MAX || 12);
const EVIDENCE_GLOBAL_MAX = Number(process.env.EVIDENCE_GLOBAL_MAX || 400);
const EVIDENCE_GLOBAL_BYTES = Number(process.env.EVIDENCE_GLOBAL_BYTES || 40 * 1024 * 1024);
// Resolved reports keep evidence this long, then the file is deleted and the
// text record remains (expired flag). Swept like the chat logs.
const EVIDENCE_TTL_MS = Number(process.env.EVIDENCE_TTL_MS || 30 * 86_400_000);
const EVIDENCE_SWEEP_MS = Number(process.env.EVIDENCE_SWEEP_MS || 6 * 3_600_000);
// The watcher's snapshot is <= WATCH_MAX_DIM on its longest side; a small
// margin absorbs rounding on odd aspect ratios. Anything bigger is not a
// classifier frame.
const EVIDENCE_DIM_CAP = WATCH_MAX_DIM + 32;

function evidenceFileName(reportId, mime) {
  return `${reportId}${mime === 'image/png' ? '.png' : '.jpg'}`;
}
function dropEvidenceFile(file) {
  if (typeof file !== 'string' || !/^rep_[a-z0-9]{1,40}\.(png|jpg)$/.test(file)) return;
  try { unlinkSync(join(EVIDENCE_DIR, file)); } catch { /* already gone */ }
}
function writeEvidenceFile(file, bytes) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(EVIDENCE_DIR, `${file}.tmp`), bytes);
  renameSync(join(EVIDENCE_DIR, `${file}.tmp`), join(EVIDENCE_DIR, file));
}

// Validate a client-supplied evidence frame HARD: allowlisted data URL, strict
// base64, decoded size cap, magic-byte sniff that must MATCH the claimed type
// (no format spoofing; SVG/GIF/WEBP/URLs refused by the regex+sniff pair), real
// dimensions that must match the declared w/h, and a classifier-sized frame.
// Returns { bytes, mime, w, h } or null.
function decodeEvidenceImage(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const dataUrl = ev.image;
  if (typeof dataUrl !== 'string' || dataUrl.length > EVIDENCE_MAX_CHARS || dataUrl.length < 40) return null;
  const m = /^data:image\/(png|jpe?g);base64,([a-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!m) return null;
  let bytes;
  try { bytes = Buffer.from(m[2], 'base64'); } catch { return null; }
  if (!bytes.length || bytes.length > EVIDENCE_MAX_BYTES) return null;
  const claimed = m[1].toLowerCase().startsWith('jp') ? 'image/jpeg' : 'image/png';
  const sniffed = sniffWallImage(bytes);
  if (sniffed !== claimed) return null; // claimed one type, bytes are another
  const dims = rasterDimensions(bytes);
  if (!dims || dims.w < 1 || dims.h < 1) return null;
  if (dims.w > EVIDENCE_DIM_CAP || dims.h > EVIDENCE_DIM_CAP) return null;
  if (Number(ev.w) !== dims.w || Number(ev.h) !== dims.h) return null;
  return { bytes, mime: sniffed, w: dims.w, h: dims.h };
}

// Evict the oldest evidence past quota. The flag/report was already accepted -
// quota costs the image, never the moderation event; the report keeps the
// metadata with dropped:'quota' where the file reference was.
function enforceEvidenceQuotas(roomCode) {
  const withFile = () => reports.filter((r) => r.evidence && r.evidence.file);
  const evict = (r, why) => {
    dropEvidenceFile(r.evidence.file);
    r.evidence = { ...r.evidence, file: null, sha256: null, dropped: why };
  };
  const inRoom = withFile().filter((r) => r.room === roomCode).sort((a, b) => a.ts - b.ts);
  while (inRoom.length > EVIDENCE_PER_ROOM_MAX) evict(inRoom.shift(), 'quota');
  let all = withFile().sort((a, b) => a.ts - b.ts);
  while (all.length > EVIDENCE_GLOBAL_MAX) { evict(all.shift(), 'quota'); all = withFile().sort((a, b) => a.ts - b.ts); }
  let bytes = withFile().reduce((n, r) => n + (Number(r.evidence.bytes) || 0), 0);
  all = withFile().sort((a, b) => a.ts - b.ts);
  while (bytes > EVIDENCE_GLOBAL_BYTES && all.length) {
    const victim = all.shift();
    bytes -= Number(victim.evidence.bytes) || 0;
    evict(victim, 'quota');
  }
}

// Delete every evidence file tied to reports for a room (room closed/deleted).
// The text reports survive; their image references are marked dropped.
function dropRoomEvidence(roomCode) {
  let changed = false;
  for (const r of reports) {
    if (r.room === roomCode && r.evidence && r.evidence.file) {
      dropEvidenceFile(r.evidence.file);
      r.evidence = { ...r.evidence, file: null, sha256: null, dropped: 'room-closed' };
      changed = true;
    }
  }
  if (changed) persistReports();
}

// TTL sweep: resolved reports keep evidence for EVIDENCE_TTL_MS, then the file
// is deleted and the text record stays with expired:true.
function sweepEvidence() {
  const cutoff = Date.now() - EVIDENCE_TTL_MS;
  let changed = false;
  for (const r of reports) {
    const ev = r.evidence;
    if (!ev || !ev.file) continue;
    if (r.status === 'resolved' && (r.ts || 0) < cutoff) {
      dropEvidenceFile(ev.file);
      r.evidence = { ...ev, file: null, sha256: null, expired: true };
      changed = true;
    }
  }
  if (changed) persistReports();
}
setInterval(() => { sweepEvidence(); }, EVIDENCE_SWEEP_MS).unref();
sweepEvidence();

// Startup reconciliation: evidence bytes outside the reports store are
// unreachable and sit outside EVERY quota (quotas count only referenced
// files). Delete leftover `.tmp` staging files (crash between write and
// rename) and any minted evidence file no loaded report references (crash
// between the file write and persistReports, or a reports store that failed
// to load). Only minted filename shapes are touched, anything else in the
// dir is left alone.
function reconcileEvidenceDir() {
  let names;
  try { names = readdirSync(EVIDENCE_DIR); } catch { return; } // no dir yet
  const referenced = new Set(reports.map((r) => r.evidence && r.evidence.file).filter(Boolean));
  for (const name of names) {
    if (/^rep_[a-z0-9]{1,40}\.(png|jpg)\.tmp$/.test(name)) {
      try { unlinkSync(join(EVIDENCE_DIR, name)); } catch { /* ignore */ }
    } else if (/^rep_[a-z0-9]{1,40}\.(png|jpg)$/.test(name) && !referenced.has(name)) {
      try { unlinkSync(join(EVIDENCE_DIR, name)); } catch { /* ignore */ }
    }
  }
}
reconcileEvidenceDir();

// Bind a validated evidence frame to its moderation report: write the bytes
// (tmp + rename), hash them, and record the metadata sidecar IN the report -
// never burned into the pixels. `receivedAt` is the authoritative server
// timestamp; capturedAt is the watcher's claim.
function attachEvidence(report, decoded, ev, { score, sinceOpId, toOpId, watcher }) {
  const file = evidenceFileName(report.id, decoded.mime);
  writeEvidenceFile(file, decoded.bytes);
  report.evidence = {
    file,
    sha256: createHash('sha256').update(decoded.bytes).digest('hex'),
    bytes: decoded.bytes.length,
    w: decoded.w,
    h: decoded.h,
    mime: decoded.mime,
    model: typeof ev.model === 'string' ? ev.model.slice(0, 40) : null,
    score,
    threshold: Number.isFinite(Number(ev.threshold)) ? Number(ev.threshold) : null,
    sinceOpId,
    toOpId,
    capturedAt: Number.isFinite(Number(ev.capturedAt)) ? Number(ev.capturedAt) : null,
    receivedAt: Date.now(),
    watcher,
    trust: 'client-captured',
  };
  enforceEvidenceQuotas(report.room);
}

// My sketchbook (spec 9.1 step 4, 15.5): a report about a sketchbook page carries a
// server-made JPEG copy of the page (trust 'server-copy'), so a moderator and a legal
// hold see exactly what was public. `sketchbook` ({ pageId } or { bookId }) is how the
// admin console finds the page actions and how account erasure finds the evidence.
async function annotateSketchbookReport(report, { sketchbook = null, evidenceBytes = null } = {}) {
  if (!report) return;
  if (sketchbook) report.sketchbook = sketchbook;
  if (evidenceBytes) {
    try {
      const { buffer, w, h } = await evidenceJpeg(evidenceBytes, { maxDim: WATCH_MAX_DIM, maxBytes: EVIDENCE_MAX_BYTES });
      if (buffer.length <= EVIDENCE_MAX_BYTES && reports.includes(report)) {
        const file = evidenceFileName(report.id, 'image/jpeg');
        writeEvidenceFile(file, buffer);
        report.evidence = {
          file, mime: 'image/jpeg', w, h, bytes: buffer.length,
          sha256: createHash('sha256').update(buffer).digest('hex'),
          receivedAt: Date.now(), trust: 'server-copy', source: 'sketchbook',
        };
        enforceEvidenceQuotas('@SKETCHBOOK');
      }
    } catch { /* the report stands without its picture */ }
  }
  persistReports();
}
// Account erasure: the evidence copies of an account's sketchbook pages (user reports and
// the check's automatic ones). The text records stay, like every other report.
function dropSketchbookEvidence(pageIds) {
  let dropped = 0;
  for (const r of reports) {
    if (r.sketchbook?.pageId && pageIds.has(r.sketchbook.pageId) && r.evidence && r.evidence.file) {
      dropEvidenceFile(r.evidence.file);
      r.evidence = { ...r.evidence, file: null, sha256: null, dropped: 'erased' };
      dropped += 1;
    }
  }
  if (dropped && !persistReports()) throw new Error('reports not saved');
  return dropped;
}

// Single entry point for the reports store so both human reports (/api/report)
// and auto-moderation share one shape. `source` distinguishes them in /admin.
// A friend-message report (`kind: 'dm'`, server/messages.js) brings its own
// snapshot built on the server from the stored thread, the two parties in
// `dm`, and `urgent` forced for blocked words and alert phrases. Its room is the
// fixed label @MESSAGES, which can never match a real room code. A room chat
// report (`kind: 'chat'`, chat spec 4.7) brings its own context too (the lines
// around the held one, `k` = the author key erasure renames by) and `chat`
// (the state, verdict, category, model and sender key), and keeps its room.
function fileReport({ room, reason, reporterName, source, kind, chatContext: givenContext, dm, chat, urgent: forceUrgent }) {
  const isDm = kind === 'dm';
  const isChat = kind === 'chat';
  const roomCode = isDm ? '@MESSAGES' : String(room || '').toUpperCase().slice(0, 16);
  // Snapshot the room's recent chat so a moderator sees the conversation around
  // the report (last 20 lines; names + text, no profile ids on the wire).
  const liveRoom = isDm ? null : rooms.get(roomCode);
  // Doodle-bearing lines carry BOTH the id (admin takedown handle) and an
  // image snapshot, the report must stay reviewable even after the in-memory
  // doodle store evicts or the server restarts.
  const chatContext = isDm || isChat
    ? (Array.isArray(givenContext) ? givenContext.slice(-100) : [])
    : liveRoom
    ? (liveRoom.chat || []).slice(-20).map((c) => ({
      name: c.user.name,
      message: c.message,
      ts: c.ts,
      ...(c.doodle ? { doodle: c.doodle, doodleImage: (chatDoodles.get(c.doodle) || {}).image || null } : {}),
    }))
    : [];
  const report = {
    id: 'rep_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    room: roomCode,
    reason: String(reason || '').slice(0, 300),
    reporterName: String(reporterName || 'anonymous').slice(0, 20),
    source: source === 'auto' ? 'auto' : source === 'admin' ? 'admin' : 'user',
    chatContext,
    ts: Date.now(),
    status: 'open',
    ...(isDm ? { kind: 'dm', dm: dm || null } : {}),
    ...(isChat ? { kind: 'chat', chat: chat || null } : {}),
  };
  // Urgency triage: keywords that suggest grooming/CSAM/self-harm/contact-sharing
  // float the report to the very front of the admin queue and get flagged. An
  // automatic friend-message report is triaged by server/messages.js instead
  // (blocked words and alert phrases urgent, a signals report not): its 20 lines
  // of everyday talk ("im on my phone", "my mom will kill me") must not make a
  // repeated-signals report about a child urgent.
  const haystack = `${report.reason} ${chatContext.map((c) => c.message).join(' ')}`.toLowerCase();
  const keywordTriage = !((isDm || isChat) && report.source === 'auto');
  report.urgent = forceUrgent === true || (keywordTriage && /\b(sexual|nude|naked|nsfw|porn|meet\s?up|meet me|address|phone|snap(chat)?|kik|discord|instagram|insta|tiktok|kill|suicide|self.?harm|groom)\b/.test(haystack))
    // A report whose context contains image content (doodles) is triaged as
    // urgent, text keywords can't see inside a picture.
    || chatContext.some((c) => c.doodle);
  if (report.urgent) {
    reports.unshift(report); // already newest-first; keep it at the top explicitly
  } else {
    reports.unshift(report);
  }
  // Keep urgent reports pinned above non-urgent within the cap.
  reports.sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) || b.ts - a.ts);
  if (reports.length > REPORTS_MAX) {
    const evicted = reports.splice(REPORTS_MAX);
    // An evicted report's evidence image goes with it, never orphan files.
    for (const r of evicted) {
      if (r.evidence && r.evidence.file) dropEvidenceFile(r.evidence.file);
    }
  }
  persistReports();
  return report;
}

// Grow an open report in place (server/messages.js adds the newer lines of a
// conversation when the same sender trips another alert the same day). Returns
// the report, or null when it is gone or no longer open: the caller files a new one.
function updateReport(id, mutate) {
  const report = reports.find((r) => r.id === id);
  if (!report || report.status !== 'open') return null;
  mutate(report);
  persistReports();
  return report;
}

// Notify just the room's hosts (and nobody else) about a moderation event, a
// host/admin decides whether to hide/restore/remove. Never broadcast to kids.
function alertHosts(room, payload) {
  room.users.forEach((u) => {
    if (isHost(room, u) && u.ws.readyState === 1) {
      u.ws.send(JSON.stringify({ type: 'mod_alert', ...payload }));
    }
  });
}

// Tier-1 auto action (non-destructive): file an auto-report + alert the hosts +
// jot it in the room's moderation log. Used by the text filter and the image
// flag path. Destructive actions (hide/kick) stay a human decision.
function autoModerate(room, offender, reason, opIds) {
  const report = fileReport({ room: room.code, reason: `auto: ${reason}`, reporterName: 'auto-mod', source: 'auto' });
  alertHosts(room, { level: 'warn', reason, author: offender ? offender.name : null, opIds: opIds || null, source: 'auto' });
  room.modLog.unshift({ ts: Date.now(), reason, author: offender ? offender.profileId : null });
  if (room.modLog.length > 100) room.modLog.length = 100;
  return report;
}

// Mask individual profane tokens (mild hits) while leaving the rest readable.
function maskMessage(message) {
  return message
    .split(/(\s+)/)
    .map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok))
    .join('');
}

// ---- Room chat: the gate in every room and the strict filters (chat spec 5.2) ----
// While CHAT_GATE_ON (CHAT_GATE_ENABLED=true; later also the AI check's key) every typed
// chat message goes through server/chatPipeline.js: cool-offs, the gate in its
// worker, the code masks, the Draw & Guess intercept, the flood guard, and the
// release in the order each sender sent them. In the `legacy` state none of this
// runs (the chat case keeps today's path) and no worker is started.

// The site's chat-check state (spec 5.4), from the check service: `legacy` with
// the gate off and no key, `checked` while the AI check runs, otherwise the
// strict filters with their reason.
function chatCheckState() {
  return chatCheck.state();
}

// The private-code set (spec 5.9): codes of rooms whose audience is `friends`,
// for the code mask in public chat. Filled at boot by an async scan of the room
// files (off the hot path, in batches) and kept current by getRoom, persistRoom
// and room deletion. Nothing on the WebSocket thread reads a room file for it.
function notePrivateCode(code, audience) {
  if (!CHAT_GATE_ON || !code) return;
  if (audience === 'friends' && !FEATURED_CODES.has(code) && !isFlagRoom(code)) privateRoomCodes.add(code);
  else privateRoomCodes.delete(code);
}
async function scanPrivateRoomCodes() {
  let files = [];
  try { files = (await fsp.readdir(ROOM_DIR)).filter((f) => f.endsWith('.json') && !f.endsWith('.history.json')); } catch { return; }
  for (let i = 0; i < files.length; i += 1) {
    const code = files[i].slice(0, -5);
    if (!rooms.has(code) && !FEATURED_CODES.has(code) && !RETIRED_ROOM_CODES.has(code) && !isFlagRoom(code)) {
      try {
        const data = JSON.parse(await fsp.readFile(join(ROOM_DIR, files[i]), 'utf8'));
        // A file with no audience is a private room, as loadRoom reads it.
        if (!rooms.has(code)) notePrivateCode(code, (data && data.audience) || (code === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends'));
      } catch {
        // Unreadable: masked as a private room's code (fail closed). The capitals rule of maskPrivateCodes covers
        // only a code with a digit (focus round 1, D4), so a letters-only code would otherwise go unmasked.
        if (!rooms.has(code)) notePrivateCode(code, code === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends');
      }
    }
    if (i % 50 === 49) await new Promise((resolve) => setImmediate(resolve));
  }
}

const chatPublicRoom = (room) => room.audience === 'kid_safe' || room.audience === ARTIST_AUDIENCE;
const hasChatCaps = (user) => Array.isArray(user?.caps) && user.caps.includes(CHAT_CAPS);
// A sender's cool-off keys: the account and the device key (a cool-off follows
// both), or the address only when the guest sent no device key (D18).
function chatSenderKeys(user) {
  const keys = userBlockKeys(user);
  const own = keys.filter((key) => !key.startsWith('ip:'));
  return own.length ? own : keys;
}
// The sender key a report carries: the account, else the guest's device key,
// never an address (spec 4.7).
const chatReportSenderKey = (user) => userBlockKeys(user).find((key) => !key.startsWith('ip:')) || null;

// The sender as they are in the room now: the same socket, or (signed in) any
// socket of the same account, since phones drop and reconnect mid-check.
function currentChatSender(room, roomId, user) {
  if (rooms.get(roomId) !== room) return null;
  if (room.users.get(user.id) === user) return user;
  if (user.profileId) for (const u of room.users.values()) if (u.profileId === user.profileId) return u;
  return null;
}
// Every socket of the sender in the room: the same account, or for a guest the
// same device key (a phone that switched networks reconnects while its old,
// half-open socket still looks present, and the line it sent there must settle
// on the new one rather than be handed back and sent twice).
function chatSenderSockets(room, roomId, user) {
  const out = [];
  if (user.ws && user.ws.readyState === 1) out.push(user.ws);
  if (rooms.get(roomId) !== room) return out;
  const same = user.profileId ? (u) => u.profileId === user.profileId
    : user.deviceKey ? (u) => !u.profileId && u.deviceKey === user.deviceKey : null;
  if (same) {
    for (const u of room.users.values()) {
      if (u !== user && same(u) && u.ws.readyState === 1 && !out.includes(u.ws)) out.push(u.ws);
    }
  }
  return out;
}

// A system line for one socket only, never buffered (spec 2.4): the notice and
// the hand-back line for old cached bundles, and the support note.
function sendPersonalChatLine(user, message, extra = {}) {
  if (!user?.ws || user.ws.readyState !== 1) return;
  user.ws.send(JSON.stringify({ type: 'chat', user: { id: 'system', name: 'Drawesome', color: '#0ea5e9' }, message, ts: Date.now(), system: true, personal: true, ...extra }));
}

// Settles a page's new socket missed (focus round 1, D2). A phone that switches
// networks leaves its old socket half-open: a line checked meanwhile settles
// there, unseen, before the page's new socket has joined, and the page could
// only guess from chat_history by text, which the gate may have cleaned or
// masked. So the last few settles of each account or guest device in each room
// are kept in memory for CHAT_SETTLE_REPLAY_MS (the chat_settled frame: client
// id, outcome, reason, line id; never the text) and replayed to a new socket of
// the same account or device when it joins that room. The page settles its
// leftover placeholders by clientId; a frame for a clientId it does not hold
// changes nothing. Account erasure drops the account's entries.
const CHAT_SETTLE_REPLAY_MS = 60_000;
const CHAT_SETTLE_REPLAY_PER_KEY = 8;
const CHAT_SETTLE_REPLAY_KEYS = 5000;
const chatRecentSettles = new Map(); // `<roomId>|pb:<id>` or `<roomId>|dev:<key>` -> [{ frame, at }], oldest first
const chatSettleIdentity = (user) => (user?.profileId ? `pb:${user.profileId}` : user?.deviceKey ? `dev:${user.deviceKey}` : null);
function rememberChatSettle(roomId, user, frame) {
  const identity = chatSettleIdentity(user);
  if (!identity) return;
  const key = `${roomId}|${identity}`;
  const now = Date.now();
  const list = (chatRecentSettles.get(key) || []).filter((item) => now - item.at < CHAT_SETTLE_REPLAY_MS);
  list.push({ frame, at: now });
  chatRecentSettles.delete(key); // re-inserted last: the Map stays in last-update order
  chatRecentSettles.set(key, list.slice(-CHAT_SETTLE_REPLAY_PER_KEY));
  for (const [k, items] of chatRecentSettles) {
    if (chatRecentSettles.size <= CHAT_SETTLE_REPLAY_KEYS && now - items[items.length - 1].at < CHAT_SETTLE_REPLAY_MS) break;
    chatRecentSettles.delete(k);
  }
}
function replayChatSettles(roomId, user) {
  const identity = chatSettleIdentity(user);
  const list = identity ? chatRecentSettles.get(`${roomId}|${identity}`) : null;
  if (!list || !user.ws || user.ws.readyState !== 1) return;
  const now = Date.now();
  for (const item of list) if (now - item.at < CHAT_SETTLE_REPLAY_MS) user.ws.send(item.frame);
}
function scrubChatSettles(profileId) {
  const suffix = `|pb:${profileId}`;
  for (const key of [...chatRecentSettles.keys()]) if (key.endsWith(suffix)) chatRecentSettles.delete(key);
}

// Tells the sender how one message settled. A new bundle sent a clientId and
// gets chat_settled (on every socket of the same account, or of a guest's same
// device, in the room: chatSenderSockets, and on the next socket of that
// account or device to join the room within a minute: replayChatSettles); an
// old cached bundle gets what it already understands.
const CHAT_BLOCKED_SHOWN = new Set(['slow_down', 'doodle', 'contact_details', 'resting', 'daily_limit', 'network_limit', 'cooling_off']);
function settleRoomChat(msg, outcome, reason = null, msgId = null) {
  const { room, roomId, user, clientId } = msg;
  if (clientId) {
    const frame = JSON.stringify({ type: 'chat_settled', clientId, outcome, ...(reason ? { reason } : {}), ...(msgId != null ? { msgId } : {}) });
    for (const ws of chatSenderSockets(room, roomId, user)) ws.send(frame);
    rememberChatSettle(roomId, user, frame);
    return;
  }
  if (outcome === 'sent' || reason === 'muted' || user.ws.readyState !== 1) return; // a muted old bundle hears nothing, as today
  if (!hasChatCaps(user) && (outcome === 'given_back' || CHAT_PERSONAL_LIMITS.includes(reason))) {
    sendPersonalChatLine(user, outcome === 'given_back' ? CHAT_OLD_BUNDLE_GIVEN_BACK_LINE : CHAT_REFUSED_COPY[reason]);
    return;
  }
  user.ws.send(JSON.stringify(CHAT_BLOCKED_SHOWN.has(reason) ? { type: 'chat_blocked', reason } : { type: 'chat_blocked' }));
}

// The delivery tail (spec 5.2 step 11), shared by today's path and the pipeline:
// the buffer, the audit log, the broadcast, analytics, @mention pings and the
// room save. It first checks the room and the sender are still there and the
// sender is not muted, because a message may have been held; otherwise nothing
// is delivered. `extra.entry` adds server-only fields to the buffer entry (never
// sent: chatHistoryMsg projects its fields) and `extra.audit` to the audit line.
function deliverChat(room, roomId, user, message, data, extra = {}) {
  const sender = currentChatSender(room, roomId, user);
  if (!sender) return { dropped: 'gone' };
  if (sender.muted) return { dropped: 'muted' };
  const chatTs = Date.now();
  const entry = { id: ++room.chatSeq, user: { id: sender.id, name: sender.name, color: sender.color }, message, ts: chatTs, ...(extra.entry || {}) };
  if (extra.cleanDoodle) {
    if (Array.isArray(user.doodleTimes)) user.doodleTimes.push(chatTs); // quota spent only on an accepted doodle
    entry.doodle = storeChatDoodle(roomId, extra.cleanDoodle, user.profileId || null);
  }
  // Reply-threading: the client names a target id; the SERVER derives the
  // quoted context from its own buffer (never client text), so a reply
  // can't fabricate what someone said. Unknown/expired id → plain message.
  const replyTarget = Number.isFinite(Number(data.replyToId))
    ? room.chat.find((c) => c.id === Number(data.replyToId))
    : null;
  if (replyTarget) {
    // Draw & Guess leak guard: handleGuess only inspects data.message, so
    // a reply QUOTING an old line that contains the live secret word would
    // smuggle it to the room. Drop the quote (keep the message) on a hit.
    const g = room.gameEnabled && room.game && room.game.phase === 'playing' ? room.game : null;
    const quoteLeaks = g && g.word && squishGuess(replyTarget.message).includes(squishGuess(g.word));
    if (!quoteLeaks) {
      entry.replyTo = { id: replyTarget.id, name: replyTarget.user.name, snippet: String(replyTarget.message).slice(0, 70) };
    }
  }
  // 1) capped buffer (late-joiner context + report context), persisted with the room
  room.chat.push(entry);
  if (room.chat.length > CHAT_BUFFER_MAX) room.chat.splice(0, room.chat.length - CHAT_BUFFER_MAX);
  // 2) durable append-only audit log (keeps the profileId for deletion scrubs)
  appendChatAudit(roomId, { ts: chatTs, room: roomId, userId: sender.id, profileId: sender.profileId || null, name: sender.name, message, ...(entry.doodle ? { doodle: entry.doodle } : {}), ...(extra.audit || {}) });
  broadcast(roomId, { type: 'chat', msgId: entry.id, user: entry.user, message, ts: chatTs, ...(entry.replyTo ? { replyTo: entry.replyTo } : {}), ...(entry.doodle ? { doodle: entry.doodle } : {}) });
  analyticsRecordChat(roomId, sender);
  // Ping cross-room watchers who are @mentioned here (see notifyMentions).
  notifyMentions(room, roomId, sender.name, message, chatTs);
  // ...and, in a private room, inbox items for mentioned members who are away (server/inbox.js).
  inbox.noteMentions(room, entry, sender);
  persistRoom(roomId);
  return { entry, sender };
}

// Typed text outside chat that other members read (a Draw Phone guess, a
// storybook page caption) while the gate (or the AI check) runs: it gets what a
// chat line gets before it is stored. A cool-off or the gate's refusal (contact
// details, personal information, hate words) rejects it; a public room masks
// friend codes and room codes; in the `checked` state the AI check reads it too
// (its refusal rejects it, a hand-back or a daily limit asks for another try,
// the strict filters' fallback keeps the gate's reading). The legacy word scan
// has already run. Side effects are chat's own (roomChatRefused,
// roomChatDelivered and the check service's notes): a refusal counts toward the
// cool-off, a delivered text the gate or the model reports files its report
// (urgent for self-harm and grooming), a self-harm text sends its sender the
// support note. Report lines name the source ("Draw Phone guess: ...",
// "Storybook caption: ...") so a moderator can tell them from chat.
const TYPED_TEXT_LINE = Object.freeze({ phone_guess: 'Draw Phone guess: ', storybook_caption: 'Storybook caption: ' });

// The checks themselves. Returns { shown, refused, gate, check }: `shown` the text
// to store (null: refused or ask for another try), `refused` a pipeline refusal
// outcome, `gate`/`check` the verdicts for typedTextDelivered.
async function checkTypedText(msg) {
  const { room, user, text, keys, state, via } = msg;
  const line = TYPED_TEXT_LINE[via] || '';
  let shown = null;
  let refused = null;
  let gateVerdict = null;
  let check = null;
  try {
    const publicRoom = chatPublicRoom(room);
    const out = await roomChat.gate.run({ text, forGate: text, keys });
    if (!out || out.resting) throw new Error('gate');
    const clean = out.clean || '';
    if (!out.verdict?.ok) refused = { refused: out.verdict?.error || 'other', by: 'gate', gate: out.verdict || null, clean: line + (clean || text) };
    else {
      gateVerdict = out.verdict;
      const masked = typeof out.masked === 'string' ? out.masked : clean;
      shown = publicRoom ? roomChatHooks.maskPublic(masked, room) : masked;
      if (state.mode === 'checked') {
        // The model reads the gate's clean text, the text other members receive, as room chat's does (chat focus round 5,
        // FV4-4): an invisible character the gate cleans away never hides a phrase from it.
        const result = await chatCheck.check(room, user, clean || text, { publicRoom, liveRound: false });
        if (result?.verdict === 'refuse') {
          refused = { refused: result.category || 'other', by: 'check', check: result, gate: gateVerdict, clean: line + (clean || text) };
          shown = null;
        } else if (result?.verdict === 'ok' || result?.verdict === 'report') check = result;
        else if (!result?.fallback) shown = null;
      }
    }
  } catch {
    shown = null;
    refused = null;
  }
  return { shown, refused, gate: gateVerdict, check };
}
// The pipeline's message shape, so chat's report helpers read it as they read a chat line.
const typedTextMsg = (room, roomId, user, text, state, via) => ({
  room, roomId, user, keys: roomChatHooks.senderKeys(user), clientId: null, data: {}, state, text, message: text, via,
});
// A refusal: the cool-off count (a hate refusal pauses the sender for 30 minutes,
// three contact details in ten minutes for ten), then chat's refusal reports,
// host alert and support note (personal information and contact details are
// never kept, as in chat).
function typedTextRefused(msg, outcome) {
  try {
    const category = chatRefusalCategory(outcome);
    const started = category && roomChat.coolOffs ? roomChat.coolOffs.noteRefusal(msg.keys, category) : null;
    roomChatRefused(msg, outcome);
    if (started) roomChatHooks.coolOffStarted(msg, started, outcome.refused);
  } catch (err) {
    console.error(`[chat] ${msg.via} refusal report failed: ${err?.message || err}`);
  }
}
// After the text is stored: the gate's alert and flag reports, the model's report
// verdict and the support note, as for a delivered chat line. The text is not in
// room.chat, so it joins the report's context lines as its own line.
function typedTextDelivered(msg, content, verdicts) {
  const ts = Date.now();
  const k = chatAuthorKey(msg.user.profileId);
  const entry = { user: { name: msg.user.name }, message: (TYPED_TEXT_LINE[msg.via] || '') + content, ts };
  msg.extraLine = { name: msg.user.name, message: entry.message, ts, ...(k ? { k } : {}) };
  try { roomChatDelivered(msg, entry, { gate: verdicts.gate, check: verdicts.check }); } catch (err) { console.error(`[chat] ${msg.via} report failed: ${err?.message || err}`); }
}

// A Draw Phone guess (typed text the next player reads). One guess per player is
// in flight; the round may move on meanwhile, and then the answer is dropped.
function phoneGuessRejected(room, user, reason) {
  if (currentChatSender(room, room.code, user) && user.ws.readyState === 1) {
    user.ws.send(JSON.stringify({ type: 'phone_rejected', reason }));
  }
}
async function submitPhoneGuess(room, roomId, user, key, text, state) {
  const p = room.phone;
  const round = p.round;
  p.checking = p.checking || new Set();
  if (p.checking.has(key)) return;
  if (!text) text = '(no guess)';
  const msg = typedTextMsg(room, roomId, user, text, state, 'phone_guess');
  // A paused player hears it is the pause ('paused': the studio shows the cool-off copy; an old bundle its general
  // drawing message), never that an innocent guess was unkind.
  if (roomChat.coolOffs?.coolingOff(msg.keys)) { phoneGuessRejected(room, user, 'paused'); return; }
  // A guess spends a gate run (and, checked, a model call): a few a minute is plenty.
  if (!rateOk(`phone-guess:${user.id}`, 6, 60_000)) { phoneGuessRejected(room, user, 'retry'); return; }
  p.checking.add(key);
  let verdicts;
  try { verdicts = await checkTypedText(msg); } finally { p.checking?.delete(key); }
  if (verdicts.refused) {
    typedTextRefused(msg, verdicts.refused);
    phoneGuessRejected(room, user, 'text');
    return;
  }
  if (verdicts.shown === null) { phoneGuessRejected(room, user, 'retry'); return; }
  // The round, the seat and the book are read again: they may have moved on.
  if (rooms.get(roomId) !== room || room.phone !== p || !room.phoneEnabled || p.phase !== 'guessing' || p.round !== round) return;
  if (!currentChatSender(room, roomId, user) || user.muted || p.submitted.has(key)) return;
  const seat = p.players.indexOf(key);
  if (seat < 0) return;
  const book = p.books[phoneBookForSeat(seat, p.round, p.players.length)];
  if (!book || book.pages.length !== p.round + 1) return;
  const content = verdicts.shown.trim() || '(no guess)';
  book.pages.push({ type: 'guess', by: key, byName: p.names[key] || user.name, content });
  p.submitted.add(key);
  broadcastPhone(roomId);
  checkPhoneRoundComplete(roomId);
  typedTextDelivered(msg, content, verdicts);
}

// A storybook page caption (every member reads it, and it is saved with the
// room). One caption per member is checked at a time; the page is looked up
// again after the checks (it may have been locked or removed meanwhile).
function storybookCaptionRejected(room, user, reason) {
  if (currentChatSender(room, room.code, user) && user.ws.readyState === 1) {
    user.ws.send(JSON.stringify({ type: 'storybook_rejected', reason }));
  }
}
async function submitStorybookCaption(room, roomId, user, sceneId, caption, state) {
  if (user.captionChecking) { storybookCaptionRejected(room, user, 'retry'); return; }
  const msg = typedTextMsg(room, roomId, user, caption, state, 'storybook_caption');
  if (roomChat.coolOffs?.coolingOff(msg.keys)) { storybookCaptionRejected(room, user, 'paused'); return; }
  if (!rateOk(`storybook-caption:${user.id}`, 6, 60_000)) { storybookCaptionRejected(room, user, 'retry'); return; }
  user.captionChecking = true;
  let verdicts;
  try { verdicts = await checkTypedText(msg); } finally { user.captionChecking = false; }
  if (verdicts.refused) {
    typedTextRefused(msg, verdicts.refused);
    storybookCaptionRejected(room, user, 'text');
    return;
  }
  if (verdicts.shown === null) { storybookCaptionRejected(room, user, 'retry'); return; }
  if (rooms.get(roomId) !== room || !room.storybook?.enabled || !currentChatSender(room, roomId, user) || user.muted) return;
  const page = room.storybook.pages.find((item) => item.sceneId === sceneId);
  if (!page || (page.locked && !isHost(room, user))) return;
  const content = verdicts.shown.trim().slice(0, 160);
  page.caption = content;
  broadcast(roomId, { type: 'storybook_state', storybook: storybookPayload(room) });
  persistRoom(roomId);
  if (content) typedTextDelivered(msg, content, verdicts);
}

// A message that arrived while the gate (or the AI check) runs: the early exits
// and doodle rules of today's path, then the pipeline.
function submitRoomChat(room, roomId, user, data, state) {
  const clientId = isChatClientId(data.clientId) ? data.clientId : null;
  const msg = { room, roomId, user, clientId, data, state, text: '', cleanDoodle: null };
  if (user.muted) { settleRoomChat(msg, 'refused', 'muted'); return; }
  const rawText = typeof data.message === 'string' ? data.message : '';
  const wantsDoodle = typeof data.doodle === 'string' && data.doodle.length > 0;
  if (!rawText.trim() && !wantsDoodle) { settleRoomChat(msg, 'sent'); return; } // nothing to show
  if (wantsDoodle) {
    // Doodles: raster-only, tiny, four a minute (quota spent at delivery).
    const now = Date.now();
    user.doodleTimes = (user.doodleTimes || []).filter((t) => now - t < 60_000);
    if (user.doodleTimes.length >= 4) { settleRoomChat(msg, 'refused', 'slow_down'); return; }
    msg.cleanDoodle = validateChatDoodle(data.doodle);
    if (!msg.cleanDoodle) { settleRoomChat(msg, 'refused', 'doodle'); return; }
  }
  msg.text = rawText;
  roomChat.pipeline.submit(msg);
}

// Moderator glass-room events (spec 5.7): who, what (never personal or contact
// details), and the verdict.
function chatModEvent(room, name, text, verdict, category, by) {
  if (!room.mods || !room.mods.size) return;
  const frame = JSON.stringify({ type: 'chat_check_event', name, text: text ?? null, verdict, category, by, ts: Date.now() });
  room.mods.forEach((mws) => { if (mws.readyState === 1) mws.send(frame); });
}
// A private room's hosts hear about a stopped or flagged line with a child-safe
// label only (co-hosts can be children): never the text or the category, and
// never about their own line (a host who wrote it already has their note).
function chatHostAlert(room, user, reason) {
  if (chatPublicRoom(room)) return; // public rooms have no hosts; moderators see the reports
  const frame = JSON.stringify({ type: 'mod_alert', kind: 'chat', level: 'warn', reason, author: user.name, source: 'auto' });
  room.users.forEach((u) => {
    if (u === user || (user.profileId && u.profileId === user.profileId)) return;
    if (isHost(room, u) && u.ws.readyState === 1) u.ws.send(frame);
  });
  room.modLog.unshift({ ts: Date.now(), reason, author: user.profileId || null });
  if (room.modLog.length > 100) room.modLog.length = 100;
}

// Automatic room chat reports share the friend-message budgets (D17), one report
// per kind, room and sender (server/autoReports.js).
const roomChatFileArgs = (ctx, kind, parts, urgent, lines, reason) => ({
  kind: 'chat', source: 'auto', urgent, reporterName: 'auto-mod', reason, room: ctx.room, chatContext: lines,
  chat: { ...ctx.chat, sender: { ...ctx.parties[ctx.mine] } },
});
function roomChatReportCtx(msg, chat) {
  const { room, roomId, user } = msg;
  const senderKey = chatReportSenderKey(user);
  // Budgets are per sender: the raw account id (autoReports.forget erases by it), else the guest's key.
  const pid = user.profileId ? String(user.profileId) : (msg.keys?.[0] || `sock:${user.id}`);
  // A delivered Draw Phone guess is not in room.chat: it joins the context as its own, newest line.
  const contextLines = (limit) => [...(room.chat || []).slice(-limit).map((c) => ({
    name: c.user?.name || '?', message: c.message, ts: c.ts, ...(c.k ? { k: c.k } : {}),
    ...(c.doodle ? { doodle: c.doodle, doodleImage: (chatDoodles.get(c.doodle) || {}).image || null } : {}),
  })), ...(msg.extraLine ? [{ ...msg.extraLine }] : [])].slice(-limit);
  return {
    pid, key: `chat:${roomId}`, room: roomId, mine: 0, order: [pid], names: [user.name],
    parties: [{ key: senderKey, name: user.name }], contextLines, k: chatAuthorKey(user.profileId),
    chat: { mode: msg.state?.mode === 'checked' ? 'checked' : 'filters', verdict: chat.verdict, category: chat.category, model: chat.model ?? null },
  };
}
const roomChatRefusedLine = (ctx, text) => ({ ...roomChat.reports.refusedLine(ctx, text), ...(ctx.k ? { k: ctx.k } : {}) });
// The third flag or refused contact detail from one sender in one room in a day files one signals report.
function roomChatSignal(ctx, what, refusedText = '') {
  if (refusedText) roomChat.reports.remember(ctx, refusedText);
  if (!rateOk(`chat-soft:${ctx.pid}:${ctx.room}`, 2, 86_400_000)) {
    roomChat.reports.report(ctx, 'signals', [what], false, roomChat.reports.refusedLines(ctx).map((line) => ({ ...line, ...(ctx.k ? { k: ctx.k } : {}) })));
  }
}
const gateConcern = (verdict, refusedAs = '') => (verdict?.concern || []).map(({ label, text }) => `${label} ("${text}"${refusedAs})`);

// A refusal's audit line (spec 4.4), reports, host alert and glass-room event.
// The sender's own limits and pauses write nothing.
function roomChatRefused(msg, outcome) {
  const { room, roomId, user } = msg;
  if (outcome.by !== 'gate' && outcome.by !== 'check') return;
  const base = { ts: Date.now(), room: roomId, userId: user.id, profileId: user.profileId || null, name: user.name, ...(msg.via ? { via: msg.via } : {}) };
  if (outcome.by === 'check') {
    // D15: refused personal information is never stored. The reports, host
    // alerts and events of the model's verdicts belong to the check service
    // (work breakdown steps 8 and 9).
    appendChatAudit(roomId, { ...base, message: outcome.refused === 'personal_info' ? null : msg.message, blocked: 'check', refused: { by: 'check', c: outcome.refused } });
    chatCheck.noteRefused(msg, outcome);
    return;
  }
  const v = outcome.gate || {};
  const error = outcome.refused;
  appendChatAudit(roomId, {
    ...base, message: error === 'contact_details' ? null : msg.message, blocked: 'gate',
    refused: { by: 'gate', error, ...(v.rule ? { rule: v.rule } : {}), ...(v.atOnly ? { atOnly: true } : {}), ...(v.ambiguous ? { ambiguous: true } : {}) }, ...(Array.isArray(v.terms) ? { terms: v.terms.slice(0, 6) } : {}),
  });
  const text = outcome.clean || msg.message;
  if (error === 'language') {
    chatModEvent(room, user.name, text, 'refuse', 'language', 'gate');
    if (v.report) {
      const ctx = roomChatReportCtx(msg, { verdict: 'refuse', category: 'language' });
      noteUrgentChatReport(roomChat.reports.report(ctx, 'blocked', v.terms || [], v.strong === true, [roomChatRefusedLine(ctx, text)], v.strong !== false), v.strong === true);
      chatHostAlert(room, user, `Chat message stopped (${chatHostLabel('language')})`);
    }
  } else if (error === 'contact_details') {
    chatModEvent(room, user.name, null, 'refuse', 'contact_details', 'gate');
    const ctx = roomChatReportCtx(msg, { verdict: 'refuse', category: 'contact_details' });
    // A contact detail that is also an alert phrase ("r u home alone? text me
    // 555 123 4567") files the urgent report with the refused message as its
    // last line: the moderator needs the words. Otherwise it is only a signal,
    // and the contact detail itself is not kept.
    if (v.alert) {
      noteUrgentChatReport(roomChat.reports.report(ctx, 'alert', gateConcern(v, ', refused: contact details'), true, [roomChatRefusedLine(ctx, text)], true), true);
      chatHostAlert(room, user, `Chat message stopped (${chatHostLabel('contact_details')})`);
    }
    // A bare @word that names nobody here (atOnly) is refused, but it is no signal (focus round 1, owner); nor is a truly
    // ambiguous line, an address or "come" after an ellipsis or a round mark (ambiguous: focus round 11).
    if (!v.atOnly && !v.ambiguous) roomChatSignal(ctx, `rejected ${v.rule || 'contact details'}`, '[contact details removed]');
  }
  if (isSelfHarmConcern(v)) sendPersonalChatLine(currentChatSender(room, roomId, user) || user, CHAT_SUPPORT_NOTE, { link: CHAT_SUPPORT_LINK });
  try { roomChat.reports.retry(`chat:${roomId}`); } catch { /* the retry timer tries again */ }
}

// An urgent report the gate filed (or held for later) also posts the content-free
// webhook sentence, rate-limited inside the check service (spec 5.7).
function noteUrgentChatReport(filed, urgent) {
  if (urgent && (filed === 'filed' || filed === 'held')) chatCheck.noteUrgentReport();
}

// After a delivery: the gate's alert and flag reports, and the support note.
function roomChatDelivered(msg, entry, outcome) {
  // The AI check's `report` verdict: its report, event, host alert and support note (server/chatCheck.js).
  chatCheck.noteDelivered(msg, entry, outcome);
  const v = outcome.gate;
  if (!v) return; // a doodle with no text
  const { room, roomId, user } = msg;
  if (v.alert) {
    const ctx = roomChatReportCtx(msg, { verdict: 'report', category: 'concern' });
    noteUrgentChatReport(roomChat.reports.report(ctx, 'alert', gateConcern(v), true, [], Boolean(v.strong)), true);
    chatModEvent(room, entry.user.name, entry.message, 'report', 'concern', 'gate');
    chatHostAlert(room, user, `Chat message flagged (${chatHostLabel('other')})`);
  } else if (Array.isArray(v.flags) && v.flags.length) {
    roomChatSignal(roomChatReportCtx(msg, { verdict: 'report', category: 'signals' }), `flagged ${v.flags.join(' and ')}`);
  }
  // One support note: the model's self_harm report already sent it.
  const modelSentNote = outcome.check?.verdict === 'report' && outcome.check.category === 'self_harm';
  if (isSelfHarmConcern(v) && !modelSentNote) sendPersonalChatLine(currentChatSender(room, roomId, user) || user, CHAT_SUPPORT_NOTE, { link: CHAT_SUPPORT_LINK });
  try { roomChat.reports.retry(`chat:${roomId}`); } catch { /* the retry timer tries again */ }
}

// Paint bots that left a moment ago (a Messy Bots round over, doodle bots switched off) stay mentionable as if they
// were here, first name too, for RECENT_BOT_MS (focus round 2, N3): bots never chat, so the chat buffer never learns
// their names. room.recentBots (name -> last seen, in memory only, never saved) is fed by what the bot engine
// broadcasts: bots_state lists the bots present, and cursor_leave goes out just before a bot leaves the roster.
const RECENT_BOT_MS = 10 * 60_000;
const RECENT_BOT_NAMES = 24;
function noteRoomBot(room, name, now = Date.now()) {
  if (!room || typeof name !== 'string' || !name.trim()) return;
  if (!(room.recentBots instanceof Map)) room.recentBots = new Map();
  room.recentBots.delete(name);
  room.recentBots.set(name, now);
  while (room.recentBots.size > RECENT_BOT_NAMES) room.recentBots.delete(room.recentBots.keys().next().value);
}
function noteBotBroadcast(roomId, message) {
  const type = message?.type;
  if (type !== 'bots_state' && type !== 'cursor_leave') return;
  const room = rooms.get(roomId);
  if (!room) return;
  if (type === 'bots_state') {
    if (Array.isArray(message.bots)) for (const bot of message.bots) noteRoomBot(room, bot?.name);
  } else if (room.bots instanceof Map) {
    noteRoomBot(room, room.bots.get(message.userId)?.name);
  }
}

// The pipeline's hooks into this file (server/chatPipeline.js documents each).
const roomChatHooks = {
  senderKeys: chatSenderKeys,
  // Who an @mention may name (chatMentionNames): the people here and the room's visible paint bots (room bots and
  // Messy Bots players alike live in room.bots, "Pip the bot") with the bots that left in the last RECENT_BOT_MS, the
  // first word of each multi-word name among them, and the names the room has seen (earlier chat authors, the
  // inbox's away members).
  roomNames: (room) => {
    const present = [];
    const now = Date.now();
    for (const u of room.users.values()) present.push(u.name);
    if (room.bots instanceof Map) for (const bot of room.bots.values()) { present.push(bot.name); noteRoomBot(room, bot.name, now); }
    if (room.recentBots instanceof Map) for (const [name, at] of room.recentBots) if (now - at <= RECENT_BOT_MS) present.push(name);
    const seen = [];
    for (const c of room.chat || []) if (!c.system && c.user) seen.push(c.user.name);
    for (const name of inbox.awayNames(room.code)) seen.push(name); // away members (the inbox)
    return chatMentionNames({ present, seen });
  },
  isPublic: chatPublicRoom,
  maskPublic: (text, room) => (chatPublicRoom(room) ? maskPrivateCodes(maskGiftCodesWhileLive(ACCOUNTS_CONFIGURED ? maskFriendCodes(text) : text), privateRoomCodes) : text),
  liveRound: (room) => Boolean(room.gameEnabled && room.game && room.game.phase === 'playing'),
  // Draw & Guess: a message that is (or contains) the secret word is a guess,
  // scored at once and never shown; a doodle from someone who knows the word is
  // swallowed too (it could DRAW the word).
  intercept: (msg, text) => {
    const sender = currentChatSender(msg.room, msg.roomId, msg.user);
    if (!sender) return 'gone';
    const { room, roomId } = msg;
    if (!(room.gameEnabled && room.game && room.game.phase === 'playing')) return null;
    const outcome = handleGuess(room, roomId, sender, text || '');
    if (outcome === 'correct') return 'correct';
    if (outcome !== 'spoiler' && !(msg.cleanDoodle && (sender.id === room.game.drawerId || room.game.guessed.has(gameKey(sender))))) return null;
    if (sender.ws.readyState === 1) sender.ws.send(JSON.stringify({ type: 'game_spoiler' }));
    return 'spoiler';
  },
  // The flood guard, as today: 8 per 10 s per socket, 20 in a live round.
  flood: (msg) => {
    const { room, user } = msg;
    const now = Date.now();
    const cap = room.gameEnabled && room.game && room.game.phase === 'playing' ? 20 : 8;
    user.chatTimes = (user.chatTimes || []).filter((t) => now - t < 10_000);
    if (user.chatTimes.length >= cap) return false;
    user.chatTimes.push(now);
    return true;
  },
  // The AI check (server/chatCheck.js), asked only in the `checked` state.
  check: (room, user, text, info) => chatCheck.check(room, user, text, info),
  deliver: (msg, text, outcome) => {
    const k = chatAuthorKey(msg.user.profileId);
    const unchecked = outcome.unchecked || null;
    const done = deliverChat(msg.room, msg.roomId, msg.user, text, msg.data, {
      cleanDoodle: msg.cleanDoodle,
      entry: { ...(k ? { k } : {}), ...(unchecked ? { unchecked } : {}) },
      audit: unchecked ? { unchecked } : chatCheckAuditField(outcome.check),
    });
    if (done.entry && unchecked) chatCheck.noteUnchecked();
    return done;
  },
  settle: settleRoomChat,
  refused: roomChatRefused,
  delivered: roomChatDelivered,
  coolOffStarted: (msg, started, reason) => chatHostAlert(msg.room, msg.user, chatPausedReason(msg.user.name, reason)),
};

// Created only while the gate runs: the pool starts its worker on creation.
const roomChat = { gate: null, coolOffs: null, pipeline: null, reports: null };
if (CHAT_GATE_ON) {
  roomChat.coolOffs = createChatCoolOffs();
  // A line that hangs the gate worker pauses its sender for 10 minutes, so the
  // same crafted input cannot stall every room's chat again (spec 5.3).
  roomChat.gate = createChatGate({ onHang: (keys) => roomChat.coolOffs.start(keys, CHAT_COOL_OFF_MS, 'hang'), log: console });
  roomChat.reports = createAutoReports({
    now: Date.now, fileReport, updateReport, label: 'room chat', fileArgs: roomChatFileArgs,
    warn: (kind, scope, outcome) => {
      if (!rateOk(`chat-auto-warn:${kind}:${scope}`, 1, HOUR_MS)) return;
      console.warn(`[chat] automatic report budget reached (${kind}, ${scope}); ${outcome === 'reserve' ? 'strong reports use the reserve' : 'held reports are filed by the next message in that room or the retry'}`);
    },
  });
  setInterval(() => { try { roomChat.reports.retry(); } catch { /* next time */ } }, HELD_REPORT_RETRY_MS).unref();
  roomChat.pipeline = createChatPipeline({ gate: roomChat.gate, coolOffs: roomChat.coolOffs, rateOk, hooks: roomChatHooks, log: console });
  setTimeout(() => { scanPrivateRoomCodes().catch(() => {}); }, 0).unref();
}

// The AI check of every typed message in every room (chat spec 5.4 to 5.8), on
// whenever CHAT_CHECK_OPENROUTER_API_KEY is set. Created in every state:
// construction does no I/O and starts no timer, `legacy` never calls it, and an
// account's ledger row can still be erased after an operator removed the key.
// Under NODE_ENV=test its clock can be moved by an admin route (the breaker and
// the day share are minutes and hours long); never in any other environment.
let chatCheckClockOffset = 0;
const CHAT_CHECK_TEST_CLOCK = process.env.NODE_ENV === 'test';
const chatCheck = createChatCheck({
  dataDir: DATA_DIR, env: process.env, isHost,
  coolOffs: roomChat.coolOffs, senderKeys: chatSenderKeys, liveRound: roomChatHooks.liveRound,
  reports: roomChat.reports, reportCtx: roomChatReportCtx, refusedLine: roomChatRefusedLine,
  modEvent: chatModEvent, hostAlert: chatHostAlert,
  supportNote: (msg) => sendPersonalChatLine(currentChatSender(msg.room, msg.roomId, msg.user) || msg.user, CHAT_SUPPORT_NOTE, { link: CHAT_SUPPORT_LINK }),
  rooms, rateOk, adminGuard, gateStats: () => roomChat.gate?.stats() ?? null,
  ...(CHAT_CHECK_TEST_CLOCK ? { now: () => Date.now() + chatCheckClockOffset } : {}),
  log: console,
});
if (chatCheck.gateOn !== CHAT_GATE_ON) console.error('[chat-check] the gate flag and the check service disagree; check CHAT_CHECK_OPENROUTER_API_KEY');
// GET /api/admin/chat-check, POST /api/admin/chat-check/try and .../cooloff/lift.
chatCheck.registerRoutes(app);
if (CHAT_CHECK_TEST_CLOCK) {
  app.post('/api/admin/chat-check/test-clock', (req, res) => {
    if (!adminGuard(req, res)) return undefined;
    const at = Number(req.body?.at);
    const advance = Number(req.body?.advanceMs);
    if (Number.isFinite(at)) chatCheckClockOffset = at - Date.now();
    else if (Number.isFinite(advance)) chatCheckClockOffset += advance;
    return res.json({ now: Date.now() + chatCheckClockOffset, state: chatCheck.state() });
  });
}
for (const line of chatCheck.bootLines(roomChat.gate?.stats().mode || 'worker')) console.log(line);

// Legal holds (chat spec D19, 4.7): a moderator preserves a report, with copies of
// its evidence and doodle images, outside account erasure; a daily sweep deletes
// expired holds. Routes: POST /api/admin/reports/:id/preserve, GET and PATCH
// /api/admin/legal-holds (adminGuard only).
const legalHolds = createLegalHolds(DATA_DIR, {
  evidenceDir: EVIDENCE_DIR,
  doodleImage: (id) => chatDoodles.get(id)?.image || null,
  accountKeys: (id) => [`pb:${id}`, `pb:${sanitizeKey(id)}`],
  authorKey: chatAuthorKey,
  log: console,
});
registerLegalHolds(app, { holds: legalHolds, adminGuard, findReport: (id) => reports.find((r) => r.id === id) || null, log: console });
// The inbox's reads of live state (chat spec 5.10). Nothing here sends content to
// anyone but the reader: inbox_hint carries no fields.
function sendInboxHint(profileId) {
  const pid = String(profileId);
  const frame = JSON.stringify({ type: 'inbox_hint' });
  for (const room of rooms.values()) {
    for (const u of room.users.values()) if (u.profileId && String(u.profileId) === pid && u.ws.readyState === 1) u.ws.send(frame);
  }
}
// Friends with unread friend messages, or null while friend messages are off.
function inboxMessageThreads(pid) {
  if (!FRIEND_MESSAGES_ENABLED) return null;
  const me = friendDirectory.profileOf(pid);
  if (!me || me.messagesOff) return null;
  return friendDirectory.friendsOf(pid, (id) => accountBlocked(id)).map((friend) => {
    const meta = /^[A-HJ-NP-Z2-9]{8}$/.test(String(friend.roomCode || '')) ? messageStore.meta(friend.roomCode, pid, [pid, friend.id]) : null;
    if (!meta?.unread) return null;
    const preview = meta.lastKind === 'invite' ? (meta.lastMine ? 'You sent a draw invite' : 'Invited you to draw') : String(meta.preview || '');
    return { code: friend.code, name: friend.name, unread: meta.unread, preview };
  }).filter(Boolean);
}
// The mentioned line while it is in the room's recent chat (erased lines read
// "[deleted]" and are hidden), never for a reader kicked from the room.
function inboxMentionLine(code, msgId, pid) {
  const room = rooms.get(code);
  if (!room || !Number.isSafeInteger(msgId)) return null;
  const kicked = room.kickedProfiles?.get(pid);
  if (kicked && kicked > Date.now()) return null;
  const line = (room.chat || []).find((c) => c.id === msgId);
  if (!line || line.system || typeof line.message !== 'string' || line.message === '[deleted]') return null;
  return line.message.slice(0, 300);
}
// An invitation names a room the inviter is in right now (never a solo practice room).
function inboxInviteRoom(pid, code) {
  const room = rooms.get(code);
  if (!room || ![...room.users.values()].some((u) => u.profileId && String(u.profileId) === pid)) return { error: 'not_in_room' };
  if (room.botPrefs?.soloKey) return { error: 'solo_room' };
  return { title: room.title || null };
}
// A mention reported from the inbox: a `kind: 'chat'` user report with the room's
// chat up to the mentioned line. The sender key is known only while they are in the room.
function inboxReportMention(pid, item, reporterName) {
  const room = rooms.get(item.room);
  const lines = room?.chat || [];
  const at = lines.findIndex((c) => c.id === item.msgId);
  const chatContext = (at >= 0 ? lines.slice(Math.max(0, at - 19), at + 1) : []).filter((c) => !c.system && c.user).map((c) => ({
    name: c.user.name, message: c.message, ts: c.ts, ...(c.k ? { k: c.k } : {}),
    ...(c.doodle ? { doodle: c.doodle, doodleImage: chatDoodles.get(c.doodle)?.image || null } : {}),
  }));
  const author = at >= 0 && room ? [...room.users.values()].find((u) => u.id === lines[at].user?.id) : null;
  const key = author?.profileId ? `pb:${sanitizeKey(author.profileId)}` : author?.deviceKey ? `dev:${author.deviceKey}` : null;
  return fileReport({
    kind: 'chat', source: 'user', room: item.room, reporterName: reporterName || 'inbox',
    reason: '[inbox] a mention reported from the inbox', chatContext,
    chat: { mode: null, verdict: null, category: 'mention', model: null, sender: { key, name: item.fromName || 'someone' } },
  });
}
// The inbox routes (chat spec 4.3): /api/inbox, 503 inbox_disabled unless accounts
// are configured and INBOX_ENABLED=true.
registerInbox(app, {
  inbox, configured: ACCOUNTS_CONFIGURED, enabled: INBOX_ENABLED, friends: friendDirectory,
  identity: (req) => verifyAccessToken(bearerToken(req)), ip: clientIp, isBlocked: accountBlocked, rateOk,
  messageThreads: inboxMessageThreads, roomTitle: (code) => rooms.get(code)?.title || null,
  mentionLine: inboxMentionLine, inviteRoom: inboxInviteRoom, reportMention: inboxReportMention, log: console,
});
setTimeout(() => {
  legalHolds.sweep().catch(() => {});
  setInterval(() => { legalHolds.sweep().catch(() => {}); }, 86_400_000).unref();
}, 90_000).unref();

// Report snapshots with room chat in them (kind 'chat' and legacy room reports)
// are emptied 90 days after the report, like friend-message reports (spec 4.7).
// Its own daily sweep: room reports exist with accounts unconfigured too.
const CHAT_REPORT_SNAPSHOT_MS = 90 * 86_400_000;
function expireRoomReportSnapshots() {
  try { if (expireChatReports(reports, Date.now() - CHAT_REPORT_SNAPSHOT_MS) > 0) persistReports(); } catch { /* next sweep */ }
}
setTimeout(() => {
  expireRoomReportSnapshots();
  setInterval(expireRoomReportSnapshots, 86_400_000).unref();
}, 60_000).unref();

// ---- Room moderation actions, shared by hosts and admin watchers ------------
// One implementation per action so a host's Clear and an admin's Wipe can never
// drift apart. `actor` is a member ({ id, name, user }) or MOD_ACTOR, the
// room-facing identity a watching admin acts under. A watcher never appears as
// themselves: the room sees "a moderator", which is what it is.
const MOD_ACTOR = { id: 'admin', name: 'a moderator', user: null };

// A member acting in their own room: their id is the broadcast sender-exclusion
// key AND the analytics "user"; `user` doubles as the audit-log name.
function memberActor(id, user) {
  return { id, name: user.name, user };
}

function noteMod(room, action, actor, detail) {
  room.modLog.unshift({
    ts: Date.now(),
    action,
    by: actor.id === MOD_ACTOR.id ? 'admin' : 'host',
    ...(actor.user ? { who: actor.user.name } : {}),
    ...(detail ? { detail } : {}),
  });
  if (room.modLog.length > 100) room.modLog.length = 100;
}

// Wipe the shared mural, or ONE frame in an animation room. Keeps a backup so
// the room can undo, drops the coloring sheet on a full wipe, and re-broadcasts
// the blank canvas to members (and watchers).
function moderateClear(room, actor, frameId = null) {
  const roomId = room.code;
  const except = actor.user ? actor.id : null;
  if (room.animationEnabled && frameId && room.frames.some((f) => f.id === frameId)) {
    const belongs = (op) => opFrameId(room, op) === frameId;
    room.lastCleared = room.history.filter(belongs);
    room.lastClearedFrameId = frameId;
    room.lastClearedSheet = null;
    room.history = room.history.filter((op) => !belongs(op));
    invalidateRoomSnapshot(room);
    room.frameOpCounts.set(frameId, 0);
    analyticsRecordClear(roomId, actor.user || null, actor.user ? 'user' : 'admin');
    broadcast(roomId, { type: 'clear', userId: actor.id, name: actor.name, frameId }, except);
    noteMod(room, 'clear_frame', actor, frameId);
    persistRoom(roomId);
    return true;
  }
  return wipeMural(room, actor, { except });
}

// The full-mural wipe every path shares, a host's Clear, a room's countdown
// or vote, a moderator's reset, so they can never drift apart. Keeps a backup
// for undo; `undoable` says whether MEMBERS may "Bring it back" (a moderator's
// Undo always can). `resetChat` also empties the room's chat for everyone (the
// durable .chatlog audit trail is never touched).
function wipeMural(room, actor, { except = null, undoable = true, resetChat = false, message = {}, nextSheet = null, note = 'clear', detail = null } = {}) {
  const roomId = room.code;
  cancelWipeRequest(room, 'cleared');
  room.lastCleared = room.history;
  room.lastClearedFrameId = null;
  room.lastClearedSheet = room.sheetId; // undo brings the sheet back too
  room.lastClearedChat = null;
  room.clearUndoable = undoable;
  room.history = [];
  invalidateRoomSnapshot(room);
  recountFrameOps(room);
  analyticsRecordClear(roomId, actor.user || null, actor.user ? 'user' : 'admin');
  broadcast(roomId, { type: 'clear', userId: actor.id, name: actor.name, ...message }, except);
  // A full clear blanks the canvas completely, drop the coloring sheet too
  // (it would otherwise reload for everyone on every visit), unless the wipe
  // was for a fresh sheet. Echoed to the clearer as well, hence no sender
  // exclusion.
  if ((room.sheetId || null) !== nextSheet) {
    room.sheetId = nextSheet;
    broadcast(roomId, { type: 'sheet', sheetId: nextSheet });
  }
  if (resetChat) {
    room.lastClearedChat = room.chat.length ? room.chat : null; // for the moderator's Undo
    room.chat = [];
    // Every chat surface (studio, homepage tile, RoomWatch) treats
    // chat_history as REPLACE, so an empty one empties them all.
    broadcast(roomId, { type: 'chat_history', messages: [] });
  }
  noteMod(room, note, actor, detail);
  persistRoom(roomId);
  return true;
}

// A moderator's Wipe is a RESET: the room comes back as if brand new, no
// mural, no sheet, no chat, a fresh 3-day clock, and nobody in the room can
// "Bring it back". Only the moderator's own Undo (RoomWatch) restores it.
function moderateResetRoom(room, actor = MOD_ACTOR) {
  const roomId = room.code;
  if (wipesOnCycle(room, roomId)) {
    room.wipeAt = Date.now() + ROOM_WIPE_MS;
    if (room.keepVotes) room.keepVotes.clear();
  }
  wipeMural(room, actor, { undoable: false, resetChat: true, message: { modReset: true }, note: 'reset' });
  broadcastWipeState(roomId);
  return true;
}

// Put back the most recently cleared mural/frame AND any sheet that wipe removed.
function moderateUndoClear(room, actor) {
  const roomId = room.code;
  if (!((room.lastCleared && room.lastCleared.length) || room.lastClearedSheet || room.lastClearedChat)) return false;
  // A moderator's reset took the chat too: put the old conversation back in
  // front of anything said since.
  if (room.lastClearedChat) {
    room.chat = room.lastClearedChat.concat(room.chat).slice(-CHAT_BUFFER_MAX);
    room.lastClearedChat = null;
    broadcast(roomId, chatHistoryMsg(room));
  }
  if (room.lastCleared && room.lastCleared.length) {
    if (room.lastClearedFrameId) {
      // Per-frame restore: merge the backup in and re-sort by opId so replay
      // order stays globally monotonic.
      if (room.frames.some((f) => f.id === room.lastClearedFrameId)) {
        const back = clearedFillsThatFit(room, room.lastClearedFrameId, room.lastCleared);
        room.history = room.history.concat(back.ops).sort((a, b) => (a.opId || 0) - (b.opId || 0));
        if (back.dropped.length) {
          for (const op of back.dropped) {
            room.hiddenOpIds.delete(op.opId);
            room.hiddenWith?.delete(op.opId);
          }
          room.hiddenGen = (room.hiddenGen || 0) + 1;
          const notice = `${back.dropped.length === 1 ? 'One fill' : `${back.dropped.length} fills`} stayed cleared: this frame has as many fills as it can hold.`;
          if (actor.user?.ws?.readyState === 1) actor.user.ws.send(JSON.stringify({ type: 'layer_denied', reason: notice }));
        }
      }
      room.lastClearedFrameId = null;
    } else {
      // Full-mural restore: drop ops for frames deleted after the clear (they'd
      // be zombie ops nothing can render or moderate away).
      const live = new Set(room.frames.map((f) => f.id));
      room.history = room.lastCleared.filter((op) => live.has(opFrameId(room, op)));
    }
    recountFrameOps(room);
    invalidateRoomSnapshot(room); // restored content ≠ the baked snapshot
    if (room.animationEnabled) {
      // Scene-paged clients can't take a whole-movie history frame, each
      // refetches its own active scene instead.
      broadcast(roomId, { type: 'resync', restored: true });
    } else {
      broadcast(roomId, { type: 'history', ops: visibleHistory(room), frames: room.frames, restored: true });
    }
  }
  room.lastCleared = null;
  if (room.lastClearedSheet) {
    room.sheetId = room.lastClearedSheet;
    room.lastClearedSheet = null;
    if (!refreshSharedColoringAccess(room)) {
      broadcast(roomId, { type: 'sheet', sheetId: visibleRoomSheet(room) });
    }
  }
  noteMod(room, 'undo_clear', actor);
  persistRoom(roomId);
  return true;
}

function normalizeOpIds(opIds) {
  return Array.from(new Set((Array.isArray(opIds) ? opIds : []).map((n) => Number(n)).filter((n) => Number.isFinite(n))));
}

// Reversible hide: the ops stay in history but drop out of replay.
function moderateHideOps(room, actor, opIds) {
  roomBots?.noteModerated(room, opIds); // a bot's stroke was hidden: the bots rest for a while
  // Only ops that are in the room are marked. Hiding an op of a Messy Bots
  // round ends the round, which takes its ops out of the history; and an id
  // that is gone is handed out again after the room is next loaded, where a
  // leftover mark would hide somebody's new stroke.
  const present = splitBotOps(room, normalizeOpIds(opIds));
  const ids = [...present.people, ...present.bots];
  if (!ids.length) return 0;
  hideOpsAndTheirFills(room, ids);
  room.hiddenGen = (room.hiddenGen || 0) + 1;
  invalidateRoomSnapshot(room); // the baked pixels may include now-hidden ops
  if (room.animationEnabled) broadcast(room.code, { type: 'resync' });
  else broadcast(room.code, { type: 'history', ops: visibleHistory(room), frames: room.frames });
  noteMod(room, 'hide', actor, `${ids.length} op${ids.length === 1 ? '' : 's'}`);
  persistRoom(room.code);
  return ids.length;
}

function moderateRestoreOps(room, actor, opIds) {
  const ids = normalizeOpIds(opIds);
  if (!ids.length) return 0;
  restoreOpsAndTheirFills(room, ids);
  room.hiddenGen = (room.hiddenGen || 0) + 1;
  invalidateRoomSnapshot(room); // restored ops change the baked pixels
  if (room.animationEnabled) broadcast(room.code, { type: 'resync', restored: true });
  else broadcast(room.code, { type: 'history', ops: visibleHistory(room), frames: room.frames, restored: true });
  noteMod(room, 'restore', actor, `${ids.length} op${ids.length === 1 ? '' : 's'}`);
  persistRoom(room.code);
  return ids.length;
}

// Permanent removal, the op leaves history entirely.
function moderateRemoveOps(room, actor, opIds) {
  roomBots?.noteModerated(room, opIds); // before the removal, while the ops can still be looked up
  const ids = new Set(normalizeOpIds(opIds));
  if (!ids.size) return 0;
  // Fills that lean on a removed op go too (server/fillDeps.js): a visible op
  // takes every later fill poured against it; a hidden one takes the fills
  // that were hidden with it (fills made while it was hidden never saw it).
  const visibleGone = new Set([...ids].filter((opId) => !room.hiddenOpIds.has(opId)));
  if (visibleGone.size) {
    for (const fillId of fillDependents([room.history], (op) => visibleGone.has(op.opId), opLayerKeyFn(room)).keys()) ids.add(fillId);
  }
  for (const [fillId, roots] of room.hiddenWith || []) {
    if ([...roots].some((root) => ids.has(root))) ids.add(fillId);
  }
  room.history = room.history.filter((op) => !ids.has(op.opId));
  ids.forEach((opId) => { room.hiddenOpIds.delete(opId); room.hiddenWith?.delete(opId); });
  room.hiddenGen = (room.hiddenGen || 0) + 1;
  recountFrameOps(room);
  invalidateRoomSnapshot(room); // removed ops are gone from the baked pixels
  if (room.animationEnabled) broadcast(room.code, { type: 'resync' });
  else broadcast(room.code, { type: 'history', ops: visibleHistory(room), frames: room.frames });
  noteMod(room, 'remove', actor, `${ids.size} op${ids.size === 1 ? '' : 's'}`);
  persistRoom(room.code);
  return ids.size;
}

function moderateKick(room, actor, targetId, allowHost = false) {
  // "Removing" a paint bot sends every bot in the room home (a bot is never in room.users).
  if (roomBots?.isBot(targetId)) {
    noteMod(room, 'bots_home', actor);
    return roomBots.sendHome(room, actor.name);
  }
  const target = room.users.get(targetId);
  if (!target || target.id === actor.id) return false;
  if (!allowHost && isHost(room, target)) return false; // hosts don't kick hosts
  // Short ban so a signed-in kicked user can't immediately reconnect.
  if (target.profileId) room.kickedProfiles.set(target.profileId, Date.now() + KICK_BAN_MS);
  if (target.ws.readyState === 1) {
    target.ws.send(JSON.stringify({ type: 'kicked', by: actor.name }));
    target.ws.close(1008, 'kicked');
    // The close handler removes them + broadcasts userLeft.
  }
  noteMod(room, 'kick', actor, target.name);
  return true;
}

function moderateMute(room, actor, targetId, muted, allowHost = false) {
  const target = room.users.get(targetId);
  if (!target) return false;
  if (!allowHost && isHost(room, target)) return false;
  target.muted = muted;
  // Bind the mute to the signed-in identity so it survives a reconnect.
  if (target.profileId) {
    if (muted) room.mutedProfileIds.add(target.profileId);
    else room.mutedProfileIds.delete(target.profileId);
    persistRoom(room.code);
  }
  if (target.ws.readyState === 1) {
    target.ws.send(JSON.stringify({ type: 'muted', muted: target.muted }));
  }
  broadcast(room.code, { type: 'userList', users: userListOf(room) });
  noteMod(room, muted ? 'mute' : 'unmute', actor, target.name);
  return true;
}

function moderateLock(room, actor, locked) {
  room.locked = locked;
  broadcast(room.code, { type: 'room_state', locked: room.locked, by: actor.name });
  noteMod(room, locked ? 'lock' : 'unlock', actor);
  persistRoom(room.code);
  return true;
}

// Constant-time admin-key check, shared by the HTTP guard and the WebSocket
// moderator-watch handshake (which receives the key in a first frame, never a
// URL). Returns false for anything that isn't an exact match.
function adminKeyMatches(key) {
  if (!key || typeof ADMIN_KEY !== 'string' || !ADMIN_KEY) return false;
  const a = Buffer.from(String(key));
  const b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Two-factor admin sessions (server/adminAuth.js). Once .admin-totp.json is
// enrolled, the raw key alone opens nothing: the console signs in with key +
// authenticator code and carries the issued session token in x-admin-key.
// Unenrolled (dev checkout, test harness) keeps accepting the raw key.
const adminAuth = createAdminAuth({ dataDir: DATA_DIR, keyEpoch: () => ADMIN_KEY });
const ADMIN_DEVICE_COOKIE = 'drawesome_admin_device';
const ADMIN_GRANT_COOKIE = 'drawesome_admin_authorization';
function adminCookies(req) {
  const cookies = {};
  for (const item of String(req.headers.cookie || '').split(';')) {
    const at = item.indexOf('=');
    if (at > 0) cookies[item.slice(0, at).trim()] = item.slice(at + 1).trim();
  }
  return { deviceToken: cookies[ADMIN_DEVICE_COOKIE], authorizationToken: cookies[ADMIN_GRANT_COOKIE] };
}
function adminSameOrigin(req, res, { allowKeyOnly = false, allowHeaderOnly = false } = {}) {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('origin');
  const site = req.get('sec-fetch-site');
  const cookies = adminCookies(req);
  // Non-browser raw-key harnesses are retained, but never for cookie resume.
  if (!origin && !cookies.deviceToken && !cookies.authorizationToken && !site) {
    if (allowKeyOnly && req.body?.key) return true;
    if (allowHeaderOnly && adminCredentialValid(req.get('x-admin-key'))) return true;
  }
  try {
    const url = new URL(origin);
    const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    if (url.origin === origin && url.host === req.get('host') && (url.protocol === 'https:' || (process.env.NODE_ENV !== 'production' && loopback && url.protocol === 'http:')) && (!site || site === 'same-origin')) return true;
  } catch { /* missing or malformed origin */ }
  res.status(403).json({ error: 'same_origin_required' });
  return false;
}
function setAdminCookie(req, res, name, token, expiresAt) {
  const devLoopback = process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(req.hostname);
  res.cookie(name, token || '', { httpOnly: true, sameSite: 'strict', secure: !devLoopback, path: '/', expires: new Date(token ? expiresAt : 0) });
}
function adminCredentialValid(value) {
  if (!value || typeof value !== 'string') return false;
  if (adminAuth.sessionValid(value)) return true;
  return !adminAuth.enrolled() && adminKeyMatches(value);
}

function isAdmin(req) {
  // Header only, never a query param, which would land the key in proxy/CDN
  // access logs and browser history (same leak class as tokens in WS URLs).
  return adminCredentialValid(req.get('x-admin-key'));
}
function adminGuard(req, res) {
  res.set('Cache-Control', 'no-store');
  if (!isAdmin(req)) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return true;
}

// Anyone can file a report (no auth), that's the point. But the queue is a
// bounded store, so rate-limit per IP so a flooder can't push real reports out
// the end of it. The cap is loose enough for a kid legitimately reporting a
// pile-on (12 per 10 minutes).
app.post('/api/report', (req, res) => {
  const { room, reason, reporterName } = req.body || {};
  if (!room) {
    return res.status(400).json({ error: 'room required' });
  }
  if (!rateOk(`report:${clientIp(req)}`, 12, 10 * 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  // A room showing an AI coloring page: name the page for the moderator and
  // file it urgent (keywords can't see inside a picture). The reporter's own
  // words are cut first so the 300-character report cap never cuts them.
  const live = rooms.get(String(room).toUpperCase().slice(0, 16));
  const shown = live ? visibleRoomSheet(live) : null;
  const aiPage = typeof shown === 'string' && shown.startsWith('ai_') ? shown : null;
  const report = aiPage
    ? fileReport({ room, reason: `[AI coloring page ${aiPage}] ` + String(reason || '').slice(0, 253), reporterName, source: 'user', urgent: true })
    : fileReport({ room, reason, reporterName, source: 'user' });
  // Give the reporter a real receipt so a kid knows it went through.
  res.json({ ok: true, received: true, urgent: !!report.urgent });
});

// Erasure: scrub a user's chat from the durable audit logs (COPPA/GDPR "delete
// my data"). Called by the client during account deletion while the token is
// still valid. Redacts by the opaque profileId, the only stable identifier the
// audit log keeps, replacing name + message with '[deleted]'.
// Account erasure in every live room: the account's tapback keys, its featured
// credit, and its chat lines (redactRoomChatAuthor) in the room's buffer and in
// the copy a moderator reset keeps for Undo (room.lastClearedChat), so an Undo
// after the deletion cannot bring the name, words or author key back. Lines
// written from a live socket of this profile are matched by session id too.
// Idempotent; returns how many chat lines changed.
function scrubLiveRoomChat(pid) {
  scrubChatSettles(pid); // memory only, no text; gone with the account
  let scrubbed = 0;
  const reactKey = `pb_${pid}`;
  for (const room of rooms.values()) {
    const sessionIds = new Set(
      Array.from(room.users.values()).filter((u) => u.profileId === pid).map((u) => u.id),
    );
    let roomTouched = false;
    if (room.featuredContributors?.delete(pid)) roomTouched = true;
    for (const list of [room.chat, room.lastClearedChat]) {
      for (const c of Array.isArray(list) ? list : []) {
        if (!c?.reactions) continue;
        for (const [emoji, keys] of Object.entries(c.reactions)) {
          const at = keys.indexOf(reactKey);
          if (at >= 0) {
            keys.splice(at, 1);
            if (!keys.length) delete c.reactions[emoji];
            roomTouched = true;
          }
        }
      }
    }
    const onDoodle = (id) => chatDoodles.delete(id);
    const redacted = redactRoomChatAuthor(room.chat, pid, { sessionIds, onDoodle })
      + redactRoomChatAuthor(room.lastClearedChat, pid, { sessionIds, onDoodle });
    if (redacted) { roomTouched = true; scrubbed += redacted; }
    if (roomTouched) persistRoom(room.code);
  }
  return scrubbed;
}

app.post('/api/account/scrub-chat', async (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const identity = token ? await verifyAccessToken(token, { forErasure: true }) : null;
  if (!identity || !identity.profileId) return res.status(401).json({ error: 'unauthorized' });
  const pid = identity.profileId;
  // This is a once-per-account action that synchronously rereads and rewrites
  // EVERY chat log and sweeps every live room and wall post. Unthrottled, one
  // free account in a loop stalls the event loop, i.e. every live canvas.
  if (!rateOk(`scrub:${pid}`, 3, 60 * 60_000) || !rateOk(`scrub-ip:${clientIp(req)}`, 6, 60 * 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  try { contactInbox.scrubEmail(identity.verifiedEmail); }
  catch { return res.status(503).json({ error: 'contact_erasure_failed' }); }
  // Email: the account's sends, its welcome mark and its row in the known accounts (server/email.js).
  let emailScrubbed;
  try { emailScrubbed = emailService.scrub(pid, identity.verifiedEmail); }
  catch { return res.status(503).json({ error: 'email_erasure_failed' }); }
  // Friend messages: every thread this account is in, and its name and account
  // key in any reported-conversation snapshot. Before the friends row goes, so a
  // failure leaves the friendship exactly as it was.
  try {
    messageStore.scrub(pid);
    messageRoutes.forget(pid); // stamps, refused lines and held automatic reports kept in memory
    scrubMessageReports(reports, pid);
    // Room chat reports: the sender key and every line this account wrote (chat spec 5.8).
    roomChat.reports?.forget(pid);
    roomChat.coolOffs?.scrub([`pb:${sanitizeKey(pid)}`]);
    scrubChatReports(reports, pid, `pb:${sanitizeKey(pid)}`);
    // Written every time, not only when something changed: after a failed write the
    // change is already in memory, and a retry must still put it on disk.
    if (!persistReports()) throw new Error('reports');
  } catch { return res.status(503).json({ error: 'messages_erasure_failed' }); }
  // The chat check's ledger row (hashed id, daily counts) and the account's chat
  // cool-offs; the store throws when the row may remain (chat spec 5.8).
  try { chatCheck.scrub(pid); }
  catch { return res.status(503).json({ error: 'chat_check_erasure_failed' }); }
  // Legal holds are never erased (2258A(h), GDPR Art. 17(3)); only their number is logged.
  try {
    const held = await legalHolds.countFor(pid);
    if (held) console.log(`[legal-holds] an account deletion left ${held} legal hold(s) that mention the account in place`);
  } catch { /* a count only */ }
  try { friendDirectory.scrub(pid); }
  catch { return res.status(503).json({ error: 'friends_erasure_failed' }); }
  // The inbox, after the friends row (no new invitation can arrive): the account's own
  // file, its away rows, and its name in other people's items (chat spec 5.8).
  try { await inbox.scrub(pid); }
  catch { return res.status(503).json({ error: 'inbox_erasure_failed' }); }
  refreshStudioProfiles(pid); // the handles left the directory; live studio profiles drop them now
  // Resolve related sources BEFORE analytics/ACL erasure. Frozen metadata
  // also retains capture-time provenance, independent of later log retention.
  let featuredScrubbed;
  try {
    const related = new Set(computeMyRooms(pid).map((room) => room.code));
    // Every room in the account's own visit list, and every room analytics
    // still credits it with, so the move of the list out of analytics never
    // narrows what this erasure reaches.
    for (const [code] of recentRooms.list(pid)) related.add(code);
    for (const code of boards.ownedRooms(pid)) related.add(code); // the list above stops at 30
    for (const code of Object.keys(analytics.users[`pb:${pid}`]?.rooms || {})) related.add(code);
    for (const [code, room] of rooms) if (room.ownerProfileId === pid || (room.painters || []).includes(pid) || room.featuredContributors?.has(pid)) related.add(code);
    featuredScrubbed = featuredRooms.scrubProfile(pid, related);
  } catch { return res.status(503).json({ error: 'featured_erasure_failed' }); }
  let scrubbed = 0;
  // 1) durable audit logs
  let files = [];
  try { files = readdirSync(CHAT_LOG_DIR).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
  for (const f of files) {
    const path = join(CHAT_LOG_DIR, f);
    let lines;
    try { lines = readFileSync(path, 'utf8').split('\n'); } catch { continue; }
    let changed = false;
    const out = lines.map((line) => {
      if (!line.trim()) return line;
      let e;
      try { e = JSON.parse(line); } catch { return line; }
      if (e && e.profileId === pid && e.message !== '[deleted]') {
        e.name = '[deleted]';
        e.message = '[deleted]';
        changed = true;
        scrubbed += 1;
        return JSON.stringify(e);
      }
      return line;
    });
    if (changed) {
      try { writeFileSync(path, out.join('\n')); } catch { /* best effort */ }
    }
  }
  // 2) in-memory chat buffers of every live room (scrubLiveRoomChat), run again
  //    after the last await below for rooms loaded from disk meanwhile.
  scrubbed += scrubLiveRoomChat(pid);
  // Doodle images are stamped with their sender's profileId at store time -
  // sweep the whole store so a child's drawings vanish even when their chat
  // line already rolled out of every buffer or they're long disconnected.
  for (const [did, dd] of [...chatDoodles]) {
    if (dd.profileId === pid) chatDoodles.delete(did);
  }
  const analyticsScrubbed = analyticsScrubProfile(pid);
  // 3) the account's SAVED ARTWORK, a deleted child's drawings must not linger
  //    on disk (COPPA erasure). Their gallery is one file keyed by the account.
  let artScrubbed = 0;
  try {
    const artFile = userArtFile(`pb_${pid}`);
    if (existsSync(artFile)) { unlinkSync(artFile); artScrubbed = 1; }
  } catch { /* best effort */ }
  // 4) the account's FRIDGE WALL posts (metadata + frame images).
  let wallScrubbed = 0;
  const accountKey = sanitizeKey(`pb_${pid}`);
  for (const post of [...wallPosts.values()]) {
    if (post.ownerKey === accountKey) { deleteWallPost(post.id); wallScrubbed += 1; }
  }
  // A user who deletes their account must not keep getting billed. Successful
  // cleanup removes the mapping; a Stripe outage leaves a durable retry record
  // that revokes entitlement and retains only the ids needed to cancel later.
  const billingScrubbed = await billing.cancelAndDeleteProfile(pid);
  // A room loaded from disk during that await was neither in memory for pass 2
  // nor is it offline for the room-file pass below: sweep the live rooms again.
  scrubbed += scrubLiveRoomChat(pid);
  // Jam Pass gifts: as buyer, unwrapped-or-not codes keep working but lose the buyer, note
  // and the encrypted copy; as recipient, the gift time goes (gift spec 11.2).
  try {
    if (gifts.scrub(pid).holderRemoved) refreshFamilyRoomEntitlement(pid);
  } catch { return res.status(503).json({ error: 'gifts_erasure_failed' }); }
  try { aiColoring.scrub(pid); }
  catch { return res.status(503).json({ error: 'coloring_erasure_failed' }); }
  try { aiBuddy.scrub(pid); }
  catch { return res.status(503).json({ error: 'buddy_erasure_failed' }); }
  // Planned events: the account's plans, saved list, invitations and report keys, and the
  // plan titles quoted in @PLANS reports (server/plannedEvents.js). The reports are
  // redacted BEFORE the plan files go, so a retry after a partial failure still finds
  // every plan whose words a report quotes.
  try {
    if (plannedEvents.redactPlanReports(reports, plannedEvents.ownedIds(pid)) > 0 && !persistReports()) throw new Error('reports not saved');
    plannedEvents.scrub(pid);
  } catch { return res.status(503).json({ error: 'plans_erasure_failed' }); }
  // The page-credit balance and history: forfeited on deletion (the account panel warns first).
  try { coloringCredits.scrub(pid); }
  catch { return res.status(503).json({ error: 'credits_erasure_failed' }); }
  try { recentRooms.scrub(pid); myRoomsCache.delete(pid); }
  catch { return res.status(503).json({ error: 'recent_rooms_erasure_failed' }); }
  // 5) ARTIST STUDIOS: unpublish every studio this account owns and cut the
  //    account from every painter/co-host ACL: INCLUDING persisted OFFLINE
  //    room files (a restart must not resurrect access). Ownership itself is
  //    NEVER released: ownerProfileId stays stamped with the deleted id, so
  //    no first-arrival or sign-in can take an orphaned studio over.
  let artistRoomsScrubbed = 0;
  for (const [code, room] of rooms) {
    let touched = false;
    if (room.ownerProfileId === pid) {
      if (room.wipeReq?.sheetId?.startsWith('ai_')) cancelWipeRequest(room, 'blocked');
      if (room.lastClearedSheet?.startsWith('ai_')) room.lastClearedSheet = null;
      if (room.sheetId?.startsWith('ai_')) {
        room.sheetId = null;
        invalidateRoomSnapshot(room);
        broadcast(code, { type: 'sheet', sheetId: null });
        touched = true;
      }
    }
    if (Array.isArray(room.painters) && room.painters.includes(pid)) {
      room.painters = room.painters.filter((p) => p !== pid);
      touched = true;
    }
    if (Array.isArray(room.coHosts) && room.coHosts.includes(pid)) {
      room.coHosts = room.coHosts.filter((p) => p !== pid);
      touched = true;
    }
    if (isArtistRoom(room) && room.ownerProfileId === pid && normalizeGallery(room.gallery).listed) {
      room.gallery = { ...normalizeGallery(room.gallery), listed: false };
      touched = true;
    }
    if (touched) {
      room.users.forEach((member) => {
        if (member.profileId === pid) {
          member.canPaint = canPaintIn(room, member);
          sendRoleChanged(room, member);
        }
      });
      persistRoom(code);
      artistRoomsScrubbed += 1;
    }
  }
  let roomFileFailed = false;
  try {
    for (const f of readdirSync(ROOM_DIR).filter((name) => name.endsWith('.json') && !name.endsWith('.history.json'))) {
      const id = f.replace(/\.json$/, '');
      if (rooms.has(id)) continue; // live rooms were handled above (memory wins)
      const path = join(ROOM_DIR, f);
      let data;
      try { data = JSON.parse(readFileSync(path, 'utf8')); } catch { continue; }
      let touched = false;
      if (data.ownerProfileId === pid && data.sheetId?.startsWith('ai_')) {
        data.sheetId = null;
        try { unlinkSync(thumbFile(id)); } catch { /* no thumbnail */ }
        try { unlinkSync(snapshotFile(id)); } catch { /* no snapshot */ }
        touched = true;
      }
      if (Array.isArray(data.featuredContributors) && data.featuredContributors.includes(pid)) {
        data.featuredContributors = data.featuredContributors.filter((id) => id !== pid);
        touched = true;
      }
      if (Array.isArray(data.painters) && data.painters.includes(pid)) {
        data.painters = data.painters.filter((p) => p !== pid);
        touched = true;
      }
      if (Array.isArray(data.coHosts) && data.coHosts.includes(pid)) {
        data.coHosts = data.coHosts.filter((p) => p !== pid);
        touched = true;
      }
      if (data.audience === ARTIST_AUDIENCE && data.ownerProfileId === pid && data.gallery && data.gallery.listed) {
        data.gallery = { ...normalizeGallery(data.gallery), listed: false };
        touched = true;
      }
      // The saved chat buffer of a room not in memory: every line with this
      // account's author key `k` (the doodle images left with the store sweep above).
      const chatRedacted = redactRoomChatAuthor(data.chat, pid);
      if (touched || chatRedacted) {
        try {
          writeFileSync(`${path}.tmp`, JSON.stringify(data));
          renameSync(`${path}.tmp`, path);
          if (touched) artistRoomsScrubbed += 1;
          scrubbed += chatRedacted;
        } catch { roomFileFailed = true; }
      }
    }
  } catch { /* no room dir yet */ }
  // A saved room still holding the account's chat lines or access is not an
  // erasure: fail closed so the deletion is retried (every step is idempotent).
  if (roomFileFailed) return res.status(503).json({ error: 'rooms_erasure_failed' });
  // 6b) SKETCHBOOKS: a deleted owner's books leave discovery (public=false -
  //     the same "unpublish, never delete the art" stance as artist studios)
  //     and the deleted account is cut from every OTHER book's artist list,
  //     applied across all page rooms (live + persisted) at once.
  let sketchbooksScrubbed = 0;
  try {
    loadSketchbooks();
    for (const book of sketchbooks.values()) {
      let touched = false;
      if (book.ownerProfileId === pid && book.public) { book.public = false; touched = true; }
      if (book.ownerProfileId !== pid && book.artists.includes(pid)) {
        book.artists = book.artists.filter((a) => a !== pid);
        applyBookArtistsToPages(book, pid, false);
        touched = true;
      }
      if (touched) {
        persistSketchbook(book);
        if (book.public !== true || book.moderationHidden) closeUnauthorizedBookSessions(book);
        sketchbooksScrubbed += 1;
      }
    }
  } catch { /* best effort */ }
  // 7) moderation evidence identity: the frozen PIXELS are the room's shared
  //    canvas (not the watcher's data), so the image itself stays, but the
  //    watcher's identity is scrubbed from every report that carries it.
  //    Guest (`ip-hmac:`) identities need no scrub: they are keyed-HMAC
  //    pseudonyms with no account link and are irreversible without the
  //    server secret (see watcherIpIdentity).
  let evidenceScrubbed = 0;
  for (const r of reports) {
    if (r.evidence && r.evidence.watcher === `profile:${pid}`) {
      r.evidence = { ...r.evidence, watcher: null };
      evidenceScrubbed += 1;
    }
  }
  if (evidenceScrubbed) persistReports();
  // 8) MY SKETCHBOOK (spec 15.5): every page file, the book, its index entries, queued
  //    checks and the ledger row, the evidence copies; the handle is quarantined. Runs
  //    even with the feature switched off (the data may be on disk from before).
  let sketchbookScrubbed;
  try { sketchbookScrubbed = mySketchbookRoutes.scrub(pid); }
  catch { return res.status(503).json({ error: 'sketchbook_erasure_failed' }); }
  forgetProfileTokens(pid); // the account is gone, its cached sign-in must not outlive it
  res.json({ ok: true, featuredScrubbed, scrubbed, analyticsScrubbed, artScrubbed, wallScrubbed, billingScrubbed, artistRoomsScrubbed, sketchbooksScrubbed, evidenceScrubbed, sketchbookScrubbed, emailScrubbed });
});

// Public: does signing in need an authenticator code? (Reveals only that 2FA
// is on, which an attacker learns from the login form anyway.)
app.get('/api/admin/auth-mode', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const s = adminAuth.status();
  res.json({ totp: s.totp, sessionHours: s.sessionHours, rememberDays: s.rememberDays });
});

// Key + code -> session token. Rate limited per IP: six tries per quarter
// hour, which makes guessing a 6-digit code (1 in 10^6 per try, codes rotate
// every 30s) a non-starter while leaving room for a fat-fingered admin.
app.post('/api/admin/login', (req, res) => {
  if (!adminSameOrigin(req, res, { allowKeyOnly: true })) return;
  if (!rateOk(`adminlogin:${clientIp(req)}`, 6, 15 * 60_000)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = adminAuth.login({
    key: typeof body.key === 'string' ? body.key.trim() : '',
    code: typeof body.code === 'string' ? body.code : '',
    keyMatches: adminKeyMatches,
    deviceToken: adminCookies(req).deviceToken,
  });
  if (!result.ok) {
    res.status(401).json({ error: result.reason });
    return;
  }
  if (result.deviceToken) {
    setAdminCookie(req, res, ADMIN_DEVICE_COOKIE, result.deviceToken, result.deviceExpiresAt);
    setAdminCookie(req, res, ADMIN_GRANT_COOKIE, result.authorizationToken, result.expiresAt);
  }
  res.json({ token: result.token, expiresAt: result.expiresAt, deviceExpiresAt: result.deviceExpiresAt, method: result.method, recoveryLeft: result.recoveryLeft ?? null });
});

// Cookie reads are deliberately POST + same-origin, not general admin auth.
app.post('/api/admin/resume', (req, res) => {
  if (!adminSameOrigin(req, res)) return;
  const cookies = adminCookies(req);
  const result = adminAuth.resume(cookies);
  if (!result.ok) {
    res.status(401).json({ error: result.reason, remembered: !!adminAuth.remembered(cookies.deviceToken) });
    return;
  }
  res.json(result);
});
app.post('/api/admin/logout', (req, res) => {
  if (!adminSameOrigin(req, res, { allowHeaderOnly: true })) return;
  const forget = req.body?.forget === true;
  try { adminAuth.revoke(req.get('x-admin-key'), { ...adminCookies(req), forget }); }
  catch { res.status(503).json({ error: 'unavailable' }); return; }
  setAdminCookie(req, res, ADMIN_GRANT_COOKIE, '', 0);
  if (forget) setAdminCookie(req, res, ADMIN_DEVICE_COOKIE, '', 0);
  res.json({ ok: true, forgotten: forget });
});

app.get('/api/admin/check', (req, res) => {
  if (!adminGuard(req, res)) return;
  const session = adminAuth.sessionValid(req.get('x-admin-key'));
  res.json({ ok: true, totp: adminAuth.enrolled(), expiresAt: session ? session.expiresAt : null });
});

app.get('/api/admin/billing', async (req, res) => {
  if (!adminGuard(req, res)) return;
  try {
    res.json(await billing.getOperationalStatus());
  } catch {
    res.status(503).json({ error: 'billing_status_unavailable' });
  }
});

app.get('/api/admin/analytics', (req, res) => {
  if (!adminGuard(req, res)) return;
  res.json(analyticsSnapshot());
});

app.get('/api/admin/rooms', (req, res) => {
  if (!adminGuard(req, res)) return;
  const now = Date.now();
  const list = [];
  rooms.forEach((room, id) => list.push({
    id,
    users: room.users.size,
    strokes: room.history.length,
    lastActivity: roomRecency(room, id),
    chats: (room.chat || []).length,
    thumbAt: Math.round(thumbBakedAt(room)) || 0, // 0 = no thumbnail baked yet
    audience: room.audience || null,
    // null while occupied or for featured rooms (never auto-close); else ms left.
    expiresInMs: room.users.size > 0 || FEATURED_CODES.has(id)
      ? null
      : Math.max(0, allowedIdleMs(room) - (now - (room.lastActivity || now))),
  }));
  list.sort((a, b) => b.users - a.users || b.lastActivity - a.lastActivity || b.strokes - a.strokes);
  res.json({ rooms: list, openReports: reports.filter((r) => r.status === 'open').length });
});

// ---------------------------------------------------------------------------
// Moderation console ("Room Radar"), the data layer for the admin pages.
// ---------------------------------------------------------------------------
// Why one payload instead of a request per room: at 300+ rooms a moderator must
// sort/filter the whole estate (activity, recency, reports, chat concerns)
// without N round-trips, so /api/admin/radar returns every room's row in one
// admin-guarded response and the console sorts client-side. Per-room chat
// digests come from the durable audit logs via chatTail(), which is cached by
// size+mtime, so a poll costs one stat per room rather than a read.
//
// This block is read-only except the two explicit POSTs (block/unblock, gallery
// remove), which are the only writes a moderator can make from here. Nothing
// auto-acts: the digest labels a room "worth a look", it never hides or bans.

const RADAR_ROOM_CAP = 1200; // sanity bound; a real estate is far smaller

// Who owns a room, in the same vocabulary the Users page uses: the analytics /
// block key (pb:<profileId>) plus the label that page shows for the account.
// Never a name or an email, the server does not hold those.
function roomOwnerInfo(ownerProfileId) {
  if (!ownerProfileId) return { ownerKey: null, ownerLabel: null };
  const pid = String(ownerProfileId);
  return { ownerKey: `pb:${pid}`, ownerLabel: `Account ${pid.slice(0, 8)}` };
}

// Rooms saved on disk but not in memory. After a restart that is EVERY private
// room nobody has re-entered yet, so an admin view built on `rooms` alone shows
// almost none of them. One small meta read per room, cached by mtime, a poll
// costs a readdir plus a stat per dormant room.
const dormantMetaCache = new Map(); // id -> { mtimeMs, meta }
// The meta of one room file, from its parsed JSON. Also used by the idle sweep,
// which parses every room file itself (the board index is rebuilt from those
// facts with no second read).
function dormantMetaOf(id, data) {
  const prefs = normalizeBotPrefs(data.botPrefs);
  return {
    title: typeof data.title === 'string' ? data.title : null,
    // Same default getRoom applies: an undecided audience is private.
    audience: typeof data.audience === 'string' ? data.audience : (id === DEFAULT_PUBLIC_ROOM ? 'kid_safe' : 'friends'),
    listed: typeof data.listed === 'boolean' ? data.listed : null,
    ownerProfileId: data.ownerProfileId || null,
    // Artist-studio publication state, so the gallery + quota see
    // persisted offline rooms exactly like live ones.
    gallery: normalizeGallery(data.gallery),
    inktober: data.inktober === true,
    // Sketchbook page back-reference, so dormant page rooms still
    // resolve to their book for the banner + gallery.
    sketchbook: normalizeSketchbookRef(data.sketchbook),
    // Any book reference at all, damaged ones included (canReadSourceBook
    // treats a damaged one as restricted), so a list can skip that full check
    // for the many rooms that have none.
    bookRef: data.sketchbook != null,
    opCount: Number.isFinite(data.opCount) ? data.opCount : (Array.isArray(data.history) ? data.history.length : 0),
    userSeconds: Number(data.userSeconds) || 0,
    chats: Array.isArray(data.chat) ? data.chat.length : 0,
    hiddenOps: Array.isArray(data.hiddenOpIds) ? data.hiddenOpIds.length : 0,
    animation: !!data.animation,
    productionId: typeof data.productionId === 'string' ? data.productionId : null,
    // Messy Bots marks, so the board index can leave game rooms out for
    // dormant files too (server/boards.js).
    solo: Boolean(prefs.soloKey),
    gameRoom: prefs.gameRoom,
    createdAt: Number(data.createdAt) || 0,
    savedAt: Number(data.savedAt) || 0,
  };
}
const DORMANT_CAPABILITY_MAX_BYTES = 1024 * 1024;
const CAPABILITY_KEYS_MAX = 500;
const capabilityKeysCache = new Map(); // id -> { mtimeMs, keys }
// One room file's meta, cached by mtime: { id, ...meta }, or null when the file
// is missing or unreadable. Reads the file whether or not the room is live.
// The capability check (below) passes wantKeys to get the room's mention-key
// pairs from the same parse.
function dormantRoomMeta(id, path = roomFile(id), { wantKeys = false } = {}) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    dormantMetaCache.delete(id);
    return null;
  }
  const { mtimeMs } = stat;
  let hit = dormantMetaCache.get(id);
  if (!hit || hit.mtimeMs !== mtimeMs) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      const keys = Array.isArray(data.mentionKeys) && data.mentionKeys.length ? new Map(data.mentionKeys) : null;
      hit = {
        mtimeMs,
        meta: dormantMetaOf(id, data),
        // Kept beside the meta, never in it, so no admin view sees them: the
        // room's coloring sheet (the picture gate) and, only for a file the
        // capability check will not parse (over 1 MB, rare legacy files), its
        // mention-key pairs. Every other file's pairs are read when a device
        // asks (capabilityKeysOf), so the cache every admin and board scan
        // fills does not hold every room's pairs.
        keys: stat.size > DORMANT_CAPABILITY_MAX_BYTES ? keys : undefined,
        sheetId: typeof data.sheetId === 'string' ? data.sheetId : null,
      };
      if (wantKeys && hit.keys === undefined) rememberCapabilityKeys(id, mtimeMs, keys);
    } catch {
      return null; // unreadable / mid-write, it shows up on the next poll
    }
    dormantMetaCache.set(id, hit);
  }
  return { id, ...hit.meta };
}
// The mention-key pairs of the dormant rooms devices have asked about lately,
// by mtime, in a small LRU (Map order: oldest first).
function rememberCapabilityKeys(id, mtimeMs, keys) {
  capabilityKeysCache.delete(id);
  capabilityKeysCache.set(id, { mtimeMs, keys });
  while (capabilityKeysCache.size > CAPABILITY_KEYS_MAX) capabilityKeysCache.delete(capabilityKeysCache.keys().next().value);
}
// One dormant room's pairs (a Map, or null for none), or undefined when they
// cannot be read: an over-1 MB file whose pairs are not already cached is never
// parsed for this.
function capabilityKeysOf(id, path, stat, hit) {
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.keys !== undefined) return hit.keys;
  const known = capabilityKeysCache.get(id);
  if (known && known.mtimeMs === stat.mtimeMs) {
    rememberCapabilityKeys(id, known.mtimeMs, known.keys); // most recently used
    return known.keys;
  }
  if (stat.size > DORMANT_CAPABILITY_MAX_BYTES) return undefined;
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    const keys = Array.isArray(data.mentionKeys) && data.mentionKeys.length ? new Map(data.mentionKeys) : null;
    rememberCapabilityKeys(id, stat.mtimeMs, keys);
    return keys;
  } catch {
    return undefined;
  }
}
// The capability check of a dormant room for an anonymous caller: its meta
// when (name, key) is a pair the room issued, else null. The key can only be
// compared after a parse, so a file over 1 MB (an old room file with its
// history inline) is never parsed for this unless its pairs are already
// cached: anyone could otherwise make the server parse big files by naming
// known public room codes with junk keys.
function dormantRoomCapability(id, name, key) {
  const n = String(name || '').trim().toLowerCase();
  if (!n || !key) return null;
  const path = roomFile(id);
  let stat;
  try { stat = statSync(path); } catch { return null; }
  let hit = dormantMetaCache.get(id);
  if (!hit || hit.mtimeMs !== stat.mtimeMs) {
    if (stat.size > DORMANT_CAPABILITY_MAX_BYTES) return null; // never parsed for this
    if (!dormantRoomMeta(id, path, { wantKeys: true })) return null;
    hit = dormantMetaCache.get(id);
    if (!hit) return null;
  }
  const keys = capabilityKeysOf(id, path, { mtimeMs: hit.mtimeMs, size: stat.size }, hit);
  if (!keys || keys.get(n) !== key) return null;
  return { meta: { id, ...hit.meta }, sheetId: hit.sheetId };
}
function dormantRoomMetas() {
  let files = [];
  try { files = readdirSync(ROOM_DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.history.json')); } catch { return []; }
  const seen = new Set();
  const out = [];
  for (const f of files) {
    const id = f.slice(0, -5);
    if (rooms.has(id)) continue;
    seen.add(id);
    const meta = dormantRoomMeta(id, join(ROOM_DIR, f));
    if (meta) out.push(meta);
  }
  for (const id of [...dormantMetaCache.keys()]) if (!seen.has(id)) dormantMetaCache.delete(id);
  return out;
}

// A dormant room's radar row: same shape as a live one, so the console sorts
// and filters the two together.
function radarDormantRoom(meta) {
  const now = Date.now();
  const id = meta.id;
  const lastSaved = roomLastSavedMs(id, meta);
  const keptByFilm = !!(meta.productionId && getProduction(meta.productionId));
  let thumbAt = 0;
  try { thumbAt = Math.round(statSync(thumbFile(id)).mtimeMs) || 0; } catch { /* never baked */ }
  return {
    id,
    dormant: true,
    title: meta.title,
    audience: meta.audience,
    listed: meta.listed != null ? meta.listed : meta.audience === 'kid_safe',
    ...roomOwnerInfo(meta.ownerProfileId),
    users: 0,
    strokes: meta.opCount,
    chats: meta.chats,
    lastActivity: lastSaved,
    createdAt: meta.createdAt,
    thumbAt,
    hiddenOps: meta.hiddenOps,
    modActions: 0,
    flagged: 0,
    host: !!meta.ownerProfileId,
    animation: meta.animation,
    expiresInMs: FEATURED_CODES.has(id) || keptByFilm ? null : Math.max(0, allowedIdleMs(meta) - (now - lastSaved)),
    keepsForMs: allowedIdleMs(meta),
    featured: FEATURED_CODES.has(id),
    reports: summarizeReports(reports, id),
    chat: digestChat(chatTail(chatLogFile(id))),
  };
}

// Admin-facing room recency. `room.lastActivity` is an IN-MEMORY clock: a
// bare visit (join with no drawing) bumps it but is never written to disk,
// so after a restart a recently-visited room reads as untouched since the
// last canvas save - "last visited" silently meant "last drawn". The
// analytics store records every join durably, so report the newer of the two.
function roomRecency(room, roomId) {
  const live = Number(room && room.lastActivity) || 0;
  const joined = Number(analytics.rooms && analytics.rooms[roomId] && analytics.rooms[roomId].lastSeen) || 0;
  return Math.max(live, joined);
}

// Per-room moderation row. `digest` costs a stat (cached) per room per poll.
function radarRoom(id, room) {
  const now = Date.now();
  return {
    id,
    dormant: false,
    title: room.title || null,
    audience: room.audience || null,
    ...roomOwnerInfo(room.ownerProfileId),
    keepsForMs: allowedIdleMs(room),
    listed: room.listed !== false,
    users: room.users.size,
    strokes: room.history.length,
    chats: Array.isArray(room.chat) ? room.chat.length : 0,
    lastActivity: roomRecency(room, id),
    createdAt: room.createdAt || 0,
    thumbAt: Math.round(thumbBakedAt(room)) || 0,
    hiddenOps: room.hiddenOpIds ? room.hiddenOpIds.size : 0,
    modActions: Array.isArray(room.modLog) ? room.modLog.length : 0,
    flagged: Array.isArray(room.flags) ? room.flags.length : 0,
    host: !!(room.ownerProfileId || room.hostUserId),
    animation: !!room.animationEnabled,
    expiresInMs: room.users.size > 0 || FEATURED_CODES.has(id)
      ? null
      : Math.max(0, allowedIdleMs(room) - (now - (room.lastActivity || now))),
    featured: FEATURED_CODES.has(id),
    reports: summarizeReports(reports, id),
    chat: digestChat(chatTail(chatLogFile(id))),
  };
}

app.get('/api/admin/radar', (req, res) => {
  if (!adminGuard(req, res)) return;
  const rows = [];
  rooms.forEach((room, id) => {
    if (rows.length >= RADAR_ROOM_CAP) return;
    // A refused guest's empty shell is not a room anyone has (see isPhantomRoom).
    if (isPhantomRoom(room, id)) return;
    rows.push(radarRoom(id, room));
  });
  for (const meta of dormantRoomMetas()) {
    if (rows.length >= RADAR_ROOM_CAP) break;
    rows.push(radarDormantRoom(meta));
  }
  const openReports = reports.filter((r) => r.status === 'open');
  const isPrivate = (r) => r.audience !== 'kid_safe';
  res.json({
    rooms: rows,
    totals: {
      rooms: rows.length,
      dormant: rows.filter((r) => r.dormant).length,
      private: rows.filter(isPrivate).length,
      privateOwned: rows.filter((r) => isPrivate(r) && r.ownerKey).length,
      privateUnowned: rows.filter((r) => isPrivate(r) && !r.ownerKey).length,
      occupied: rows.filter((r) => r.users > 0).length,
      withPeople: rows.filter((r) => r.users > 0).length,
      withOpenReports: rows.filter((r) => r.reports.open > 0).length,
      urgentReports: rows.filter((r) => r.reports.urgent > 0).length,
      needsReview: rows.filter((r) => r.chat.needsReview || r.reports.open > 0).length,
      openReports: openReports.length,
    },
    blocked: [...blockedKeys.keys()],
    ts: Date.now(),
  });
});

// One room's chat, summarized for a moderator: the digest plus the actual
// flagged lines. `llm` stays null unless MOD_SYNOPSIS_URL is configured, see
// chatSynopsis() for why the deterministic layer ships first.
app.get('/api/admin/rooms/:id/chat/summary', async (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().replace(/[^A-Z0-9_-]/gi, '').slice(0, 32);
  const digest = digestChat(chatTail(chatLogFile(id)));
  const live = rooms.get(id);
  const llm = await chatSynopsis(id, digest);
  res.json({
    room: id,
    title: (live && live.title) || null,
    users: live ? live.users.size : 0,
    digest,
    llm,
    summary: deterministicSummary(digest),
  });
});

// A one-line, human-readable verdict for the room, built from the digest alone.
// Kept next to the digest so the console and any future alerting agree.
function deterministicSummary(digest) {
  if (!digest || !digest.lines) return 'No chat recorded yet.';
  const bits = [`${digest.lines} messages`];
  if (digest.blocked) bits.push(`${digest.blocked} blocked by the filter (${digest.severe} severe)`);
  if (digest.contact) bits.push(`${digest.contact} contact-sharing`);
  if (digest.concern) bits.push(`${digest.concern} concern phrases`);
  if (digest.doodles) bits.push(`${digest.doodles} doodle messages`);
  if (digest.terms.length) bits.push(`top terms: ${digest.terms.map((t) => `${t.term}×${t.count}`).join(', ')}`);
  if (!digest.blocked && !digest.contact && !digest.concern) bits.push('nothing flagged');
  return bits.join(' · ');
}

// OPTIONAL LLM synopsis. Off unless the operator configures a URL, because the
// deterministic digest already answers "which rooms need me" for free, and a
// model call per room would put a paid dependency (and a copy of kids' chat) in
// the moderation path. Set MOD_SYNOPSIS_URL (and MOD_SYNOPSIS_KEY if the
// endpoint needs a bearer token) to read prose over the digest instead.
async function chatSynopsis(roomId, digest) {
  const url = process.env.MOD_SYNOPSIS_URL;
  if (!url || !digest.lines) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.MOD_SYNOPSIS_KEY ? { Authorization: `Bearer ${process.env.MOD_SYNOPSIS_KEY}` } : {}),
      },
      // Only the flag data and the already-clipped flagged lines leave the
      // building, never the whole room log.
      body: JSON.stringify({
        room: roomId,
        messages: digest.lines,
        blocked: digest.blocked,
        severe: digest.severe,
        contact: digest.contact,
        concern: digest.concern,
        terms: digest.terms,
        flagged: digest.flagged,
      }),
    });
    clearTimeout(timer);
    if (!resp.ok) return { error: `upstream ${resp.status}` };
    const data = await resp.json().catch(() => null);
    const text = typeof data?.summary === 'string' ? data.summary : (typeof data?.text === 'string' ? data.text : null);
    return text ? { summary: text.slice(0, 1200), model: data.model || null } : { error: 'no summary field' };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err).slice(0, 120) };
  }
}


// ---------------------------------------------------------------------------
// Global block list, one defacer, every room.
// ---------------------------------------------------------------------------
// A host kick (room.kickedProfiles) is per-room and in-memory: it stops someone
// in THAT room for 15 minutes. A person touring every room to draw penises
// needs the opposite: one decision that travels everywhere and survives a
// restart. Keyed the same way analytics keys users, so the console and the
// enforcement path can never disagree about who someone is:
//   pb:<profileId>  signed-in account (reliable)
//   <deviceKey>     anonymous device key, when the client sends one in auth
//   ip:<address>    last resort, coarse, can catch a shared school NAT
const BLOCKED_FILE = join(DATA_DIR, '.blocked.json');
const blockedKeys = new Map();
try {
  const parsed = JSON.parse(readFileSync(BLOCKED_FILE, 'utf8'));
  for (const entry of Array.isArray(parsed) ? parsed : []) {
    if (entry && entry.key) blockedKeys.set(String(entry.key), { ts: entry.ts || Date.now(), reason: entry.reason || null, by: entry.by || null });
  }
} catch { /* no block list yet */ }
function persistBlocked() {
  try {
    writeFileSync(BLOCKED_FILE, JSON.stringify([...blockedKeys.entries()].map(([key, meta]) => ({ key, ...meta }))));
  } catch { /* best effort, same as reports */ }
}
// Any of a connection's identities being blocked is enough.
function blockFor(keys) {
  for (const key of keys) {
    if (!key) continue;
    const hit = blockedKeys.get(key);
    if (hit) return { key, ...hit };
  }
  return null;
}

// Cross-room activity: the "who is touring the site" view. Every number comes
// from analytics (rooms visited, clears, strokes, sessions), and the risk band
// comes from console.js so the console can't invent its own thresholds.
app.get('/api/admin/users-index', (req, res) => {
  if (!adminGuard(req, res)) return;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const query = String(req.query.q || '').trim().toLowerCase().slice(0, 40);
  const byUser = new Map();
  for (const s of analytics.sessions) {
    if (!s || !s.userKey) continue;
    if (!byUser.has(s.userKey)) byUser.set(s.userKey, []);
    byUser.get(s.userKey).push(s);
  }
  // Every private room that still exists (live or dormant on disk), so each
  // person's row can answer "which invite-only rooms is this account behind?"
  //, the rooms no public lobby, spectator or auto-moderator ever sees.
  const privateIndex = new Map(); // roomId -> { title, ownerProfileId, dormant, users, strokes, lastActivity, expiresInMs }
  const nowTs = Date.now();
  rooms.forEach((room, id) => {
    if (room.audience === 'kid_safe' || isPhantomRoom(room, id)) return;
    privateIndex.set(id, {
      title: room.title || null,
      ownerProfileId: room.ownerProfileId || null,
      dormant: false,
      users: room.users.size,
      strokes: room.history.length,
      lastActivity: roomRecency(room, id),
      expiresInMs: room.users.size > 0 || (room.productionId && getProduction(room.productionId))
        ? null
        : Math.max(0, allowedIdleMs(room) - (nowTs - (room.lastActivity || nowTs))),
    });
  });
  for (const meta of dormantRoomMetas()) {
    if (meta.audience === 'kid_safe') continue;
    const lastSaved = roomLastSavedMs(meta.id, meta);
    privateIndex.set(meta.id, {
      title: meta.title,
      ownerProfileId: meta.ownerProfileId,
      dormant: true,
      users: 0,
      strokes: meta.opCount,
      lastActivity: lastSaved,
      expiresInMs: meta.productionId && getProduction(meta.productionId) ? null : Math.max(0, allowedIdleMs(meta) - (nowTs - lastSaved)),
    });
  }
  const ownedBy = new Map(); // profileId -> [roomId]
  for (const [id, info] of privateIndex) {
    if (!info.ownerProfileId) continue;
    const pid = String(info.ownerProfileId);
    if (!ownedBy.has(pid)) ownedBy.set(pid, []);
    ownedBy.get(pid).push(id);
  }
  const privateRoomsFor = (user) => {
    const visits = user.rooms || {};
    const ids = new Set(Object.keys(visits).filter((id) => privateIndex.has(id)));
    const pid = user.profileId ? String(user.profileId) : null;
    for (const id of (pid && ownedBy.get(pid)) || []) ids.add(id);
    return [...ids].map((id) => {
      const info = privateIndex.get(id);
      return {
        room: id,
        title: info.title,
        owned: !!(pid && info.ownerProfileId && String(info.ownerProfileId) === pid),
        hasOwner: !!info.ownerProfileId,
        visits: Number(visits[id]) || 0,
        dormant: info.dormant,
        users: info.users,
        strokes: info.strokes,
        lastActivity: info.lastActivity,
        expiresInMs: info.expiresInMs,
      };
    }).sort((a, b) => Number(b.owned) - Number(a.owned) || b.lastActivity - a.lastActivity).slice(0, 40);
  };
  const rows = [];
  for (const [userKey, user] of Object.entries(analytics.users)) {
    const sessions = byUser.get(userKey) || [];
    const blocked = blockedKeys.has(userKey);
    const risk = userRisk({ ...user, blocked }, sessions);
    const label = user.signedIn && user.profileId
      ? `Account ${String(user.profileId).slice(0, 8)}`
      : (user.displayName || (userKey.startsWith('dev:') ? `Device ${userKey.slice(4, 12)}` : 'Anonymous guest'));
    const keyKind = userKey.startsWith('pb:') ? 'account' : (userKey.startsWith('dev:') ? 'device' : 'session');
    rows.push({
      userKey,
      keyKind,
      label,
      signedIn: !!user.signedIn,
      blocked,
      blockReason: blocked ? (blockedKeys.get(userKey) || {}).reason || null : null,
      risk: risk.score,
      band: riskBand(risk.score),
      reasons: risk.reasons,
      distinctRooms: risk.distinctRooms,
      rooms: Object.entries(user.rooms || {}).sort((a, b) => b[1] - a[1]).slice(0, 24).map(([room, visits]) => ({ room, visits })),
      // Invite-only rooms this person owns or has been inside that still exist.
      privateRooms: privateRoomsFor(user),
      roomsRecent: risk.roomsRecent,
      sessions: Number(user.sessions) || 0,
      activeSessions: Number(user.activeSessions) || 0,
      totalDurationSec: Number(user.totalDurationSec) || 0,
      strokes: Number(user.strokes) || 0,
      drawOps: Number(user.drawOps) || 0,
      clears: Number(user.clears) || 0,
      chats: Number(user.chats) || 0,
      gallerySaves: Number(user.gallerySaves) || 0,
      lastRoom: user.lastRoom || null,
      firstSeen: user.firstSeen || 0,
      lastSeen: user.lastSeen || 0,
      recentSessions: sessions
        .slice()
        .sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0))
        .slice(0, 12)
        .map((s) => ({ room: s.room, joinedAt: s.joinedAt || 0, durationSec: s.durationSec || 0, active: !!s.active, strokes: s.strokes || 0, chats: s.chats || 0 })),
    });
  }
  const filtered = query
    ? rows.filter((r) => `${r.label} ${r.userKey} ${r.lastRoom || ''} ${r.privateRooms.map((p) => p.room).join(' ')}`.toLowerCase().includes(query))
    : rows;
  filtered.sort((a, b) => b.risk - a.risk || b.lastSeen - a.lastSeen);
  res.json({
    users: filtered.slice(0, limit),
    totals: {
      users: rows.length,
      blocked: rows.filter((r) => r.blocked).length,
      high: rows.filter((r) => r.band === 'high').length,
      watch: rows.filter((r) => r.band === 'watch').length,
      privateRooms: privateIndex.size,
      privateRoomOwners: ownedBy.size,
      shown: Math.min(limit, filtered.length),
    },
    ts: Date.now(),
  });
});

app.post('/api/admin/users/:key/block', (req, res) => {
  if (!adminGuard(req, res)) return;
  const key = sanitizeBlockKey(req.params.key);
  if (!key) return res.status(400).json({ error: 'bad key' });
  const reason = String((req.body && req.body.reason) || '').slice(0, 200) || null;
  blockedKeys.set(key, { ts: Date.now(), reason, by: adminLabel(req) });
  persistBlocked();
  // Verified tokens are cached for a minute; drop this account's so nothing
  // (REST included) keeps treating it as signed-in on the strength of the cache.
  if (key.startsWith('pb:')) { forgetProfileTokens(key.slice(3)); refreshStudioProfiles(key.slice(3)); }
  // Close any live sockets this block applies to, so the block is effective now
  // and not only on the next join. An anonymous socket matches on its device
  // key (when it sent one) or its IP.
  let closed = 0;
  for (const room of rooms.values()) {
    for (const u of room.users.values()) {
      const keys = userBlockKeys(u);
      if (!keys.includes(key)) continue;
      try {
        if (u.ws.readyState === 1) {
          u.ws.send(JSON.stringify({ type: 'blocked' }));
          u.ws.close(1008, 'blocked');
        }
        closed += 1;
      } catch { /* already gone */ }
    }
  }
  res.json({ ok: true, key, closed });
});

app.post('/api/admin/users/:key/unblock', (req, res) => {
  if (!adminGuard(req, res)) return;
  const key = sanitizeBlockKey(req.params.key);
  const existed = blockedKeys.delete(key);
  if (existed) persistBlocked();
  res.json({ ok: true, key, existed });
});

// Every identity key a connection can be matched by. Signed-in users match
// their account; anonymous ones match their device key (if the client sent one)
// and their IP, which is why the console shows which key a block landed on.
function userBlockKeys(user) {
  const keys = [];
  if (user && user.profileId) keys.push(`pb:${sanitizeKey(user.profileId)}`);
  if (user && user.deviceKey) keys.push(`dev:${sanitizeKey(user.deviceKey)}`);
  if (user && user.ip) keys.push(`ip:${String(user.ip).replace(/[^a-zA-Z0-9:._-]/g, '')}`);
  return keys.filter(Boolean);
}

// Block keys are prefixed (pb:/dev:/ip:), so the generic sanitizeKey, which
// strips ':', would silently rewrite `dev:abc` into `devabc` and the block
// would match nothing. Keys are therefore normalized with their prefix intact.
function sanitizeBlockKey(raw) {
  const str = String(raw || '');
  const prefix = /^(pb|dev|ip):/.exec(str);
  const body = str.replace(/^(pb|dev|ip):/, '').replace(/[^a-zA-Z0-9:._-]/g, '').slice(0, 96);
  return prefix ? `${prefix[1]}:${body}` : body;
}

function adminLabel(req) {
  // Who pressed the button: the admin key's own label if the operator set one,
  // else a stable short fingerprint of the key so actions are attributable.
  return `admin:${createHash('sha256').update(String(req.get('x-admin-key') || '')).digest('hex').slice(0, 6)}`;
}

// ---------------------------------------------------------------------------
// Gallery inspection (including anonymous saves).
// ---------------------------------------------------------------------------
// Saves live on disk per owner key (see userArtFile): `pb_<profileId>.json` for
// accounts, `<deviceKey>.json` for anonymous devices. The analytics feed only
// records that a save happened; a moderator needs to SEE the picture, so this
// walks the artwork directory and serves thumbs, with the anonymous owners
// clearly marked.
app.get('/api/admin/gallery', (req, res) => {
  if (!adminGuard(req, res)) return;
  let files = [];
  try { files = readdirSync(ARTWORK_DIR).filter((f) => f.endsWith('.json')); } catch { files = []; }
  const owners = [];
  for (const file of files) {
    const key = file.slice(0, -5);
    const items = loadUserArt(key);
    if (!items.length) continue;
    owners.push({
      ownerKey: key,
      signedIn: key.startsWith('pb_'),
      account: key.startsWith('pb_') ? key.slice(3, 11) : null,
      count: items.length,
      newest: items.reduce((max, a) => Math.max(max, Number(a.createdAt) || 0), 0),
      oldest: items.reduce((min, a) => Math.min(min || Infinity, Number(a.createdAt) || Infinity), Infinity) || 0,
      items: items.slice(0, 12).map((a) => ({ id: a.id, name: a.name, createdAt: a.createdAt, hasThumb: !!a.thumb })),
      itemsShown: Math.min(12, items.length),
    });
  }
  owners.sort((a, b) => b.newest - a.newest);
  res.json({
    owners,
    totals: {
      owners: owners.length,
      anonymousOwners: owners.filter((o) => !o.signedIn).length,
      accountOwners: owners.filter((o) => o.signedIn).length,
      artworks: owners.reduce((sum, o) => sum + o.count, 0),
    },
    // The analytics feed's own view of saves, so the console can show the
    // account/anonymous split over time next to the actual files.
    recent: (analytics.gallerySaves || []).slice(0, 60),
    caps: { savesShownPerOwner: 12 },
    ts: Date.now(),
  });
});

// One owner's full gallery, with images, for review.
app.get('/api/admin/gallery/:owner', (req, res) => {
  if (!adminGuard(req, res)) return;
  const key = sanitizeKey(req.params.owner);
  const items = loadUserArt(key).map((a) => ({ id: a.id, name: a.name, createdAt: a.createdAt, thumb: a.thumb || null, image: a.image || null }));
  res.json({ ownerKey: key, signedIn: key.startsWith('pb_'), items });
});

app.post('/api/admin/gallery/:owner/:id/remove', (req, res) => {
  if (!adminGuard(req, res)) return;
  const key = sanitizeKey(req.params.owner);
  const id = String(req.params.id).slice(0, 64);
  const items = loadUserArt(key);
  const next = items.filter((a) => a.id !== id);
  if (next.length === items.length) return res.status(404).json({ error: 'not found' });
  saveUserArt(key, next);
  res.json({ ok: true, ownerKey: key, removed: id, remaining: next.length });
});

// A room's current thumbnail (see sweepRoomThumbs). 404 until one is baked.
app.get('/api/admin/rooms/:id/thumb', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().replace(/[^A-Z0-9_-]/gi, '').slice(0, 32);
  try {
    const bytes = readFileSync(thumbFile(id));
    res.type('image/jpeg').send(bytes);
  } catch {
    res.status(404).json({ error: 'no thumbnail yet' });
  }
});

// Cross-room chat feed for policing: the newest lines of EVERY room's audit
// log, merged newest-first, with room / text / blocked-only filters. Each
// file's tail is cached by size+mtime, so the 4s admin poll costs one stat
// per room rather than a read.
const CHAT_TAIL_BYTES = 96 * 1024;
const chatTailCache = new Map();
function chatTail(file) {
  let stat;
  try { stat = statSync(file); } catch { return []; }
  const hit = chatTailCache.get(file);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.entries;
  let entries = [];
  try {
    const length = Math.min(CHAT_TAIL_BYTES, stat.size);
    const buffer = Buffer.alloc(length);
    const fd = openSync(file, 'r');
    try { readSync(fd, buffer, 0, length, stat.size - length); } finally { closeSync(fd); }
    const lines = buffer.toString('utf8').split('\n');
    if (length < stat.size) lines.shift(); // a partial first line
    entries = lines
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter((entry) => entry && typeof entry === 'object');
  } catch {
    entries = [];
  }
  chatTailCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, entries });
  if (chatTailCache.size > 600) chatTailCache.delete(chatTailCache.keys().next().value);
  return entries;
}
app.get('/api/admin/chat', (req, res) => {
  if (!adminGuard(req, res)) return;
  const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 300));
  const roomFilter = req.query.room ? String(req.query.room).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) : '';
  const query = String(req.query.q || '').trim().toLowerCase().slice(0, 80);
  const blockedOnly = req.query.blocked === '1';
  let files = [];
  try { files = readdirSync(CHAT_LOG_DIR).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
  const all = [];
  for (const file of files) {
    const code = file.slice(0, -6);
    if (roomFilter && code !== roomFilter) continue;
    for (const entry of chatTail(join(CHAT_LOG_DIR, file))) all.push(entry.room ? entry : { ...entry, room: code });
  }
  all.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const dayAgo = Date.now() - 86_400_000;
  let blocked24h = 0;
  for (const entry of all) if (entry.blocked && (entry.ts || 0) > dayAgo) blocked24h += 1;
  const chat = [];
  for (const entry of all) {
    if (blockedOnly && !entry.blocked) continue;
    if (query) {
      const haystack = `${entry.message || ''} ${entry.name || ''}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    chat.push({
      ts: entry.ts || 0,
      room: entry.room,
      name: entry.name || '?',
      account: entry.profileId ? String(entry.profileId).slice(0, 8) : null,
      message: typeof entry.message === 'string' ? entry.message : '',
      doodle: entry.doodle || null,
      blocked: entry.blocked || null,
      terms: Array.isArray(entry.terms) ? entry.terms : null,
      // Chat checks (chat spec 4.4): who refused it, the AI check's verdict, or
      // the strict filters' reason when the AI never saw the line.
      ...(entry.refused ? { refused: entry.refused } : {}),
      ...(entry.check ? { check: entry.check } : {}),
      ...(entry.unchecked ? { unchecked: entry.unchecked } : {}),
    });
    if (chat.length >= limit) break;
  }
  res.json({ chat, rooms: files.map((f) => f.slice(0, -6)).sort(), blocked24h, total: all.length });
});

// Moderator view of a room's chat audit log (durable, with profile ids).
app.get('/api/admin/rooms/:id/chat', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().replace(/[^A-Z0-9_-]/gi, '').slice(0, 32);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  let lines = [];
  try {
    lines = readFileSync(chatLogFile(id), 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    lines = [];
  }
  res.json({ room: id, chat: lines });
});

app.post('/api/admin/rooms/:id/clear', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().slice(0, 16);
  const room = rooms.get(id);
  // Same reset as the RoomWatch Wipe: mural, sheet and chat, as if new.
  if (room) moderateResetRoom(room, MOD_ACTOR);
  res.json({ ok: true });
});

// Permanently delete a room: disconnect everyone, drop it from memory + disk.
app.post('/api/admin/rooms/:id/delete', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().slice(0, 16);
  if (FEATURED_CODES.has(id)) {
    return res.status(400).json({ error: 'cannot_delete_featured' });
  }
  // A sketchbook page room is referenced by its (permanent) book: drop the
  // page reference first so the deletion can't leave a dangling, and
  // code-reserving, page pointing at a room that no longer exists.
  loadSketchbooks();
  const bookId = bookPageIndex.get(id);
  const book = bookId ? sketchbooks.get(bookId) : null;
  if (book) {
    book.pages = book.pages.filter((p) => p.room !== id);
    bookPageIndex.delete(id);
    persistSketchbook(book);
  }
  closeRoom(id, 'a moderator closed this room');
  res.json({ ok: true });
});

// A moderator's flag while watching a room: the takedown itself goes over the
// watch socket (mod_hide/mod_remove), but the record has to outlive the session,
// so it lands in the same reports queue /admin already works from, with the
// implicated op ids in the reason, and the room's chat context attached.
app.post('/api/admin/rooms/:id/flag', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.id).toUpperCase().slice(0, 16);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const opIds = Array.isArray(req.body?.opIds)
    ? req.body.opIds.map((n) => Number(n)).filter((n) => Number.isFinite(n)).slice(0, 200)
    : [];
  const report = fileReport({
    room: id,
    reason: `${reason || 'flagged while watching'}${opIds.length ? `, ops ${opIds.join(', ')}` : ''}`,
    reporterName: 'moderator',
    source: 'admin',
  });
  res.json({ ok: true, report });
});

app.get('/api/admin/reports', (req, res) => {
  if (!adminGuard(req, res)) return;
  // A room chat report's author keys (`k`) stay on the server (chat spec 4.7).
  res.json({ reports: reports.map((r) => (r.kind === 'chat' && Array.isArray(r.chatContext) && r.chatContext.some((c) => c && c.k)
    ? { ...r, chatContext: r.chatContext.map((c) => { const line = { ...c }; delete line.k; return line; }) } : r)) });
});

// The frozen classifier snapshot bound to a report (see case 'flag'). Admin
// key required, no-store (adminGuard), bytes re-sniffed and served with the
// SNIFFED type, never the upload's claimed type, plus nosniff so the image
// can never be reinterpreted as anything else. The report id and stored
// filename are both validated against their minted shapes before either
// touches the filesystem, so a crafted :reportId cannot traverse out of
// EVIDENCE_DIR. 404 when there is no evidence (none captured, refused,
// quota-evicted, room-closed, or TTL-expired).
app.get('/api/admin/evidence/:reportId', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = String(req.params.reportId || '');
  if (!/^rep_[a-z0-9]{1,40}$/.test(id)) return res.status(400).json({ error: 'bad id' });
  const report = reports.find((r) => r.id === id);
  const ev = report && report.evidence;
  if (!ev || !ev.file || !/^rep_[a-z0-9]{1,40}\.(png|jpg)$/.test(ev.file)) {
    return res.status(404).json({ error: 'no evidence' });
  }
  let bytes;
  try { bytes = readFileSync(join(EVIDENCE_DIR, ev.file)); } catch { return res.status(404).json({ error: 'no evidence' }); }
  const mime = sniffWallImage(bytes);
  if (mime !== 'image/png' && mime !== 'image/jpeg') return res.status(404).json({ error: 'no evidence' });
  res.set('X-Content-Type-Options', 'nosniff');
  res.type(mime).send(bytes);
});

app.post('/api/admin/reports/:id/resolve', (req, res) => {
  if (!adminGuard(req, res)) return;
  const report = reports.find((r) => r.id === req.params.id);
  if (report) {
    report.status = 'resolved';
    persistReports();
  }
  res.json({ ok: true });
});

// ---- The Fridge Wall: community gallery ------------------------------------
// Kids pin finished drawings to a public wall: title + tags (profanity-gated),
// hearts (one per person, toggle), search, and animated posts (up to 8 frame
// PNGs the client captured, the wall cycles them). Metadata and frames are
// stored in SEPARATE files so a vote never rewrites hundreds of KB of images.
const WALL_DIR = process.env.WALL_DIR || join(DATA_DIR, '.wall');
const MAX_WALL_POSTS = Number(process.env.MAX_WALL_POSTS || 500);
const WALL_FRAME_LIMIT = 8;
const WALL_FRAME_MAX_CHARS = 300_000; // ~220KB decoded per frame
const WALL_MAX_VOTES = 100_000; // cap distinct hearts stored per post (disk bound)

// Only real raster images may be posted. SVG is deliberately EXCLUDED: it is an
// executable document, and serving it same-origin would be stored XSS. Every
// value here is a fixed, safe Content-Type we control (never echoed from input).
const WALL_IMAGE_MIME = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

// Sniff the decoded bytes, the data-URL's claimed MIME is not trusted. Returns
// a safe Content-Type from the allowlist, or null (reject / 404).
function sniffWallImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return 'image/gif';
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return 'image/webp';
  return null;
}

// The gate for client-supplied rasters that are RELAYED or STORED as a string
// (canvas image ops, stamp-brush tips, gallery saves) rather than re-served as
// bytes: an allowlisted data:image type, strict base64 to the end, and a real
// image header in the decoded bytes. Anything else, above all an http(s) URL,
// which every joiner's browser would fetch (leaking kids' IPs to a stranger and
// tainting the shared canvas so no one can save or pin it again), is refused.
// Only the header is decoded, so an 8MB import costs a regex pass, not a copy.
const RASTER_DATA_URL_RE = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/]+={0,2})$/i;
function rasterDataUrlOk(dataUrl, maxChars) {
  if (typeof dataUrl !== 'string' || dataUrl.length > maxChars || dataUrl.length < 40) return false;
  const m = RASTER_DATA_URL_RE.exec(dataUrl);
  if (!m) return false;
  let head;
  try { head = Buffer.from(m[2].slice(0, 32), 'base64'); } catch { return false; }
  return !!sniffWallImage(head);
}

// Decode a raster-image data URL to {mime, buffer}, or null if it isn't one we
// accept (SVG, non-image, or bytes that don't match a known image header).
function decodeWallFrame(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > WALL_FRAME_MAX_CHARS) return null;
  const m = /^data:image\/([a-z+]+);base64,([a-z0-9+/=]+)$/i.exec(dataUrl);
  if (!m || !WALL_IMAGE_MIME[m[1].toLowerCase()]) return null; // svg+xml etc. rejected here
  let buffer;
  try { buffer = Buffer.from(m[2], 'base64'); } catch { return null; }
  const mime = sniffWallImage(buffer);
  return mime ? { mime, buffer } : null;
}

const wallPosts = new Map(); // id -> meta (frames live on disk only)

// Post ids are minted server-side as wp_<base36>. Validate before any id ever
// reaches the filesystem so a crafted :id can't traverse out of WALL_DIR.
function safeWallId(id) {
  return typeof id === 'string' && /^wp_[a-z0-9]{1,40}$/i.test(id) ? id : null;
}
function wallMetaFile(id) { return join(WALL_DIR, `${id}.json`); }
function wallFramesFile(id) { return join(WALL_DIR, `${id}.frames.json`); }

function loadWallPosts() {
  let files = [];
  try { files = readdirSync(WALL_DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.frames.json')); } catch { return; }
  for (const f of files) {
    try {
      const meta = JSON.parse(readFileSync(join(WALL_DIR, f), 'utf8'));
      if (meta && safeWallId(meta.id)) wallPosts.set(meta.id, meta);
    } catch { /* one corrupt post never blocks the wall */ }
  }
}
loadWallPosts();

// Seasonal event posts are retention-bounded so an event gallery can never
// grow into unbounded storage: past the window, event posts age out (the
// ordinary MAX_WALL_POSTS cap still bounds the wall as a whole). Posts shared to
// a calendar event (calendarEvent) follow the same rule. Swept at boot and daily.
const WALL_EVENT_RETENTION_DAYS = Number(process.env.WALL_EVENT_RETENTION_DAYS || 120);
function sweepWallEventRetention() {
  if (!(WALL_EVENT_RETENTION_DAYS > 0)) return;
  const cutoff = Date.now() - WALL_EVENT_RETENTION_DAYS * 86_400_000;
  for (const p of [...wallPosts.values()]) {
    if ((p.event || p.calendarEvent) && Number(p.createdAt) < cutoff) deleteWallPost(p.id);
  }
}
sweepWallEventRetention();
const wallRetentionTimer = setInterval(sweepWallEventRetention, 86_400_000);
wallRetentionTimer.unref?.();

// Atomic write (temp + rename) so a crash/ENOSPC mid-write can't leave a
// truncated JSON file that loadWallPosts would silently drop.
function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

function persistWallMeta(meta) {
  if (!safeWallId(meta.id)) return;
  mkdirSync(WALL_DIR, { recursive: true });
  writeFileAtomic(wallMetaFile(meta.id), JSON.stringify(meta));
}

function deleteWallPost(id) {
  if (!safeWallId(id)) return;
  wallPosts.delete(id);
  try { unlinkSync(wallMetaFile(id)); } catch { /* gone */ }
  try { unlinkSync(wallFramesFile(id)); } catch { /* gone */ }
}

// The app sits behind a Cloudflare tunnel, so req.ip is the tunnel's (constant)
// address, using it as an identity would collapse every anonymous visitor into
// ONE. Cloudflare puts the real client IP in CF-Connecting-IP (it overwrites any
// client-sent value, so it can't be spoofed through the tunnel); fall back to
// req.ip for local/dev where that header is absent.
// cf-connecting-ip is only as trustworthy as whoever handed it to us. Through
// the Cloudflare tunnel it is the visitor's real address; from any OTHER peer
// (the origin reached directly by IP, another container, a future proxy) it is
// attacker-chosen text, and every IP-keyed control, rate limits, wall votes and
// report deduplication, IP blocks, mod-auth throttles, would follow it. So
// the header is honored only when the TCP peer is the tunnel:
//   TRUSTED_PROXY_HOSTS=cloudflared   (compose sets this) → only the address(es)
//       that name resolves to. Re-resolved on a timer, because a restarted
//       container comes back on a new IP.
//   unset (bare `node server.js`, a host-level cloudflared) → loopback and
//       private-range peers only. A request arriving from a public address is
//       never believed, which is the "someone found the droplet IP" case.
// Configured hosts fail closed while DNS is unavailable, including startup.
// The private-range compatibility rule applies ONLY when no hosts are configured.
const TRUSTED_PROXY_HOSTS = String(process.env.TRUSTED_PROXY_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
const TRUSTED_PROXY_REFRESH_MS = 15_000;
let trustedProxyIps = new Set();
let trustedProxyCheckedAt = 0;
let trustedProxyRefreshing = false;
function normalizeIp(addr) {
  const a = String(addr || '').trim();
  return a.startsWith('::ffff:') ? a.slice(7) : a;
}
function isPrivatePeer(a) {
  return a === '::1' || /^127\./.test(a) || /^10\./.test(a) || /^192\.168\./.test(a)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe80:/i.test(a);
}
async function refreshTrustedProxies() {
  if (!TRUSTED_PROXY_HOSTS.length || trustedProxyRefreshing) return;
  trustedProxyRefreshing = true;
  try {
    const next = new Set();
    for (const host of TRUSTED_PROXY_HOSTS) {
      if (isIP(host)) { next.add(normalizeIp(host)); continue; }
      try {
        for (const hit of await dnsPromises.lookup(host, { all: true })) next.add(normalizeIp(hit.address));
      } catch { /* not running / not on this network */ }
    }
    trustedProxyIps = next;
  } finally {
    trustedProxyCheckedAt = Date.now();
    trustedProxyRefreshing = false;
  }
}
if (TRUSTED_PROXY_HOSTS.length) {
  refreshTrustedProxies();
  setInterval(refreshTrustedProxies, TRUSTED_PROXY_REFRESH_MS).unref?.();
}
function peerIsTrustedProxy(peer) {
  if (TRUSTED_PROXY_HOSTS.length) {
    if (trustedProxyIps.has(peer)) return true;
    // An unknown peer claiming to be the tunnel: it may have just restarted on
    // a new address, look again soon rather than waiting out the timer.
    if (Date.now() - trustedProxyCheckedAt > 2000) refreshTrustedProxies();
    return false;
  }
  return isPrivatePeer(peer);
}
function forwardedClientIp(claimedHeader, peerAddr) {
  const peer = normalizeIp(peerAddr) || 'anon';
  const claimed = typeof claimedHeader === 'string' ? claimedHeader.trim() : '';
  // isIP also keeps junk out of every rate-limit / block key built from this.
  if (claimed && isIP(claimed) && peerIsTrustedProxy(peer)) return normalizeIp(claimed);
  return peer;
}
function clientIp(req) {
  return forwardedClientIp(req.get('cf-connecting-ip'), req.socket && req.socket.remoteAddress);
}

// Same rule for the RAW upgrade request in the WS handler (an
// http.IncomingMessage, no Express .get()).
function rawClientIp(req) {
  return forwardedClientIp(req.headers && req.headers['cf-connecting-ip'], req.socket && req.socket.remoteAddress);
}

// Voter identity on a post is a salted hash, the meta file never stores raw
// device/account keys where a leak would link art to identities.
function wallVoterHash(key) {
  return createHash('sha256').update(`wall-vote:${key}`).digest('hex').slice(0, 16);
}

function sanitizeWallTag(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
}

function wallPublished(meta) {
  return !!meta && !meta.hidden && !meta.unpublished;
}

function wallSensitive(meta) {
  return getCommunityEvent(meta.event)?.sensitive === true;
}

function publicWallPost(meta, viewerHash) {
  const parent = meta.parentPostId ? wallPosts.get(meta.parentPostId) : null;
  return {
    id: meta.id,
    title: meta.title,
    tags: meta.tags,
    artist: meta.artist,
    votes: wallSensitive(meta) ? 0 : Object.keys(meta.votedBy || {}).length,
    frames: meta.frameCount,
    durationMs: meta.durationMs,
    createdAt: meta.createdAt,
    // Server-assigned seasonal event metadata (never client-trusted, see the
    // POST path): preserved on reads so event galleries can group/filter.
    event: meta.event || null,
    eventDay: meta.eventDay != null ? meta.eventDay : null,
    eventPrompt: meta.eventPrompt || null,
    challenge: meta.challenge || null, // gallery date stamp (DAILY / active-October INKTOBER)
    // The calendar event the artist shared it to, looked up now: null once the series
    // is deleted, unpublished or hidden, so no card links to a page that 404s.
    calendarEvent: meta.calendarEvent ? eventCalendar.postLabel(meta.calendarEvent) : null,
    liked: !wallSensitive(meta) && viewerHash ? Boolean((meta.votedBy || {})[viewerHash]) : false,
    sensitive: wallSensitive(meta),
    allowVote: !wallSensitive(meta),
    allowRemix: !wallSensitive(meta) && meta.allowRemix === true,
    parentPostId: meta.parentPostId || null,
    rootPostId: meta.rootPostId || null,
    parent: wallPublished(parent) ? { id: parent.id, title: parent.title } : null,
    withBots: meta.withBots === true, // "Painted with Drawesome paint bots"
  };
}

// Deterministic within a day, different every day: the "fresh mix" order.
function dailyShuffle(arr) {
  const day = Math.floor(Date.now() / 86_400_000);
  const a = arr.slice();
  let seed = (day * 2654435761) % 2 ** 31;
  for (let i = a.length - 1; i > 0; i -= 1) {
    seed = (seed * 48271) % 2147483647;
    const j = seed % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

app.get('/api/drawing-prompts', async (req, res) => {
  res.set('Cache-Control', 'private, no-store').vary('Authorization');
  if (ACCOUNTS_CONFIGURED) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: 'signin_required' });
    if (!rateOk(`drawing-prompts:${clientIp(req)}`, 120, 60_000)) return res.status(429).json({ error: 'rate_limited' });
    if (!(await verifyAccessToken(token))) return res.status(401).json({ error: 'signin_required' });
  }
  res.json({ prompts: drawingPrompts });
});

// Feed. `sort`: fresh (daily shuffle, default) | top (hearts) | new.
// The Daily Challenge: today's prompt, when the next one lands, and how many
// entries hang in today's gallery. Everything is derived (date-seeded), so this
// is stateless and always agrees with the DAILY room + the wall tags.
app.get('/api/daily', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  ensureDailyFresh(); // day flips on contact, not on the next 60s tick
  const c = dailyChallenge();
  let entries = 0;
  for (const p of wallPosts.values()) {
    if (wallPublished(p) && p.challenge === c.date) entries += 1;
  }
  res.json({ ...c, entries });
});

// ---- Inktober (seasonal) ---------------------------------------------------
// The derived event state, identical to the WS handshake `event` and the
// seasonal_prompt broadcast. UTC rollover keeps the shared room prompt
// consistent worldwide; before October this is a warm-up (no false day stamp).
app.get('/api/community-events', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ events: COMMUNITY_EVENTS });
});

app.get('/api/inktober', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(ensureInktoberFresh()); // phase flips on contact, not the next tick
});

// ---- The Paint Jar -----------------------------------------------------------
// Public aggregate activity counters. Aggregate recorded activity ONLY, never
// unique people, sessions lists, user ids or private room metadata. Country
// counts come exclusively from the Cloudflare edge header (countryFromReq at
// session start, this deploy is behind the CF tunnel); a client can never
// supply or override a location, and country groups under 5 are suppressed.
// The paper equivalent is illustrative (1,000 recorded stroke batches ≈ a
// sheet), not a measured resource saving.
const PAINTJAR_MIN_COUNTRY_COUNT = 5;
// The painted planet: the same aggregate country groups as /api/paintjar plus,
// per country, whether its flag room exists and is live right now, so the map
// can show "3 coloring the Brazil flag" without the client opening a socket
// per country. Only headcounts, never names. `flags` is the list of countries
// that HAVE a line-art sheet (i.e. can be clicked into a room).
app.get('/api/planet', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const strokes = Number(analytics.totals.strokes) || 0;
  const sessions = Number(analytics.totals.sessions) || 0;
  const countries = Object.entries(analytics.countries || {})
    .map(([code, count]) => ({ code, count: Number(count) || 0 }))
    .filter((c) => c.count >= PAINTJAR_MIN_COUNTRY_COUNT)
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, 120);
  const live = {};
  rooms.forEach((room, code) => {
    const fc = flagCodeOf(code);
    if (!fc) return;
    live[fc] = { painting: room.users.size, ops: Number.isFinite(room.opCount) ? room.opCount : room.history.length };
  });
  res.json({
    updatedAt: new Date().toISOString(),
    strokes,
    sessions,
    countries,
    flags: [...flagCodes()].sort(),
    live,
    // The nature scene on /planet grows from these: illustrative milestones,
    // NOT measured savings (see /api/paintjar).
    milestones: { strokesPerSheet: 1000, sheets: Math.floor(strokes / 1000) },
    disclaimer: 'Counts are aggregate recorded drawing activity, not unique people. The growing scene is an illustrative picture of how much drawing happens here, not a measured saving of paper, trees, water or carbon. Country groups under 5 are omitted.',
  });
});
app.get('/api/paintjar', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const strokes = Number(analytics.totals.strokes) || 0;
  const sessions = Number(analytics.totals.sessions) || 0;
  const countries = Object.entries(analytics.countries || {})
    .map(([code, count]) => ({ code, count: Number(count) || 0 }))
    .filter((c) => c.count >= PAINTJAR_MIN_COUNTRY_COUNT)
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, 60);
  res.json({
    updatedAt: new Date().toISOString(),
    strokes,
    sessions,
    countries,
    paperEquivalent: { sheets: Math.floor(strokes / 1000), strokesPerSheet: 1000 },
    disclaimer: 'Counts are aggregate recorded drawing activity, not unique people. The paper equivalent is illustrative, about 1,000 recorded stroke batches per sheet, not a measured resource saving. Country groups under 5 are omitted.',
  });
});

// ---- Weekly event nights ---------------------------------------------------
// Derived purely from the date (like the daily challenge): no state, no cron,
// and every client agrees on the schedule. An "event" is a coordination beacon
// into an always-open featured room, the room doesn't gate anything, the
// calendar just gives everyone a reason to show up at the same place on the
// same day. UTC day-of-week keeps it deterministic worldwide.
const WEEKLY_EVENTS = [
  { dow: 0, room: 'VIBES', emoji: '🌈', title: 'Cozy Sunday', blurb: 'Slow doodles, soft colors, zero pressure.' },
  { dow: 1, room: 'MEMEWALL', emoji: '🎭', title: 'Meme Monday', blurb: 'Redraw a meme from memory, chaos welcome.' },
  { dow: 2, room: 'OCCORNER', emoji: '🐲', title: 'OC Tuesday', blurb: 'Bring your character. Draw them into each other’s scenes.' },
  { dow: 3, room: 'FLIPBOOK', emoji: '🎬', title: 'Wiggle Wednesday', blurb: 'Group animation night, one loop, many hands.' },
  { dow: 4, room: 'GUESS', emoji: '🎮', title: 'Guess-a-thon Thursday', blurb: 'Draw & Guess marathon. Fastest scribbles win.' },
  { dow: 5, room: 'PHONE', emoji: '📞', title: 'Draw Phone Friday', blurb: 'Telephone with doodles. The drift is the fun.' },
  { dow: 6, room: 'GRAFFITI', emoji: '🧱', title: 'Saturday Mural', blurb: 'One giant wall. Paint your piece of it.' },
];

app.get('/api/events', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const now = new Date();
  const events = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(now.getTime() + i * 86_400_000);
    const ev = WEEKLY_EVENTS[d.getUTCDay()];
    const room = rooms.get(ev.room);
    events.push({
      date: d.toISOString().slice(0, 10),
      today: i === 0,
      room: ev.room,
      emoji: ev.emoji,
      title: ev.title,
      blurb: ev.blurb,
      roomTitle: room ? room.title : null,
      live: room ? room.users.size : 0,
    });
  }
  res.json({ events });
});

// `q` searches title+tags+artist; `tag` filters exactly. Hidden posts (report
// threshold / admin) never leave the server.
app.get('/api/wall', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  // Viewer identity MUST match how a vote is recorded (account, else IP) so the
  // heart the viewer just tapped shows as filled on their next feed load.
  const viewerHash = wallVoterHash(await wallVoterIdentity(req).catch(() => `ip:${clientIp(req)}`));
  const q = String(req.query.q || '').toLowerCase().trim();
  const tag = sanitizeWallTag(req.query.tag || '');
  const sort = ['top', 'new', 'fresh'].includes(req.query.sort) ? req.query.sort : 'fresh';
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 40));
  // Daily Challenge gallery: filter to posts stamped with one challenge date.
  const challenge = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.challenge || '')) ? String(req.query.challenge) : null;
  // Seasonal event gallery: filter by the SERVER-ASSIGNED event fields, never
  // by the tag, which any client could forge onto a non-event post.
  const event = /^[a-z0-9][a-z0-9-]{0,40}$/.test(String(req.query.event || '')) ? String(req.query.event) : null;
  const eventDay = /^\d{1,2}$/.test(String(req.query.day || '')) ? Number(req.query.day) : null;
  // Calendar event gallery: the series id the artist chose in the publish dialog.
  const calendar = /^[a-z0-9][a-z0-9-]{0,40}$/.test(String(req.query.calendar || '')) ? String(req.query.calendar) : null;

  let list = [...wallPosts.values()].filter(wallPublished);
  if (challenge) list = list.filter((p) => p.challenge === challenge);
  if (event) list = list.filter((p) => p.event === event);
  if (calendar) list = list.filter((p) => p.calendarEvent === calendar);
  if (eventDay != null && eventDay >= 1 && eventDay <= 31) list = list.filter((p) => p.eventDay === eventDay);
  if (tag) list = list.filter((p) => p.tags.includes(tag));
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    list = list.filter((p) => {
      const hay = `${p.title} ${p.tags.join(' ')} ${p.artist}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }
  if (sort === 'top') {
    // Sensitive invitations are never competitive, even in the global feed.
    list = list.filter((p) => !wallSensitive(p));
    list.sort((a, b) => Object.keys(b.votedBy || {}).length - Object.keys(a.votedBy || {}).length || b.createdAt - a.createdAt);
  } else if (sort === 'new') {
    list.sort((a, b) => b.createdAt - a.createdAt);
  } else {
    list = dailyShuffle(list);
  }
  const total = list.length;
  const posts = list.slice(offset, offset + limit).map((p) => publicWallPost(p, viewerHash));
  // Popular tags power the chip row client-side (from the WHOLE wall, not the page).
  const tagCounts = {};
  for (const p of wallPosts.values()) {
    if (!wallPublished(p)) continue;
    for (const t of p.tags) tagCounts[t] = (tagCounts[t] || 0) + 1;
  }
  const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t]) => t);
  res.json({ posts, total, topTags });
});

// Frame pixels are immutable once posted; publication consent is retractable.
app.get('/api/wall/:id/frame/:n', (req, res) => {
  const meta = wallPosts.get(req.params.id);
  const n = Number(req.params.n);
  if (!wallPublished(meta) || !Number.isInteger(n) || n < 0 || n >= meta.frameCount) {
    return res.status(404).json({ error: 'not found' });
  }
  let frames;
  try {
    frames = JSON.parse(readFileSync(wallFramesFile(meta.id), 'utf8'));
  } catch {
    return res.status(404).json({ error: 'not found' });
  }
  // Re-sniff on the way out and emit a Content-Type WE choose (never echoed
  // from the stored URL), plus nosniff + a lockdown CSP. Even if a bad frame
  // ever reached disk, the browser can't be tricked into running it.
  const decoded = decodeWallFrame(frames[n]);
  if (!decoded) {
    return res.status(404).json({ error: 'not found' });
  }
  res.set('Content-Type', decoded.mime);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  // Pixels are immutable, but publication consent can be withdrawn. Never
  // let a shared/browser cache keep serving a retracted image.
  res.set('Cache-Control', 'no-store');
  res.send(decoded.buffer);
});

// Connect: the Wall link-preview card (/wall-card/<id>.jpg, 1200 x 630), the
// image the /wall/<id> page's og:image names. Publication is re-checked on every
// request; readFrame only ever sees an exact key of wallPosts.
registerWallCard(app, {
  rateOk, clientIp,
  isPublished: (id) => wallPublished(wallPosts.get(id)),
  readFrame: (id) => {
    try { return decodeWallFrame(JSON.parse(readFileSync(wallFramesFile(id), 'utf8'))[0]) || null; } // { mime, buffer }
    catch { return null; }
  },
});

// One post, by id, powers the /wall/:id deep link (share a drawing with a
// friend and it opens on exactly that card, with its own OG preview).
app.get('/api/wall/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const meta = wallPosts.get(req.params.id);
  if (!wallPublished(meta)) return res.status(404).json({ error: 'not found' });
  const viewerHash = wallVoterHash(await wallVoterIdentity(req).catch(() => `ip:${clientIp(req)}`));
  res.json({ post: publicWallPost(meta, viewerHash) });
});

// Start a fresh private room from an opt-in Wall post. The server derives and
// persists the source so a collaborator/reconnect cannot forge or lose lineage.
app.post('/api/wall/:id/remix-room', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const source = wallPosts.get(req.params.id);
  if (!wallPublished(source) || wallSensitive(source) || source.allowRemix !== true) {
    return res.status(404).json({ error: 'not_remixable' });
  }
  const ip = clientIp(req);
  if (!rateOk(`remix-room:${ip}`, 8, 10 * 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const code = genRoomCode();
  const room = getRoom(code);
  room.audience = 'friends';
  room.listed = false;
  room.title = `Remix: ${source.title}`.slice(0, 40);
  room.remixSource = {
    id: source.id,
    rootPostId: source.rootPostId || source.id,
    title: source.title,
  };
  room.sheetId = `remix:${source.id}`;
  persistRoom(code);
  res.json({ code, remixSource: room.remixSource });
});

// Automatic studio association requires verified owner/painter membership,
// including offline studios. Explicit invitations do not claim studio origin.
function artistRoomEventFor(code, profileId) {
  if (!code || !profileId) return null;
  let studio = rooms.get(code);
  if (!studio) {
    try { studio = JSON.parse(readFileSync(roomFile(code), 'utf8')); }
    catch { return null; }
  }
  if (!isArtistRoom(studio) || (studio.ownerProfileId !== String(profileId)
      && !normalizePainters(studio.painters).includes(String(profileId)))) return null;
  return getCommunityEvent(normalizeGallery(studio.gallery).event || (studio.inktober ? INKTOBER_EVENT : null));
}

app.post('/api/wall', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ownerKey = await resolveArtOwner(req);
  if (!ownerKey) {
    return res.status(401).json({ error: 'auth_required' });
  }
  const ip = clientIp(req);
  // Per-account/device cap stays tight (3/10min); the per-IP cap is looser
  // because a classroom or family behind one NAT is many legitimate posters.
  if (!rateOk(`wallpost:${ownerKey}`, 3, 10 * 60_000) || !rateOk(`wallpost:ip:${ip}`, 40, 10 * 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const body = req.body || {};
  const explicitEvent = Object.hasOwn(body, 'event') ? getCommunityEvent(body.event) : null;
  // Null is the legacy/no-selection sentinel, not an invitation id.
  if (Object.hasOwn(body, 'event') && body.event !== null && (!explicitEvent || !explicitEvent.acceptsContributions)) {
    return res.status(400).json({ error: 'bad_event' });
  }
  const token = bearerToken(req); // one verification serves attribution AND the byline
  const title = String(body.title || 'My drawing').replace(/\s+/g, ' ').trim().slice(0, 60) || 'My drawing';
  const rawTags = Array.isArray(body.tags) ? body.tags.slice(0, 5) : [];
  const tags = [...new Set(rawTags.map(sanitizeWallTag).filter(Boolean))];
  // Posts made from the Daily Challenge room join today's gallery: stamp the
  // challenge date + a browsable tag. Client-declared room: "spoofing" it just
  // means opting your art into today's gallery, which is harmless by design.
  const challengeDate = String(body.room || '').toUpperCase() === 'DAILY' ? dailyChallenge().date : null;
  if (challengeDate && !tags.includes('daily challenge')) tags.push('daily challenge');
  // Inktober event attribution. What the stamp MEANS: the art was submitted
  // as that day's PROMPT PARTICIPATION from a room opted into the event, it
  // is NOT proof the medium was ink (any brush may have made it; tool
  // enforcement is a per-room canvas rule, not a wall claim). Given that:
  //  - The shared INKTOBER room self-submits: anyone drawing there is in the
  //    event by definition, so the claimed room code is enough.
  //  - An artist STUDIO stamp attributes the work to that studio's event
  //    participation, so the poster must BE the studio's verified owner or an
  //    approved painter (server-validated identity, live ACL or the persisted
  //    offline file). A stranger quoting the room code gets NO event, the
  //    post still lands, as ordinary art.
  const wallIdentity = token ? await verifyAccessToken(token).catch(() => null) : null;
  const roomName = String(body.room || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  // A PRIVATE sketchbook page can never be wall-posted by quoting its room
  // code, the wall is public, the book is not. Public books post fine, and
  // a missing book record fails closed (no exposure decision without it).
  if (roomName) {
    const skbRef = storedSketchbookRef(roomName) || rooms.get(roomName)?.sketchbook;
    if (skbRef) {
      const book = sketchbookById(skbRef.book);
      if (!book || book.moderationHidden || book.public !== true) {
        return res.status(403).json({ error: 'book_private', message: 'That sketchbook is private, its pages cannot be posted to the public wall.' });
      }
      if (!isGuestBook(book) && !isBookOwner(book, wallIdentity?.profileId) && !isBookArtist(book, wallIdentity?.profileId)) {
        return res.status(403).json({ error: 'book_author_required', message: 'Only the owner or an approved artist may publish a sketchbook page.' });
      }
    }
  }
  const studioEvent = artistRoomEventFor(roomName, wallIdentity && wallIdentity.profileId);
  const inktoberPost = roomName === INKTOBER_ROOM || studioEvent?.id === INKTOBER_EVENT;
  // An explicit invitation is participation, never proof of room/medium origin.
  // Room checks above remain authoritative for private work and automatic stamps.
  const contributionEvent = explicitEvent || studioEvent || (inktoberPost ? getCommunityEvent(INKTOBER_EVENT) : null);
  // A calendar event (spec 4.8): only when the client names it, after a dialog that
  // says so (never stamped from the room code), never together with a community event,
  // and only while the occurrence's sharing window is open.
  const wantsCalendar = body.calendarEvent !== undefined && body.calendarEvent !== null;
  if (wantsCalendar && contributionEvent) return res.status(400).json({ error: 'bad_event' });
  const calendarOccurrence = wantsCalendar && typeof body.calendarEvent === 'string' ? eventCalendar.sharingOccurrence(body.calendarEvent) : null;
  if (wantsCalendar && !calendarOccurrence) return res.status(400).json({ error: 'bad_calendar_event' });
  const inkParticipation = contributionEvent?.id === INKTOBER_EVENT;
  const inkState = inkParticipation ? ensureInktoberFresh() : null;
  const inkIdx = tags.indexOf('inktober');
  if (inkIdx >= 0) tags.splice(inkIdx, 1);
  if (inkParticipation) tags.push('inktober');
  const frames = Array.isArray(body.frames) ? body.frames.slice(0, WALL_FRAME_LIMIT) : [];
  const durationMs = Math.min(2000, Math.max(80, Number(body.durationMs) || 400));
  // Every frame must decode to a real raster image (magic-byte checked). This
  // is what rejects SVG and any non-image payload before it ever touches disk.
  if (!frames.length || !frames.every((f) => decodeWallFrame(f) !== null)) {
    return res.status(400).json({ error: 'bad_frames' });
  }

  // The wall is for every kid, any flagged word in the text fields rejects
  // the post (mild included), and severe terms auto-file a report so the
  // admin sees who is probing the filter.
  let artist = wallIdentity?.displayName || '';
  if (!artist) artist = String(body.artist || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!artist) artist = 'A Drawesome artist';
  for (const text of [title, artist, ...tags]) {
    const verdict = scan(text);
    if (verdict.hit) {
      if (verdict.severity === 'severe') {
        fileReport({ room: 'WALL', reason: `wall post rejected for language: "${text}"`, reporterName: 'wall-filter', source: 'auto' });
      }
      return res.status(400).json({ error: 'language' });
    }
  }
  // The title of a post shared to a calendar event shows on the event page and in its
  // crawlable HTML, so it also passes the stricter event text check.
  if (calendarOccurrence) {
    const checked = checkEventText(title, { max: 60 });
    if (!checked.ok) {
      if (checked.report) {
        fileReport({ room: 'WALL', reason: `wall post rejected for language: "${title}"`, reporterName: 'wall-filter', source: 'auto' });
      }
      return res.status(400).json({ error: 'language' });
    }
  }
  let parentPost = null;
  const requestedParentId = safeWallId(body.parentPostId);
  if (requestedParentId) {
    parentPost = wallPosts.get(requestedParentId) || null;
    if (!wallPublished(parentPost) || wallSensitive(parentPost) || parentPost.allowRemix !== true) {
      return res.status(400).json({ error: 'invalid_remix_source' });
    }
  }

  if (wallPosts.size >= MAX_WALL_POSTS) {
    // Capacity is not permission to delete another artist's frozen original.
    // Explicit owner/admin deletion and scheduled event retention remain separate.
    return res.status(409).json({ error: 'wall_full' });
  }

  const meta = {
    id: 'wp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    title,
    tags,
    artist,
    ownerKey,
    createdAt: Date.now(),
    votedBy: {},
    reportedBy: {},
    frameCount: frames.length,
    durationMs,
    reports: 0,
    hidden: false,
    challenge: calendarOccurrence ? null : (challengeDate || (inkParticipation && inkState.phase === 'active' ? inkState.date : null)), // 'YYYY-MM-DD' from the DAILY room, or active-October INKTOBER
    // Seasonal event stamp (server-assigned; null for ordinary posts).
    event: contributionEvent?.id || null,
    eventDay: inkParticipation && inkState.phase === 'active' ? inkState.day : null,
    eventPrompt: inkParticipation ? inkState.prompt : (contributionEvent?.prompt || null),
    // Calendar event stamp: the series, the occurrence's first day and its prompt then.
    calendarEvent: calendarOccurrence ? calendarOccurrence.id : null,
    calendarDate: calendarOccurrence ? calendarOccurrence.start : null,
    calendarPrompt: calendarOccurrence ? calendarOccurrence.prompt : null,
    allowRemix: contributionEvent?.sensitive !== true && body.allowRemix === true,
    parentPostId: parentPost?.id || null,
    rootPostId: parentPost ? (parentPost.rootPostId || parentPost.id) : null,
    // The room the picture was posted from holds paint by Drawesome's paint
    // bots right now (server/roomBots.js): the Wall says so on the post.
    withBots: Boolean(roomName && rooms.get(roomName) && roomBots?.hasBotPaint(rooms.get(roomName))),
  };
  mkdirSync(WALL_DIR, { recursive: true });
  writeFileAtomic(wallFramesFile(meta.id), JSON.stringify(frames));
  persistWallMeta(meta);
  wallPosts.set(meta.id, meta);
  res.json({ ok: true, id: meta.id, event: meta.event, calendarEvent: calendarOccurrence ? { id: calendarOccurrence.id, href: calendarOccurrence.href } : null });
});

// The voter identity is SERVER-DERIVED: a signed-in account, else the request
// IP. It is NOT the client-supplied device key, that is attacker-rotatable, so
// keying votes/throttle on it let one caller forge unlimited hearts and grow
// votedBy without bound. Both a per-identity and a per-IP cap apply.
async function wallVoterIdentity(req) {
  const token = bearerToken(req);
  if (token) {
    const identity = await verifyAccessToken(token).catch(() => null);
    if (identity?.profileId) return `pb_${identity.profileId}`;
  }
  return `ip:${clientIp(req)}`;
}

app.post('/api/wall/:id/vote', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const voterId = await wallVoterIdentity(req);
  const ip = clientIp(req);
  if (!rateOk(`wallvote:${voterId}`, 40, 60_000) || !rateOk(`wallvote:ip:${ip}`, 40, 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const meta = wallPosts.get(req.params.id);
  if (!wallPublished(meta)) {
    return res.status(404).json({ error: 'not found' });
  }
  if (wallSensitive(meta)) return res.status(403).json({ error: 'voting_disabled' });
  const hash = wallVoterHash(voterId);
  meta.votedBy = meta.votedBy || {};
  const on = req.body?.on !== false;
  if (on) {
    // New distinct hearts are capped so votedBy (and the meta file) can't grow
    // without bound; existing voters can always re-affirm.
    if (!meta.votedBy[hash] && Object.keys(meta.votedBy).length >= WALL_MAX_VOTES) {
      return res.json({ ok: true, votes: Object.keys(meta.votedBy).length, liked: false });
    }
    meta.votedBy[hash] = 1;
  } else {
    delete meta.votedBy[hash];
  }
  persistWallMeta(meta);
  res.json({ ok: true, votes: Object.keys(meta.votedBy).length, liked: on });
});

app.post('/api/wall/:id/report', (req, res) => {
  const ip = clientIp(req);
  if (!rateOk(`wallreport:${ip}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const meta = wallPosts.get(req.params.id);
  if (!wallPublished(meta)) {
    return res.status(404).json({ error: 'not found' });
  }
  // A report requests moderator review; it never grants publication control.
  // Distinct reporters are counted/deduped without letting a coordinated group
  // take down somebody else's drawing. Only its owner or an admin may do that.
  const rhash = wallVoterHash(`report:${ip}`);
  if (meta.reportedBy?.[rhash]) {
    return res.json({ ok: true });
  }
  const reportedBy = { ...meta.reportedBy, [rhash]: 1 };
  const reported = { ...meta, reportedBy, reports: Object.keys(reportedBy).length };
  persistWallMeta(reported);
  wallPosts.set(meta.id, reported);
  fileReport({
    room: 'WALL',
    reason: `[wall:${meta.id}] "${meta.title}", ${String(req.body?.reason || 'reported').slice(0, 200)}`,
    reporterName: String(req.body?.reporterName || 'Anonymous').slice(0, 40),
    source: 'user',
  });
  res.json({ ok: true });
});

// Private capability check for the owner UI. Never disclose owner/device keys
// in public metadata or URLs. An invalid/missing identity grants no controls.
app.post('/api/wall/:id/permissions', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`wallpermissions:${clientIp(req)}`, 90, 60_000)) {
    return res.status(429).json({ error: 'slow_down' });
  }
  const key = await resolveArtOwner(req);
  const meta = wallPosts.get(req.params.id);
  const owned = Boolean(key && meta && meta.ownerKey === key);
  if (!meta || (!wallPublished(meta) && !owned)) {
    return res.status(404).json({ error: 'not found' });
  }
  res.json({ canUnpublish: owned, canDelete: owned });
});

// Owner retraction is durable and distinct from a moderation hide. There is
// deliberately no public republish endpoint; sharing again needs fresh consent.
app.post('/api/wall/:id/unpublish', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const key = await resolveArtOwner(req);
  if (!key) return res.status(401).json({ error: 'auth_required' });
  const meta = wallPosts.get(req.params.id);
  if (!meta) return res.status(404).json({ error: 'not found' });
  if (meta.ownerKey !== key) return res.status(403).json({ error: 'not_yours' });
  const withdrawn = { ...meta, unpublished: true };
  persistWallMeta(withdrawn);
  wallPosts.set(meta.id, withdrawn);
  res.json({ ok: true, id: meta.id });
});

// A kid (or their parent, same device/account) can always take their art down.
app.delete('/api/wall/:id', async (req, res) => {
  const key = await resolveArtOwner(req);
  const meta = wallPosts.get(req.params.id);
  if (!meta) {
    return res.status(404).json({ error: 'not found' });
  }
  if (!key || meta.ownerKey !== key) {
    return res.status(403).json({ error: 'not_yours' });
  }
  deleteWallPost(meta.id);
  res.json({ ok: true });
});

app.get('/api/admin/wall', (req, res) => {
  if (!adminGuard(req, res)) return;
  const items = [...wallPosts.values()]
    .sort((a, b) => (b.hidden ? 1 : 0) - (a.hidden ? 1 : 0) || b.createdAt - a.createdAt)
    .map((p) => ({ ...publicWallPost(p, ''), hidden: p.hidden, reports: p.reports || 0, ownerKey: p.ownerKey }));
  res.json({ items });
});

app.post('/api/admin/wall/:id/delete', (req, res) => {
  if (!adminGuard(req, res)) return;
  // Only delete a post we actually know about, never let a crafted :id reach
  // the filesystem (deleteWallPost also validates the id shape as defense in
  // depth).
  if (!wallPosts.has(req.params.id)) {
    return res.status(404).json({ error: 'not found' });
  }
  deleteWallPost(req.params.id);
  res.json({ ok: true });
});

app.post('/api/admin/wall/:id/restore', (req, res) => {
  if (!adminGuard(req, res)) return;
  const meta = wallPosts.get(req.params.id);
  if (meta) {
    meta.hidden = false;
    meta.reports = 0;
    // Clear the distinct-reporter set too, otherwise reports is recomputed from
    // it and a single new report instantly re-buries an admin-approved post.
    meta.reportedBy = {};
    persistWallMeta(meta);
  }
  res.json({ ok: true });
});

// ---- Rooms: audience + discovery ------------------------------------------
// A signed-in grown-up creates a public (kid_safe) room that shows up in the
// discovery lobby; invite-code rooms stay private ("friends") and are created
// lazily on first WS connect, exactly as before.
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function genRoomCode(length = 6) {
  let code;
  // Sketchbook page codes are RESERVED while a book references them, even
  // when the page's room file is (temporarily) missing, so a freshly minted
  // code can never squat on a page's identity.
  loadSketchbooks();
  do {
    code = '';
    for (let i = 0; i < length; i += 1) {
      // A private room's code is its only secret from non-members, mint it like
      // every other unguessable id here, not from a predictable PRNG.
      code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
    }
  } while (FEATURED_CODES.has(code) || rooms.has(code) || existsSync(roomFile(code)) || bookPageIndex.has(code) || friendDirectory.reserved(code));
  return code;
}

// An account (or the address it calls from) on the site block list.
function accountBlocked(id, address) {
  return Boolean(blockFor([`pb:${sanitizeKey(id)}`, address && `ip:${address}`]));
}
registerFriends(app, {
  store: friendDirectory, configured: ACCOUNTS_CONFIGURED, ip: clientIp, rateOk,
  identity: (req) => verifyAccessToken(bearerToken(req)),
  isBlocked: accountBlocked,
  // Like an ordinary invite, the unlisted room materializes on its first join.
  mintRoom: () => genRoomCode(8),
  features: { handles: SOCIAL_HANDLES_ENABLED, messages: FRIEND_MESSAGES_ENABLED },
  onUnfriend: (roomCode) => messageStore.close(roomCode),
  onHandlesChanged: refreshStudioProfiles,
});

// Tiny in-memory rate limiter (per profile/IP) so room creation can't be spammed.
const createHits = new Map();
const createHitWindows = new Map(); // key -> windowMs, only for windows the sweep would otherwise cut short
function rateOk(key, max = 8, windowMs = 60_000) {
  const now = Date.now();
  if (windowMs > 10 * 60_000) createHitWindows.set(key, windowMs);
  const arr = (createHits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    createHits.set(key, arr);
    return false;
  }
  arr.push(now);
  createHits.set(key, arr);
  return true;
}
// How long until a rate-limited key has a token again, lets a client back
// off bounded instead of refetching in an RTT-paced retry storm (phase-2
// resync-loop finding; the server MAY include this, clients may ignore it).
function rateRetryAfterMs(key, max = 8, windowMs = 60_000) {
  const now = Date.now();
  const arr = (createHits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length < max) return 0;
  return Math.max(1, windowMs - (now - arr[0]));
}
// The wall's per-IP/per-voter buckets mint many short-lived keys; without a
// sweep createHits would grow unbounded. Every 5 min, drop keys whose newest
// hit is older than 10 min (past any window we use).
setInterval(() => {
  const now = Date.now();
  for (const [key, arr] of createHits) {
    // Hour/day-long limiters keep their history for their own window.
    const keepMs = Math.max(10 * 60_000, createHitWindows.get(key) || 0);
    if (!arr.length || arr[arr.length - 1] < now - keepMs) {
      createHits.delete(key);
      createHitWindows.delete(key);
    }
  }
}, 5 * 60_000).unref?.();

function bearerToken(req) {
  const auth = req.get('authorization') || '';
  return /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : '';
}

// Create a room with an explicit audience. Public (kid_safe) rooms require a
// signed-in owner; adult_18 is disabled; friends rooms don't need this (an
// invite code lazily creates a private room on connect).
// ---- "My rooms": a signed-in person's own rooms ------------------------------
// The explorer behind /rooms and the studio's Rooms modal: rooms this account
// OWNS (or co-hosts), plus rooms it has been in, newest first, each with its
// liveness, size, and the person's OWN last chat line there (never anyone
// else's words: a private room's conversation stays in the room). Private room
// codes are passwords, so a room only ever appears here if this account owns
// it or has already been inside it. Expired rooms simply drop out (a stale
// "Continue" would otherwise mint a fresh empty room under the same code).
// MY_ROOMS_MAX caps the rooms you co-host or visited, and separately the
// rooms you own that are not boards (game rooms, friend pairs, studios). Your
// boards are never cut: "My boards" must show every board the counter counts,
// each with its Delete (the board limit bounds them).
const MY_ROOMS_MAX = 30;
// Rate limits for these routes are per verified account, each kind of request
// with its own budget, under a much higher ceiling per address: a class behind
// one address, each child opening the homepage (one list plus up to four
// pictures), My studio or a board pre-check, must not run out a budget they
// all share. Tokens that fail to verify are limited per address before the
// account service is asked again.
const MY_ROOMS_BUDGETS = { list: 60, quota: 60, thumb: 240 }; // per account, per minute
const MY_ROOMS_IP_CEILING = 900; // per address, per minute, all kinds together
const MY_ROOMS_BAD_TOKENS = 60; // failed verifications per address, per minute
async function myRoomsIdentity(req, res, kind = 'list') {
  const token = bearerToken(req);
  if (!token) { res.status(401).json({ error: 'signin_required' }); return null; }
  const ip = clientIp(req);
  if (rateRetryAfterMs(`merooms-bad:${ip}`, MY_ROOMS_BAD_TOKENS, 60_000) > 0
    || !rateOk(`merooms-ip:${ip}`, MY_ROOMS_IP_CEILING, 60_000)) {
    res.status(429).json({ error: 'rate_limited' });
    return null;
  }
  const identity = await verifyAccessToken(token);
  if (!identity || !identity.profileId) {
    rateOk(`merooms-bad:${ip}`, MY_ROOMS_BAD_TOKENS, 60_000);
    res.status(401).json({ error: 'signin_required' });
    return null;
  }
  const pid = String(identity.profileId);
  const budget = MY_ROOMS_BUDGETS[kind] || MY_ROOMS_BUDGETS.list;
  if (!rateOk(`merooms:${kind}:${pid}`, budget, 60_000)) { res.status(429).json({ error: 'rate_limited' }); return null; }
  return pid;
}
// A card grid asks for the list and then a dozen thumbnails, each re-checking
// membership, so remember one account's answer briefly (a stat per dormant
// room adds up across a grid).
const myRoomsCache = new Map(); // pid -> { at, rooms }
function myRoomsFor(pid, ownedBoards, ownedFilms) {
  const hit = myRoomsCache.get(pid);
  if (hit && Date.now() - hit.at < 10_000) {
    const now = Date.now();
    // A host kick or a privacy change since the list was made still applies.
    return hit.rooms.filter((r) => canReadSourceBook(r.code, pid)
      && !(Number(rooms.get(r.code)?.kickedProfiles?.get(pid)) > now));
  }
  const list = computeMyRooms(pid, ownedBoards || boards.owned(pid), ownedFilms || boards.films(pid));
  if (myRoomsCache.size > 500) myRoomsCache.clear();
  myRoomsCache.set(pid, { at: Date.now(), rooms: list });
  return list;
}
// Facts about one room in someone's list, from the live room or else its
// room file (the cached per-file reader); null when the room no longer exists.
function myRoomFacts(code, pid, now) {
  const room = rooms.get(code);
  if (room && !isPhantomRoom(room, code)) {
    const kickedUntil = room.kickedProfiles instanceof Map ? Number(room.kickedProfiles.get(pid)) || 0 : 0;
    return {
      title: room.title || null,
      audience: room.audience,
      owned: String(room.ownerProfileId || '') === pid,
      coHost: (room.coHosts || []).map(String).includes(pid),
      solo: Boolean(normalizeBotPrefs(room.botPrefs).soloKey),
      kicked: kickedUntil > now,
      live: true,
      users: room.users.size,
      strokes: peopleOpCount(room), // people's ops only, never a paint bot's
      lastActivity: roomRecency(room, code),
      animation: !!room.animationEnabled,
      createdAt: Number(room.createdAt) || 0,
      expiresInMs: room.users.size > 0 || room.audience === 'kid_safe' || (room.productionId && getProduction(room.productionId))
        ? null
        : Math.max(0, allowedIdleMs(room) - (now - (room.lastActivity || now))),
    };
  }
  if (room) return null; // a phantom: nothing to go back to
  const meta = dormantRoomMeta(code);
  if (!meta) return null;
  const lastSaved = roomLastSavedMs(code, meta);
  return {
    title: meta.title,
    audience: meta.audience,
    owned: String(meta.ownerProfileId || '') === pid,
    coHost: false,
    solo: meta.solo === true,
    kicked: false, // a host kick lives in memory with the live room only
    live: false,
    bookRef: meta.bookRef === true,
    users: 0,
    strokes: meta.opCount,
    lastActivity: lastSaved,
    animation: meta.animation,
    createdAt: Number(meta.createdAt) || 0,
    expiresInMs: meta.audience === 'kid_safe' || (meta.productionId && getProduction(meta.productionId))
      ? null
      : Math.max(0, allowedIdleMs(meta) - (now - lastSaved)),
  };
}
// v2 (docs/specs/site.md 5.3): only the candidate codes are looked at, never
// every room file: the boards this account owns (the board index), every other
// room it owns (the index's any-kind half: artist studios, public rooms it
// made), live rooms it owns or co-hosts, and the rooms it joined
// (server/recentRooms.js). Solo
// Messy Bots rooms, sketchbook pages it cannot read and rooms it is under a
// live host kick from are left out. A picture is offered only for a private
// room (audience 'friends'): room pictures are baked by one member's browser
// and not checked against the canvas, so a public room's could be anything
// (7.5).
function computeMyRooms(pid, ownedBoards = boards.owned(pid), ownedFilms = boards.films(pid)) {
  const now = Date.now();
  const candidates = new Map(); // code -> this account's last visit (null: never noted)
  const owned = new Map(); // board code -> usesSlot (verified on read by the index)
  for (const { code, usesSlot } of ownedBoards) {
    owned.set(code, usesSlot);
    candidates.set(code, null);
  }
  // A film counts as one board: the part that stands for it (its oldest) is a
  // board row with the film's usesSlot; its other parts are listed as owned
  // rooms, as before.
  const filmRows = new Map(); // code -> usesSlot of the film it stands for
  for (const film of ownedFilms) {
    filmRows.set(film.code, film.usesSlot);
    for (const code of film.parts) candidates.set(code, null);
  }
  for (const code of boards.ownedRooms(pid)) candidates.set(code, null);
  rooms.forEach((room, code) => {
    if (String(room.ownerProfileId || '') === pid || (room.coHosts || []).map(String).includes(pid)) candidates.set(code, null);
  });
  const ownBucket = new Map(); // code -> true when the store has the visit in its own-rooms bucket
  for (const [code, at, own] of recentRooms.list(pid)) {
    candidates.set(code, at || null);
    ownBucket.set(code, own === true);
  }
  const out = [];
  for (const [code, lastVisit] of candidates) {
    const facts = myRoomFacts(code, pid, now);
    if (!facts || facts.solo || facts.kicked) continue;
    // A visit is to one room, not to a code: a room opened at this code after
    // the visit (the old one was deleted or faded, and someone reopened the
    // code) is someone else's room. Leave it out and forget the stale visit.
    // Featured and flag rooms keep their code for good, so they are exempt.
    if (lastVisit && !facts.owned && !facts.coHost && Number(facts.createdAt) > lastVisit
      && !FEATURED_CODES.has(code) && !isFlagRoom(code)) {
      recentRooms.hide(pid, code);
      continue;
    }
    // A visit filed in the wrong bucket (recorded before owned rooms had their
    // own, or the room was claimed since) moves over, keeping its time, so it
    // stops taking one of the 30 slots for rooms this account visited.
    if (lastVisit && ownBucket.has(code) && ownBucket.get(code) !== facts.owned) {
      recentRooms.note(pid, code, lastVisit, { owned: facts.owned });
    }
    // Current privacy wins over historical visits. canReadSourceBook re-reads
    // the room file for its book reference; a dormant room's cached meta
    // already says whether it has one, so only those (and rooms the book
    // index reserves) pay for the full check.
    loadSketchbooks();
    if ((facts.live || facts.bookRef || bookPageIndex.has(code)) && !canReadSourceBook(code, pid)) continue;
    // The person's own most recent line here (the durable log carries the
    // profileId; the tail cache keeps this to a stat per room).
    let myLastChat = null;
    const chatFile = chatLogFile(code);
    const tail = existsSync(chatFile) ? chatTail(chatFile) : [];
    for (let i = tail.length - 1; i >= 0; i -= 1) {
      const line = tail[i];
      if (String(line.profileId || '') !== pid || line.blocked) continue;
      myLastChat = { message: String(line.message || '').slice(0, 140), doodle: !!line.doodle, ts: Number(line.ts) || 0 };
      break;
    }
    const featured = FEATURED_ROOMS.find((r) => r.code === code);
    const role = facts.owned ? 'owner' : facts.coHost ? 'cohost' : 'visited';
    // A board is an owned private room that is not a game, a friend pair, a
    // film part or a sketchbook page, or the part that stands for a film;
    // usesSlot says whether it counts towards the saved-board limit
    // (server/boards.js). A film's row has no Delete (film: true).
    const film = role === 'owner' && !owned.has(code) && filmRows.has(code);
    const board = role === 'owner' && (owned.has(code) || film);
    out.push({
      code,
      title: facts.title || (featured ? featured.title : null),
      emoji: featured ? featured.emoji : null,
      private: facts.audience !== 'kid_safe',
      role,
      board,
      film,
      usesSlot: board && (film ? filmRows.get(code) : owned.get(code)) === true,
      visits: 0, // an analytics count; no page reads it
      users: facts.users,
      strokes: facts.strokes,
      animation: facts.animation,
      lastActivity: facts.lastActivity,
      lastVisit,
      expiresInMs: facts.expiresInMs,
      myLastChat,
      thumb: facts.audience === 'friends', // settled below, for the rows kept
    });
  }
  // Most recently touched by THIS person first; your own rooms break ties.
  const touched = (r) => Math.max(r.lastVisit || 0, r.myLastChat ? r.myLastChat.ts : 0, r.role !== 'visited' ? r.lastActivity : 0);
  out.sort((a, b) => touched(b) - touched(a) || Number(b.role !== 'visited') - Number(a.role !== 'visited'));
  // Every board stays; the other rooms you own, and the rooms you co-host or
  // visited, are each capped at MY_ROOMS_MAX (an owned game room can't be
  // removed from the list, so it must never push out a room you visited).
  const kept = [];
  let ownedOthers = 0;
  let others = 0;
  for (const row of out) {
    if (row.board) kept.push(row);
    else if (row.role === 'owner') { if (ownedOthers++ < MY_ROOMS_MAX) kept.push(row); }
    else if (others++ < MY_ROOMS_MAX) kept.push(row);
  }
  for (const row of kept) {
    if (!row.thumb) continue;
    try { row.thumb = statSync(thumbFile(row.code)).size > 0; } catch { row.thumb = false; }
  }
  return kept;
}
// ---- Saved boards: the account's own count, and deleting a board ------------
// docs/specs/site.md 4.2 and 7.3. GET answers { owned, limit, enforced, full,
// plan } (limit null while the limit is off). DELETE removes a board for good:
// the owner only (any other code answers the same 404), never while anyone is
// in it, and never while a moderator is watching it, a write of it is in
// flight, or a report that is not resolved names it (a neutral 409 busy; the
// page never says why). Moderation's frozen evidence and the chat audit log
// are kept.
app.get('/api/me/boards', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const pid = await myRoomsIdentity(req, res, 'quota');
  if (!pid) return;
  const started = BOARDS_TEST_MODE ? performance.now() : 0;
  const quota = boards.quota(pid);
  if (BOARDS_TEST_MODE) res.set('X-Compute-Ms', (performance.now() - started).toFixed(3));
  res.json(quota);
});
app.delete('/api/me/boards/:code', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const pid = await myRoomsIdentity(req, res);
  if (!pid) return;
  if (!rateOk(`board-delete:${pid}`, 20, 10 * 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  const facts = code && !FEATURED_CODES.has(code) ? boards.factsFor(code) : null;
  if (!facts || String(facts.ownerProfileId || '') !== pid || !boards.isBoardFacts(code, facts)) {
    return res.status(404).json({ error: 'not_found' });
  }
  const room = rooms.get(code);
  if (room && room.users.size > 0) return res.status(409).json({ error: 'in_use' });
  if ((room && room.mods && room.mods.size > 0) || persistInFlight.has(code)
    || reports.some((r) => r.room === code && r.status !== 'resolved')) {
    return res.status(409).json({ error: 'busy' });
  }
  closeRoom(code, 'deleted by its owner', { keepEvidence: true });
  myRoomsCache.clear(); // no "My rooms" list may still offer it
  res.json({ ok: true, ...boards.quota(pid) });
});
// ---- Planned events: who may plan for a room ------------------------------------
// A plan needs a room that exists, is not featured, a flag room, retired, a sketchbook
// page or a solo Messy Bots room, whose audience is private (friends) or an artist
// studio, and whose owner or co-host is `pid`. Never a public kid_safe room.
// { ok: true, title, kind: 'private'|'studio' } or { ok: false, reason: 'bad_room'|'no_room'|'not_host' }.
function planRoomFacts(code) {
  const id = String(code || '').toUpperCase();
  if (!/^[A-Z0-9_-]{1,16}$/.test(id)) return { reason: 'bad_room' };
  if (FEATURED_CODES.has(id) || isFlagRoom(id) || RETIRED_ROOM_CODES.has(id) || bookPageIndex.has(id)) return { reason: 'bad_room' };
  let room = rooms.get(id);
  if (!room) {
    try { room = JSON.parse(readFileSync(roomFile(id), 'utf8')); } catch { return { reason: 'no_room' }; }
  }
  if (!room || typeof room !== 'object') return { reason: 'no_room' };
  if (room.sketchbook || (room.botPrefs && typeof room.botPrefs.soloKey === 'string' && room.botPrefs.soloKey)) return { reason: 'bad_room' };
  const kind = room.audience === 'friends' ? 'private' : room.audience === ARTIST_AUDIENCE ? 'studio' : null;
  if (!kind) return { reason: 'bad_room' };
  return { room, kind };
}
function canPlanFor(code, pid) {
  const facts = planRoomFacts(code);
  if (!facts.room) return { ok: false, reason: facts.reason };
  const who = String(pid || '');
  const host = !!who && (String(facts.room.ownerProfileId || '') === who || (facts.room.coHosts || []).map(String).includes(who));
  if (!host) return { ok: false, reason: 'not_host' };
  return { ok: true, title: facts.room.title || null, kind: facts.kind };
}
function planRoomInfo(code) {
  const facts = planRoomFacts(code);
  return facts.room ? { title: facts.room.title || null, kind: facts.kind } : null;
}

app.get('/api/me/rooms', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const pid = await myRoomsIdentity(req, res);
  if (!pid) return;
  const started = BOARDS_TEST_MODE ? performance.now() : 0;
  // The board index is verified once for both the list and the count.
  const ownedBoards = boards.owned(pid);
  const ownedFilms = boards.films(pid);
  const list = myRoomsFor(pid, ownedBoards, ownedFilms);
  const quota = boards.quota(pid, ownedBoards, ownedFilms);
  // Tests only (NODE_ENV=test): how long the list took on the server.
  if (BOARDS_TEST_MODE) res.set('X-Compute-Ms', (performance.now() - started).toFixed(3));
  res.json({ rooms: list, boards: quota });
});
// "Remove from this list": hide a room you only visited from your own list
// (the room itself is untouched; a new visit brings it back). A room you own
// is deleted, not hidden, and a room you co-host is listed because of that
// role, so both are refused.
app.delete('/api/me/rooms/:code', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const pid = await myRoomsIdentity(req, res);
  if (!pid) return;
  const code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  if (!code) return res.status(404).json({ error: 'not_found' });
  const live = rooms.get(code);
  const owner = live ? live.ownerProfileId : dormantRoomMeta(code)?.ownerProfileId;
  if (String(owner || '') === pid) return res.status(409).json({ error: 'owned' });
  if (live && (live.coHosts || []).map(String).includes(pid)) return res.status(409).json({ error: 'cohost' });
  if (!recentRooms.hide(pid, code)) return res.status(404).json({ error: 'not_found' });
  myRoomsCache.delete(pid);
  res.json({ ok: true });
});
// A room's card picture, only for a room that is in this person's own list
// (the same gate as the list itself; admin thumbnails stay admin-only).
app.get('/api/me/rooms/:code/thumb', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const pid = await myRoomsIdentity(req, res, 'thumb');
  if (!pid) return;
  const code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  if (!myRoomsFor(pid).some((r) => r.code === code)) return res.status(404).json({ error: 'not_found' });
  // Pictures are baked by one member's browser and not checked against the
  // canvas, so only a private room's (whose members are invited) is shown;
  // a public room's could be anything a guest sent (docs/specs/site.md 7.5).
  const audience = rooms.has(code) ? rooms.get(code).audience : dormantRoomMeta(code)?.audience;
  if (audience !== 'friends') return res.status(404).json({ error: 'no_thumbnail' });
  try {
    const room = rooms.get(code) || JSON.parse(readFileSync(roomFile(code), 'utf8'));
    if (room.sheetId?.startsWith('ai_') && !aiSheetAccessible(room, room.sheetId)) {
      return res.status(404).json({ error: 'no_thumbnail' });
    }
    res.type('image/jpeg').send(readFileSync(thumbFile(code)));
  } catch {
    res.status(404).json({ error: 'no_thumbnail' });
  }
});

// ---- "Rooms you've been in" for a device with no account -----------------------
// docs/specs/site.md 2.6, 4.2 and 7.2. A device proves it was in a room with the
// mention key the room issued to it on join (src/utils/recentRooms.js keeps it
// with the entry). A wrong key, an unknown code and a room that is gone or
// about to be swept all get the same nothing; no chat, names or member lists
// are ever returned. On a deployment with accounts a private room answers only
// that it is private (the device must sign in to see it), and a picture is
// only ever served for a private room on a deployment without accounts.
function roomCapabilityFacts(rawCode, rawName, rawKey) {
  const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 40) : '';
  const key = typeof rawKey === 'string' ? rawKey.slice(0, 64) : '';
  if (!code || !name || !key) return null;
  const now = Date.now();
  const live = rooms.get(code);
  let facts;
  if (live) {
    if (isPhantomRoom(live, code) || !mentionKeyValid(live, name, key)) return null;
    facts = {
      audience: live.audience,
      title: live.title || null,
      ownerProfileId: live.ownerProfileId || null,
      sheetId: live.sheetId || null,
      solo: Boolean(normalizeBotPrefs(live.botPrefs).soloKey),
      bookRef: true, // a live room always takes the full book check below
      users: live.users.size, // people only: paint bots are never in room.users
      lastActivity: roomRecency(live, code),
      expiresInMs: live.users.size > 0 || live.audience === 'kid_safe' || (live.productionId && getProduction(live.productionId))
        ? null
        : Math.max(0, allowedIdleMs(live) - (now - (live.lastActivity || now))),
    };
  } else {
    const found = dormantRoomCapability(code, name, key);
    if (!found) return null;
    const { meta } = found;
    const lastSaved = roomLastSavedMs(code, meta);
    facts = {
      audience: meta.audience,
      title: meta.title,
      ownerProfileId: meta.ownerProfileId,
      sheetId: found.sheetId,
      solo: meta.solo === true,
      bookRef: meta.bookRef === true,
      users: 0,
      lastActivity: lastSaved,
      expiresInMs: meta.audience === 'kid_safe' || (meta.productionId && getProduction(meta.productionId))
        ? null
        : Math.max(0, allowedIdleMs(meta) - (now - lastSaved)),
    };
  }
  if (facts.expiresInMs === 0) return null; // the idle sweep takes it on its next pass
  if (facts.solo) return null; // a solo Messy Bots room is one device's game, not a room to go back to
  loadSketchbooks();
  if ((facts.bookRef || bookPageIndex.has(code)) && !canReadSourceBook(code, null)) return null; // private sketchbook pages
  const featured = FEATURED_ROOMS.find((r) => r.code === code);
  return { ...facts, code, title: facts.title || (featured ? featured.title : null), emoji: featured ? featured.emoji : null };
}
// Whether a private room's stored picture may be shown: it exists, and the
// AI-coloring gate of /api/me/rooms/:code/thumb agrees.
function capabilityThumbAllowed(facts) {
  if (facts.audience !== 'friends') return false;
  if (facts.sheetId && facts.sheetId.startsWith('ai_')
    && (!roomHasPaidColoring(facts) || !aiColoring.belongs(facts.sheetId, facts.ownerProfileId))) return false;
  try { return statSync(thumbFile(facts.code)).size > 0; } catch { return false; }
}
app.post('/api/rooms/recent', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  // Two levels, like the Messy Bots room route: a classroom behind one address
  // is thirty children with thirty device keys.
  const ip = String(clientIp(req) || '');
  const device = typeof body.userKey === 'string' ? sanitizeKey(body.userKey) : '';
  if (!rateOk(`rooms-recent:dev:${device || `none:${ip}`}`, 30, 60_000) || !rateOk(`rooms-recent:ip:${ip}`, 120, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const started = BOARDS_TEST_MODE ? performance.now() : 0;
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(body.rooms) ? body.rooms.slice(0, 8) : []) {
    if (!entry || typeof entry !== 'object') continue;
    const facts = roomCapabilityFacts(entry.code, entry.name, entry.key);
    if (!facts || seen.has(facts.code)) continue;
    seen.add(facts.code);
    const shown = { code: facts.code, title: facts.title, emoji: facts.emoji, users: facts.users, lastActivity: facts.lastActivity, expiresInMs: facts.expiresInMs };
    if (facts.audience !== 'friends') out.push({ ...shown, private: false, thumb: false });
    else if (ACCOUNTS_CONFIGURED) out.push({ code: facts.code, private: true, signin: true });
    else out.push({ ...shown, private: true, thumb: capabilityThumbAllowed(facts) });
  }
  if (BOARDS_TEST_MODE) res.set('X-Compute-Ms', (performance.now() - started).toFixed(3));
  res.json({ rooms: out });
});
app.post('/api/rooms/recent-thumb', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!rateOk(`rooms-recent-thumb:${clientIp(req)}`, 60, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const facts = ACCOUNTS_CONFIGURED ? null : roomCapabilityFacts(body.code, body.name, body.key);
  if (!facts || !capabilityThumbAllowed(facts)) return res.status(404).json({ error: 'no_thumbnail' });
  try {
    res.type('image/jpeg').send(readFileSync(thumbFile(facts.code)));
  } catch {
    res.status(404).json({ error: 'no_thumbnail' });
  }
});

app.post('/api/rooms', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const body = req.body || {};
  const audience = typeof body.audience === 'string' ? body.audience : 'kid_safe';
  const mode = typeof body.mode === 'string' ? body.mode : null;
  if (!['kid_safe', 'friends', 'adult_18', ARTIST_AUDIENCE].includes(audience)) {
    return res.status(400).json({ error: 'bad_audience' });
  }
  if (audience === 'adult_18') {
    return res.status(403).json({ error: 'adult_disabled' });
  }
  if (mode && mode !== 'storybook') {
    return res.status(400).json({ error: 'bad_mode' });
  }
  if (mode === 'storybook' && audience !== 'friends') {
    return res.status(400).json({ error: 'storybook_private_only' });
  }
  const token = bearerToken(req);
  const identity = token ? await verifyAccessToken(token) : null;
  // Artist studios require a VERIFIED account, fail closed: when cloud auth is
  // unconfigured (or the token doesn't check out) the answer is
  // accounts_required, identities are never faked (the anonymous commons is
  // unaffected, below).
  if (audience === ARTIST_AUDIENCE && (!ACCOUNTS_CONFIGURED || !identity)) {
    return res.status(401).json({ error: 'accounts_required' });
  }
  // A public room needs a grown-up owner who can moderate it, but only where
  // accounts exist at all (see ACCOUNTS_CONFIGURED): a self-hosted instance with
  // no PocketBase must still let someone make a public room anonymously, or the
  // golden rule is broken and the 401 is unanswerable.
  if (audience === 'kid_safe' && !identity && ACCOUNTS_CONFIGURED) {
    return res.status(401).json({ error: 'signin_required' });
  }
  // Same rule as the join gate, enforced at the API for clients that create
  // private rooms through it rather than by minting a code client-side.
  if (audience === 'friends' && !identity && ACCOUNTS_CONFIGURED) {
    return res.status(401).json({ error: 'signin_required' });
  }
  const rlKey = (identity && identity.profileId) || clientIp(req);
  if (!rateOk(`room:${rlKey}`)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  // A private room made here is a new board: refused at the board limit
  // (docs/specs/site.md 4.2). Public rooms and artist studios are not boards.
  if (audience === 'friends' && identity && identity.profileId) {
    const quota = boards.quota(identity.profileId);
    if (quota.full) {
      return res.status(409).json({ error: 'board_limit', owned: quota.owned, limit: quota.limit, plan: quota.plan });
    }
  }
  // Artist-studio text is gallery-bound: bounded plain text through the
  // moderation pipeline, and a per-account quota so storage stays bounded.
  let artistFields = null;
  if (audience === ARTIST_AUDIENCE) {
    if (Object.hasOwn(body, 'event') && body.event !== null && !getCommunityEvent(body.event)) {
      return res.status(400).json({ error: 'bad_event' });
    }
    artistFields = validateArtistFields({ title: body.title, description: body.description, tags: body.tags }, scan);
    if (!artistFields.ok) {
      return res.status(400).json({ error: artistFields.error, message: artistFields.message });
    }
    if (!artistFields.title) {
      return res.status(400).json({ error: 'bad_title', message: 'A studio needs a title.' });
    }
    if (countArtistRoomsFor(identity.profileId) >= ARTIST_ROOMS_PER_ACCOUNT) {
      return res.status(429).json({ error: 'artist_quota', message: `You can run up to ${ARTIST_ROOMS_PER_ACCOUNT} artist studios.` });
    }
  }
  const code = genRoomCode();
  const room = getRoom(code); // materializes with default audience; we override
  room.audience = audience;
  room.listed = audience === 'kid_safe' ? body.listed !== false : false;
  room.title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 40) : null;
  if (identity) room.ownerProfileId = identity.profileId;
  if (identity) boards.add(identity.profileId, code, room); // only a 'friends' room is a board
  if (audience === ARTIST_AUDIENCE) {
    room.title = artistFields.title;
    // Creating a studio does NOT list it, publishing is a separate explicit
    // action. The description/tags ride along as the pre-filled draft.
    room.painters = [];
    const event = Object.hasOwn(body, 'event') ? body.event : (body.inktober === true ? INKTOBER_EVENT : null);
    room.gallery = { ...defaultGallery(), description: artistFields.description, tags: artistFields.tags, event };
    // Compatibility flag retains Inktober's canvas/prompt behavior, not publication.
    room.inktober = event === INKTOBER_EVENT;
  }
  if (mode === 'storybook') {
    room.title = room.title || 'Our Story';
    enableStorybookRoom(room);
  }
  persistRoom(code);
  res.json({ code, audience: room.audience, listed: room.listed, title: room.title, mode });
});

// ---- Artist studios: settings / publishing / gallery / ACL ----------------
// (docs/ARTIST-ROOMS-CONTRACT.md). Publishing is ALWAYS an explicit owner
// action, nothing here runs on GET or join, and moderation-hidden is a
// separate admin-owned flag the owner can never override.

// Live or materialized-from-disk room for the owner/admin APIs. The audience
// comes from the server-persisted file, never from the request.
function artistRoomForApi(code) {
  const id = String(code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  if (!id) return { id: null, room: null };
  if (rooms.has(id)) return { id, room: rooms.get(id) };
  if (!existsSync(roomFile(id))) return { id, room: null };
  return { id, room: getRoom(id) };
}

// The publish-info shape shared by the settings GET and the publish/unpublish
// responses (what ArtistRoomSettings' loadPublishInfo/publish/unpublish
// callbacks consume). `painters` holds opaque account ids, exposed ONLY to
// the owner through these owner-only endpoints, never anywhere else.
// Connect: the owner's handles for a studio's in-room profile, or null.
function studioHandles(room) {
  if (!SOCIAL_HANDLES_ENABLED || !isArtistRoom(room) || !room.ownerProfileId || room.sketchbook) return null;
  if (normalizeGallery(room.gallery).moderationHidden || accountBlocked(room.ownerProfileId)) return null;
  return friendDirectory.studioHandlesFor(room.ownerProfileId);
}
// Re-send the profile to people inside this owner's live studios after their handles changed.
// Sketchbook pages never show handles, so they are left alone.
function refreshStudioProfiles(profileId) {
  if (!SOCIAL_HANDLES_ENABLED || !profileId) return;
  for (const [code, room] of rooms) {
    if (!isArtistRoom(room) || room.ownerProfileId !== profileId || room.sketchbook) continue;
    broadcast(code, { type: 'room_profile', audience: room.audience, roomProfile: roomProfileFor(room, room.inktober ? inktoberState() : null, studioHandles(room)) });
  }
}

function publishInfo(room, code) {
  const gallery = normalizeGallery(room.gallery);
  return {
    code,
    audience: room.audience,
    title: room.title || null,
    listed: gallery.listed,
    description: gallery.description,
    tags: gallery.tags,
    inktober: room.inktober === true,
    event: gallery.event || (room.inktober ? INKTOBER_EVENT : null),
    publishedAt: gallery.publishedAt,
    moderationHidden: gallery.moderationHidden,
    painters: Array.isArray(room.painters) ? room.painters : [],
  };
}

async function artistOwnerIdentity(req, res) {
  const token = bearerToken(req);
  if (!token) { res.status(401).json({ error: 'signin_required' }); return null; }
  const identity = await verifyAccessToken(token);
  if (!identity || !identity.profileId) { res.status(401).json({ error: 'signin_required' }); return null; }
  return String(identity.profileId);
}

// How many artist studios one account owns across live + persisted rooms.
function countArtistRoomsFor(profileId) {
  const pid = String(profileId);
  let count = 0;
  rooms.forEach((room) => {
    if (isArtistRoom(room) && room.ownerProfileId === pid) count += 1;
  });
  for (const meta of dormantRoomMetas()) {
    if (rooms.has(meta.id)) continue;
    if (meta.audience === ARTIST_AUDIENCE && meta.ownerProfileId === pid) count += 1;
  }
  return count;
}

// Owner-only settings: publish state + the offline-manageable painter ACL.
app.get('/api/rooms/:code/artist', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`artistget:${clientIp(req)}`, 60, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (room.ownerProfileId !== pid) return res.status(403).json({ error: 'not_owner' });
  res.json(publishInfo(room, id));
});

// Explicit publish. Also the ONLY friends -> artist_public conversion path:
// an owner who publishes their private room opts it into the public studio
// model (publicly viewable, approved painters only). Nothing converts through
// GET, join, or any other implicit path.
app.post('/api/rooms/:code/publish', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  // Bounded per-owner: publishing toggles listing + rewrites the room file, so
  // it gets a throttle like every other write, generous enough that no real
  // owner ever notices (12/min).
  if (!rateOk(`artistpub:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (room.ownerProfileId !== pid) return res.status(403).json({ error: 'not_owner' });
  if (friendDirectory.reserved(id)) return res.status(409).json({ error: 'friend_room_private' });
  // Sketchbook page rooms are BOOK-managed: discovery is the book's public
  // visibility and pages never list individually, so a direct publish (which
  // would also rewrite the Inktober flag) is refused loudly, changing nothing.
  if (room.sketchbook) {
    return res.status(409).json({ error: 'book_managed', message: 'This room is a sketchbook page, its visibility and Inktober flag belong to the book, not the room.' });
  }
  if (FEATURED_CODES.has(id) || RETIRED_ROOM_CODES.has(id) || room.audience === 'kid_safe') {
    return res.status(400).json({ error: 'not_artist_room' });
  }
  if (room.audience !== 'friends' && room.audience !== ARTIST_AUDIENCE) {
    return res.status(400).json({ error: 'not_artist_room' });
  }
  const gallery = normalizeGallery(room.gallery);
  if (gallery.moderationHidden) {
    return res.status(403).json({ error: 'moderation_hidden', message: 'Moderators have hidden this studio from the gallery.' });
  }
  const body = req.body || {};
  if (Object.hasOwn(body, 'event') && body.event !== null && !getCommunityEvent(body.event)) {
    return res.status(400).json({ error: 'bad_event' });
  }
  const event = Object.hasOwn(body, 'event') ? body.event
    : (typeof body.inktober === 'boolean' ? (body.inktober ? INKTOBER_EVENT : (gallery.event !== INKTOBER_EVENT ? gallery.event : null))
      : (gallery.event || (room.inktober ? INKTOBER_EVENT : null)));
  let converted = false;
  const fields = validateArtistFields({ title: room.title, description: body.description, tags: body.tags }, scan);
  if (!fields.ok) {
    return res.status(400).json({ error: fields.error, message: fields.message });
  }
  if (room.audience === 'friends') {
    // A studio is a plain shared canvas. Converting a room mid-game, mid-film
    // or mid-story would either DESTROY that state (the studio model can't
    // hold it) or surface a blank studio preview, so the conversion is
    // refused with a clear conflict instead, and the private room is left
    // exactly as it was. Turn the mode off, then publish.
    if (room.sheetId?.startsWith('ai_')) {
      return res.status(409).json({ error: 'private_sheet', message: 'Remove the private AI coloring page before publishing this room.' });
    }
    const conflicts = [];
    if (room.gameEnabled || (room.game && room.game.phase)) conflicts.push('draw_guess');
    if (room.phoneEnabled || phoneActive(room)) conflicts.push('draw_phone');
    if (room.storybook?.enabled) conflicts.push('storybook');
    if (room.animationEnabled) conflicts.push('animation');
    if (conflicts.length) {
      return res.status(409).json({
        error: 'incompatible_state',
        conflicts,
        message: 'This room has an active game, film or story mode. Turn it off before publishing as a studio, nothing was changed.',
      });
    }
    // The explicit conversion: public viewing by link, NO inherited access -
    // friends who were drawing keep watching but must be approved to paint.
    if (room.lastClearedSheet?.startsWith('ai_')) room.lastClearedSheet = null;
    if (room.wipeReq?.sheetId?.startsWith('ai_')) cancelWipeRequest(room, 'blocked');
    room.audience = ARTIST_AUDIENCE;
    room.listed = false; // the kid-safe lobby flag never applies to studios
    room.painters = [];
    room.hostUserId = null; // no guest-host fallback in artist studios
    room.users.forEach((member) => {
      member.canPaint = canPaintIn(room, member);
      sendRoleChanged(room, member);
    });
    converted = true;
  }
  room.inktober = event === INKTOBER_EVENT;
  if (converted) {
    broadcast(id, { type: 'room_profile', audience: room.audience, roomProfile: roomProfileFor(room, room.inktober ? inktoberState() : null, studioHandles(room)) });
  }
  room.gallery = {
    ...gallery,
    listed: true,
    description: fields.description,
    tags: fields.tags,
    publishedAt: gallery.publishedAt || new Date().toISOString(),
    event,
  };
  persistRoom(id);
  res.json(publishInfo(room, id));
});

// Explicit unpublish: removes gallery discovery ONLY. The room link keeps
// working (artist_public stays publicly viewable), never a silent flip back
// to a private room.
app.post('/api/rooms/:code/unpublish', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  if (!rateOk(`artistunpub:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (room.ownerProfileId !== pid) return res.status(403).json({ error: 'not_owner' });
  if (room.audience !== ARTIST_AUDIENCE) return res.status(400).json({ error: 'not_artist_room' });
  // Book-managed pages never list individually, see publish above.
  if (room.sketchbook) {
    return res.status(409).json({ error: 'book_managed', message: 'This room is a sketchbook page, gallery discovery belongs to the book, which never lists its pages individually.' });
  }
  room.gallery = { ...normalizeGallery(room.gallery), listed: false };
  persistRoom(id);
  res.json(publishInfo(room, id));
});

// Owner-only ACL management for OFFLINE approved painters (live ones are
// handled over WS with a session target id). Opaque ids, owner only.
app.post('/api/rooms/:code/painters/revoke', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  // ACL edits are cheap but each one rewrites the room file and re-broadcasts
  // roles, bounded per owner (30/min), far above any real cleanup session.
  if (!rateOk(`artistrevoke:${pid}`, 30, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (room.ownerProfileId !== pid) return res.status(403).json({ error: 'not_owner' });
  if (room.audience !== ARTIST_AUDIENCE) return res.status(400).json({ error: 'not_artist_room' });
  const targetPid = String((req.body || {}).profileId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  if (!targetPid) return res.status(400).json({ error: 'bad_painter' });
  // Sketchbook page rooms: the BOOK owns the painter ACL across every page.
  // A room-local revoke would be silently re-granted by the next book ACL
  // sync, route it through the WHOLE book instead, which is also the only
  // semantics the UI can honestly offer here ("this account can no longer
  // paint" must hold on every page, not just this one).
  if (room.sketchbook) {
    const book = sketchbookById(room.sketchbook.book);
    if (!book) {
      // Fail closed: without the book record a direct-room edit is the only
      // lever left, but it would desynchronize the moment the book returns -
      // refuse loudly, leave every ACL untouched.
      return res.status(409).json({ error: 'book_missing', message: 'This page’s sketchbook record is missing, the room ACL was left untouched.' });
    }
    if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
    if (targetPid === book.ownerProfileId) return res.status(400).json({ error: 'cannot_revoke_owner' });
    book.artists = book.artists.filter((a) => a !== targetPid);
    persistSketchbook(book);
    applyBookArtistsToPages(book, targetPid, false);
    return res.json({ ok: true, book: book.id, painters: normalizePainters(book.artists.filter((p) => p !== book.ownerProfileId)) });
  }
  room.painters = (room.painters || []).filter((p) => p !== targetPid);
  // If that account happens to be connected, the revoke is immediate for them.
  room.users.forEach((member) => {
    if (member.profileId === targetPid) {
      member.canPaint = canPaintIn(room, member);
      sendRoleChanged(room, member);
      if (member.ws.readyState === 1) member.ws.send(JSON.stringify({ type: 'paint_requested', status: 'revoked' }));
    }
  });
  persistRoom(id);
  res.json({ ok: true, painters: room.painters });
});

// All listed, non-moderation-hidden artist studios, from BOTH live rooms and
// persisted offline ones, a restart must not empty the public gallery.
function artistGalleryEntries() {
  const out = new Map();
  rooms.forEach((room, code) => {
    if (!isArtistRoom(room)) return;
    const gallery = normalizeGallery(room.gallery);
    if (!gallery.listed || gallery.moderationHidden) return;
    out.set(code, {
      code,
      title: room.title || null,
      description: gallery.description,
      tags: gallery.tags,
      users: room.users.size,
      ops: room.history.length,
      event: gallery.event || (room.inktober ? INKTOBER_EVENT : null),
      publishedAt: gallery.publishedAt || '',
    });
  });
  for (const meta of dormantRoomMetas()) {
    if (out.has(meta.id) || meta.audience !== ARTIST_AUDIENCE) continue;
    const gallery = normalizeGallery(meta.gallery);
    if (!gallery.listed || gallery.moderationHidden) continue;
    out.set(meta.id, {
      code: meta.id,
      title: meta.title || null,
      description: gallery.description,
      tags: gallery.tags,
      users: 0,
      ops: Number.isFinite(meta.opCount) ? meta.opCount : 0,
      event: gallery.event || (meta.inktober ? INKTOBER_EVENT : null),
      publishedAt: gallery.publishedAt || '',
    });
  }
  return [...out.values()];
}

// The public, searchable gallery index. Sanitized: no account ids, no names,
// no emails, no location, exactly the contracted card keys.
app.get('/api/rooms/gallery', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`gallery:${clientIp(req)}`, 60, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const q = String(req.query.q || '').slice(0, 80).trim();
  const tag = String(req.query.tag || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
  const event = String(req.query.event || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40);
  const offset = Math.max(0, Math.min(100000, Number(req.query.offset) || 0));
  const limit = Math.max(1, Math.min(60, Number(req.query.limit) || 12));
  const all = artistGalleryEntries();
  // Popular tags across the whole listed set (filter chips), count-desc.
  const tagCounts = new Map();
  for (const entry of all) {
    for (const t of entry.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  }
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([tagName, count]) => ({ tag: tagName, count }));
  const filtered = all.filter((entry) =>
    galleryMatches(entry, q)
    && (!tag || entry.tags.includes(tag))
    && (!event || entry.event === event));
  // Deterministic: newest published first, code as the stable tie-break.
  filtered.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || '') || a.code.localeCompare(b.code));
  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit).map(galleryCard);
  res.json({ rooms: page, total, topTags });
});

// Admin moderation of gallery presence: a DISTINCT moderationHidden flag the
// owner cannot override (owner publish 403s while it is set).
app.post('/api/admin/rooms/:code/unpublish', (req, res) => {
  if (!adminGuard(req, res)) return;
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (!isArtistRoom(room)) return res.status(400).json({ error: 'not_artist_room' });
  room.gallery = { ...normalizeGallery(room.gallery), moderationHidden: true };
  persistRoom(id);
  if (room.ownerProfileId) refreshStudioProfiles(room.ownerProfileId); // hidden studios show no handles
  res.json({ ok: true, moderationHidden: true });
});
app.post('/api/admin/rooms/:code/restore', (req, res) => {
  if (!adminGuard(req, res)) return;
  const { id, room } = artistRoomForApi(req.params.code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (!isArtistRoom(room)) return res.status(400).json({ error: 'not_artist_room' });
  room.gallery = { ...normalizeGallery(room.gallery), moderationHidden: false };
  persistRoom(id);
  if (room.ownerProfileId) refreshStudioProfiles(room.ownerProfileId);
  res.json({ ok: true, moderationHidden: false });
});

// ---- Inktober sketchbooks (docs/SKETCHBOOKS-CONTRACT.md) ---------------------
// A BOOK groups up to 31 daily-prompt pages for one event. Every page is a
// DISTINCT ordinary artist_public room (created server-side, inktober-opted)
// so the existing brush/replay/watch stack is reused untouched; the book owns
// the cross-page rules: one book per owner+event, 6 distinct artist ACCOUNTS
// max, scoped revocable invite tokens (hashed on disk), and explicit public
// opt-in at creation. Books are discovered through this section ONLY, page
// rooms stay unlisted in the artist gallery (listed:false), so a page never
// double-lists and no private art is ever auto-published.

// The book store maps (SKETCHBOOK_DIR, sketchbooks, sketchbooksLoaded,
// bookByOwnerEvent, bookPageIndex) are declared next to ROOM_DIR above -
// getRoom/genRoomCode/the idle sweep need them from early boot on.

function sketchbookFile(id) {
  return join(SKETCHBOOK_DIR, `${String(id).replace(/[^a-z0-9_]/g, '')}.json`);
}

function loadSketchbooks() {
  if (sketchbooksLoaded) return;
  sketchbooksLoaded = true;
  let files = [];
  try { files = readdirSync(SKETCHBOOK_DIR).filter((f) => f.endsWith('.json')); } catch { return; }
  for (const f of files) {
    try {
      const book = normalizeBook(JSON.parse(readFileSync(join(SKETCHBOOK_DIR, f), 'utf8')));
      if (!book) continue;
      sketchbooks.set(book.id, book);
      // Two indexes, never both: an account book is found by owner+event, an
      // UNSAVED book by its device+event (until it is saved by an account).
      if (isGuestBook(book)) guestBookByDevice.set(`${book.guest.device}:${book.event}`, book.id);
      else bookByOwnerEvent.set(`${book.ownerProfileId}:${book.event}`, book.id);
      for (const page of book.pages) bookPageIndex.set(page.room, book.id);
    } catch { /* unreadable/mid-write, skipped, never fatal */ }
  }
}

// Books are small (a page list + hashes) so the write is sync+atomic.
function persistSketchbook(book) {
  try {
    mkdirSync(SKETCHBOOK_DIR, { recursive: true });
    writeFileSync(`${sketchbookFile(book.id)}.tmp`, JSON.stringify(book));
    renameSync(`${sketchbookFile(book.id)}.tmp`, sketchbookFile(book.id));
  } catch { /* best effort, the next mutation retries */ }
}

// room code -> { ops, watching, hidden } for one book's pages, sourced from
// live rooms AND persisted metas so dormant pages still report correctly.
// Callers looping over MANY books (the gallery) pass one shared dormant
// snapshot so the readdir+stat scan happens ONCE per request, not per book.
function sketchbookPageInfo(book, sharedDormant = null) {
  let dormant = sharedDormant;
  const info = {};
  for (const page of book.pages) {
    const live = rooms.get(page.room);
    if (live) {
      info[page.room] = {
        ops: live.history.length,
        watching: live.users.size,
        hidden: normalizeGallery(live.gallery).moderationHidden,
      };
      continue;
    }
    if (!dormant) dormant = new Map(dormantRoomMetas().map((m) => [m.id, m]));
    const meta = dormant.get(page.room);
    info[page.room] = {
      ops: meta ? meta.opCount : 0,
      watching: 0,
      hidden: meta ? normalizeGallery(meta.gallery).moderationHidden : false,
    };
  }
  return info;
}

// The shared stamp of a page room: public metadata, the inktober opt-in and
// the IMMUTABLE page back-reference. `guest` pages are ordinary PUBLIC rooms
// (anonymous drawing is allowed there exactly like the shared Ink & Pencil
// room) whose drawing right is held by ONE device until the book is saved;
// account pages are artist studios, publicly viewable and never publicly
// editable. Discovery comes from the BOOK in both cases: listed is always false.
function stampSketchbookPageRoom(room, book, page) {
  room.listed = false;
  const base = book.title ? `${book.title}, Day ${page.day}` : `Inktober sketchbook, Day ${page.day}`;
  room.title = base.slice(0, 40);
  room.hostUserId = null; // no guest-host fallback on a page
  room.gallery = { ...defaultGallery() }; // discovery is the BOOK's, never this room's
  room.inktober = true;
  room.sketchbook = { book: book.id, day: page.day, prompt: page.prompt, date: page.date };
  if (isGuestBook(book)) {
    // Unsaved: a plain public room. Anyone may watch, the device that started
    // the book may draw (enforced per connection, see guestOwnsBook), and the
    // room behaves like the shared public mural in every other way.
    room.audience = 'kid_safe';
    room.ownerProfileId = null;
    room.painters = [];
    room.inkOnly = false;
  } else {
    room.audience = ARTIST_AUDIENCE;
    room.ownerProfileId = book.ownerProfileId;
    room.painters = normalizePainters(book.artists.filter((p) => p !== book.ownerProfileId));
  }
  return room;
}

// A page's room, materialized from the book (fresh server-minted code).
function materializeSketchbookPageRoom(book, page) {
  const room = stampSketchbookPageRoom(getRoom(page.room), book, page);
  persistRoom(page.room);
  return room;
}

// ---- saving an unsaved book --------------------------------------------------

// Flip one page room from "unsaved public mural" to an ordinary artist studio
// owned by the account, live or on disk. `keepRef` false detaches the room from
// the book entirely (used only for a duplicate prompt day during a merge): the
// artwork survives as an unlisted studio of the new owner.
function flipPageRoomToStudio(book, page, keepRef = true) {
  const code = page.room;
  const live = rooms.get(code);
  const painters = normalizePainters(book.artists.filter((p) => p !== book.ownerProfileId));
  if (!live) {
    if (!existsSync(roomFile(code))) return;
    try {
      const path = roomFile(code);
      const data = JSON.parse(readFileSync(path, 'utf8'));
      data.audience = ARTIST_AUDIENCE;
      data.listed = false;
      data.ownerProfileId = book.ownerProfileId;
      data.hostUserId = null;
      data.painters = painters;
      data.gallery = defaultGallery();
      data.sketchbook = keepRef ? { book: book.id, day: page.day, prompt: page.prompt, date: page.date } : null;
      writeFileSync(`${path}.tmp`, JSON.stringify(data));
      renameSync(`${path}.tmp`, path);
    } catch { /* the next mutation retries */ }
    return;
  }
  live.audience = ARTIST_AUDIENCE;
  live.listed = false;
  live.ownerProfileId = book.ownerProfileId;
  live.hostUserId = null;
  live.painters = painters;
  live.gallery = { ...defaultGallery() };
  // The page keeps its immutable day/prompt stamp, but the BOOK it points at
  // can CHANGE: a merge moves a page into the account's own book, and leaving
  // the old reference behind would point the room at the (deleted) unsaved
  // book, so every join would fail closed as book_private.
  live.sketchbook = keepRef
    ? { book: book.id, day: page.day, prompt: page.prompt, date: page.date }
    : null;
  // Everyone connected is re-roled at once: the account that just saved the
  // book draws, everybody else (including the other tabs of the same device)
  // becomes a viewer, exactly like any other artist studio.
  live.users.forEach((member) => {
    const before = member.canPaint !== false;
    member.canPaint = canPaintIn(live, member);
    if ((member.canPaint !== false) !== before) sendRoleChanged(live, member);
  });
  persistRoom(code);
}

// Hand the unsaved book to the account that saved it: the guest binding and its
// token digest are dropped, the public flag (and every page's artwork) stays.
function adoptGuestBook(book, pid) {
  const device = book.guest ? book.guest.device : null;
  book.ownerProfileId = String(pid);
  book.artists = [String(pid)];
  book.guest = null;
  book.pages.sort((a, b) => a.day - b.day);
  persistSketchbook(book);
  if (device) guestBookByDevice.delete(`${device}:${book.event}`);
  bookByOwnerEvent.set(`${book.ownerProfileId}:${book.event}`, book.id);
  for (const page of book.pages) flipPageRoomToStudio(book, page);
  return book;
}

// The account already had a book for the event: keep the artwork. Days the
// account's book lacks move across as they are; a duplicate day keeps whichever
// page has drawing and detaches the other into an unlisted studio, so nothing
// painted is ever thrown away by saving a book.
function mergeGuestBookInto(guest, target) {
  const guestInfo = sketchbookPageInfo(guest);
  const targetInfo = sketchbookPageInfo(target);
  const targetDays = new Map(target.pages.map((p) => [p.day, p]));
  for (const page of guest.pages) {
    const dupe = targetDays.get(page.day);
    if (!dupe) {
      target.pages.push(page);
      targetDays.set(page.day, page);
      bookPageIndex.set(page.room, target.id);
      flipPageRoomToStudio(target, page);
      continue;
    }
    const guestOps = (guestInfo[page.room] || {}).ops || 0;
    const dupeOps = (targetInfo[dupe.room] || {}).ops || 0;
    if (guestOps > dupeOps) {
      // The unsaved page has the drawing: it wins the day, and the account's
      // empty page becomes an unlisted studio of the same owner.
      target.pages = target.pages.filter((p) => p !== dupe);
      bookPageIndex.delete(dupe.room);
      flipPageRoomToStudio(target, dupe, false);
      target.pages.push(page);
      targetDays.set(page.day, page);
      bookPageIndex.set(page.room, target.id);
      flipPageRoomToStudio(target, page);
    } else {
      bookPageIndex.delete(page.room);
      flipPageRoomToStudio(target, page, false);
    }
  }
  target.pages.sort((a, b) => a.day - b.day);
  persistSketchbook(target);
  return target;
}

// Drop a book RECORD (indexes + file) without touching its page rooms: used
// after a merge has already moved the pages to the account's book.
function forgetBookRecord(book) {
  sketchbooks.delete(book.id);
  if (isGuestBook(book)) guestBookByDevice.delete(`${book.guest.device}:${book.event}`);
  else if (book.ownerProfileId) bookByOwnerEvent.delete(`${book.ownerProfileId}:${book.event}`);
  try { unlinkSync(sketchbookFile(book.id)); } catch { /* no file */ }
}

// Drop a book record (used by the merge above and the unsaved-book sweep).
function dropBook(book) {
  for (const page of book.pages) {
    bookPageIndex.delete(page.room);
    if (rooms.has(page.room)) closeRoom(page.room, 'unsaved sketchbook expired');
    else {
      try { unlinkSync(roomFile(page.room)); } catch { /* no file */ }
      try { unlinkSync(historyFile(page.room)); } catch { /* no history base */ }
      try { unlinkSync(opLogFile(page.room)); } catch { /* no op log */ }
    }
  }
  forgetBookRecord(book);
}

// An unsaved book that never got a single stroke is not art, it is a stray
// record: reap it (and its empty page rooms) after the documented window. A
// book with ANY artwork is never swept here: artwork is never destroyed, and
// the device can still save it later.
function sweepUnsavedBooks(now = Date.now()) {
  loadSketchbooks();
  for (const book of [...sketchbooks.values()]) {
    if (!isGuestBook(book)) continue;
    const age = now - (Date.parse(book.guest.createdAt) || 0);
    if (age < SKETCHBOOK_GUEST_MAX_EMPTY_MS) continue;
    const info = sketchbookPageInfo(book);
    const ops = book.pages.reduce((n, p) => n + ((info[p.room] || {}).ops || 0), 0);
    if (ops > 0) continue;
    try { dropBook(book); } catch { /* best effort */ }
  }
}
// A boot run + a periodic tick, so the window cannot be missed by a server
// that restarts more often than the interval (this server restarts on every
// deploy). SKETCHBOOK_GUEST_SWEEP_MS overrides the period; 0 disables the
// timer (the boot run still happens), which is what an isolated test uses to
// observe the sweep on demand instead of waiting an hour.
const SKETCHBOOK_GUEST_SWEEP_MS = Math.max(0, Number(process.env.SKETCHBOOK_GUEST_SWEEP_MS ?? 3600_000) || 0);
sweepUnsavedBooks();
const unsavedBookSweepTimer = SKETCHBOOK_GUEST_SWEEP_MS > 0
  ? setInterval(() => sweepUnsavedBooks(), SKETCHBOOK_GUEST_SWEEP_MS)
  : null;
if (unsavedBookSweepTimer && unsavedBookSweepTimer.unref) unsavedBookSweepTimer.unref();

// The book ACL is the single source of truth for every page room's painter
// list. Applies to live rooms (with immediate account-wide role recompute +
// notification on EVERY connected session, matching the paint_approve rules)
// and to persisted offline room files (a restart must not resurrect access).
function applyBookArtistsToPages(book, changedPid = null, granted = null) {
  const painters = normalizePainters(book.artists.filter((p) => p !== book.ownerProfileId));
  for (const page of book.pages) {
    const code = page.room;
    const live = rooms.get(code);
    if (live) {
      live.painters = painters;
      live.users.forEach((member) => {
        if (!member.profileId) return;
        const before = member.canPaint !== false;
        member.canPaint = canPaintIn(live, member);
        const after = member.canPaint !== false;
        if (before !== after) {
          sendRoleChanged(live, member);
          if (changedPid && member.profileId === changedPid && granted !== null && member.ws.readyState === 1) {
            member.ws.send(JSON.stringify({ type: 'paint_requested', status: granted ? 'approved' : 'revoked' }));
          }
        }
      });
      persistRoom(code);
    } else if (existsSync(roomFile(code))) {
      try {
        const path = roomFile(code);
        const data = JSON.parse(readFileSync(path, 'utf8'));
        data.painters = painters;
        writeFileSync(`${path}.tmp`, JSON.stringify(data));
        renameSync(`${path}.tmp`, path);
      } catch { /* the next mutation retries */ }
    }
  }
  if (book.public !== true || book.moderationHidden) closeUnauthorizedBookSessions(book);
}

function sketchbookById(raw) {
  loadSketchbooks();
  const id = String(raw || '').replace(/[^a-z0-9_]/g, '').slice(0, 24);
  return sketchbooks.get(id) || null;
}

// Retained asset ids are not privacy grants: check their SOURCE book now,
// including reservation records when room metadata has disappeared. No account
// requirement is added to ordinary rooms, coloring sheets or public guest books.
function canReadSourceBook(roomId, pid) {
  const ref = storedSketchbookRef(roomId) || rooms.get(roomId)?.sketchbook;
  if (!ref) return true;
  const book = sketchbookById(ref.book);
  if (!book || !book.pages.some((p) => p.room === roomId)) return false;
  return isBookOwner(book, pid) || isBookArtist(book, pid)
    || (book.public === true && !book.moderationHidden);
}
async function canReadSourceAsset(req, roomId) {
  if (!roomId) return false;
  const identity = await sketchbookOptionalIdentity(req);
  return canReadSourceBook(roomId, identity?.profileId);
}

// Optional auth for the PUBLIC read endpoints: owner/artist flags only ever
// ADD information for the caller's own account, guests get the public view.
async function sketchbookOptionalIdentity(req) {
  const token = bearerToken(req);
  return token ? verifyAccessToken(token) : null;
}

// Create OR resume the caller's book for an event. Visibility is EXPLICIT at
// create and defaults to PRIVATE (the safe end): a book becomes publicly
// viewable only via public:true here, or the owner flipping it later through
// POST .../visibility. Resume NEVER changes visibility, the existing book
// comes back exactly as it is. The resume-check → mint → index-write run
// with no await between them, so racing tabs cannot mint two books.
app.post('/api/sketchbooks', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const token = bearerToken(req);
  const identity = token ? await verifyAccessToken(token) : null;
  if (!ACCOUNTS_CONFIGURED || !identity || !identity.profileId) {
    return res.status(401).json({ error: 'accounts_required' });
  }
  const pid = String(identity.profileId);
  const body = req.body || {};
  const event = typeof body.event === 'string' && body.event ? body.event.slice(0, 40) : SKETCHBOOK_EVENT;
  if (event !== SKETCHBOOK_EVENT) return res.status(400).json({ error: 'bad_event' });
  if (!rateOk(`skb:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const key = `${pid}:${event}`;
  const existingId = bookByOwnerEvent.get(key);
  if (existingId && sketchbooks.has(existingId)) {
    const book = sketchbooks.get(existingId);
    return res.json({ resumed: true, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
  }
  let title = null;
  if (typeof body.title === 'string' && body.title.trim()) {
    const fields = validateArtistFields({ title: body.title, description: '', tags: [] }, scan);
    if (!fields.ok) return res.status(400).json({ error: fields.error, message: fields.message });
    title = (fields.title || '').slice(0, SKETCHBOOK_TITLE_MAX) || null;
  }
  const book = {
    id: mintBookId(), event, ownerProfileId: pid, title,
    public: body.public === true, moderationHidden: false,
    artists: [pid], pages: [], invites: [],
    createdAt: new Date().toISOString(),
  };
  while (sketchbooks.has(book.id) || existsSync(sketchbookFile(book.id))) book.id = mintBookId();
  sketchbooks.set(book.id, book);
  bookByOwnerEvent.set(key, book.id);
  persistSketchbook(book);
  res.json({ resumed: false, book: bookPublicView(book, {}, { owner: true }) });
});

// The public, paginated sketchbook gallery: explicit-opt-in books with REAL
// drawing on at least one visible page. offset/limit (limit <= 60) with an
// honest total, load-more walks the whole set, there is no silent cap.
app.get('/api/sketchbooks', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`skbgallery:${clientIp(req)}`, 60, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  loadSketchbooks();
  const event = String(req.query.event || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40);
  const offset = Math.max(0, Math.min(100000, Number(req.query.offset) || 0));
  const limit = Math.max(1, Math.min(60, Number(req.query.limit) || 12));
  const all = [];
  // ONE dormant-meta scan per request, shared across every candidate book
  // (built lazily so an empty/filtered-out set costs nothing).
  let dormantById = null;
  for (const book of sketchbooks.values()) {
    if (event && book.event !== event) continue;
    if (!dormantById) dormantById = new Map(dormantRoomMetas().map((m) => [m.id, m]));
    const info = sketchbookPageInfo(book, dormantById);
    if (!bookGalleryEligible(book, info)) continue;
    all.push({ book, info });
  }
  all.sort((a, b) => b.book.createdAt.localeCompare(a.book.createdAt) || a.book.id.localeCompare(b.book.id));
  const total = all.length;
  const books = all.slice(offset, offset + limit).map(({ book, info }) => bookGalleryCard(book, info));
  res.json({ books, total });
});

// The caller's own book for an event (owner view with invite/artist admin).
app.get('/api/sketchbooks/mine', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  const event = String(req.query.event || SKETCHBOOK_EVENT).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40);
  const id = bookByOwnerEvent.get(`${pid}:${event}`);
  const book = id ? sketchbooks.get(id) : null;
  if (!book) return res.status(404).json({ error: 'not_found' });
  res.json({ book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
});

// ---- unsaved (guest) sketchbooks: draw now, save later -----------------------
// A visitor with no account taps an Inktober prompt and lands in the drawing
// experience straight away (accounts stay optional, as everywhere else): this
// mints, or resumes, the DEVICE's UNSAVED public book for the event and answers
// with the page room for the requested (or today's) prompt. The book is public
// and appears in the Inktober sketchbook strip as soon as it holds real
// drawing; only the device that started it may draw on its pages, and signing
// up hands the whole book to the account (POST /api/sketchbooks/claim). The
// save token is returned ONCE, on first creation, and only its SHA-256 persists.
app.post('/api/sketchbooks/guest', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const body = req.body || {};
  const device = sanitizeKey(body.device);
  if (!device || device.length < 6) return res.status(400).json({ error: 'bad_device' });
  const ip = clientIp(req);
  if (blockFor([`dev:${device}`, `ip:${ip}`])) return res.status(403).json({ error: 'blocked' });
  if (!rateOk(`skbguest:${device}`, 40, 60_000) || !rateOk(`skbguestip:${ip}`, 80, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const state = inktoberState();
  const event = SKETCHBOOK_EVENT;
  const key = `${device}:${event}`;
  let book = null;
  let token = null;
  const existingId = guestBookByDevice.get(key);
  if (existingId) {
    const candidate = sketchbooks.get(existingId);
    // A resumed visit gets the SAME book (and the artwork already on it) -
    // never a second one, and never somebody else's.
    if (isGuestBook(candidate) && candidate.guest.device === device) book = candidate;
    else guestBookByDevice.delete(key);
  }
  if (!book) {
    book = {
      id: mintBookId(), event, ownerProfileId: null, title: null, public: true,
      moderationHidden: false, guest: null, artists: [], pages: [], invites: [],
      createdAt: new Date().toISOString(),
    };
    token = mintClaimToken(); // shown ONCE: this is what saves the book later
    book.guest = { device, claimHash: hashClaimToken(token), createdAt: book.createdAt };
    while (sketchbooks.has(book.id) || existsSync(sketchbookFile(book.id))) book.id = mintBookId();
    sketchbooks.set(book.id, book);
    guestBookByDevice.set(key, book.id);
    persistSketchbook(book);
  }
  let day = body.day;
  if (day == null || day === '') {
    if (state.phase === 'active' && state.day != null) day = state.day;
    else return res.status(400).json({ error: 'need_day', message: 'Pick a prompt day to draw.' });
  }
  const entry = promptForDay(state.prompts, day);
  if (!entry) return res.status(400).json({ error: 'bad_day', message: 'That day is not on the official Inktober prompt list.' });
  let page = book.pages.find((p) => p.day === entry.day) || null;
  if (!page) {
    if (book.pages.length >= SKETCHBOOK_MAX_PAGES) {
      return res.status(400).json({ error: 'book_full', message: `A sketchbook holds ${SKETCHBOOK_MAX_PAGES} pages, one per prompt day.` });
    }
    page = { room: genRoomCode(), day: entry.day, prompt: entry.prompt, date: entry.date, createdAt: new Date().toISOString() };
    book.pages.push(page);
    book.pages.sort((a, b) => a.day - b.day);
    bookPageIndex.set(page.room, book.id); // reserve the code before it materializes
    materializeSketchbookPageRoom(book, page);
    persistSketchbook(book);
  } else if (!rooms.has(page.room) && !existsSync(roomFile(page.room))) {
    materializeSketchbookPageRoom(book, page); // reaped or never written: rematerialize
  }
  res.json({
    ok: true, unsaved: true, public: true, resumed: !token, bookId: book.id,
    page: { room: page.room, day: page.day, prompt: page.prompt, date: page.date },
    room: page.room, url: `/join/${page.room}`,
    ...(token ? { token } : {}),
  });
});

// SAVE an unsaved book: the signed-in account adopts the book its device
// started. The token proves the caller is the device that drew the pages; an
// account that already has a book for the event keeps it and the unsaved pages
// merge into it, so nothing painted is ever dropped by saving.
app.post('/api/sketchbooks/claim', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const token = bearerToken(req);
  const identity = token ? await verifyAccessToken(token) : null;
  if (!ACCOUNTS_CONFIGURED || !identity || !identity.profileId) {
    return res.status(401).json({ error: 'accounts_required' });
  }
  const pid = String(identity.profileId);
  if (!rateOk(`skbclaim:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const raw = String((req.body || {}).token || '');
  if (!/^sbkc_[A-Za-z0-9_-]{10,80}$/.test(raw)) return res.status(400).json({ error: 'bad_token' });
  const hash = hashClaimToken(raw);
  let book = null;
  for (const candidate of sketchbooks.values()) {
    if (guestBookMatchesClaim(candidate, hash)) { book = candidate; break; }
  }
  if (!book) {
    return res.status(404).json({
      error: 'claim_invalid',
      message: 'We could not find the unsaved sketchbook for this browser.',
    });
  }
  const existingId = bookByOwnerEvent.get(`${pid}:${book.event}`);
  const target = existingId && sketchbooks.has(existingId) ? sketchbooks.get(existingId) : null;
  let saved = book;
  let merged = false;
  if (target) {
    mergeGuestBookInto(book, target); // pages move; the empty record goes
    forgetBookRecord(book);
    saved = target;
    merged = true;
  } else {
    saved = adoptGuestBook(book, pid);
  }
  res.json({
    ok: true, adopted: !merged, merged, bookId: saved.id,
    book: bookPublicView(saved, sketchbookPageInfo(saved), { owner: true }),
  });
});


// Redeem an invitation token. The token itself never touches disk (only its
// SHA-256) and never appears in any response. Acceptance resolves to the
// AUTHENTICATED account, never a name or a client-asserted id, and the
// check, mutate and persist steps run synchronously, so one token pasted into
// two tabs at once cannot double-redeem or overflow the 6-artist cap.
app.post('/api/sketchbooks/accept', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const token = bearerToken(req);
  const identity = token ? await verifyAccessToken(token) : null;
  if (!ACCOUNTS_CONFIGURED || !identity || !identity.profileId) {
    return res.status(401).json({ error: 'accounts_required' });
  }
  const pid = String(identity.profileId);
  if (!rateOk(`skbaccept:${pid}`, 10, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const raw = String((req.body || {}).token || '');
  if (!/^sbk_[A-Za-z0-9_-]{10,80}$/.test(raw)) return res.status(400).json({ error: 'bad_token' });
  const hash = hashInviteToken(raw);
  let book = null;
  let invite = null;
  for (const candidate of sketchbooks.values()) {
    const hit = candidate.invites.find((inv) => inv.hash === hash && !inv.revokedAt);
    if (hit) { book = candidate; invite = hit; break; }
  }
  if (!book || !invite) return res.status(404).json({ error: 'invite_invalid', message: 'That invitation link is invalid or was revoked.' });
  if (book.ownerProfileId === pid) {
    return res.status(400).json({ error: 'own_book', message: 'This is your own sketchbook, you can already draw in it.' });
  }
  let joined = false;
  if (!isBookArtist(book, pid)) {
    if (!bookHasCapacity(book)) {
      return res.status(403).json({ error: 'book_full', message: `This sketchbook already has its ${SKETCHBOOK_MAX_ARTISTS} artists.` });
    }
    book.artists.push(pid);
    joined = true;
  }
  invite.uses += 1;
  persistSketchbook(book);
  applyBookArtistsToPages(book, pid, true);
  res.json({
    ok: true, joined, bookId: book.id,
    book: bookPublicView(book, sketchbookPageInfo(book), { owner: false }),
  });
});

// Banner data for one page room: which book it belongs to, its pinned
// (immutable) day/prompt/date, flip neighbours, and the caller's role.
app.get('/api/sketchbooks/by-room/:code', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`skbbyroom:${clientIp(req)}`, 60, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  loadSketchbooks();
  const code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  let book = null;
  let page = null;
  for (const candidate of sketchbooks.values()) {
    const hit = candidate.pages.find((p) => p.room === code);
    if (hit) { book = candidate; page = hit; break; }
  }
  if (!book || !page) return res.status(404).json({ error: 'not_a_page' });
  const identity = await sketchbookOptionalIdentity(req);
  const pid = identity && identity.profileId ? String(identity.profileId) : null;
  // The caller's DEVICE key (?dk=), guarded AHEAD of the private-book gate: an
  // UNSAVED book is public and its pages are outside any account ACL, so the
  // only thing the device key decides is whether THIS caller is the one that
  // started the book (and may therefore draw on it, and save it).
  const rawDk = String(req.get('X-Drawesome-Device-Key') ?? req.query.dk ?? req.query.device ?? '');
  const dk = /^[a-zA-Z0-9_-]{6,64}$/.test(rawDk) ? rawDk : null;
  // Invalid explicit account credentials must not fall back to device proof.
  const guestOwner = (!bearerToken(req) || !!identity) && isGuestBook(book) && !!dk && book.guest.device === dk;
  const unsaved = isGuestBook(book);
  // A moderation-hidden book's banner is owner-only; a PRIVATE book's banner
  // is the book team's (owner + artists). Everyone else gets the same 404 a
  // non-page room returns, no metadata leaks through the banner either.
  if (book.moderationHidden && !isBookOwner(book, pid) && !guestOwner) return res.status(404).json({ error: 'not_a_page' });
  if (book.public !== true && !isBookOwner(book, pid) && !isBookArtist(book, pid) && !guestOwner) {
    return res.status(404).json({ error: 'not_a_page' });
  }
  const index = book.pages.indexOf(page);
  const prev = index > 0 ? book.pages[index - 1] : null;
  const next = index < book.pages.length - 1 ? book.pages[index + 1] : null;
  res.json({
    bookId: book.id,
    event: book.event,
    title: book.title,
    public: book.public === true,
    // UNSAVED: started by a visitor with no account yet. isGuestOwner is true
    // only for the device that started it (the caller that must be offered the
    // "sign up to save" prompt, and the only one that can draw).
    unsaved,
    isGuestOwner: guestOwner,
    day: page.day,
    prompt: page.prompt,
    date: page.date,
    pageIndex: index,
    pageCount: book.pages.length,
    maxPages: SKETCHBOOK_MAX_PAGES,
    artistCount: book.artists.length,
    maxArtists: SKETCHBOOK_MAX_ARTISTS,
    prevRoom: prev ? prev.room : null,
    nextRoom: next ? next.room : null,
    isOwner: isBookOwner(book, pid),
    isArtist: isBookArtist(book, pid),
    canDraw: isBookOwner(book, pid) || isBookArtist(book, pid) || guestOwner,
  });
});

// The public book reader. Hidden pages are omitted for strangers; the owner
// sees them flagged. No account ids, no invite material in the public view.
app.get('/api/sketchbooks/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!rateOk(`skbget:${clientIp(req)}`, 60, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  const identity = await sketchbookOptionalIdentity(req);
  const pid = identity && identity.profileId ? String(identity.profileId) : null;
  const owner = isBookOwner(book, pid);
  // Hidden books are owner-only; PRIVATE books are the book team's, the
  // public reader closes to everyone else (indistinguishable from no book).
  if (book.moderationHidden && !owner) return res.status(404).json({ error: 'not_found' });
  if (book.public !== true && !owner && !isBookArtist(book, pid)) {
    return res.status(404).json({ error: 'not_found' });
  }
  res.json({
    book: bookPublicView(book, sketchbookPageInfo(book), { owner }),
    isArtist: isBookArtist(book, pid),
  });
});

// Add a page. The day comes from the client ONLY as a selection from the
// server's verified official prompt list, the prompt + date are stamped
// server-side and immutable afterwards (a daily rollover never rewrites a
// page). Omitting the day during the active event picks TODAY server-side.
// Duplicate days resume the existing page idempotently; the check → mint runs
// synchronously, so racing adds cannot create two rooms for one day.
app.post('/api/sketchbooks/:id/pages', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  // Bounded but generous: filling a whole 31-page book in one sitting is a
  // legitimate flow, and the 31-page hard cap bounds total spam anyway.
  if (!rateOk(`skbpage:${pid}`, 40, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
  const state = inktoberState();
  let day = (req.body || {}).day;
  if (day == null || day === '') {
    if (state.phase === 'active' && state.day != null) day = state.day;
    else return res.status(400).json({ error: 'need_day', message: 'Pick a prompt day for this page.' });
  }
  const entry = promptForDay(state.prompts, day);
  if (!entry) return res.status(400).json({ error: 'bad_day', message: 'That day is not on the official Inktober prompt list.' });
  const existing = book.pages.find((p) => p.day === entry.day);
  if (existing) {
    return res.json({ resumed: true, page: existing, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
  }
  if (book.pages.length >= SKETCHBOOK_MAX_PAGES) {
    return res.status(400).json({ error: 'book_full', message: `A sketchbook holds ${SKETCHBOOK_MAX_PAGES} pages, one per prompt day.` });
  }
  const page = { room: genRoomCode(), day: entry.day, prompt: entry.prompt, date: entry.date, createdAt: new Date().toISOString() };
  book.pages.push(page);
  book.pages.sort((a, b) => a.day - b.day);
  bookPageIndex.set(page.room, book.id); // reserve the code immediately
  materializeSketchbookPageRoom(book, page);
  persistSketchbook(book);
  res.json({ resumed: false, page, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
});

// Mint a scoped, revocable invitation. The raw token is returned ONCE here
// and never stored, only its SHA-256 persists, and it never appears in any
// list or public response.
app.post('/api/sketchbooks/:id/invites', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  if (!rateOk(`skbinvite:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
  const active = book.invites.filter((inv) => !inv.revokedAt);
  if (active.length >= SKETCHBOOK_MAX_ACTIVE_INVITES) {
    return res.status(400).json({ error: 'too_many_invites', message: 'Revoke an old invitation link before minting a new one.' });
  }
  const token = mintInviteToken();
  const invite = {
    id: `inv_${randomBytes(6).toString('hex')}`,
    hash: hashInviteToken(token),
    createdAt: new Date().toISOString(),
    revokedAt: null,
    uses: 0,
  };
  book.invites.push(invite);
  persistSketchbook(book);
  res.json({
    inviteId: invite.id,
    token, // shown ONCE, copy it now
    url: `/sketchbook/invite/${token}`,
    book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }),
  });
});

// Revoke an invitation link: future redemptions fail; artists who already
// joined keep their access (remove them through the artists/revoke route).
app.post('/api/sketchbooks/:id/invites/:inviteId/revoke', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
  const inviteId = String(req.params.inviteId || '').replace(/[^a-z0-9_]/g, '').slice(0, 24);
  const invite = book.invites.find((inv) => inv.id === inviteId);
  if (!invite) return res.status(404).json({ error: 'not_found' });
  if (!invite.revokedAt) {
    invite.revokedAt = new Date().toISOString();
    persistSketchbook(book);
  }
  res.json({ ok: true, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
});

// Remove an artist from the WHOLE book: every page room's ACL updates at once
// (live rooms recompute + notify every connected session of that account on
// every page; offline room files are rewritten so a restart can't resurrect
// access) and future joins find no grant. The owner can never be removed.
app.post('/api/sketchbooks/:id/artists/revoke', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  if (!rateOk(`skbrevoke:${pid}`, 30, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
  const target = String((req.body || {}).profileId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  if (!target) return res.status(400).json({ error: 'bad_artist' });
  if (target === book.ownerProfileId) return res.status(400).json({ error: 'cannot_revoke_owner' });
  if (!book.artists.includes(target)) return res.status(404).json({ error: 'not_an_artist' });
  book.artists = book.artists.filter((a) => a !== target);
  persistSketchbook(book);
  applyBookArtistsToPages(book, target, false);
  res.json({ ok: true, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
});

// Owner-only visibility switch: { public: boolean } → { book } (owner view).
// Persists the book flag (no-store, like every book endpoint). A public →
// PRIVATE downgrade sweeps EVERY page room at once: anonymous spectators and
// non-team members are told why and disconnected on every page, so a
// downgrade can never leave a stranger watching a now-private page. The
// book's owner + artists keep their sessions; private → public changes no
// one's socket (new watchers simply pass the gates again).
app.post('/api/sketchbooks/:id/visibility', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  loadSketchbooks();
  const pid = await artistOwnerIdentity(req, res);
  if (!pid) return;
  if (!rateOk(`skbvis:${pid}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  if (!isBookOwner(book, pid)) return res.status(403).json({ error: 'not_owner' });
  const isPublic = (req.body || {}).public;
  if (typeof isPublic !== 'boolean') return res.status(400).json({ error: 'bad_visibility' });
  const downgrade = book.public === true && !isPublic;
  book.public = isPublic;
  persistSketchbook(book);
  if (downgrade) closeUnauthorizedBookSessions(book);
  res.json({ ok: true, book: bookPublicView(book, sketchbookPageInfo(book), { owner: true }) });
});

// The downgrade sweep: every live page room of the book loses its anonymous
// spectators and its non-team members (role flip first, then the close), on
// EVERY page at once. Admin modwatch sockets are untouched.
function closeUnauthorizedBookSessions(book) {
  for (const page of book.pages) {
    const live = rooms.get(page.room);
    if (!live) continue;
    live.users.forEach((member) => {
      if (isBookOwner(book, member.profileId) || isBookArtist(book, member.profileId)) return;
      member.canPaint = false;
      sendRoleChanged(live, member);
      try {
        if (member.ws.readyState === 1) {
          member.ws.send(JSON.stringify({ type: 'room_blocked', reason: 'book_private' }));
          member.ws.close(1008, 'book is private');
        }
      } catch { /* ignore */ }
    });
    live.spectators.forEach((sock) => {
      try {
        if (sock.readyState === 1) {
          sock.send(JSON.stringify({ type: 'room_blocked', reason: 'book_private' }));
          sock.close(1008, 'book is private');
        }
      } catch { /* ignore */ }
    });
  }
}

// Admin moderation of book discovery: a DISTINCT moderationHidden flag the
// owner cannot override. Hidden books leave the gallery immediately; their
// pages remain covered by the existing room-level report/admin pathways.
app.post('/api/admin/sketchbooks/:id/hide', (req, res) => {
  if (!adminGuard(req, res)) return;
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  book.moderationHidden = true;
  persistSketchbook(book);
  closeUnauthorizedBookSessions(book);
  res.json({ ok: true, moderationHidden: true });
});
app.post('/api/admin/sketchbooks/:id/restore', (req, res) => {
  if (!adminGuard(req, res)) return;
  const book = sketchbookById(req.params.id);
  if (!book) return res.status(404).json({ error: 'not_found' });
  book.moderationHidden = false;
  persistSketchbook(book);
  res.json({ ok: true, moderationHidden: false });
});

// One segment's complete film data for the client-side production exporter:
// scene metadata + every visible op, replayed offline through the shared op
// interpreter. Animation rooms only. Access model matches invites: knowing
// the room code = being in the crew. Never materializes rooms for probes.
app.get('/api/rooms/:code/film', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  // Serializing a whole segment's history is a heavy, event-loop-blocking
  // sync stringify (up to MAX_ANIM_ROOM_OPS ops). FLIPBOOK's code is public, so
  // gate per-IP or an anon client could loop this and jank every live canvas.
  // Keyed on the VISITOR. req.ip behind the tunnel is the tunnel's one address,
  // so this used to be a single site-wide bucket any one client could drain.
  if (!rateOk(`film:${clientIp(req)}`)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9_-]/gi, '').slice(0, 16);
  if (!code || (!rooms.has(code) && !existsSync(roomFile(code)))) {
    return res.status(404).json({ error: 'not_found' });
  }
  const room = getRoom(code);
  if (room.sketchbook || !room.animationEnabled) {
    return res.status(404).json({ error: 'not_a_film' });
  }
  // The same door as the socket: a private room's complete drawing history is
  // not handed to whoever holds a 6-character code when joining that room takes
  // an account. (Blocked accounts are refused here exactly as they are there.)
  if (room.audience !== 'kid_safe' && ACCOUNTS_CONFIGURED) {
    const identity = await verifyAccessToken(bearerToken(req));
    if (!identity) return res.status(401).json({ error: 'signin_required' });
    if (blockFor([`pb:${sanitizeKey(identity.profileId)}`, `ip:${clientIp(req)}`])) {
      return res.status(403).json({ error: 'blocked' });
    }
  }
  res.json({ code, title: room.title || null, scenes: scenesMeta(room), soundtrack: room.soundtrack || null, ops: visibleHistory(room) });
});

// Match on room presence at click time. When the lobby is quiet, converge on
// the same featured canvas so even simultaneous first arrivals can meet.
function quickJoinRoom(req, res) {
  res.set('Cache-Control', 'no-store');
  const exclude = req.body?.exclude;
  const occupied = [];
  const empty = [];
  for (const [code, room] of rooms) {
    if (code === exclude || room.audience !== 'kid_safe' || !room.listed || room.locked || room.sketchbook
      || room.gameEnabled || room.phoneEnabled || room.fingerPaint || room.users.size >= MAX_ROOM_USERS) continue;
    // Legacy socket codes can contain punctuation or exceed the /join route's eight characters.
    if (!/^[A-Z0-9]{1,8}$/.test(code)) continue;
    if (room.users.size) occupied.push(code);
    else if (FEATURED_CODES.has(code)) empty.push(code);
  }
  // Featured rooms are seeded in order, with Open Studio first. A painter
  // shuffling from the studio can explore a different empty room each time.
  const candidates = occupied.length ? occupied : empty;
  const code = !occupied.length && !exclude ? empty[0] : pick(candidates);
  res.redirect(req.method === 'POST' ? 303 : 302, code ? `/join/${code}` : '/rooms');
}
app.get('/api/rooms/quick-join', quickJoinRoom);
app.post('/api/rooms/quick-join', express.urlencoded({ extended: false, limit: '1kb' }), quickJoinRoom);

// The discovery lobby source: live, listed, kid_safe rooms only. Sanitized -
// never participant names, chat, raw strokes, owner ids, or private rooms.
app.get('/api/rooms/public', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  FEATURED_ROOMS.forEach((f) => getRoom(f.code)); // always surface the prompt rooms, even empty
  const list = [];
  rooms.forEach((room, code) => {
    if (room.audience !== 'kid_safe' || !room.listed) return;
    const users = room.users.size;
    const featured = FEATURED_CODES.has(code);
    if (users === 0 && !featured) return; // hide empty ad-hoc rooms; keep the prompt rooms
    const f = featured ? FEATURED_ROOMS[FEATURED_INDEX.get(code)] : null;
    list.push({
      code,
      title: room.title || (f ? f.title : null),
      users,
      ops: peopleOpCount(room), // "things done", ops PEOPLE drew (never a paint bot's), for the join modal
      // NEVER leak a trace-photo id here: the id is the access token, so an
      // unauthenticated lobby scrape must not expose a room's uploaded photo.
      sheetId: room.sheetId && !/^(?:trace_|pp_|ai_)/.test(room.sheetId) ? room.sheetId : null,
      lastActivity: room.lastActivity || 0,
      hasHost: Array.from(room.users.values()).some((u) => isHost(room, u)),
      featured,
      emoji: f ? f.emoji : null,
      prompt: f ? dailyPromptFor(f) : (flagCodeOf(code) ? flagRoomPrompt(flagCodeOf(code)) : null),
      flag: flagCodeOf(code),
      wipeAt: wipesOnCycle(room, code) ? (room.wipeAt || 0) : 0,
    });
  });
  // Featured prompt rooms first (in their defined order), then live ad-hoc rooms
  // by headcount, so the lobby always leads with the curated, always-open rooms.
  list.sort((a, b) => {
    const ai = a.featured ? FEATURED_INDEX.get(a.code) : 999;
    const bi = b.featured ? FEATURED_INDEX.get(b.code) : 999;
    if (ai !== bi) return ai - bi;
    return b.users - a.users || b.lastActivity - a.lastActivity;
  });
  res.json({ rooms: list.slice(0, 60) });
});

// ---- Coloring sheets ------------------------------------------------------
// Admin uploads line-art images; anyone can list them and apply one to a room.
const SHEETS_FILE = join(DATA_DIR, '.sheets.json');
let sheets = [];
try {
  const parsed = JSON.parse(readFileSync(SHEETS_FILE, 'utf8'));
  sheets = Array.isArray(parsed) ? parsed : [];
} catch {
  sheets = [];
}
function persistSheets() {
  try { writeFileSync(SHEETS_FILE, JSON.stringify(sheets)); } catch { /* ignore */ }
}

function removeGeneratedPage(id) {
  const existing = aiColoring.find(id);
  // Repeated takedowns also finish an interrupted metadata cleanup.
  if (!existing) aiColoring.moderate(id, 'removed');
  const active = [];
  for (const room of rooms.values()) {
    const shared = room.sheetId === id || room.lastClearedSheet === id || room.wipeReq?.sheetId === id;
    const ownerPreview = existing && room.users.size && room.ownerProfileId && aiColoring.belongs(id, room.ownerProfileId);
    if (shared || ownerPreview) active.push({ room, shared });
  }
  const cold = [];
  const files = existsSync(ROOM_DIR) ? readdirSync(ROOM_DIR) : [];
  for (const name of files) {
    if (!/^[A-Z0-9_-]{1,16}\.json$/.test(name)) continue;
    const code = name.slice(0, -5);
    if (rooms.has(code)) continue;
    const path = roomFile(code);
    let saved;
    try { saved = JSON.parse(readFileSync(path, 'utf8')); }
    catch (err) {
      if (err instanceof SyntaxError) continue; // corrupt metadata cannot authorize a thumbnail
      throw err;
    }
    if (saved.sheetId === id) cold.push({ code, path, saved });
  }
  // Clear renders before revoking the original so a partial failure cannot
  // leave an accessible cached copy. Do not invalidate unrelated rooms.
  for (const { room, shared } of active) {
    if (shared) invalidateRoomSnapshot(room, true);
  }
  for (const { code } of cold) invalidateRoomSnapshot({ code }, true);
  aiColoring.moderate(id, 'removed');
  for (const { room, shared } of active) {
    const code = room.code;
    if (room.wipeReq?.sheetId === id) cancelWipeRequest(room, 'blocked');
    if (room.lastClearedSheet === id) room.lastClearedSheet = null;
    if (room.sheetId === id) {
      room.sheetId = null;
      broadcast(code, { type: 'sheet', sheetId: null });
      persistRoom(code);
    }
    const event = { type: 'ai_coloring_removed', sheetId: id };
    if (shared) broadcast(code, event);
    else {
      // Only the owner can have previewed this unshared book page.
      for (const user of room.users.values()) {
        if (user.profileId === room.ownerProfileId) sendReliable(user.ws, JSON.stringify(event));
      }
    }
  }
  for (const { path, saved } of cold) {
    saved.sheetId = null;
    const tmp = path + '.moderation.tmp';
    writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
    renameSync(tmp, path);
  }
}

function adminColoringHandler(handler) {
  return (req, res) => {
    if (!adminGuard(req, res)) return;
    res.set('Cache-Control', 'private, no-store').vary('x-admin-key');
    res.set('X-Content-Type-Options', 'nosniff');
    try { return handler(req, res); }
    catch (err) {
      return res.status(err.status || 503).json({ error: err.status ? err.code : 'unavailable' });
    }
  };
}

const adminColoringRoute = '/api/admin/ai-coloring';
app.get(adminColoringRoute, adminColoringHandler((req, res) => {
  const { status = 'pending', room = '', offset = '0', limit = '25' } = req.query;
  if (!['pending', 'reviewed', 'removed', 'all'].includes(status) ||
      typeof room !== 'string' || !/^[A-Z0-9_-]{0,16}$/i.test(room) ||
      typeof offset !== 'string' || !/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset)) ||
      typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) {
    return res.status(400).json({ error: 'invalid_filters' });
  }
  res.json(aiColoring.listModeration({ status, room: room.toUpperCase(), offset: Number(offset), limit: Number(limit) }));
}));

app.get(adminColoringRoute + '/:id/image', adminColoringHandler((req, res) => {
  const png = aiColoring.preview(req.params.id);
  res.type('image/png').send(png);
}));
app.post(adminColoringRoute + '/:id/review', adminColoringHandler((req, res) => {
  aiColoring.moderate(req.params.id, 'reviewed');
  res.json({ ok: true });
}));
app.post(adminColoringRoute + '/:id/remove', adminColoringHandler((req, res) => {
  removeGeneratedPage(req.params.id);
  res.json({ ok: true });
}));

const bookRoute = '/api/me/coloring-book';
const bookImageLimit = 4 * 1024 * 1024;
let bookImagesDecoding = 0;

function bookHandler(action) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    res.set('X-Content-Type-Options', 'nosniff');
    try {
      const identity = await sketchbookOptionalIdentity(req);
      if (!ACCOUNTS_CONFIGURED || !identity?.profileId) return res.status(401).json({ error: 'unauthorized' });
      // A paid pass opens every page; without one the book holds the account's
      // credit pages only (Jam Pass pages come back with renewal).
      const paidUntil = billing.aiColoringPaidUntil(identity.profileId);
      if (!paidUntil && !coloringCreditsEnabled && !aiColoring.hasCreditPages(identity.profileId)) {
        return res.status(403).json({ error: 'not_eligible' });
      }
      return await action(req, res, identity.profileId, paidUntil, { includePass: Boolean(paidUntil) });
    } catch (err) {
      return res.status(err.status || 503).json({ error: err.status ? err.code : 'unavailable' });
    }
  };
}

app.get(bookRoute, bookHandler((req, res, profile, paidUntil, access) => {
  const { limit = '20', offset = '0' } = req.query;
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100 ||
      typeof offset !== 'string' || !/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset))) {
    return res.status(400).json({ error: 'invalid_filters' });
  }
  // The site page uses `credits` to word the empty book (never shown in a room).
  let credits = null;
  if (coloringCreditsEnabled) {
    try { credits = { balance: coloringCredits.view(profile).balance, purchases: creditPurchasesOpen() }; } catch { credits = null; }
  }
  return res.json({
    ...aiColoring.book(profile, Number(offset), Number(limit), access), paidUntil: paidUntil || null,
    access: paidUntil ? 'pass' : 'credits', credits,
  });
}));

app.get([bookRoute + '/:id/image', bookRoute + '/:id/versions/:versionId/image'], bookHandler((req, res, profile, _paidUntil, access) => {
  res.type('image/png').send(aiColoring.bookImage(profile, req.params.id, req.params.versionId, access));
}));
app.delete(bookRoute + '/:id/versions/:versionId', bookHandler((req, res, profile, _paidUntil, access) => {
  aiColoring.deleteVersion(profile, req.params.id, req.params.versionId, access);
  res.json({ ok: true });
}));

app.post(bookRoute + '/:id/versions', bookHandler(async (req, res, profile, _paidUntil, access) => {
  const key = req.get('Idempotency-Key');
  if (!key || !/^[a-z0-9_-]{8,64}$/i.test(key)) return res.status(400).json({ error: 'invalid_request_key' });
  const id = req.params.id;
  // A response may be lost just before a room closes or changes sheets.
  // Such a retry returns only this owner's already committed version.
  const saved = aiColoring.versionForKey(profile, id, key, access);
  if (saved) return res.json(saved);
  const code = typeof req.body?.room === 'string' && req.body.room.toUpperCase();
  const room = rooms.get(code);
  const eligible = () => room && rooms.get(code) === room && room.sheetId === id &&
    mayInstallAiSheet(room, liveColoringMember(room, profile), id);
  if (!eligible()) return res.status(403).json({ error: 'not_eligible' });
  const image = req.body?.image;
  const prefix = 'data:image/png;base64,';
  if (typeof image !== 'string' || !image.startsWith(prefix)) return res.status(400).json({ error: 'invalid_image' });
  if (image.length > prefix.length + 4 * Math.ceil(bookImageLimit / 3)) return res.status(413).json({ error: 'image_too_large' });
  const bytes = Buffer.from(image.slice(prefix.length), 'base64');
  if (bytes.length > bookImageLimit) return res.status(413).json({ error: 'image_too_large' });
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return res.status(400).json({ error: 'invalid_image' });
  if (!rateOk('book-version:' + profile, 30, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  if (bookImagesDecoding >= 4) return res.status(503).json({ error: 'busy' });
  bookImagesDecoding++;
  try {
    const { default: sharp } = await import('sharp');
    let png;
    try {
      // Fully decode and re-encode the canvas, stripping metadata and tails.
      png = await sharp(bytes, { limitInputPixels: 4 * 1024 * 1024, failOn: 'warning' }).png().toBuffer();
    } catch {
      return res.status(400).json({ error: 'invalid_image' });
    }
    if (!eligible()) return res.status(403).json({ error: 'not_eligible' });
    return res.json(aiColoring.saveVersion(profile, id, key, png, access));
  } finally { bookImagesDecoding--; }
}));

const coloringRoute = '/api/rooms/:code/ai-coloring';
app.all(coloringRoute, async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store').vary('Authorization');
  const identity = await sketchbookOptionalIdentity(req);
  if (!ACCOUNTS_CONFIGURED || !identity?.profileId) return res.status(401).json({ error: 'unauthorized' });
  const code = req.params.code.toUpperCase();
  const room = /^[A-Z0-9_-]{1,16}$/.test(code) ? rooms.get(code) : null;
  const live = liveColoringMember(room, identity.profileId);
  if (!eligibleColoringOwner(room, live) && !eligibleCreditOwner(room, live)) {
    return res.status(403).json({ error: 'not_eligible' });
  }
  res.locals.coloringProfile = identity.profileId;
  res.locals.coloringRoom = room;
  next();
});

// The Jam Pass allowance as the generator shows it. An owner without paid
// coverage has none, so a studio tab on an older bundle never offers a pass page.
function passUsage(profile, room) {
  const usage = aiColoring.usage(profile);
  return roomHasPaidColoring(room) ? usage : { ...usage, remaining: 0, attemptsRemaining: 0 };
}

// What the generator can do next for this owner: `next` is the funding the
// button would spend ('pass', 'credit' or null with a `reason`). Jam Pass pages
// come first; a review hold also pauses them.
// `withPage: false` leaves out the newest page picture (the picker's quiet
// refetch only reads the line, and a page is a large data URL).
function coloringStatus(profile, room, { withPage = true } = {}) {
  const live = liveColoringMember(room, profile);
  const pass = roomHasPaidColoring(room);
  const usage = passUsage(profile, room);
  const passOpen = aiColoringEnabled && eligibleColoringOwner(room, live) && usage.remaining > 0 && usage.attemptsRemaining > 0;
  let next = null;
  let reason = null;
  let hold = null;
  let credits = null;
  if (coloringCreditsEnabled) {
    let view = null;
    try { view = coloringCredits.view(profile); } catch { /* unavailable below */ }
    const code = view ? coloringCredits.check(profile) : 'unavailable';
    credits = { enabled: true, balance: view ? view.balance : 0, purchases: creditPurchasesOpen() };
    if (code === 'review_hold') reason = 'review_hold';
    else if (passOpen) next = 'pass';
    else if (!eligibleCreditOwner(room, live)) reason = 'unavailable';
    else if (code) reason = code;
    else next = 'credit';
    if (reason === 'cooling_off' || reason === 'review_hold') hold = view?.hold || null;
  } else if (passOpen) next = 'pass';
  else reason = aiColoringEnabled && pass ? 'pass_used' : 'unavailable';
  const recent = withPage && aiColoringEnabled && aiColoring.latest(profile, room.code);
  return { enabled: aiColoringEnabled, ...usage, pass, credits, next, reason, hold, page: recent ? aiColoring.page(recent) : null };
}

function statusOrNull(profile, room) {
  try { return coloringStatus(profile, room); } catch { return null; }
}

// Added to a delivered (or replayed) page.
function coloringResult(profile, room, entry) {
  let credits = null;
  if (coloringCreditsEnabled) {
    try { credits = { balance: coloringCredits.view(profile).balance }; } catch { credits = { balance: null }; }
  }
  return { ...passUsage(profile, room), funding: entry.funding, credits };
}

const CREDIT_STATE_CODES = new Set(['no_credits', 'cooling_off', 'daily_limit', 'review_hold']);
function sendCreditCode(res, code, profile) {
  const body = { error: code };
  if (code === 'cooling_off' || code === 'review_hold') {
    try { body.hold = coloringCredits.view(profile).hold; } catch { /* no detail */ }
  }
  return res.status(creditCheckStatus(code)).json(body);
}

// Why an attempt with no page used no credit (the history row's reason).
function notChargedReason(err) {
  if (err?.code === 'content_blocked') return err.stage === 'image' ? 'safety_image' : 'safety_prompt';
  if (err?.code === 'unusable_page') return 'unusable';
  if (err?.code === 'not_eligible') return 'not_eligible';
  if (err?.code === 'brand_blocked') return 'character';
  return 'failed';
}

app.get(coloringRoute, (req, res) => {
  try {
    const status = coloringStatus(res.locals.coloringProfile, res.locals.coloringRoom, { withPage: req.query.page !== '0' });
    res.json(status);
  } catch {
    res.status(503).json({ error: 'unavailable' });
  }
});

// `funding` is what the button showed: 'pass' (also when absent, as older
// clients send) or 'credit', each with its own consent version. A credit is
// held when the attempt starts and only charged when the page is delivered.
app.post(coloringRoute, async (req, res) => {
  if (!aiColoringEnabled) return res.status(503).json({ error: 'unavailable' });
  const funding = req.body?.funding === 'credit' ? 'credit' : 'pass';
  const consent = funding === 'credit' ? AI_COLORING_CREDIT_CONSENT_VERSION : AI_COLORING_CONSENT_VERSION;
  if (req.body?.consentVersion !== consent) return res.status(400).json({ error: 'consent_required' });
  const recipe = getColoringRecipe(req.body);
  if (!recipe) return res.status(400).json({ error: 'invalid_recipe' });
  const key = req.get('idempotency-key');
  if (key !== undefined && !/^[a-z0-9_-]{8,64}$/i.test(key)) return res.status(400).json({ error: 'invalid_request_key' });
  const profile = res.locals.coloringProfile;
  const room = res.locals.coloringRoom;
  if (funding === 'credit' && !coloringCreditsEnabled) return res.status(503).json({ error: 'unavailable' });
  const fundable = () => {
    const live = liveColoringMember(room, profile);
    return funding === 'pass' ? eligibleColoringOwner(room, live) : eligibleCreditOwner(room, live);
  };
  if (!fundable()) return res.status(409).json({ error: 'funding_changed', status: statusOrNull(profile, room) });
  // A retry of a delivered request gets its page back and is charged nothing,
  // even when the credit it used was the last one.
  try {
    const prior = aiColoring.replay(profile, room.code, key);
    if (prior) return res.json({ ...aiColoring.page(prior), ...coloringResult(profile, room, prior) });
  } catch (err) {
    return res.status(err.status || 503).json({ error: err.status ? err.code : 'unavailable' });
  }
  if (coloringCreditsEnabled) {
    // A review hold (earned by credit refusals) also pauses Jam Pass pages; every
    // other credits state only matters when a credit is being spent.
    const code = coloringCredits.check(profile);
    if (code === 'review_hold' || (funding === 'credit' && code)) return sendCreditCode(res, code, profile);
  }
  const local = checkColoringPrompt(recipe.prompt);
  if (local?.code === 'character_not_allowed') return res.status(422).json({ error: 'character_not_allowed' });
  // A contact shape never reaches the provider and, like a character, records nothing.
  if (local?.stage === 'contact') return res.status(422).json({ error: 'content_blocked', stage: 'contact' });
  if (!rateOk(`ai-coloring:${profile}`, 12, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  // The site-wide credit ceiling refuses before any entry is written. Nothing
  // awaits between here and the usage reservation below, so it still holds then.
  const reserve = reserveMicroUsdFor(aiColoringModel);
  if (funding === 'credit' && !coloringUsage.allows(reserve, coloringCreditsDailyMicroUsd)) {
    return res.status(503).json({ error: 'daily_ceiling' });
  }
  const isEligible = () => rooms.get(room.code) === room && fundable();
  let entry;
  let hold = null;
  let spend = null;
  let failure = null;
  let delivered = false;
  let imageBilled = false;
  const cost = { microUsd: 0, unknown: false };
  try {
    let reservation;
    try {
      reservation = aiColoring.begin(profile, room.code, key, consent, { funding });
    } catch (err) {
      // A pass that just ran out is a funding change when credits are on, not a dead end.
      if (funding === 'pass' && coloringCreditsEnabled && (err.code === 'monthly_limit' || err.code === 'attempt_limit')) {
        return res.status(409).json({ error: 'funding_changed', status: statusOrNull(profile, room) });
      }
      throw err;
    }
    if (reservation.existing) {
      return res.json({ ...aiColoring.page(reservation.existing), ...coloringResult(profile, room, reservation.existing) });
    }
    entry = reservation.entry;
    if (funding === 'credit') hold = coloringCredits.reserve(profile, entry.id);
    if (coloringCreditsEnabled) spend = coloringUsage.begin(reserve, aiColoringModel, funding);
    // The local check's safety block counts as an attempt and a refusal, but no model is called.
    if (local?.code === 'content_blocked') throw Object.assign(new Error('content_blocked'), { code: 'content_blocked', stage: 'prompt' });
    const { generateColoringPage } = await import('./server/aiColoringProvider.js');
    const image = await generateColoringPage(recipe, {
      apiKey: process.env.OPENROUTER_API_KEY, model: aiColoringModel, isEligible,
      secondReviewModel: aiColoringSecondReviewModel, lineArtCheck: true,
      onUsage: (microUsd) => {
        if (microUsd === null) cost.unknown = true;
        else cost.microUsd += microUsd;
      },
      // Leaving the room after a billed image counts toward the day's misses.
      onImageCall: (state) => { imageBilled = state !== 'refused'; },
    });
    if (!isEligible()) {
      failure = { code: 'not_eligible' };
      return res.status(403).json({ error: 'not_eligible' });
    }
    const page = aiColoring.finish(entry, image);
    delivered = true;
    if (hold) coloringCredits.charge(hold); // never throws: a failed write is settled on the next load
    res.json({ ...page, ...coloringResult(profile, room, entry) });
  } catch (err) {
    failure = err;
    if (err.code === 'not_eligible') return res.status(403).json({ error: 'not_eligible' });
    if (err.code === 'content_blocked') {
      try { aiColoring.noteBlocked(entry, err.stage); }
      catch { console.warn('[ai-coloring] Could not record an automatic moderation block'); }
      return res.status(422).json({ error: 'content_blocked', stage: err.stage });
    }
    if (err.code === 'brand_blocked') {
      // The prompt review's kind refusal of a franchise character (BRAND): kept as a prompt block in the counts.
      try { aiColoring.noteBlocked(entry, 'prompt'); }
      catch { console.warn('[ai-coloring] Could not record an automatic moderation block'); }
      return res.status(422).json({ error: 'character_not_allowed' });
    }
    if (err.code === 'unusable_page') return res.status(422).json({ error: 'unusable_page' });
    if (err.code === 'provider_unavailable') return res.status(502).json({ error: 'generation_failed' });
    if (CREDIT_STATE_CODES.has(err.code)) return sendCreditCode(res, err.code, profile);
    if (err.status) return res.status(err.status).json({ error: err.code });
    res.status(503).json({ error: 'unavailable' });
  } finally {
    if (hold && !delivered) coloringCredits.release(hold, notChargedReason(failure), { imageBilled });
    if (spend) coloringUsage.settle(spend, { ...cost, delivered, reason: delivered ? null : notChargedReason(failure) });
    // A credit attempt the ledger refused (or could not record) leaves no marker behind.
    if (entry && funding === 'credit' && !hold) {
      try { aiColoring.discard(entry); } catch { console.warn('[ai-coloring] Could not remove an unused attempt marker'); }
    }
    if (entry) aiColoring.release(entry);
  }
});

// The signed-in account's page credits: balance, holds, lifetime totals and the
// newest 100 changes. Readable with the spend flag off, so a buyer can always
// see what they hold. A row's `page` stays only while that page exists.
app.get('/api/credits/me', async (req, res) => {
  res.set('Cache-Control', 'private, no-store').vary('Authorization');
  const identity = await sketchbookOptionalIdentity(req);
  if (!ACCOUNTS_CONFIGURED || !identity?.profileId) return res.status(401).json({ error: 'unauthorized' });
  const pid = identity.profileId;
  try {
    const view = coloringCredits.view(pid);
    let pass = null;
    if (aiColoringEnabled && billing.aiColoringPaidUntil(pid)) {
      const { remaining, limit } = aiColoring.usage(pid);
      pass = { remaining, limit };
    }
    const history = view.history.map((row) => (row.page === undefined ? row
      : { ...row, page: row.page && aiColoring.belongs(row.page, pid) ? row.page : null }));
    return res.json({
      enabled: coloringCreditsEnabled, balance: view.balance, held: view.held, hold: view.hold,
      purchaseLock: view.purchaseLock, attemptsLeftToday: view.attemptsLeftToday, lifetime: view.lifetime,
      hasPages: aiColoring.hasCreditPages(pid), pass, history,
    });
  } catch {
    return res.status(503).json({ error: 'unavailable' });
  }
});

// The owner asks a moderator to look at one of their own AI pages: an urgent
// report naming the page, filed in the room it was made in. Five an hour.
app.post(bookRoute + '/:id/report', async (req, res) => {
  res.set('Cache-Control', 'private, no-store').vary('Authorization');
  const identity = await sketchbookOptionalIdentity(req);
  if (!ACCOUNTS_CONFIGURED || !identity?.profileId) return res.status(401).json({ error: 'unauthorized' });
  const reason = req.body?.reason === undefined ? '' : req.body.reason;
  // 250 + the 47-character page prefix stays inside the report's 300-character cap.
  if (typeof reason !== 'string' || reason.length > 250) return res.status(400).json({ error: 'invalid_reason' });
  const id = req.params.id;
  if (!/^ai_[0-9a-f]{24}$/.test(id)) return res.status(404).json({ error: 'page_not_found' });
  if (!rateOk(`book-report:${identity.profileId}`, 5, 60 * 60_000)) return res.status(429).json({ error: 'slow_down' });
  let entry = null;
  try { entry = aiColoring.belongs(id, identity.profileId) ? aiColoring.find(id) : null; }
  catch { return res.status(503).json({ error: 'unavailable' }); }
  if (!entry) return res.status(404).json({ error: 'page_not_found' });
  fileReport({ room: entry.room, reason: `[AI coloring page ${id}] ` + reason.trim(), reporterName: 'owner', source: 'user', urgent: true });
  return res.json({ ok: true });
});

// Page credits in /admin#ai-coloring: this month's sales and use, what is
// outstanding now, holds, a purchase lookup by its Stripe id, and the three
// moderator actions. Accounts are named by the first 12 hex of the owner hash;
// no profile id, email or description text is ever shown.
const adminCreditsRoute = '/api/admin/coloring-credits';
app.get(adminCreditsRoute, adminColoringHandler((_req, res) => {
  const totals = coloringCredits.totals();
  const usage = coloringUsage.month();
  const today = coloringUsage.today();
  const pages = aiColoring.monthPages();
  const store = aiColoring.storeUse();
  const holds = coloringCredits.listHolds();
  res.json({
    enabled: coloringCreditsEnabled,
    purchases: creditPurchasesOpen(),
    broken: coloringCredits.broken(),
    month: {
      sold: totals.month.sold, purchases: totals.month.purchases, grossCents: totals.month.grossCents,
      testPurchases: totals.month.testPurchases, creditPages: pages.credit, passPages: pages.pass,
      notCharged: totals.month.notCharged, modelUsd: usage.microUsd / 1e6, creditModelUsd: usage.creditMicroUsd / 1e6,
      attempts: usage.attempts, refunds: totals.month.refunded, disputes: totals.month.disputed, gifted: totals.month.gifted,
    },
    today: { creditModelUsd: today.creditMicroUsd / 1e6, ceilingUsd: coloringCreditsDailyMicroUsd / 1e6 },
    now: {
      accounts: totals.accounts, outstanding: totals.outstanding, negative: totals.negative, holds: totals.holds,
      reviewHolds: totals.reviewHolds, coolingOff: totals.coolingOff, purchaseLocks: totals.purchaseLocks, malformed: totals.malformed,
    },
    reviewHolds: holds.filter((row) => row.kind === 'review').map(({ owner, since, refusals30 }) => ({ owner, since, refusals30 })),
    holdList: holds,
    store: { usedMb: store.usedMb, capMb: store.capMb, entries: store.entries, capEntries: store.capEntries, nearlyFull: store.nearlyFull, full: store.full },
    pendingReview: pages.pendingReview,
  });
}));

app.get(adminCreditsRoute + '/purchase', adminColoringHandler((req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  if (!/^(?:cs|pi)_[A-Za-z0-9_]{1,250}$/.test(id)) return res.status(400).json({ error: 'invalid_id' });
  const found = coloringCredits.findPurchase(id.startsWith('cs_') ? { sessionId: id } : { paymentIntentId: id });
  if (!found) return res.status(404).json({ error: 'purchase_not_found' });
  return res.json(found);
}));

app.post(adminCreditsRoute + '/clear-hold', adminColoringHandler((req, res) => {
  res.json(coloringCredits.clearHold(req.body?.owner));
}));
app.post(adminCreditsRoute + '/clear-lock', adminColoringHandler((req, res) => {
  res.json(coloringCredits.clearLock(req.body?.owner));
}));
app.post(adminCreditsRoute + '/gift', adminColoringHandler((req, res) => {
  const note = req.body?.note === undefined ? '' : req.body.note;
  res.json(coloringCredits.gift(req.body?.owner, req.body?.credits, note));
}));

app.get('/api/sheets', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ sheets: sheets.map((s) => ({ id: s.id, name: s.name, thumb: s.thumb })) });
});

app.get('/api/sheets/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  // A generated page never appears in the public library. While the private
  // room has it on the canvas, every signed-in painter there can load its ink.
  if (req.params.id.startsWith('ai_')) {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    const identity = await sketchbookOptionalIdentity(req);
    if (!ACCOUNTS_CONFIGURED || !identity?.profileId) return res.status(404).json({ error: 'not found' });
    try {
      const entry = aiColoring.find(req.params.id);
      // A book page can travel with its owner. The original room is the
      // fallback for clients deployed before room-scoped image requests.
      const code = req.query.room === undefined ? entry?.room :
        typeof req.query.room === 'string' ? req.query.room.toUpperCase() : null;
      const room = entry && rooms.get(code);
      const member = liveColoringMember(room, identity.profileId);
      if (!member || !aiSheetAccessible(room, req.params.id) ||
          (room.sheetId !== req.params.id && !mayInstallAiSheet(room, member, req.params.id))) {
        return res.status(404).json({ error: 'not found' });
      }
      const { id, title: name, image } = aiColoring.page(entry);
      return res.json({ id, name, image });
    } catch {
      return res.status(503).json({ error: 'unavailable' });
    }
  }
  if (req.params.id.startsWith('trace_')) {
    const photo = tracePhotos.get(req.params.id);
    if (!photo || !await canReadSourceAsset(req, photo.roomId)) return res.status(404).json({ error: 'not found' });
    return res.json({ id: req.params.id, name: 'Trace photo', image: photo.image });
  }
  // Draw Phone pages ride the same route (id "pp_…"), the id is an unguessable
  // token handed only to the next guesser (and, at reveal, the whole room).
  if (req.params.id.startsWith('pp_')) {
    const page = phonePages.get(req.params.id);
    if (!page || !await canReadSourceAsset(req, page.roomId)) return res.status(404).json({ error: 'not found' });
    return res.json({ id: req.params.id, name: 'Draw Phone page', image: page.image });
  }
  // Chat doodles too (id "cd_…"), handed out only inside the room's chat.
  if (req.params.id.startsWith('cd_')) {
    const doodle = chatDoodles.get(req.params.id);
    if (!doodle || !await canReadSourceAsset(req, doodle.roomId)) return res.status(404).json({ error: 'not found' });
    return res.json({ id: req.params.id, name: 'Chat doodle', image: doodle.image });
  }
  const sheet = sheets.find((s) => s.id === req.params.id);
  if (!sheet) {
    return res.status(404).json({ error: 'not found' });
  }
  res.json({ id: sheet.id, name: sheet.name, image: sheet.image });
});

app.post('/api/admin/sheets', (req, res) => {
  if (!adminGuard(req, res)) return;
  const { name, image, thumb } = req.body || {};
  if (typeof image !== 'string' || !image.startsWith('data:image')) {
    return res.status(400).json({ error: 'image required' });
  }
  const item = {
    id: 'sheet_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name || 'Coloring sheet').slice(0, 60),
    thumb: typeof thumb === 'string' ? thumb : '',
    image,
    createdAt: Date.now(),
  };
  sheets.unshift(item);
  if (sheets.length > 200) sheets.length = 200;
  persistSheets();
  res.json({ ok: true, id: item.id });
});

app.delete('/api/admin/sheets/:id', (req, res) => {
  if (!adminGuard(req, res)) return;
  sheets = sheets.filter((s) => s.id !== req.params.id);
  persistSheets();
  res.json({ ok: true });
});

// Takedown for a reported chat doodle: delete the image and blank the bubble
// in whichever room's chat buffer references it.
app.post('/api/admin/doodle/:id/remove', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = req.params.id;
  chatDoodles.delete(id);
  for (const [code, room] of rooms) {
    let touched = false;
    for (const c of room.chat || []) {
      if (c.doodle === id) {
        delete c.doodle;
        c.message = c.message || '[removed]';
        touched = true;
      }
    }
    if (touched) {
      // Everyone with the image on screen (members AND homepage spectators)
      // drops it immediately, a takedown that only affects future joins isn't
      // a takedown.
      broadcast(code, { type: 'chat_doodle_removed', doodle: id });
      persistRoom(code);
    }
  }
  res.json({ ok: true });
});

// Takedown for a reported trace photo: delete the image AND clear it from
// whichever live room is displaying it (broadcasting sheet:null to everyone).
app.post('/api/admin/trace/:id/remove', (req, res) => {
  if (!adminGuard(req, res)) return;
  const id = req.params.id;
  tracePhotos.delete(id);
  for (const [code, room] of rooms) {
    if (room.sheetId === id) {
      room.sheetId = null;
      broadcast(code, { type: 'sheet', sheetId: null });
      persistRoom(code);
    }
  }
  res.json({ ok: true });
});

// ---- Trace-a-photo -------------------------------------------------------
// A user-uploaded photo becomes the room's traced underlay for everyone. Held
// in memory only (ephemeral, capped) and served through the SAME /api/sheets
// path so the client's loadSheetImage needs no new branch. SAFETY: uploads are
// host-gated in owned rooms and blocked in the hostless public rooms (see the
// set_trace_photo WS handler); the payload is validated to be a real raster
// image (never SVG/scripts) here.
// ---- Film soundtracks -------------------------------------------------------
// One audio file per animation room (set_soundtrack). Bytes live on disk under
// DATA_DIR/.audio so a film keeps its music across restarts; the room meta
// holds {id, mime, name, durationMs}. Ids are unguessable and only ever handed
// to room members (the soundtrack broadcast + the connected handshake).
const AUDIO_DIR = process.env.AUDIO_DIR || join(DATA_DIR, '.audio');
const AUDIO_MAX_BYTES = 8 * 1024 * 1024;
const AUDIO_MAX_CHARS = Math.ceil((AUDIO_MAX_BYTES * 4) / 3) + 128; // base64 dataURL cap
const AUDIO_MAX_FILES = Number(process.env.AUDIO_MAX_FILES || 300);
const AUDIO_EXT = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a', 'audio/webm': 'webm' };
const AUDIO_MIME_BY_EXT = Object.fromEntries(Object.entries(AUDIO_EXT).map(([mime, ext]) => [ext, mime]));
const soundtracks = new Map(); // id -> { file, mime }
try {
  for (const f of readdirSync(AUDIO_DIR)) {
    const m = /^(snd_[a-f0-9]{24})\.([a-z0-9]+)$/.exec(f);
    if (m && AUDIO_MIME_BY_EXT[m[2]]) soundtracks.set(m[1], { file: join(AUDIO_DIR, f), mime: AUDIO_MIME_BY_EXT[m[2]] });
  }
} catch { /* no audio dir yet */ }
// Magic-byte sniff, the declared mime is untrusted. Anything else is refused.
function sniffAudio(bytes) {
  if (bytes.length < 12) return null;
  const head = bytes.subarray(0, 12).toString('latin1');
  if (head.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return 'audio/wav';
  if (head.startsWith('OggS')) return 'audio/ogg';
  if (head.startsWith('fLaC')) return 'audio/flac';
  if (head.slice(4, 8) === 'ftyp') return 'audio/mp4';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  return null;
}
function storeSoundtrack(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.startsWith('data:') || !dataUrl.slice(0, comma).includes(';base64')) return null;
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
  if (!bytes.length || bytes.length > AUDIO_MAX_BYTES) return null;
  const mime = sniffAudio(bytes);
  if (!mime) return null;
  const id = `snd_${randomBytes(12).toString('hex')}`;
  const file = join(AUDIO_DIR, `${id}.${AUDIO_EXT[mime]}`);
  try {
    mkdirSync(AUDIO_DIR, { recursive: true });
    writeFileSync(file, bytes);
  } catch {
    return null;
  }
  soundtracks.set(id, { file, mime });
  // Bound the store: evict the oldest files no LIVE room references.
  if (soundtracks.size > AUDIO_MAX_FILES) {
    const active = new Set();
    for (const r of rooms.values()) if (r.soundtrack?.id) active.add(r.soundtrack.id);
    const candidates = [...soundtracks.entries()].filter(([key]) => key !== id && !active.has(key));
    candidates.sort((a, b) => {
      let ta = 0; let tb = 0;
      try { ta = statSync(a[1].file).mtimeMs; } catch { ta = 0; }
      try { tb = statSync(b[1].file).mtimeMs; } catch { tb = 0; }
      return ta - tb;
    });
    for (const [key, entry] of candidates) {
      if (soundtracks.size <= AUDIO_MAX_FILES) break;
      try { unlinkSync(entry.file); } catch { /* gone */ }
      soundtracks.delete(key);
    }
  }
  return { id, mime };
}
function dropRoomSoundtrack(room) {
  const current = room && room.soundtrack;
  if (!current) return;
  room.soundtrack = null;
  const entry = soundtracks.get(current.id);
  if (entry) {
    try { unlinkSync(entry.file); } catch { /* gone */ }
    soundtracks.delete(current.id);
  }
}
function sanitizeSoundtrack(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^snd_[a-f0-9]{24}$/.test(value.id)) return null;
  return {
    id: value.id,
    mime: AUDIO_EXT[value.mime] ? value.mime : 'audio/mpeg',
    name: typeof value.name === 'string' ? value.name.slice(0, 60) : 'Soundtrack',
    durationMs: Math.max(0, Math.min(3_600_000, Number(value.durationMs) || 0)),
  };
}
app.get('/api/audio/:id', async (req, res) => {
  const entry = soundtracks.get(String(req.params.id || ''));
  if (!entry) return res.status(404).json({ error: 'not found' });
  const id = String(req.params.id || '');
  let sourceRoom = null;
  for (const [code, room] of rooms) if (room.soundtrack?.id === id) { sourceRoom = code; break; }
  if (!sourceRoom) {
    try {
      for (const file of readdirSync(ROOM_DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.history.json'))) {
        try {
          const data = JSON.parse(readFileSync(join(ROOM_DIR, file), 'utf8'));
          if (data.soundtrack?.id === id) { sourceRoom = file.slice(0, -5); break; }
        } catch { /* An unreadable source does not authorize retained bytes. */ }
      }
    } catch { /* no rooms */ }
  }
  if (!await canReadSourceAsset(req, sourceRoom)) return res.status(404).json({ error: 'not found' });
  res.set('Cache-Control', 'private, no-store');
  res.type(entry.mime);
  // `.audio` is a dot-directory: send() refuses those unless told otherwise.
  res.sendFile(entry.file, { dotfiles: 'allow' }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
  });
});

const tracePhotos = new Map(); // id -> { image, roomId, ts }
const TRACE_MAX = 240;
const TRACE_MAX_CHARS = 2_400_000; // ~1.8MB decoded photo

// Decode a raster data URL to a data URL we trust, or null. Reuses the wall's
// magic-byte sniff so SVG / non-image / mismatched bytes are rejected.
function validateTracePhoto(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > TRACE_MAX_CHARS) return null;
  const m = /^data:image\/([a-z+]+);base64,([a-z0-9+/=]+)$/i.exec(dataUrl);
  if (!m || !WALL_IMAGE_MIME[m[1].toLowerCase()]) return null; // svg+xml etc. rejected
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  return sniffWallImage(buf) ? dataUrl : null; // real PNG/JPEG/GIF/WEBP header required
}

function storeTracePhoto(roomId, dataUrl) {
  // A long RANDOM id, the id IS the access token (only room members ever
  // receive it via the sheet broadcast), so it must be unguessable and never
  // leaked in the public lobby (see the /api/rooms/public sanitize).
  const id = 'trace_' + randomBytes(12).toString('hex');
  tracePhotos.set(id, { image: dataUrl, roomId, ts: Date.now() });
  // Cap so a busy server can't accumulate photos forever, but NEVER evict a
  // photo that is some live room's active underlay.
  if (tracePhotos.size > TRACE_MAX) {
    const active = new Set();
    for (const r of rooms.values()) if (r.sheetId && r.sheetId.startsWith('trace_')) active.add(r.sheetId);
    for (const key of tracePhotos.keys()) {
      if (tracePhotos.size <= TRACE_MAX) break;
      if (key !== id && !active.has(key)) tracePhotos.delete(key);
    }
  }
  return id;
}

// Drop a room's current trace photo (on replace / clear / close) so old images
// don't linger fetchable and orphans don't fill the cap.
function dropRoomTracePhoto(room) {
  if (room && room.sheetId && room.sheetId.startsWith('trace_')) {
    tracePhotos.delete(room.sheetId);
  }
}

// ---- Draw Phone page images ----------------------------------------------
// A player's drawn page (a downscaled PNG/JPEG) is held in memory, keyed by an
// unguessable id, and served through the SAME /api/sheets path (id "pp_…") so
// the client just loads it like a sheet. Pages are validated exactly like trace
// photos (real raster only, never SVG/scripts) and freed when the game ends or
// the room closes; ids are never leaked in the public lobby (room.sheetId is
// null during a game). One image only ever reaches its next guesser until the
// reveal, when the whole room sees the books.
const phonePages = new Map(); // id -> { image, roomId, ts }
const PHONE_PAGE_MAX = 800; // ~ a few full games' worth of pages
const PHONE_PAGE_MAX_CHARS = 900_000; // a downscaled page, well under a photo

function validatePhonePage(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > PHONE_PAGE_MAX_CHARS) return null;
  const m = /^data:image\/([a-z+]+);base64,([a-z0-9+/=]+)$/i.exec(dataUrl);
  if (!m || !WALL_IMAGE_MIME[m[1].toLowerCase()]) return null; // svg+xml etc. rejected
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  return sniffWallImage(buf) ? dataUrl : null;
}

// The set of page ids belonging to any room's LIVE game, never evicted.
function livePhonePageIds() {
  const active = new Set();
  for (const r of rooms.values()) {
    if (!r.phone || !Array.isArray(r.phone.books)) continue;
    for (const b of r.phone.books) for (const pg of b.pages) {
      if (pg.type === 'draw' && typeof pg.content === 'string' && pg.content.startsWith('pp_')) active.add(pg.content);
    }
  }
  return active;
}

function storePhonePage(roomId, dataUrl) {
  const id = 'pp_' + randomBytes(12).toString('hex'); // unguessable, the id is the token
  phonePages.set(id, { image: dataUrl, roomId, ts: Date.now() });
  if (phonePages.size > PHONE_PAGE_MAX) {
    const active = livePhonePageIds();
    for (const key of phonePages.keys()) {
      if (phonePages.size <= PHONE_PAGE_MAX) break;
      if (key !== id && !active.has(key)) phonePages.delete(key);
    }
  }
  return id;
}

// Free every page image a room's game produced (on stop / reveal-end / close).
function dropRoomPhonePages(room) {
  if (!room || !room.phone || !Array.isArray(room.phone.books)) return;
  for (const b of room.phone.books) for (const pg of b.pages) {
    if (pg.type === 'draw' && typeof pg.content === 'string' && pg.content.startsWith('pp_')) phonePages.delete(pg.content);
  }
}

// ---- Chat doodles ----------------------------------------------------------
// A "doodle reply": a tiny drawing sent as a chat bubble, memes in the app's
// native medium instead of external GIFs. Same posture as Draw Phone pages:
// raster-only (magic-byte sniffed, never SVG), tightly size-capped, held in
// memory under unguessable ids, served via the /api/sheets fallback. In-memory
// on purpose, embedding dataURLs in room.chat would balloon every room file
// (200 lines × ~80KB); after a restart an old doodle bubble just shows a
// gentle "doodle faded" placeholder client-side.
const chatDoodles = new Map(); // id -> { image, roomId, ts }
const CHAT_DOODLE_MAX = 400; // FIFO cap across all rooms
const CHAT_DOODLE_MAX_CHARS = 160_000; // ~120KB decoded, a small sketch, not a photo

// Read pixel dimensions from a PNG IHDR or JPEG SOF header. A ~120KB payload
// can legally encode a 5500x5500 PNG (deflate) that costs hundreds of MB of
// RGBA to decode, and doodles auto-render in EVERY member's browser, so the
// server must bound dimensions, not just bytes.
function rasterDimensions(buf) {
  // PNG: IHDR width/height at fixed offsets 16..23.
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // JPEG: scan segments for a SOFn marker (C0-CF minus C4/C8/CC).
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off += 1; continue; }
      const marker = buf[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) };
      }
      const len = buf.readUInt16BE(off + 2);
      if (len < 2) return null;
      off += 2 + len;
    }
  }
  return null;
}

const CHAT_DOODLE_MAX_DIM = 1200; // the pad emits 520x360, anything huge is an attack

function validateChatDoodle(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > CHAT_DOODLE_MAX_CHARS) return null;
  const m = /^data:image\/([a-z+]+);base64,([a-z0-9+/=]+)$/i.exec(dataUrl);
  // PNG/JPEG ONLY, tighter than the wall list on purpose: no animated
  // GIF/WEBP smuggling, and the pad itself emits JPEG.
  const mime = m && m[1].toLowerCase();
  if (!m || (mime !== 'png' && mime !== 'jpeg' && mime !== 'jpg')) return null;
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  if (!sniffWallImage(buf)) return null;
  const dims = rasterDimensions(buf);
  if (!dims || !dims.w || !dims.h || dims.w > CHAT_DOODLE_MAX_DIM || dims.h > CHAT_DOODLE_MAX_DIM) return null;
  return dataUrl;
}

const CHAT_DOODLE_HARD_MAX = 600; // absolute memory ceiling, referenced or not

function storeChatDoodle(roomId, dataUrl, profileId) {
  const id = 'cd_' + randomBytes(12).toString('hex');
  // profileId rides along so a COPPA erasure can delete a child's doodles even
  // after they disconnect or their chat line rolls out of the buffer.
  chatDoodles.set(id, { image: dataUrl, roomId, ts: Date.now(), profileId: profileId || null });
  if (chatDoodles.size > CHAT_DOODLE_MAX) {
    // Soft pass: prefer evicting doodles no live room still references.
    const active = new Set();
    for (const r of rooms.values()) {
      for (const c of r.chat || []) if (typeof c.doodle === 'string') active.add(c.doodle);
    }
    for (const key of chatDoodles.keys()) {
      if (chatDoodles.size <= CHAT_DOODLE_MAX) break;
      if (key !== id && !active.has(key)) chatDoodles.delete(key);
    }
    // Hard ceiling: if everything is "referenced" (an attacker can mint
    // references), evict oldest anyway, bubbles degrade to the same
    // "doodle faded" placeholder a restart produces. Memory stays bounded.
    for (const key of chatDoodles.keys()) {
      if (chatDoodles.size <= CHAT_DOODLE_HARD_MAX) break;
      if (key !== id) chatDoodles.delete(key);
    }
  }
  return id;
}

// Free a closing room's doodles (mirrors dropRoomPhonePages/dropRoomTracePhoto).
function dropRoomChatDoodles(room) {
  if (!room) return;
  for (const c of room.chat || []) {
    if (typeof c.doodle === 'string') chatDoodles.delete(c.doodle);
  }
}

// ---- Live metrics (admin) -------------------------------------------------
const serverStart = Date.now();
// What is happening on the site this instant, from live server state. Painters
// are member sockets inside rooms (active = drew/moved/chatted in the last
// minute), spectators are read-only viewers, notifiers are idle mention
// watchers, and `visitors` is distinct devices seen in the last 5 minutes by
// any request at all (homepage, Wall, coloring library, API polls, sockets).
function liveHeadcount() {
  const now = Date.now();
  const ACTIVE_MS = 60000;
  let painters = 0;
  let active = 0;
  let spectators = 0;
  let notifiers = 0;
  let modWatchers = 0;
  rooms.forEach((room) => {
    room.users.forEach((u) => {
      painters += 1;
      if (now - (u.lastActivity || 0) < ACTIVE_MS) active += 1;
    });
    spectators += room.spectators ? room.spectators.size : 0;
  });
  wss.clients.forEach((ws) => {
    if (ws.isNotifier) notifiers += 1;
    else if (ws.isModWatch) modWatchers += 1;
  });
  const seen = presence.visitorsSince(now - 5 * 60000);
  return {
    at: now,
    painters,
    active,
    idle: painters - active,
    spectators,
    notifiers,
    modWatchers,
    sockets: wss.clients.size,
    visitors: seen.visitors,
  };
}

// Presence windows for the admin Overview: right now (live state), plus
// distinct visitors / painters / watchers and event totals for the last 30
// minutes, 4 hours and "today so far". `today` is the admin's LOCAL midnight,
// sent as ?todayStart=<ms> (falls back to the UTC day), clamped to the 36h we
// retain. Each window carries a re-binned sparkline series.
app.get('/api/admin/presence', (req, res) => {
  if (!adminGuard(req, res)) return;
  const now = Date.now();
  const requested = Number(req.query.todayStart);
  const utcMidnight = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const todayStart = Number.isFinite(requested) && requested > now - 36 * 3600000 && requested <= now ? requested : utcMidnight;
  res.json({
    now: liveHeadcount(),
    peakUsers,
    peakAt,
    windows: {
      live: presence.window(now - 5 * 60000, 5, now),
      m30: presence.window(now - 30 * 60000, 30, now),
      h4: presence.window(now - 4 * 3600000, 48, now),
      today: { ...presence.window(todayStart, 48, now), label: todayStart === utcMidnight && requested !== utcMidnight ? 'UTC day' : 'local day' },
    },
    store: presence.stats(),
  });
});

app.get('/api/admin/metrics', (req, res) => {
  if (!adminGuard(req, res)) return;
  const now = Date.now();
  const ACTIVE_MS = 60000; // drew/moved/chatted within the last minute = "active"
  let totalUsers = 0;
  let active = 0;
  let totalStrokes = 0;
  rooms.forEach((room) => {
    totalStrokes += room.history.length;
    room.users.forEach((u) => {
      totalUsers += 1;
      if (now - (u.lastActivity || 0) < ACTIVE_MS) active += 1;
    });
  });
  const mem = process.memoryUsage();
  const mb = (b) => Math.round((b / 1048576) * 10) / 10;

  // CPU% since the previous poll: cpu-microseconds used / wall-microseconds
  // elapsed. ~100 means one core fully pinned. Node is mostly single-threaded
  // so anything sustained above ~80 means the box is the bottleneck.
  const cpuDelta = process.cpuUsage(lastCpu);
  const wallMs = Math.max(1, now - lastCpuAt);
  const cpuPct = Math.round(((cpuDelta.user + cpuDelta.system) / 1000 / wallMs) * 100 * 10) / 10;
  lastCpu = process.cpuUsage();
  lastCpuAt = now;

  // Event-loop lag since the previous poll (the clearest "server straining"
  // signal, high lag = laggy drawing for everyone). We subtract the learned OS
  // timer floor so this reads ~0 when healthy. Reset so each poll is fresh.
  const rawMinMs = eld.min / 1e6;
  if (Number.isFinite(rawMinMs) && rawMinMs >= 0.1 && rawMinMs < 5000) {
    loopFloorMs = Math.min(loopFloorMs, rawMinMs);
  }
  const floor = Number.isFinite(loopFloorMs) ? loopFloorMs : ELD_RESOLUTION_MS;
  const lag = (ns) => {
    const v = ns / 1e6;
    return Number.isFinite(v) && v > floor ? Math.round((v - floor) * 10) / 10 : 0;
  };
  const loop = {
    meanMs: lag(eld.mean),
    p99Ms: lag(eld.percentile(99)),
    maxMs: lag(eld.max),
    baselineMs: Math.round(floor * 10) / 10,
  };
  eld.reset();

  res.json({
    uptimeSec: Math.round((now - serverStart) / 1000),
    node: process.version,
    pid: process.pid,
    memory: {
      rssMB: mb(mem.rss),
      heapUsedMB: mb(mem.heapUsed),
      heapTotalMB: mb(mem.heapTotal),
      externalMB: mb(mem.external),
    },
    connections: wss.clients.size,
    users: { total: totalUsers, active, inactive: totalUsers - active },
    peakUsers,
    peakAt,
    cpuPct,
    loopLag: loop,
    rooms: rooms.size,
    strokes: totalStrokes,
    // Catch-up pipeline observability: shared scene-frame builds vs warm hits,
    // fresh-state fallbacks (mutation mid-build) and gate-queue overflows.
    catchup: catchup.metrics(),
    // Trusted-checkpoint pipeline: worker builds/failures, warm-join hits,
    // invalidations (mutation mid-build) and the bounded cache footprint.
    checkpoints: checkpoints.metrics(),
    // The room-chat gate worker (server/chatGate.js): mode, queue, lines served,
    // restarts, hangs. Null in the legacy state, where no worker runs.
    chatGate: roomChat.gate ? roomChat.gate.stats() : null,
    // The chat check's site state (spec 5.4); the full card is GET /api/admin/chat-check.
    chatCheck: chatCheck.state(),
    contactOpen: contactInbox.openCount(),
    reports: { open: reports.filter((r) => r.status === 'open').length, total: reports.length },
    sheets: sheets.length,
  });
});

// ---- Coloring sheet library (6k+ static sheets) ---------------------------
// Full PNGs + generated webp thumbnails are served statically from a directory
// (a Docker volume in production); a filename-derived search index lets kids
// find a sheet with no AI classifier. Build it with scripts/prep-sheets.mjs.
const COLORING_DIR = process.env.COLORING_DIR || join(__dirname, 'coloring-library');
// Sheets kept out of the library (server/coloringHidden.js) answer 404 here too,
// so a cached index or an old link cannot bring them into a room.
const hiddenSheetGuard = (req, res, next) => (isHiddenSheetPath(req.path) ? res.status(404).end() : next());
app.use('/coloring-sheets/full', hiddenSheetGuard, express.static(join(COLORING_DIR, 'full'), { maxAge: '7d', immutable: true }));
app.use('/coloring-sheets/thumbs', hiddenSheetGuard, express.static(join(COLORING_DIR, 'thumbs'), { maxAge: '7d', immutable: true }));

let coloringIndexRaw = null;
let coloringSheets = [];
function loadColoringIndex() {
  if (coloringIndexRaw !== null) return;
  try {
    // Minus the sheets kept out of the library (server/coloringHidden.js).
    const library = filterColoringIndex(readFileSync(join(COLORING_DIR, 'index.json'), 'utf8'));
    coloringIndexRaw = library.raw;
    coloringSheets = library.sheets;
  } catch {
    coloringIndexRaw = JSON.stringify({ count: 0, sheets: [] });
    coloringSheets = [];
  }
}

// The full search index (id + title + searchable text); the client fetches it
// once and searches in-browser. Hundreds of KB, gzipped + cached.
app.get('/api/coloring-sheets', (_req, res) => {
  loadColoringIndex();
  res.set('Cache-Control', 'public, max-age=300');
  res.type('application/json').send(coloringIndexRaw);
});

// "Today's theme": admin pick -> calendar/holiday match -> deterministic daily
// rotation. Returns one sheet { id, title } (or null when the library is empty).
const SHEET_THEME_FILE = join(DATA_DIR, '.sheet-theme.json');
const HOLIDAYS = [
  { mmdd: '07-04', win: 4, terms: ['july', 'fireworks', 'patriotic'] },
  { mmdd: '12-25', win: 10, terms: ['christmas', 'santa', 'snowman', 'winter'] },
  { mmdd: '10-31', win: 7, terms: ['halloween', 'pumpkin', 'ghost'] },
  { mmdd: '02-14', win: 3, terms: ['valentine', 'heart', 'love'] },
  { mmdd: '03-17', win: 2, terms: ['leprechaun', 'patrick', 'shamrock'] },
  { mmdd: '11-25', win: 4, terms: ['thanksgiving', 'turkey'] },
  { mmdd: '04-12', win: 16, terms: ['easter', 'bunny', 'egg'] },
  { mmdd: '01-01', win: 2, terms: ['year', 'fireworks'] },
];
const daysSinceEpoch = (d) => Math.floor(d.getTime() / 86400000);

app.get('/api/coloring-sheets/today', (_req, res) => {
  loadColoringIndex();
  res.set('Cache-Control', 'public, max-age=600');
  if (!coloringSheets.length) return res.json({ sheet: null });
  const now = new Date();
  const seed = daysSinceEpoch(now);

  // 1) Admin override for today.
  try {
    const theme = JSON.parse(readFileSync(SHEET_THEME_FILE, 'utf8'));
    const todayStr = now.toISOString().slice(0, 10);
    if (theme && theme.sheetId && (!theme.date || theme.date === todayStr)) {
      const match = coloringSheets.find((s) => s.id === theme.sheetId);
      if (match) return res.json({ sheet: { id: match.id, title: match.title }, source: 'admin' });
    }
  } catch { /* no override set */ }

  // 2) Holiday match within a window around the date.
  for (const h of HOLIDAYS) {
    const [hm, hd] = h.mmdd.split('-').map(Number);
    const target = new Date(now.getFullYear(), hm - 1, hd);
    if (Math.abs(daysSinceEpoch(now) - daysSinceEpoch(target)) <= h.win) {
      const matches = coloringSheets.filter((s) => h.terms.some((t) => s.q.includes(t)));
      if (matches.length) {
        const pick = matches[seed % matches.length];
        return res.json({ sheet: { id: pick.id, title: pick.title }, source: 'holiday' });
      }
    }
  }

  // 3) Deterministic daily rotation (same sheet for everyone that day).
  const pick = coloringSheets[seed % coloringSheets.length];
  return res.json({ sheet: { id: pick.id, title: pick.title }, source: 'daily' });
});

// Admin: set or clear today's themed sheet.
app.post('/api/admin/sheet-theme', (req, res) => {
  if (!adminGuard(req, res)) return;
  const { sheetId } = req.body || {};
  try {
    const payload = sheetId
      ? { sheetId: String(sheetId).slice(0, 200), date: new Date().toISOString().slice(0, 10) }
      : {};
    writeFileSync(SHEET_THEME_FILE, JSON.stringify(payload));
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'failed' });
  }
});

// ---- Static host ----------------------------------------------------------
// Public liveness probe (docker healthcheck, the hp* monitors on the host).
// `online` is an aggregate headcount with no identities: painters inside
// rooms, read-only spectators, open sockets, and distinct devices that made
// any request in the last 5 minutes. This replaces guessing from the public
// lobby list, which only ever saw listed kid-safe rooms.
app.get('/healthz', (_req, res) => {
  const live = liveHeadcount();
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    rooms: rooms.size,
    online: {
      painting: live.painters,
      active: live.active,
      watching: live.spectators,
      sockets: live.sockets,
      visitors5m: live.visitors,
    },
  });
});

// ---- Route-aware <head> (the SPA's "linker pass") -------------------------
// The built shell is one HTML file, but the tags that matter to crawlers and
// chat-app preview bots are marked with data-seo attributes (see index.html).
// Instead of SSR, we treat the shell as an object file and relink its head per
// route at serve time: per-room invite cards, per-post wall art cards, real
// titles on every page. Costs a few string replaces per HTML request, zero
// impact on the drawing hot path.
const SITE_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://drawesome.art';

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderShell(shell, over = {}) {
  let html = shell;
  // Every replacement below uses a FUNCTION replacement, never a string one:
  // string replacements interpret `$&`/`$'` sequences, so a kid-entered title
  // containing `$` would splice shell fragments into the head.
  const setTag = (marker, attr, value) => {
    if (value == null) return;
    const re = new RegExp(`<([a-z]+)([^>]*data-seo="${marker}"[^>]*)>`, 'i');
    html = html.replace(re, (tag) =>
      tag.replace(new RegExp(`${attr}="[^"]*"`), () => `${attr}="${escapeHtml(value)}"`));
  };
  if (over.title != null) {
    html = html.replace(/<title[^>]*>[\s\S]*?<\/title>/, () => `<title data-seo="title">${escapeHtml(over.title)}</title>`);
    setTag('og:title', 'content', over.title);
    setTag('tw:title', 'content', over.title);
  }
  if (over.description != null) {
    setTag('desc', 'content', over.description);
    setTag('og:desc', 'content', over.description);
    setTag('tw:desc', 'content', over.description);
  }
  if (over.url != null) {
    setTag('og:url', 'content', over.url);
    setTag('canonical', 'href', over.url);
  } else if (over.omitUrl) {
    // No share target at all (a planned event's page): an unfurler then keeps the link it
    // was given instead of an og:url that would open some other page.
    html = html.replace(/[ \t]*<(?:link|meta)\b[^>]*data-seo="(?:og:url|canonical)"[^>]*>\r?\n?/gi, () => '');
  }
  if (over.image != null) {
    setTag('og:image', 'content', over.image);
    setTag('tw:image', 'content', over.image);
  }
  if (over.type != null) setTag('og:type', 'content', over.type);
  if (over.jsonLd) {
    // Static, server-authored JSON-LD only. If user content ever flows in here,
    // it must be sanitized against `</script>` breakout first.
    html = html.replace('</head>', () => `<script type="application/ld+json">${JSON.stringify(over.jsonLd)}</script>\n</head>`);
  }
  return html;
}

// Static page titles/descriptions. Every entry becomes a distinct SERP result
// instead of eight copies of the homepage.
const PAGE_META = {
  '/studio': {
    title: 'Open studio: Drawesome',
    description: 'Jump straight into the studio and start drawing, brushes, layers, coloring sheets, and live rooms. Free, no account needed.',
  },
  '/rooms': {
    title: 'Live drawing rooms: Drawesome',
    description: "See what everyone is drawing right now and join a live room: open studio, Draw Phone, animation, daily challenge, and more.",
  },
  '/wall': {
    title: 'The Fridge Wall: Drawesome gallery',
    description: 'A community gallery of drawings by Drawesome artists. Heart your favorites, watch animated posts, and remix the ones you love.',
  },
  '/advent': ADVENT_PAGE_META,
  '/inktober': {
    title: 'Inktober on Drawesome, one shared ink & pencil mural',
    description: 'Draw the official Inktober prompt of the day in ink and pencil on one big shared mural, a fresh prompt every day of October. Free, no account needed. Independent fan participation; not affiliated with or endorsed by Inktober.',
  },
  '/planet': {
    title: 'The Painted Planet, color the world’s flags together on Drawesome',
    description: 'A world map painted by the Drawesome community: hover a country to see how much it has drawn, click it to color that country’s flag together, and watch the shared nature scene grow with every stroke.',
  },
  '/paintjar': {
    title: 'The Painted Planet: Drawesome community impact',
    description: 'See what the Drawesome community has painted together: a world map of painters, every country’s flag as a shared coloring room, and a scene that grows with every recorded stroke.',
  },
  '/gallery': {
    title: 'Artist studios gallery: Drawesome',
    description: 'Browse public artist studios: watch verified artists paint live, search by title, description and tags, and open a studio to watch. Anyone can view; only approved painters draw.',
  },
  '/about': { title: 'About Drawesome', description: 'A free browser studio for drawing, coloring, and painting together. Learn about shared rooms, drawing tools, saving art, and available room controls.' },
  '/faq': {
    title: 'Safety & FAQ: Drawesome',
    description: 'How moderation works, what data we store, how to report, and house rules, written to match how the app actually works.',
  },
  '/safety': { title: 'Safety: Drawesome', description: 'Understand room controls, public sharing, reporting, and the limits of automated moderation. Younger artists should draw with an adult and people they know.' },
  '/parents': {
    title: 'Free Drawing Activities for Families & Classrooms: Drawesome',
    description: 'Try three free drawing activities for families and classrooms. Create a private invite room, draw together without student accounts, and learn how adult supervision and sharing work.',
  },
  '/privacy': { title: 'Privacy: Drawesome', description: 'What stays in your browser, what reaches our servers even when drawing as a guest, what others can see, and the scope and limits of deletion options.' },
  '/contact': { title: 'Contact the Drawesome team | Drawesome', description: 'Send a private message to the Drawesome team about drawing rooms, Jam Pass, safety, privacy, or a problem with the site.' },
  '/signup': { title: 'Save your art: Drawesome', description: 'An optional free account adds gallery sync across devices where accounts are available. You can keep drawing as a guest.' },
  '/news': { title: NEWS_META.title, description: NEWS_META.description },
};

const FAQ_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: 'Is Drawesome safe for my kid?',
      acceptedAnswer: { '@type': 'Answer', text: 'Public chat is filtered, and drawings are scanned when a capable device is present. These tools can miss harmful content. For younger artists, start in a private room with people you know and an adult present. Private rooms are unlisted, but anyone who receives their link or code can join.' },
    },
    {
      '@type': 'Question',
      name: 'Do you need an account?',
      acceptedAnswer: { '@type': 'Answer', text: 'No. Drawing and rooms work signed out. Where accounts are available, optional sign-in adds gallery sync and persistent room ownership.' },
    },
    {
      '@type': 'Question',
      name: 'Who can see a public room?',
      acceptedAnswer: { '@type': 'Answer', text: 'Anyone can join a public room. Its artwork, chat, and display names can also appear in homepage previews. Use a nickname and do not share personal details. Private rooms do not allow the public spectator connection.' },
    },
    {
      '@type': 'Question',
      name: 'How do I report something bad?',
      acceptedAnswer: { '@type': 'Answer', text: 'Use the Report control in the room. A successful submission sends your concern for review and shows a confirmation. This does not guarantee an immediate response; leave the room and tell a trusted adult if something feels wrong.' },
    },
    {
      '@type': 'Question',
      name: 'What information do you collect, and can I delete it?',
      acceptedAnswer: { '@type': 'Answer', text: 'Settings and drafts can live on your device. Shared-room drawings and chat, server-saved art, and public Wall posts also use server storage, including when you are signed out. The Account panel offers deletion options. See the Privacy page for storage and deletion details.' },
    },
  ],
};

// Head overrides for one request path, or null for the untouched default shell.
// `originalUrl` carries the query for the pages that read it (/ist?=<handle>).
function seoOverridesFor(reqPath, originalUrl = reqPath) {
  const path = reqPath.replace(/\/+$/, '') || '/';
  // A personal sketchbook (spec 11.2): its own card only while it has live pages; unknown,
  // private and hidden books all get the same generic tags (no existence oracle).
  if (path === '/ist') {
    let handle = null;
    try { handle = parseIstQuery(new URL(originalUrl, SITE_ORIGIN).search).handle; } catch { handle = null; }
    const seo = handle ? mySketchbookRoutes.seoFor(handle) : null;
    return seo
      ? {
        title: `${seo.title} on Drawesome`,
        description: `A sketchbook of ${seo.pages} drawing${seo.pages === 1 ? '' : 's'} on Drawesome. View only.`,
        url: istUrl(handle, null, SITE_ORIGIN), image: `${SITE_ORIGIN}/sketchbook-card/${handle}.jpg`, type: 'profile',
      }
      : { title: 'A sketchbook on Drawesome', description: 'Drawings and paintings on Drawesome.', url: `${SITE_ORIGIN}/ist` };
  }
  if (path === '/me/sketchbook') return { title: 'My sketchbook: Drawesome', description: 'Your own sketchbook on Drawesome.', url: `${SITE_ORIGIN}/me/sketchbook` };
  const discovery = getDiscoverySeo(path);
  if (discovery) return { ...discovery, url: `${SITE_ORIGIN}${discovery.path}` };
  // A public calendar event's page (/events/<id>): published, visible series only.
  const calendarSeo = eventCalendar.seoFor(path);
  if (calendarSeo) return { title: calendarSeo.title, description: calendarSeo.description, url: `${SITE_ORIGIN}${calendarSeo.path}` };
  // A planned event's link is a capability: its preview never carries the plan's words or id.
  // No og:url or canonical either (fix round 2, D20): "/plan" alone renders the homepage, so
  // an unfurler that follows og:url would lose the plan; the page is noindex anyway.
  if (/^\/plan\/[A-Za-z0-9_-]{22}$/.test(path)) {
    return { title: "You're invited to a drawing event on Drawesome 🎨", description: 'Open the link to see when it starts where you are.', omitUrl: true };
  }
  // Jam Pass gifts, while live: the link's preview never names the gift or carries the code (gift spec 7.9).
  if (/^\/gifts?(?:\/|$)/.test(path) && gifts.live()) {
    if (path === '/gift/buy') return { title: 'Give Jam Pass as a gift: Drawesome', description: 'Give a grown-up 1 month or 1 year of Jam Pass: ad-free Art Jams, coloring pages and postcards.', omitUrl: true };
    return { title: 'You’ve been sent a Drawesome gift 🎁', description: 'Open the link to unwrap it.', omitUrl: true };
  }
  // The admin glass-room: never a landing page. robots.txt disallows the whole
  // /watch/ prefix; this keeps the <head> honest for anything that ignores that
  // (and stops the room's code leaking into a canonical tag).
  if (/^\/watch\/[A-Za-z0-9]{1,16}$/.test(path)) {
    return {
      title: 'Room watch: Drawesome',
      description: 'Moderator view of a live room.',
      url: `${SITE_ORIGIN}${path}`,
    };
  }
  if (path === '/coloring-book' || path === '/messages' || path === '/inbox') return { ...getPageSeo(path), url: `${SITE_ORIGIN}${path}` };
  // /advent/N: the day's title only once it is released and ready, else the calendar's.
  const adventSeo = advent.seoFor(path);
  if (adventSeo) return adventSeo;
  if (PAGE_META[path]) {
    const over = { ...PAGE_META[path], url: `${SITE_ORIGIN}${path}` };
    if (path === '/faq') over.jsonLd = FAQ_JSON_LD;
    return over;
  }
  const wallMatch = /^\/wall\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (wallMatch) {
    const post = wallPosts.get(wallMatch[1]);
    if (wallPublished(post)) {
      const hearts = wallSensitive(post) ? 0 : Object.keys(post.votedBy || {}).length;
      return {
        title: `“${post.title}” by ${post.artist}, the Fridge Wall`,
        description: wallSensitive(post) ? 'A freely shared community tribute on Drawesome. View this drawing and the invitation to participate.' : `A drawing on Drawesome's Fridge Wall${hearts ? ` with ${hearts} ❤️` : ''}${post.frameCount > 1 ? ', it moves!' : ''}. See it, heart it, or remix it live.`,
        url: `${SITE_ORIGIN}/wall/${post.id}`,
        image: `${SITE_ORIGIN}/wall-card/${post.id}.jpg`,
        type: 'article',
      };
    }
    return { ...PAGE_META['/wall'], url: `${SITE_ORIGIN}/wall` };
  }
  const joinMatch = /^\/join\/([A-Za-z0-9-]{1,16})$/.exec(path);
  if (joinMatch) {
    const code = joinMatch[1].toUpperCase();
    const room = rooms.get(code);
    // Public rooms get a real invite card. Private rooms stay opaque: the link
    // itself is the capability, so preview bots (and code guessers) never see a
    // kid-entered title or a headcount.
    const flag = flagCodeOf(code);
    if (flag) {
      const painting = room && room.users ? room.users.size : 0;
      return {
        title: `Color the ${flagName(flag)} flag together ${flagEmoji(flag)}: Drawesome`,
        description: `${painting > 0 ? `${painting} coloring right now, ` : ''}a shared coloring page of the flag of ${flagName(flag)}. Free, no account needed.`,
        url: `${SITE_ORIGIN}/join/${code}`,
      };
    }
    if (room && room.audience === 'kid_safe' && room.listed) {
      const painting = room.users ? room.users.size : 0;
      return {
        title: `Join “${room.title || code}” on Drawesome 🎨`,
        description: `${painting > 0 ? `${painting} drawing right now, ` : ''}jump into this live drawing room. Free, no account needed.`,
        url: `${SITE_ORIGIN}/join/${code}`,
      };
    }
    return {
      title: "You're invited to draw on Drawesome 🎨",
      description: 'A friend wants to draw with you, live. Tap to join their room, free, no account needed.',
      url: `${SITE_ORIGIN}/join/${code}`,
    };
  }
  return null;
}

// Existing bookmarks and Stripe return links can include a checkout session query.
app.get('/family', (req, res) => {
  const queryAt = req.originalUrl.indexOf('?');
  if (queryAt >= 0) res.set('Cache-Control', 'private, no-store');
  res.redirect(308, '/jam-pass' + (queryAt < 0 ? '' : req.originalUrl.slice(queryAt)));
});

app.get('/robots.txt', (_req, res) => {
  // Gift pages (/gift, /gifts/...) are disallowed only while gifts are live (gift spec 7.9).
  const giftLine = gifts.live() ? 'Disallow: /gift\n' : '';
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /join/\nDisallow: /watch/\nDisallow: /plan/\nDisallow: /print/\n${giftLine}\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
  );
});

// ads.txt: authorized digital seller for Google Ad Manager. Env-driven so the
// anonymous-first rule holds, unset GAM_ADS_TXT_PUBLISHER_ID means we serve a
// 404 and no ad inventory is claimed on the domain.
// AdSense shows the id as "ca-pub-<16 digits>"; the ads.txt line wants "pub-<16 digits>", so either is accepted.
const GAM_ADS_TXT_PUBLISHER_ID = String(process.env.GAM_ADS_TXT_PUBLISHER_ID || '').trim().replace(/^ca-/, '');
app.get('/ads.txt', (_req, res) => {
  if (!/^pub-\d{16}$/.test(GAM_ADS_TXT_PUBLISHER_ID)) return res.status(404).type('text/plain').send('Not found');
  res.type('text/plain').send(`google.com, ${GAM_ADS_TXT_PUBLISHER_ID}, DIRECT, f08c47fec0942fa0\n`);
});

// May this visitor see the site's display ad (the advent calendar pages,
// docs/ADS_SETUP.md)? The page asks once per page load, and only in a build with
// an AdSense client and site slot. No ad unless the country is known and outside the EU/EEA, UK and
// Switzerland, and a signed-in visitor is verified and holds no Jam Pass
// (server/adEligibility.js). Under NODE_ENV=test only, x-test-country stands in
// for Cloudflare's cf-ipcountry (never honoured in production).
const ADS_TEST_COUNTRY = process.env.NODE_ENV === 'test';
app.get('/api/ads/eligibility', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const country = ADS_TEST_COUNTRY && req.headers['x-test-country'] !== undefined
    ? cleanCountry(req.headers['x-test-country'])
    : countryFromReq(req);
  const token = bearerToken(req);
  const byRegion = siteAdEligibility({ country });
  if (!byRegion.ads || !token) return res.json(byRegion);
  // A token costs an account check (cached for a minute per token); a burst gets "no ad", never an error.
  if (!rateOk(`ads-eligibility:${clientIp(req)}`, 120, 60_000)) return res.json({ ads: false, reason: 'busy' });
  const identity = await verifyAccessToken(token);
  const profileId = identity?.profileId || null;
  res.json(siteAdEligibility({ country, tokenSent: true, profileId, jamPass: Boolean(profileId && billing.isProfileEntitled(profileId)) }));
});

// Sitemap: the static pages plus the wall's newest posts (each has its own OG
// card, so they're real landing pages). /join/ links are deliberately absent -
// robots.txt disallows them so a leaked private invite never gets indexed.
app.get('/sitemap.xml', (_req, res) => {
  const urls = [];
  const add = (loc, changefreq, priority) => urls.push({ loc, changefreq, priority });
  add(`${SITE_ORIGIN}/`, 'daily', '1.0');
  for (const p of new Set([...Object.keys(PAGE_META), ...DISCOVERY_PATHS])) add(`${SITE_ORIGIN}${p}`, p === '/wall' || p === '/rooms' ? 'hourly' : 'weekly', '0.8');
  for (const p of eventCalendar.sitemapPaths()) add(`${SITE_ORIGIN}${p}`, 'weekly', '0.7'); // published calendar events
  const posts = [...wallPosts.values()].filter(wallPublished).sort((a, b) => b.createdAt - a.createdAt).slice(0, 500);
  for (const p of posts) add(`${SITE_ORIGIN}/wall/${p.id}`, 'weekly', '0.5');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`)
    .join('\n')}\n</urlset>\n`;
  res.type('application/xml').setHeader('Cache-Control', 'public, max-age=3600').send(xml);
});

// These paths are capability/moderator surfaces, never discovery landings.
// This prefix check cannot match API routes and performs no private lookup.
app.use((req, res, next) => {
  const path = req.path.replace(/\/+$/, '') || '/';
  const invalidEvent = path.startsWith('/events/') && !getDiscoverySeo(path) && !eventCalendar.isPublicPath(path);
  // A planned event's page (/plan/<id>) is a capability URL: never indexed, and the next
  // page's referrer never carries its id (events spec D18).
  const planPage = path.startsWith('/plan/');
  if (invalidEvent || planPage || path === '/coloring-book' || path === '/me' || path.startsWith('/me/') || path === '/messages' || path === '/inbox' || /^\/(?:admin|watch)(?:\/|$)/.test(path) || /^\/sketchbook\/invite(?:\/|$)/.test(path)) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    if (planPage) res.set('Referrer-Policy', 'no-referrer');
    if (invalidEvent) res.status(404);
  }
  next();
});
// A personal sketchbook (/ist?=<handle>) is shared by link only: never indexed, nor its
// pictures (spec 11.5). Links out of it may still be followed.
app.use((req, res, next) => {
  if (/^\/ist\/*$/.test(req.path)) res.set('X-Robots-Tag', 'noindex, noimageindex');
  next();
});
// The page credits page is an account page, never a landing (its own middleware
// keeps this out of the shared line above, which other features also extend).
app.use((req, res, next) => {
  if (/^\/credits\/*$/.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});
// Jam Pass gift pages carry a code or a buyer's card: never indexed, never a referrer.
// Only while gifts are live; otherwise these paths get today's headers (gift spec 7.9).
app.use((req, res, next) => {
  if (/^\/gifts?(?:\/|$)/.test(req.path) && !req.path.startsWith('/api/') && gifts.live()) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Referrer-Policy', 'no-referrer');
  }
  next();
});

const distPath = join(__dirname, 'dist');
if (existsSync(distPath)) {
  // The shell is read once; deploys replace the container (or restart the
  // process), so an in-memory copy is always current.
  let shellHtml = '';
  try {
    shellHtml = applyPosterSwitch(readFileSync(join(distPath, 'index.html'), 'utf8'), process.env.POSTER_PICTURES);
  } catch {
    shellHtml = '';
  }
  // Only Vite's content-hashed assets are immutable. Public files such as the
  // service worker, icons and manifest keep their names across releases.
  app.use(express.static(distPath, {
    maxAge: 0,
    index: false,
    setHeaders: (res, p) => {
      const assetPath = p.replace(/\\/g, '/');
      res.setHeader('Cache-Control', /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(assetPath)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache');
    },
  }));
  // SPA fallback (Express 5: use middleware, not an app.get('*') route). Every
  // unmatched GET returns the shell, with its head relinked for the route -
  // so /studio, /join/CODE and /wall/POST work on direct load AND unfurl as
  // themselves in iMessage/Discord/WhatsApp.
  app.use((req, res) => {
    if (req.method !== 'GET') {
      res.status(404).end();
      return;
    }
    // Don't serve the SPA shell for missing API / asset requests: 404 instead,
    // so a broken image is a 404, not an HTML page with a 200.
    if (req.path.startsWith('/api/') || req.path.startsWith('/coloring-sheets/') || req.path.startsWith('/assets/') || /\.(?:m?js|css|map|json|webmanifest|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf|wasm|mp[34]|webm|wav)$/i.test(req.path)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-cache'); // shell must revalidate so new deploys land
    if (!shellHtml) {
      res.sendFile(join(distPath, 'index.html'));
      return;
    }
    recordPageView(req); // server-side traffic, the number to reconcile GA against
    const over = seoOverridesFor(req.path, req.originalUrl);
    let html = over ? renderShell(shellHtml, over) : shellHtml;
    html = advent.applySeasonOverride(html); // the admin's seasonal homepage switch, per response (never cached in shellHtml)
    const publishedPosts = [...wallPosts.values()].filter(wallPublished);
    const upcoming = (req.path.replace(/\/+$/, '') || '/') === '/events' ? eventCalendar.upcomingForLanding(12) : [];
    const landing = renderDiscoveryLanding(req.path, publishedPosts, curator.published().pages, { upcoming })
      || eventCalendar.renderLanding(req.path, publishedPosts)
      || renderNewsLanding(req.path);
    if (landing) html = html.replace(/<div id="root">[\s\S]*?<\/div>/, () => `<div id="root">${landing}</div>`);
    res.type('html').send(html);
  });
} else {
  app.use((_req, res) => res.status(503).send('Build missing. Run `npm run build` first.'));
}

// Bare `node server.js` listens on loopback only: a dev box on cafe or school
// wifi should not be offering an unmoderated server (and its admin login) to the
// LAN. Containers and LAN testing opt in with HOST=0.0.0.0 (the Dockerfile does).
const HOST = process.env.HOST || '127.0.0.1';
// The saved-board index, built once from the rooms in memory and every room
// file before the first request (server/boards.js). Nothing serves until it
// is built, so no live canvas waits on it.
{
  // "Rooms you've been in" moves out of analytics once (the marker file stops
  // a repeat); a failure is logged and retried on the next boot.
  try {
    const imported = recentRooms.importFromAnalytics(analytics,
      (code) => Number(analytics.rooms && analytics.rooms[code] && analytics.rooms[code].lastSeen) || dormantRoomMeta(code)?.savedAt || 0);
    if (imported) console.log(`[recent-rooms] imported ${imported} accounts from analytics`);
  } catch (error) {
    console.error(`[recent-rooms] import from analytics failed: ${error && error.message ? error.message : error}`);
  }
  const ms = boards.rebuild();
  console.log(`[boards] index built: ${boards.size()} boards, ${Math.round(ms)} ms`);
}
server.listen(PORT, HOST, () => {
  console.log(`Drawesome server on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (ws path /ws)`);
  // The admin key is intentionally NOT logged. Read it on this host from
  // ${ADMIN_KEY_FILE} (or set ADMIN_KEY in the environment).
  console.log(`Admin key: set via ADMIN_KEY env or read ${ADMIN_KEY_FILE} on the server host.`);
});

async function flushRoomPersistence() {
  // A close handler can schedule another save, and an in-flight write can queue
  // a newer version. Drain both queues until the final atomic rename settles.
  while (persistTimers.size || persistInFlight.size || persistDirty.size) {
    for (const [roomId, timer] of persistTimers) {
      clearTimeout(timer);
      persistTimers.delete(roomId);
      saveRoomNow(roomId);
    }
    if (persistInFlight.size) await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // Stay within Docker's default ten-second stop grace. A forced exit is a
  // failure, never a false claim that the latest drawing was saved.
  const deadline = setTimeout(() => {
    console.error('Shutdown timed out before all requests and room saves completed.');
    process.exit(1);
  }, 8000);
  // Chat held for the AI check is handed back (`resting`) to senders who are still
  // connected, and the ledger flushed, before anything else closes (at most ~1 s).
  try { await chatCheck.stop(); } catch { /* the next start charges what the ledger still holds */ }
  const stopRoomTimers = () => {
    roomBots?.stopAll(); // paint bots close their open strokes before the final saves
    for (const room of rooms.values()) {
      clearTimeout(room.voteTimer);
      clearGameTimers(room);
      clearPhoneTimers(room);
    }
  };
  clearInterval(dailyRolloverTimer);
  clearInterval(roomWipeTimer);
  clearInterval(calendarTimer);
  advent.stop();
  clearInterval(wallRetentionTimer);
  plannedEvents.stop();
  aiBuddy?.stop(); // answer held paint-buddy requests now, so server.close() below can finish (server/aiBuddy.js)
  inbox.stop(); // the away roster's last debounced write
  void roomChat.gate?.close(); // chat waiting for the gate is refused (`resting`) before the sockets close
  stopRoomTimers();
  try {
    const httpClosed = new Promise((resolve) => server.close(resolve));
    const socketsClosed = new Promise((resolve) => wss.close(resolve));
    for (const ws of wss.clients) ws.close(1012, 'Server restarting');
    // Broken clients must not hold shutdown open for ws's 30-second timeout.
    const closeDeadline = setTimeout(() => {
      for (const ws of wss.clients) ws.terminate();
    }, 2000);
    await Promise.all([httpClosed, socketsClosed]);
    clearTimeout(closeDeadline);
    // Disconnect cleanup can start new ephemeral game timers and schedule the
    // final engagement/unlock save. Stop those timers before draining writes.
    stopRoomTimers();
    await flushRoomPersistence();
    await checkpoints.close(); // take the renderer worker (and Chromium) down too
    clearTimeout(analyticsPersistTimer);
    analyticsPersistTimer = null;
    persistAnalyticsNow();
    persistPeak();
    presence.persistNow(); // keep "today so far" across a deploy
    adminAuth.persistNow(); // admin sessions outlive the restart too
    recentRooms.persistNow(); // "Rooms you've been in" changes still waiting for their batched write
    if (shutdownPersistenceFailed) throw new Error('A room save failed during shutdown.');
    clearTimeout(deadline);
    process.exit(0);
  } catch (error) {
    console.error('Shutdown did not complete safely:', error.message);
    process.exit(1);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
