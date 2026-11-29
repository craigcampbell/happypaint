import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  brushCatalog,
  drawBrushSegment,
  getAuthoringDab,
  getStrokeDab,
  getTexture,
  makeSmudgeRenderer,
  makeStrokeEntryCore,
  normalizeSmudgeSettings,
  paletteCatalog,
  paperTextures,
  pointRand,
  prebuildBrushSprites,
  preloadBrushStamp,
  isBrushStampReady,
  prepareStrokeCommit,
  releaseBrushSprites,
} from "./utils/brushes";
import { BRUSH_TIP_ALPHA, brushTipExtent, drawBrushTip } from "./utils/brushTip";
import { adventSheetUrl, sheetFullUrl } from "./utils/sheetAssets";
import { ADVENT_SHEET_RE, adventSheetDay, adventSheetId } from "./data/advent";
import { createMixMap } from "./utils/mixMap";
import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  compositeLayers,
  compositeLayerRange,
  createDefaultLayers,
  createLayer,
  createLayerCanvas,
  cloneLayerCanvas,
  restoreLayersFromSnapshot,
  snapshotLayers,
  snapshotActiveLayer,
} from "./utils/layers";
import { FILL_OP_VERSION, FILL_RATE_STUDIO, FILL_TOLERANCE, applyFillOp, createFillBudget, fillMaskCovers, fillReplayPlan, floodFill, normalizeFillOp } from "./utils/fill";
import { drawShapeSymmetric, drawText, isZeroLengthShape } from "./utils/shapes";
import { constrainAngle, samplePenPath } from "./utils/penPath";
import { drawPenGuide } from "./utils/penGuide";
import {
  PEN_MAX_ANCHORS,
  PEN_MAX_SAMPLES,
  PEN_PAST_MAX,
  PEN_PULL_PX,
  addAnchor,
  closePath,
  deleteAnchor,
  dragHandle,
  hitTest,
  insertAnchor,
  isDoubleDown,
  keepClearZones,
  moveAnchor,
  phoneDock,
  placeChip,
  pullHandles,
  reachFor,
  screenBounds,
  snapshot as penSnapshot,
  toggleKind,
} from "./utils/penEdit";
import { drawSymmetryGuide } from "./utils/viewGuides";
import { placeImport } from "./utils/importPlacement";
import {
  DEFAULT_FRAME_DURATION,
  MAX_FRAMES,
  allocateFrameLayers,
  cloneFrame,
  compositeFrameToCanvas,
  createColdFrame,
  createFrame,
  layersFromMeta,
} from "./utils/frames";
import {
  HYDRATED_RADIUS,
  coldRasterStale,
  createBitmapCache,
  dropFrameBitmap,
  encodeRaster,
  layerRenderSig,
  paintFrameInto,
  paintFrameSync,
  peekFrameBitmap,
  prefetchFrameBitmaps,
  getFrameBitmap,
  rasterTicket,
  rasterTicketCurrent,
  rasterizeOps,
} from "./utils/frameRasters";
import { encodeGif } from "./utils/gif";
import { encodeAnimationVideo } from "./utils/videoExport";
import { applyOp, eraserRand, replayFrameComposite, replayFrameOnto } from "./utils/opReplay";
import { replayInSlices } from "./utils/replayQueue";
import { isCanceled } from "./utils/cancellation";
import { createSharedOpLog } from "./utils/sharedOpLog";
import { idbDelete, idbGet, idbSet, isIdbAvailable } from "./utils/idb";
import { getSession, hasStoredSession, isCloudConfigured, onAuthStateChange, signOut } from "./utils/auth";
import { getRecentRooms, recordRecentRoom } from "./utils/recentRooms";
import { isInlineRaster, remoteOpImage } from "./utils/safeImage";
import {
  CheckpointError,
  checkpointClientSupport,
  checkpointTailOnlyFrame,
  decodeCheckpoint,
  freshMixState,
  installCheckpointLayers,
  releaseCheckpoint,
} from "./utils/checkpointClient";
import { clampHoldWithTiming, normalizeFrameTiming } from "./utils/frameTiming";
import { hydrationWindow, releaseUnselectedFrames } from "./utils/frameHydration";

// The hydrated window is budgeted in BYTES, not just cels: 5 frames × 3
// layers × 40MB was ~600MB before extras. The active frame is always
// preserved; everything else cools farthest-first once the live canvases
// exceed the budget.
const HYDRATED_FRAME_BUDGET_BYTES = 240 * 1024 * 1024;

// A private room's film export needs the same identity its socket does.
const filmAuthHeaders = (token) => (token ? { Authorization: `Bearer ${token}` } : undefined);
import { useMentionWatcher } from "./hooks/useMentionWatcher";
import { addNotification, getNotifications, markAllRead, clearNotifications } from "./utils/notifications";
import { getVisibleGallery, onGalleryChange, persistGallery, readGallery, schedulePush, startSync, stopSync } from "./utils/sync";
import {
  addAsset,
  createAsset,
  loadPaintSpace,
  makeId,
  removeAsset,
  renameAsset as renamePaintSpaceAsset,
  savePaintSpace,
} from "./utils/paintSpace";
import {
  TIP_PRESETS,
  creditDrops,
  earnDropsForPainting,
  earnDropsForQuest,
  hasEntitlement,
  loadEconomy,
  migrateLegacyStudioPass,
  saveEconomy,
  sendTip,
  spendDrops,
} from "./utils/economy";
import {
  SNAPSHOT_WIDTH,
  SNAPSHOT_HEIGHT,
  createReplayRecorder,
  loadReplaySnapshots,
  purgeLegacyReplaySnapshots,
} from "./utils/replay";
import { drawDocImage } from "./utils/docFit";
import { buildReplayShareAsset, shareFile } from "./utils/replayShare";
import { checkExportAllowed } from "./utils/exportGate";
import {
  isAiConsented,
  loadAiConsent,
  revokeAiConsent,
  saveAiConsent,
} from "./utils/aiAssist";
import { buildBrushAssetFields, recipeToBrushSettings } from "./utils/brushStudio";
import { publishPack } from "./utils/brushPacks";
import LayerPanel from "./components/LayerPanel";
import PenPathChip from "./components/PenPathChip";
import PenPathHint from "./components/PenPathHint";
import BrandMark from "./components/BrandMark";
import FilmStrip from "./components/FilmStrip";
import PaintSpacePanel from "./components/PaintSpacePanel";
import ReplayPlayer from "./components/ReplayPlayer";
import AiAssistPanel from "./components/AiAssistPanel";
import { usePaintBuddy } from "./hooks/usePaintBuddy";
import PaintBuddyPanel from "./components/PaintBuddyPanel";
import BrushStudio from "./components/BrushStudio";
import Storyboard from "./components/Storyboard";
import PublishPackModal from "./components/PublishPackModal";
import WalletPanel from "./components/WalletPanel";
import StorePanel from "./components/StorePanel";
import CreatorDashboard from "./components/CreatorDashboard";
import AccountPanel from "./components/AccountPanel";
import ArtistAccessPanel from "./components/ArtistAccessPanel";
import HostControlPanel from "./components/HostControlPanel";
import RoomLobby from "./components/RoomLobby";
import RoomLoadingCurtain from "./components/RoomLoadingCurtain";
import StepBackPreview from "./components/StepBackPreview";
import { createNsfwWatcher, isWatcherCapable } from "./utils/nsfwWatcher";
import { classifyImageNsfw } from "./utils/nsfwCheck";
import ColoringSheetModal from "./components/ColoringSheetModal";
import KeepColoringVersion from "./components/KeepColoringVersion";
import GameHud from "./components/GameHud";
import WipeCountdown from "./components/WipeCountdown";
import RoomNoteChip from "./components/RoomNoteChip";
import DrawPhonePanel from "./components/DrawPhonePanel";
import { useRoomBots } from "./hooks/useRoomBots";
import RoomBotsLayer, { BotRosterRows } from "./components/RoomBotsLayer";
import CanvasChat from "./components/CanvasChat";
import { CHAT_BLOCKED_REASONS, CHAT_MOD_ALERT_TOAST, CHAT_REFUSED_COPY } from "./data/chatCheck.js";
import { HYPES } from "./utils/hypes";
import { evictPageImage } from "./utils/pageImageCache";
import WallPostModal from "./components/WallPostModal";
import EventDrawingBanner from "./components/EventDrawingBanner";
import { getCommunityEvent } from "./data/communityEvents";
import { applyCameraTransform, buildFilmPlan, clampHold, drawThroughCamera, normalizeCamera, normalizeLoops, scenePassMs, sceneRuntimeMs } from "./utils/filmPlan";
import { SOUNDTRACK_MAX_BYTES, decodeSoundtrack, fileToDataUrl, playSoundtrack, renderSoundtrackSlice } from "./utils/soundtrack";
import { VIDEO_TRACE_MAX_BYTES, createVideoTrace, disposeVideoTrace, drawVideoTrace, framesToCoverClip, seekVideoTrace } from "./utils/videoTrace";
import ArtPostcard from "./components/ArtPostcard";
import ShareInviteSheet from "./components/ShareInviteSheet";
import InviteFriendSheet from "./components/InviteFriendSheet";
import { refreshInboxCount, useInboxCount } from "./hooks/useInboxCount";
import BoardLimitCard from "./components/BoardLimitCard";
import { fetchBoardQuota } from "./utils/boardsApi";
import ShareArtSheet from "./components/ShareArtSheet";
import PlanEventSheet from "./components/PlanEventSheet";
import SketchbookRoomBanner from "./components/SketchbookRoomBanner";
import { openSketchbookPrompt } from "./utils/sketchbookApi";
import { saveGuestSketchbook } from "./utils/guestSketchbook";
import BrushPreview from "./components/BrushPreview";
import BrushQuickMenu from "./components/BrushQuickMenu";
import ColorWheelPicker from "./components/ColorWheelPicker";
import { ColorDot, SizePill } from "./components/QuickStrokeControls";
import { loadInputPrefs, saveInputPrefs, pressureFlagsFor } from "./utils/inputPrefs";
import { useMultiplayer } from "./hooks/useMultiplayer";
import { getDeviceKey } from "./utils/deviceIdentity";
import { useLayoutTier, resolveLayoutTier } from "./hooks/useLayoutTier";
import {
  createVelocityPressure,
  isEraserPointer,
  isSecondaryButtonPointer,
  loadPenCalibration,
  resetVelocityPressure,
  resolvePointPressure,
  savePenCalibration,
} from "./utils/penInput";
import { extractCanvasPalette, resolvePreviewTheme } from "./utils/artPreview";
import {
  normalizeSymmetry,
  transformPointBySymmetry,
  transformPointsBySymmetry,
} from "./utils/symmetry";
import { createPaintOrchestra } from "./utils/paintOrchestra";
import QuestPanel from "./components/QuestPanel";
import { NaturalBreakAds, RoomSponsorSlot } from "./utils/ads";
import { signalNaturalAdBreak } from "./utils/adRuntime";
import StorybookPanel from "./components/StorybookPanel";
import PaintOrchestraPanel from "./components/PaintOrchestraPanel";

// Undo depth. Each snapshot is a full-resolution canvas (tens of MB at
// 4000x2500), so on memory-constrained touch devices we keep far fewer to stay
// under iOS WebKit's canvas-memory ceiling, past it, WebKit silently purges
// backing stores and drawing stops working until a reallocation. Desktops keep
// the deep stack. (Deeper fix: store history as compressed blobs / dirty rects.)
const IS_TOUCH_DEVICE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const MAX_HISTORY = IS_TOUCH_DEVICE ? 8 : 18;
const MAX_GALLERY_ITEMS = 10;
// Cap layers per artist, each is a full-size canvas, so this keeps memory and
// compositing sane on phones/tablets.
const MAX_LAYERS = 6;
// Animation frames keep a SMALLER layer cap: each frame is a whole layer stack,
// so N frames × M layers multiplies memory fast (6 layers × 8 frames would be
// ~1.8 GiB of canvas at mural size). Three layers limits new allocations while
// preserving the existing document coordinates and already-saved layer stacks.
const ANIM_MAX_LAYERS = 3;
// Max concurrent buffered remote strokes (each ≤2048x2048). Stroke #5 while
// four are open falls back to the legacy direct per-segment path.
const REMOTE_BUFFER_CAP = 4;
// Remote strokes whose end-op never arrives (dropped socket, legacy client)
// are committed by the idle sweep after this long without new points.
const REMOTE_STROKE_IDLE_MS = 8000;
// Wire batching: flush an in-progress stroke's queued points after this long OR
// once this many have accumulated, whichever first. Keep settings on every op
// so late joiners and direct eraser strokes have all they need. 150ms keeps
// remote friends seeing strokes grow nearly-live; the point cap keeps any one
// op well under the server's 2048-point / 128KB draw-op limits.
const WIRE_FLUSH_MS = 150;
const WIRE_POINTS_PER_OP = 256;
// Canvas-mutating message types that defer while a catch-up history replay is
// still applying (see historyReplayActiveRef), everything else (chat, cursors,
// presence) is ephemeral and passes through immediately. `history` + its paired
// `snapshot` are deferred too so a moderation rebuild arriving mid-replay can't
// start a second concurrent replay (it fully rebuilds after the first settles).
const DEFERRED_MP_TYPES = new Set([
  "op", "clear", "sheet", "resync", "history", "snapshot", "room_animation",
  "frame_add", "frame_del", "frame_move", "frame_duration", "scene_add", "scene_del",
]);

// Avatar color choices for the profile menu.
const AVATAR_COLORS = [
  "#FF6B6B", "#F8961E", "#FEE440", "#8AC926", "#06D6A0",
  "#4ECDC4", "#45B7D1", "#2D6CDF", "#9B5DE5", "#F15BB5",
];

const PROFILE_STORAGE_KEY = "drawesome:profile:v1";

// Drawing streak, device-local (localStorage only; nothing leaves the browser,
// COPPA-clean). Counts LOCAL calendar days on which the user finished at least
// one real stroke. No loss-aversion mechanics on purpose: a missed day just
// resets the count quietly next time.
const STREAK_KEY = "drawesome:streak:v1";
function localDayString(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// Record "drew today". Returns the streak count if this is the FIRST stroke of
// a new day (caller may celebrate), or null when today was already counted.
function bumpDrawingStreak() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STREAK_KEY) || "null"); } catch { /* fresh */ }
  const today = localDayString();
  if (saved && saved.last === today) return null; // already counted today
  // Calendar arithmetic, not epoch-24h: a spring-forward day is 23h long and
  // now-86400000 would land two calendar days back, wrongly resetting a streak.
  const now = new Date();
  const yesterday = localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const count = saved && saved.last === yesterday ? (Number(saved.count) || 0) + 1 : 1;
  try { localStorage.setItem(STREAK_KEY, JSON.stringify({ last: today, count })); } catch { /* private mode */ }
  return count;
}

const STORAGE_KEYS = {
  draft: "happypaint:draft:v3",
  studio: "happypaint:studio-pass:v1",
};

// The draft autosave now lives in IndexedDB (much larger quota than the ~5MB
// localStorage budget, and it stores layer PNGs as Blobs without base64
// inflation). STORAGE_KEYS.draft is kept only for back-compat migration of an
// existing localStorage draft (W3).
const DRAFT_IDB_KEY = "draft:v4";

// Some engines (WebKit most reliably) refuse to serialize a Blob into an object
// store: "Error preparing Blob/File data to be stored in object store". The
// autosave retries the same draft as base64 dataURLs, which always store, so the
// artwork is safe and the user sees nothing. Warn ONCE per session: the autosave
// timer fires every few seconds and would otherwise bury the console.
let draftBlobFallbackWarned = false;
// Once an engine has refused to store PNG Blobs it will refuse every tick, so
// remember the verdict for the session: otherwise WebKit pays TWO full PNG
// encodes per autosave (the doomed Blob pass, then the dataURL pass).
let draftBlobStoreUnsupported = false;

function warnDraftBlobFallback(error) {
  draftBlobStoreUnsupported = true;
  if (draftBlobFallbackWarned) {
    return;
  }
  draftBlobFallbackWarned = true;
  console.warn(
    "Draft autosave: this browser wouldn't store PNG Blobs, falling back to dataURLs.",
    error,
  );
}

// Gallery persistence is owned by utils/sync so hidden account partitions and
// legacy quarantine survive every local save. Paint Space uses its own store.

// Downscaled GIF size keeps exports small and quantization fast. The 4000x2500
// canvas is 8:5, so every downscale target keeps that ratio (a 4:3 target was
// silently squashing exports and thumbnails).
const GIF_EXPORT_WIDTH = 320;
const GIF_EXPORT_HEIGHT = 200;
// Fridge Wall posts: same 8:5 ratio, a bit larger so the masonry stays crisp.
const WALL_POST_WIDTH = 384;
const WALL_POST_HEIGHT = 240;
const FRAME_THUMB_WIDTH = 96;
const FRAME_THUMB_HEIGHT = 60;
// Quick-save previews and Paint Space thumbnails: 8:5 too (they were 400x300
// and 200x150, which stretched the page; their cards show 8:5 boxes that
// un-stretch the ones saved at the old size).
const QUICK_SAVE_PREVIEW_WIDTH = 400;
const QUICK_SAVE_PREVIEW_HEIGHT = 250;
const SPACE_THUMB_WIDTH = 200;
const SPACE_THUMB_HEIGHT = 125;
// Onion-skin neighbor proxies render at half the document resolution
// (4000x2500 → 2000x1250): visually
// identical at 20-28% alpha, but two warm neighbors cost a constant fraction
// of a full-res composite instead of a fresh full-res allocation per recomposite.

// The toddler finger-paint room shows only chunky, wet, smeary brushes, no
// pencils, no tech. Everything else about the studio hides there too.
const FINGER_PAINT_BRUSHES = new Set(["paint", "watercolor", "gouache", "smudge", "goo"]);
// "Fun" brush mode (per-room toggle): a bold, wet, smeary subset for loose
// painting. Realistic mode shows the full catalog. (The toddler room keeps its
// own tighter set above.)
const FUN_BRUSHES = new Set(["marker", "crayon", "paint", "watercolor", "watercolor-wet", "gouache", "glow", "spray", "smudge", "goo", "eraser"]);

// Ink-only (Ink & Pencil / INKTOBER) rooms: the server accepts ink, pencil
// and eraser draw ops ONLY, so every local path must stay inside the same set
//, anything else would paint locally but never reach the room (divergent
// art). The eraser is a draw-op brush setting, not a separate tool.
const INK_ONLY_BRUSHES = new Set(["ink", "pencil", "eraser"]);
const INK_ONLY_PAINT_BRUSHES = new Set(["ink", "pencil"]);
const inkSafeBrush = (brushId) => (INK_ONLY_BRUSHES.has(brushId) ? brushId : "ink");

// The brush list a room shows, given its finger-paint kind and brush mode.
const visibleBrushList = (fingerPaint, brushMode) => {
  if (fingerPaint) return brushCatalog.filter((b) => FINGER_PAINT_BRUSHES.has(b.id));
  if (brushMode === "fun") return brushCatalog.filter((b) => FUN_BRUSHES.has(b.id));
  return brushCatalog;
};

// Defer non-urgent work (thumbnail PNG encodes) off the stroke-commit path.
// Safari has no requestIdleCallback; a short timeout is close enough there.
// The default 200 ms timeout keeps the deferred work timely on a busy page;
// pass `options` without one for work that must WAIT for a real idle slot
// (the sprite prebuild, forced through a timeout it would land inside a
// stroke's first frames).
const scheduleIdle = (callback, options = { timeout: 200 }) =>
  typeof window.requestIdleCallback === "function"
    ? window.requestIdleCallback(callback, options)
    : window.setTimeout(callback, 32);
const cancelIdle = (handle) => {
  if (typeof window.requestIdleCallback === "function") {
    window.cancelIdleCallback(handle);
  } else {
    window.clearTimeout(handle);
  }
};
const MAX_PALETTE_COLORS = 10;
// Touch contacts are ignored for this long after any pen activity (contact OR
// hover), so a hand resting on a Cintiq / iPad can't paint or pinch while the
// pen is in use, yet fingers work again a moment after the pen is put down.
const PEN_PRIORITY_MS = 1500;
// Synthetic pointer id the pen path tool replays its finished path under.
const PEN_PATH_POINTER_ID = -4711;
// Inking a pen path feeds the stroke at most this many points at a time, in
// slices of about this long (at least one batch a slice), each slice a task
// of its own, so a long path never freezes the page. Batches start small and
// at most double from one to the next.
const PEN_INK_BATCH = 128;
const PEN_INK_FIRST_BATCH = 4;
const PEN_INK_SLICE_MS = 8;
const PEN_KEY_ROLES = new Set(["slider", "button", "tab", "menuitem"]);
// A control that owns the keyboard: the pen path keys (Enter, Esc, Delete,
// the arrows, undo) leave it alone, and a press on the canvas blurs it so
// they reach the path again.
function isInteractiveElement(el) {
  if (!el || typeof el.tagName !== "string") {
    return false;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "a") {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  return PEN_KEY_ROLES.has(el.getAttribute?.("role") || "");
}
// A field the person types into, which has its own Undo / Redo.
const TEXT_INPUT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);
function isTextEntry(el) {
  if (!el || typeof el.tagName !== "string") {
    return false;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea" || el.isContentEditable) {
    return true;
  }
  return tag === "input" && TEXT_INPUT_TYPES.has((el.getAttribute("type") || "").toLowerCase());
}
// What the pen overlay's data-pen-hover says (the cursor follows it), written
// only when it changes. null removes it.
function penHoverName(hit) {
  if (hit?.type === "point") {
    return hit.close ? "close" : "point";
  }
  if (hit?.type === "handle" || hit?.type === "line") {
    return hit.type;
  }
  return "add";
}
// The pen chip's settling (spec 2.4): for PEN_CHIP_SETTLE_MS after it
// arrives, moves, or changes its buttons or size, it takes no pointer presses,
// so a tap aimed at the canvas falls through instead of pressing a button that
// has just appeared under the finger. `holder.timer` is shared by every
// caller, so a later settle never gets cut short by an earlier one's timer.
// Done settles too ("done-settling", its own timer) unless `doneStays`: the
// guide loop passes it when Done is back in the very spot it has held for a
// whole settle already (the phone dock keeps Done in one place while the chip
// grows, shrinks or enables Done), so a tap there is a tap on Done (focus
// round 2: a quick Done right after the 2nd point fell through and added a
// point under it). The guide loop also lifts "done-settling" itself when the
// chip's content changed in place and Done did not move.
const PEN_CHIP_SETTLE_MS = 300;
function settlePenChip(el, holder, { doneStays = false } = {}) {
  if (!el) {
    return;
  }
  el.classList.add("is-settling");
  window.clearTimeout(holder.timer);
  holder.timer = window.setTimeout(() => el.classList.remove("is-settling", "done-settling"), PEN_CHIP_SETTLE_MS);
  if (doneStays) {
    window.clearTimeout(holder.doneTimer);
    el.classList.remove("done-settling");
    return;
  }
  el.classList.add("done-settling");
  window.clearTimeout(holder.doneTimer);
  holder.doneTimer = window.setTimeout(() => el.classList.remove("done-settling"), PEN_CHIP_SETTLE_MS);
}
function setPenHoverAttr(el, value) {
  if (!el) {
    return;
  }
  if (value == null) {
    if (el.dataset.penHover !== undefined) {
      delete el.dataset.penHover;
    }
  } else if (el.dataset.penHover !== value) {
    el.dataset.penHover = value;
  }
}
// While a pen is in use, a touch contact wider/taller than this is the resting
// palm / forearm. Sized for iPad Safari, which reports a touch's width as
// 2 × UITouch.majorRadius: an ordinary fingertip there is ~40-65px and a
// child's flat finger pad ~85px (Chromium on Android reports ~10-25px). This
// used to be 45 and applied with no pen at all, which silently threw away
// most finger strokes on an iPad. With no pen in play there is NO size test:
// whatever a kid touches the canvas with paints.
const PALM_CONTACT_PX = 100;
// "Pen session": a pen was used this recently, so a lone finger landing on
// the canvas is most likely the drawing hand settling ahead of the pen tip
// (the classic palm mark: hand down, then pen). Its stroke is HELD for
// TOUCH_HOLD_MS and only starts, replaying the held points, so the line is
// complete, if no pen shows up meanwhile. Fingers on a phone with no pen in
// play never pay this latency.
const PEN_SESSION_MS = 60000;
const TOUCH_HOLD_MS = 160;
// A held touch that lifts inside the hold window is dropped as a stray palm
// tap unless it traveled this far, a real quick flick still draws.
const TOUCH_HOLD_FLICK_PX = 12;
// A finger stroke paints on this screen at once but stays TENTATIVE (nothing
// is sent to the room) until it is clearly a stroke: the finger has moved
// TOUCH_STROKE_SLOP_PX, or TOUCH_PINCH_WINDOW_MS passed with no second finger.
// A second finger inside that window makes it the first finger of a pinch, and
// the stroke is wiped: no pixels, no undo step, nothing on the wire.
const TOUCH_PINCH_WINDOW_MS = 250;
const TOUCH_STROKE_SLOP_PX = 16;
// A palm-sized touch contact during a pen session (penAt = lastPenAtRef; 0 =
// no pen yet this page load).
const isPalmContact = (event, penAt) =>
  penAt > 0 &&
  (event.timeStamp || performance.now()) - penAt < PEN_SESSION_MS &&
  ((event.width || 0) > PALM_CONTACT_PX || (event.height || 0) > PALM_CONTACT_PX);
// Desktop tool-rail open/closed preference (desktop tier only; the compact
// tiers always start with the rail closed so the canvas gets the screen).
const RAIL_OPEN_STORAGE_KEY = "happypaint:studio-rail:v1";
const readRailPreference = () => {
  try {
    return window.localStorage.getItem(RAIL_OPEN_STORAGE_KEY) !== "closed";
  } catch {
    return true;
  }
};
const writeRailPreference = (open) => {
  try {
    window.localStorage.setItem(RAIL_OPEN_STORAGE_KEY, open ? "open" : "closed");
  } catch {
    /* private mode / quota, the rail just won't remember */
  }
};

// --- View transform math (pure, so it's testable + closure-safe) -----------
// The view maps WORLD coords (the CANVAS_WIDTH x CANVAS_HEIGHT document) to CSS
// px in the display box as a similarity transform: rotate by `rot`, scale by
// `scale`, then translate by (tx, ty). Rotation is per-user (local view state),
// so a tablet kid can spin the page like a sheet of paper.
//   screen = scale * R(rot) * world + t
// A Line / Rectangle / Ellipse's drawing numbers, plus the room's symmetry
// when it has one (an op without symmetry stays exactly as before).
function shapeOptsFor(settings, roomSymmetry) {
  const opts = {
    color: settings.color,
    size: settings.size,
    opacity: settings.opacity,
    fillShape: settings.fillShape,
  };
  const symmetry = normalizeSymmetry(roomSymmetry);
  if (symmetry.copies > 1) {
    opts.symmetry = symmetry;
  }
  return opts;
}

function worldToScreen(v, wx, wy) {
  const c = Math.cos(v.rot || 0);
  const s = Math.sin(v.rot || 0);
  return {
    x: v.scale * (c * wx - s * wy) + v.tx,
    y: v.scale * (s * wx + c * wy) + v.ty,
  };
}
function screenToWorld(v, cx, cy) {
  const c = Math.cos(v.rot || 0);
  const s = Math.sin(v.rot || 0);
  const dx = (cx - v.tx) / v.scale;
  const dy = (cy - v.ty) / v.scale;
  // inverse rotation (R(-rot))
  return { x: c * dx + s * dy, y: -s * dx + c * dy };
}

// Centroid + (for 2 fingers) the spread distance and angle of the active touch
// points, the raw signal for pinch-zoom, twist-rotate, and multi-finger pan.
function gestureMetrics(pts) {
  const n = pts.length;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n || 1;
  cy /= n || 1;
  let dist = 1;
  let angle = 0;
  if (n >= 2) {
    dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
    angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  }
  return { cx, cy, dist, angle, n };
}

const TOOLS = [
  { id: "brush", name: "Brush", icon: "🖌️" },
  { id: "fill", name: "Fill", icon: "🪣" },
  { id: "rect", name: "Rectangle", icon: "🟦" },
  { id: "ellipse", name: "Ellipse", icon: "🔵" },
  { id: "line", name: "Line", icon: "📏" },
  { id: "text", name: "Text", icon: "🔤" },
];

function readJson(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function createImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

// Decode a PNG Blob into an Image, revoking the temporary object URL once the
// browser has finished decoding it (or on error) so we never leak URLs.
function createImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = (error) => {
      URL.revokeObjectURL(url);
      reject(error);
    };
    image.src = url;
  });
}

function canvasToBlob(canvas, type = "image/png", quality = 0.95) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

// The FileReader read is the one step here that can fail to settle: WebKit
// denies a pending blob read on a document that is navigating away ("Cannot
// load blob: … due to access control checks") and fires NEITHER load nor
// error nor abort, so without a guard the promise hangs forever and any
// in-flight flag the caller holds (saveInFlightRef) stays stuck. A base64 read
// of an in-memory Blob takes milliseconds; anything past the deadline is a
// dead document, and "" is the same answer onerror gives.
const DATA_URL_READ_DEADLINE_MS = 15_000;

// WebKit cancels the old document's loaders the moment a navigation is
// committed, right after `beforeunload`, long before `pagehide`, and a blob
// read caught in flight is what it reports as "access control checks". So on
// `beforeunload` every in-flight reader is aborted (settling "") and the page
// is flagged as leaving, which makes any later read return "" without touching
// the Blob at all. (A beforeunload listener no longer blocks Safari's
// back-forward cache; an `unload` one would.)
const pendingDataUrlReaders = new Set();
let pageIsLeaving = false;
if (typeof window !== "undefined") {
  const leave = () => {
    pageIsLeaving = true;
    for (const reader of pendingDataUrlReaders) {
      try { reader.abort(); } catch { /* already settled */ }
    }
    pendingDataUrlReaders.clear();
  };
  window.addEventListener("beforeunload", leave, { capture: true });
  window.addEventListener("pagehide", leave, { capture: true });
  // A bfcache restore brings the document back alive.
  window.addEventListener("pageshow", () => { pageIsLeaving = false; });
}

async function canvasToDataUrl(canvas) {
  if (pageIsLeaving) {
    return "";
  }
  const blob = await canvasToBlob(canvas);

  if (!blob || pageIsLeaving) {
    return "";
  }

  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      pendingDataUrlReaders.delete(reader);
      resolve(value);
    };
    const reader = new FileReader();
    pendingDataUrlReaders.add(reader);
    const deadline = setTimeout(() => {
      try { reader.abort(); } catch { /* already done */ }
      settle("");
    }, DATA_URL_READ_DEADLINE_MS);
    reader.onload = () => settle(String(reader.result || ""));
    reader.onerror = () => settle("");
    reader.onabort = () => settle("");
    reader.readAsDataURL(blob);
  });
}

function todayName() {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date());
}

function downloadBlob(blob, filename) {
  // Append the anchor to the DOM before clicking (some browsers, notably
  // Firefox, ignore clicks on detached anchors) and defer the revoke so the
  // download has time to start before the object URL is torn down (W15).
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// One-time, per-device migration of the anonymous device gallery into a freshly
// signed-in account. When a signed-out user with `u_…` saves signs in, the
// active gallery key flips to `pb_<id>` (empty) and their device art disappears
// from view. We copy each device artwork into the account, capped by the
// server's MAX_SAVES (stop on HTTP 409), entirely best-effort, it never throws
// and a localStorage guard ensures it runs at most once per device. `token` is
// the account access token; the device GET is intentionally unauthenticated so
// the server resolves the device key, while the account POST carries the token.
async function migrateDeviceArtToAccount(deviceKey, token) {
  if (!deviceKey || !token) return;
  const flag = `drawesome:art-migrated:${deviceKey}`;
  try {
    if (window.localStorage.getItem(flag)) return;
  } catch {
    // storage blocked → can't dedupe safely; skip migration entirely
    return;
  }
  try {
    const listRes = await fetch("/api/artworks", { cache: "no-store", headers: { "X-Drawesome-Device-Key": deviceKey } });
    if (!listRes.ok) {
      return; // leave the flag unset so a future sign-in can retry
    }
    const list = await listRes.json();
    const items = Array.isArray(list?.items) ? list.items : [];
    // Oldest first so the account order matches the device order after unshift.
    for (const meta of items.slice().reverse()) {
      const detailRes = await fetch(`/api/artworks/${meta.id}`, { cache: "no-store", headers: { "X-Drawesome-Device-Key": deviceKey } });
      if (!detailRes.ok) continue;
      const detail = await detailRes.json();
      if (typeof detail?.image !== "string") continue;
      const postRes = await fetch("/api/artworks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: detail.name, image: detail.image, thumb: meta.thumb }),
      });
      if (postRes.status === 409) break; // account hit MAX_SAVES, stop copying
    }
  } catch {
    // network / parse failure, best-effort, leave the flag unset to retry
    return;
  }
  try {
    window.localStorage.setItem(flag, "1");
  } catch {
    // ignore, worst case migration re-runs and re-copies (POST is idempotent-ish)
  }
}

export default function StudioApp({ initialJoinCode = "", initialPrompt = "", initialLocal = false, initialEvent = "", initialCalendarEvent = null, initialColoring = false, initialBookOutline, initialMakePage = false, initialSheet = "", initialAdventDay = null, initialSketchbookPage }) {
  const drawingEvent = initialLocal ? getCommunityEvent(initialEvent) : null;
  const displayCanvasRef = useRef(null);
  const displayContextRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const overlayContextRef = useRef(null);

  // Full-resolution (1600x1200) document composite. Everything composites here
  // at art resolution; the visible display canvas is a DPR-scaled blit of it so
  // it stays crisp on Retina/tablet screens (W6).
  const docCanvasRef = useRef(null);
  const docContextRef = useRef(null);
  const displayDprRef = useRef(1);

  // Stroke-time composite caches (W1/W2). On stroke-start we pre-render the
  // static content beneath the active layer (including onion-skin neighbors)
  // and the static content above it into two offscreen canvases, so each move
  // blits below + activeLayer + above (3 draws) instead of recompositing the
  // whole stack + neighbor frames every pointer move.
  const belowCacheRef = useRef(null); // canvas: onion + visible layers under active
  const aboveCacheRef = useRef(null); // canvas: visible layers above active
  const compositeCacheValidRef = useRef(false);
  const activeStrokeLayerIdRef = useRef(null);

  // rAF coalescing for per-move display updates (W5).
  const rafPendingRef = useRef(0);

  // rAF coalescing for gesture-driven view repaints (pinch/pan) and for
  // remote-op recomposites, both can otherwise fire several times per frame.
  const viewRafRef = useRef(0);
  const remoteRenderRafRef = useRef(0);

  // Opacity-slider drag state (W13): a single undo snapshot is taken at
  // drag-start, and the live recomposite during the drag is rAF-throttled
  // instead of running synchronously on every slider tick.
  const opacityRafRef = useRef(0);
  const opacityDragActiveRef = useRef(false);
  // Opacity is the one layer property a drag fires continuously: the shared
  // layer_patch is debounced (and flushed on release) so the room isn't flooded.
  const opacitySharedTimerRef = useRef(0);
  const opacitySharedLayerRef = useRef(null);
  // Is the realtime socket up? Layer structure mutations are the SERVER's call
  // while it is; a dead socket falls back to local-only edits (see layersAreShared).
  const mpConnectedRef = useRef(false);
  // Late-bound repaint: the layer reconciliation runs BEFORE renderDisplay is
  // declared, and naming it in a dependency array up there would be a
  // temporal-dead-zone error at render time. The effect right after
  // renderDisplay's definition keeps this pointing at the current one.
  const renderDisplayRef = useRef(() => {});

  // GIF encode worker (W7). Lazily created; null if Workers are unavailable, in
  // which case GIF export falls back to encoding synchronously on the main
  // thread. Tracks the in-flight job id so stale results are ignored.
  const gifWorkerRef = useRef(null);
  const gifJobSeedRef = useRef(0);

  // Live layer stack (bottom-to-top) plus the active layer id. Refs hold the
  // canonical canvases so pointer handlers never go stale; React state mirrors
  // the meta so the UI re-renders on changes.
  //
  // The layer stack belongs to the ACTIVE FRAME. framesRef holds every frame
  // (each frame is its own mini layer-project); layersRef/activeLayerIdRef are
  // always a live view of framesRef.current[activeFrameIndexRef.current], so
  // every existing layer/tool/undo path keeps working unchanged. After any
  // layer mutation, commitLayersToFrame() writes them back into the frame.
  const layersRef = useRef([]);
  const activeLayerIdRef = useRef(null);

  const framesRef = useRef([]);
  const activeFrameIndexRef = useRef(0);
  const playTimerRef = useRef(null);
  // Whole-film playback entry point, assigned after its definition (it needs
  // switchScene, which is declared later than startPlayback).
  const startFilmPlaybackRef = useRef(null);
  const onionSkinRef = useRef(false);

  // Onion-skin proxy cache: frameId -> { canvas (half-res composite), stamp }.
  // A frame's stamp bumps on every edit; a proxy is valid while stamps match,
  // so drawing 50 strokes on the active frame recomposites its neighbors zero
  // times (they haven't changed) instead of 40MB-per-recomposite churn.
  const onionCacheRef = useRef(new Map());
  const frameStampRef = useRef(new Map());
  const bumpFrameStamp = useCallback((frameId) => {
    if (frameId) {
      frameStampRef.current.set(frameId, (frameStampRef.current.get(frameId) || 0) + 1);
    }
  }, []);
  // Keep only the active frame's neighbors warm (all onion ever reads) and
  // drop entries for removed frames, bounds the cache at ~2 x 10MB no matter
  // how the user hops around. Runs on every frame switch AND frame CRUD.
  const pruneOnionCache = useCallback(() => {
    const liveIds = new Set(framesRef.current.map((frame) => frame.id));
    const index = activeFrameIndexRef.current;
    const warm = new Set([framesRef.current[index - 1]?.id, framesRef.current[index + 1]?.id]);
    for (const id of onionCacheRef.current.keys()) {
      if (!liveIds.has(id) || !warm.has(id)) {
        onionCacheRef.current.delete(id);
      }
    }
    for (const id of frameStampRef.current.keys()) {
      if (!liveIds.has(id)) {
        frameStampRef.current.delete(id);
      }
    }
  }, []);

  // The frame a remote op belongs to: its frameId tag, or the FIRST frame for
  // legacy untagged ops. In non-animation rooms there is only one frame, so
  // this is exactly the old shared-mural behavior.
  const resolveOpFrame = useCallback((frameId) => {
    if (frameId) {
      const match = framesRef.current.find((frame) => frame.id === frameId);
      if (match) {
        return match;
      }
    }
    return framesRef.current[0] || null;
  }, []);

  // True when the given frame is the one on screen (its pixels are live in
  // layersRef and the wet-mix mirror).
  const isActiveFrame = useCallback((frame) => frame === framesRef.current[activeFrameIndexRef.current], []);

  // Frames hidden LOCALLY via the film-strip eyeball (session-only preview
  // mute: playback + onion skin skip them; never on the wire, never persisted).
  const hiddenFramesRef = useRef(new Set());

  // Film-strip scrub: refs only, zero React state per pointer-move.
  const scrubStateRef = useRef({ active: false, raf: 0, index: -1 });

  const historyRef = useRef([]);
  const redoRef = useRef([]);
  const lastPointRef = useRef(null);
  const shapeStartRef = useRef(null);
  // Where the pointer last was during a shape / line drag (client px), so the
  // preview can be redrawn when the view moves under a held pointer.
  const shapeClientRef = useRef(null);
  // The tool a shape drag started with. The drag finishes as that shape even if
  // a shortcut key changes the selected tool while the pointer is held.
  const shapeToolRef = useRef("line");
  // The current render's updateBrushCursor. View changes can come from listeners
  // installed once (the wheel handler), which must not restyle the size ring
  // with the brush size and colour of the render they were created in.
  const brushRingRefreshRef = useRef(null);
  const activePointerRef = useRef(null);
  const activeCanvasRectRef = useRef(null);
  // Pen prioritization / palm rejection (W14). While a pen is active, or was
  // seen (incl. hovering: Cintiq / M2 Pencil proximity) within the last
  // PEN_PRIORITY_MS, touch contacts are ignored, so a resting hand can't paint
  // or hijack the stroke into a pinch. It's TIME-based, not sticky: a shared
  // iPad can go Pencil → finger and back without a reload. Mouse and a normal
  // lone finger are never rejected; big contact patches are always palms.
  const lastPenAtRef = useRef(0);
  const activePointerTypeRef = useRef(null); // pointerType of the pointer drawing right now
  // Adaptive pen pressure band (see utils/penInput). Loaded once per session,
  // persisted (debounced) whenever the ceiling learns a heavier pen.
  const penCalRef = useRef(null);
  const penCalSaveRef = useRef(0);
  // Stylus eraser-end override: the tool the UI had before the eraser end of
  // the pen touched down, restored at pen-up. Null while no override is live.
  const penEraserOverrideRef = useRef(null);
  // A touch stroke on hold (pen-session palm rejection): the snapshot of its
  // pointerdown, the moves that arrived while it waited, and the timer that
  // releases it. Null when nothing is held.
  const heldTouchRef = useRef(null);
  // A lone finger on the canvas that owns no stroke, pan or pen point: a Fill
  // or Text tap waiting for its lift (`tap` = the snapshot of its pointerdown),
  // or a touch the room or layer would not let paint (`tap` null). It is a
  // live pinch candidate, so a second finger makes a pinch instead of being
  // read as a fresh first touch. { pointerId, tap } or null.
  const idleTouchRef = useRef(null);
  const dirtyRef = useRef(false);
  const autosaveTimerRef = useRef(null);
  const saveInFlightRef = useRef(false);
  const settingsRef = useRef(null);
  // Mirror the gallery / Paint Space arrays so the async save callbacks build the
  // next array from the latest committed value without re-creating on each change.
  const galleryRef = useRef([]);
  const paintSpaceAssetsRef = useRef([]);

  // Snapshot-based replay recorder (W: Room Replay & Timelapse). Captures
  // downscaled composited snapshots over time (NOT a stroke stream); see
  // utils/replay.js. A debounced flush persists the series to IndexedDB.
  const replayRecorderRef = useRef(null);
  const replayFlushTimerRef = useRef(0);

  // --- Realtime multiplayer (shared canvas) ---
  // Everyone in the same room draws together. A friend's strokes land on a
  // dedicated offscreen "remote" canvas that is blitted on top of the local
  // layer composite, so remote art never touches the local layer/undo system.
  const roomId = initialLocal
    ? `local:${drawingEvent?.id || "private"}`
    : (initialJoinCode || "MAIN").toUpperCase().slice(0, 16) || "MAIN";
  const roomReturnPath = `/join/${roomId}${initialColoring ? "?color=1" : ""}`;
  const legacyDraftPurgedRef = useRef(false); // one-shot cleanup of the migrated legacy blob
  const mobileProfileRef = useRef(null); // scroll target for the mobile notifications/profile
  const mpRef = useRef(null); // { sendOp, sendCursor, sendClear } once the hook mounts
  const strokeNetRef = useRef(null); // outgoing in-progress brush stroke buffer
  const fillBudgetRef = useRef(null); // the studio's fill rate budget (utils/fill.js), made on the first fill
  // The last fill this screen applied (its own or a friend's): { canvas, box, n,
  // result } with the filled pixels' mask, so the next fill can tell the room
  // it is a recolour of exactly those pixels (fill op `chain`, utils/fill.js).
  const lastFillRef = useRef(null);
  // The painter's recent fills sent to the room, newest last: { ref (the op's
  // number, echoed in a fill_denied), entry (its undo step), pushed (what that
  // step displaced), op, layerId, at }, so a fill the room refuses can be taken
  // back off this screen, and only that fill.
  const sentFillsRef = useRef([]);
  const fillRefSeqRef = useRef(0);
  const remoteStrokeLastRef = useRef(new Map()); // incoming strokeId -> last point
  const remoteStampQueueRef = useRef(new Map()); // strokeId -> { ops, loading }
  const applyRemoteOpRef = useRef(null);
  // Chunked history replay: while a big catch-up history frame is still being
  // applied in idle slices, canvas-mutating live messages (op / clear / sheet /
  // resync) defer so they land AFTER the replayed history in stream order -
  // otherwise they'd interleave into the middle of a half-rebuilt mural.
  const historyReplayActiveRef = useRef(false);
  const historyReplayEpochRef = useRef(0);
  const deferredMpMessagesRef = useRef([]);
  const handleMpMessageRef = useRef(null);
  // A friend's fill waiting a moment before it floods this screen: { msgs, last,
  // apply, timer }. A run of recolours that arrives together (chained fills,
  // utils/fill.js) then floods once, in the last colour, instead of once per
  // fill; anything else that arrives, and any change of our own, applies it
  // first (flushRemoteFillsRef), so the order of the room is kept.
  const pendingFillRef = useRef(null);
  const flushRemoteFillsRef = useRef(null);
  // A `snapshot` frame arrives right before a tail `history`; hold its dataURL
  // so the history handler can bake it onto layer 0 before replaying the tail.
  const pendingSnapshotRef = useRef(null);
  // A verified-BAD checkpoint asks the server for the full baseline instead
  // (checkpoint_nack). One-shot per connection: a nacked connection never
  // trusts or re-nacks a second checkpoint, so a bad server can't loop us.
  const checkpointNackSentRef = useRef(false);
  // A post-nack / unsupported checkpoint whose op list is tail-only for one of
  // its frames must be REFUSED (replaying the bare tail paints truncated ink):
  // the client re-requests the full scene instead. Bounded so a buggy server
  // can't wedge the room in a refuse/refetch loop.
  const baselineRefusalsRef = useRef(0);
  const sentStampIdsRef = useRef(new Set()); // imported brush tips already sent with full data this session
  // Stage-1 brush engine (#62): the local in-progress NON-eraser stroke paints
  // into a bbox-capped offscreen buffer and lands on its layer once, at the
  // stroke's opacity, at pen-up. Null while idle / while erasing.
  // { buf, layer, settings, drawSettings, seed, pad }
  const localStrokeRef = useRef(null);
  // Wet-canvas mixing: 1/8-scale CPU mirror of LAYER 0 (see utils/mixMap).
  // Lazily created; commit paths mark it dirty, wet dabs sample it.
  const mixMapRef = useRef(null);
  // Friends' in-progress strokes get the same treatment: strokeId ->
  // { buf, settings, drawSettings, opacity, pad, lastTouch }. `buf` is null for
  // the direct-path fallback once REMOTE_BUFFER_CAP buffers are already open.
  const remoteStrokesRef = useRef(new Map());
  const remoteSweepRef = useRef(0); // idle-commit interval id (runs only while strokes are open)
  // Velocity-synthesized pressure state (#63) for devices with no real pen
  // pressure (mouse/finger). Reset at every stroke start.
  const velocityRef = useRef(createVelocityPressure());
  const remoteCursorsRef = useRef(new Map()); // userId -> { x, y, name, color, drawing, ts }
  const cursorSentAtRef = useRef(0);
  const cursorSigRef = useRef(""); // last pumped-cursor signature (skip idle re-renders)
  // Last-known position per user (normalized), kept longer than the 4s cursor
  // visibility window so "find this friend" still works after they pause.
  const userPosRef = useRef(new Map()); // userId -> { x, y, name, ts }
  const focusedUserIdRef = useRef(null); // a friend we just jumped the canvas to (pulses)
  const focusTimerRef = useRef(null);
  const brushCursorRef = useRef(null); // the brush-size preview ring (DOM-positioned)
  // Pen path tool: an editable Bezier guide built click by click, inked with
  // the current brush when finished. utils/penEdit.js is the editing model,
  // utils/penGuide.js draws it, utils/penPath.js samples it.
  //   nodes / closed   the path (explicit nodes, penEdit normalizeNode form)
  //   selected         index of the chosen point, or null
  //   drag             the press that owns the path, pointerdown to pointerup
  //   lastDown         the last press, for double-click / double-tap
  //   hover            hitTest result under the hovering pointer
  //   hoverClient      that pointer in client px (remapped each paint)
  //   past / future    the path's own edit history (snapshots)
  //   reEdit           a reopened line being edited (local drawings)
  //   curved           a handle was pulled this pen session (tips)
  //   inking           Done is feeding the stroke in slices
  //   chipAt           where the Done / Cancel chip was last placed
  const penRef = useRef({
    nodes: [],
    closed: false,
    selected: null,
    drag: null,
    lastDown: null,
    hover: { type: "none" },
    hoverClient: null,
    past: [],
    future: [],
    reEdit: null,
    curved: false,
    inking: null,
    chipAt: null,
    dirty: true,
  });
  const penModeRef = useRef(false);
  const penInkPortRef = useRef(null); // the MessageChannel that posts the inking slices (see penScheduleInk)
  const penTaperRef = useRef(true);
  const penCanvasRef = useRef(null);
  const penActionsRef = useRef({});
  const penChipRef = useRef(null); // the Done / Cancel chip (PenPathChip)
  const penTrayRef = useRef(null); // its point tray, over the quick bar while the chip is split (phone tier)
  // The chip's size and the studio chrome it keeps clear of, in pen canvas
  // px, measured when the chip's content or the layout changes (A11).
  const penObstaclesRef = useRef({ chip: null, chipSig: "", obstacles: [], dock: null, layout: "", boxW: 0, boxH: 0 });
  const penSettleRef = useRef({ timer: 0, doneTimer: 0 }); // the chip's settling timers (settlePenChip)
  const penMeasureRef = useRef(null);
  const penHintTimerRef = useRef(0);
  // One in-memory note for Undo (pen path spec 2.8): { kind: "cancelled" |
  // "inked", path, taper, historyTop, redoTop }. Valid only while the canvas
  // history still has those same objects on top (identity, not length), so
  // any other stroke, fill, undo or redo since then voids it.
  const penMemoRef = useRef(null);
  const brushTipCanvasRef = useRef(null); // the ring's inner canvas: one dab of the brush
  const brushTipSigRef = useRef(""); // brush|color|size the tip was last drawn for
  const brushCursorHideRef = useRef(null);
  // Last known hover point of a mouse/pen over the canvas (client coords), or
  // null when nothing is hovering. Lets a size change ([ / ] or the slider)
  // resize the ring IN PLACE instead of yanking it to the canvas center.
  const brushHoverPointRef = useRef(null);
  const [remoteCursors, setRemoteCursors] = useState([]);
  const [reactions, setReactions] = useState([]); // transient floating emoji
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const reactionIdRef = useRef(0);
  // Phones start with the chat closed so the canvas gets the whole screen.
  // Canvas Chat: closed = ambient overlay (Twitch mode); open = the panel.
  const [showChat, setShowChat] = useState(false);

  // --- Content moderation (public rooms only) ---
  const nsfwWatcherRef = useRef(null); // in-browser NSFW watcher controller
  const lastOpIdRef = useRef(0); // latest server-assigned opId seen (flag ranges)
  const roomAudienceRef = useRef(null); // 'kid_safe' | 'friends' | 'adult_18'
  const [modAlerts, setModAlerts] = useState([]); // host-only moderation alerts

  // --- Viewport: pan / zoom across the large mural ---
  // World coords are the CANVAS_WIDTH x CANVAS_HEIGHT document. The view maps
  // world -> CSS px in the display box: cssX = worldX * scale + tx.
  const viewRef = useRef({ scale: 1, tx: 0, ty: 0, rot: 0 });
  const viewInitRef = useRef(false);
  // The first view exactly as startView left it. While viewRef still holds
  // these numbers nobody has panned, zoomed or turned the page, so a layout
  // change (the header wrapping after the handshake, the film strip arriving)
  // re-fits the first view instead of leaving the page off-centre.
  const startViewRef = useRef(null);
  const pointersRef = useRef(new Map()); // active pointers (gesture detection)
  const gestureRef = useRef(null); // two-finger pan/zoom state
  const panPointerRef = useRef(null); // single-pointer pan (hand tool)
  const panLastRef = useRef({ x: 0, y: 0 });
  const handToolRef = useRef(false);
  const viewRectRef = useRef(null); // display rect captured at gesture start
  const [zoomPct, setZoomPct] = useState(100);
  const [handTool, setHandTool] = useState(false);
  const imageInputRef = useRef(null); // hidden file input for GIF / image import
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [clearBanner, setClearBanner] = useState(null); // { by } when the mural was cleared
  const clearBannerTimerRef = useRef(null);
  const [showAvatarMenu, setShowAvatarMenu] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const profileRef = useRef(null); // persisted { name, color }, applied on connect
  // The profile saved before the latest name change, until the server answers:
  // a rename_rejected puts it back so the refused name is not re-sent on join.
  const pendingRenameRef = useRef(null);

  // Saved-to-server artwork ("My Art"). Signed out → keyed by an anonymous
  // per-device id (`u_…`, kept in deviceKeyRef). Signed in → keyed by the
  // account (`pb_<profileId>`); userKeyRef holds whichever is active. tokenRef
  // mirrors the current access token so the gallery fetches authenticate
  // without stale closures.
  const userKeyRef = useRef(null);
  const deviceKeyRef = useRef(null);
  const tokenRef = useRef(null);
  const [myDrawingItems, setMyDrawings] = useState([]);
  const [savesMax, setSavesMax] = useState(12);
  const [showMyArt, setShowMyArt] = useState(false);
  // Which studio layout we're in (desktop / tablet / phone), see useLayoutTier.
  // Stamped on the shell as data-layout so the CSS tiers and this state agree.
  const layoutTier = useLayoutTier();
  const layoutTierRef = useRef(layoutTier);
  layoutTierRef.current = layoutTier;
  // The tool rail: desktop = docked column (open by default, remembered);
  // tablet = side sheet; phone = bottom sheet. Compact tiers start closed so
  // the canvas gets the whole screen.
  const [toolsOpen, setToolsOpen] = useState(() => (resolveLayoutTier() === "desktop" ? readRailPreference() : false));
  const [desktopHeaderOpen, setDesktopHeaderOpen] = useState(false);
  // Per-device input preferences (utils/inputPrefs): which side the tools
  // open on (left-/right-hand mode) and whether fingers may paint at all
  // (Pen only). The ref mirrors state for the pointer handlers so the draw
  // path never reads a stale closure.
  const [inputPrefs, setInputPrefs] = useState(() => loadInputPrefs());
  const inputPrefsRef = useRef(inputPrefs);
  inputPrefsRef.current = inputPrefs;
  const updateInputPrefs = useCallback((patch) => {
    setInputPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveInputPrefs(next);
      return next;
    });
  }, []);
  // Which quick popover is open from the bottom bar: "brush" | "color" | null.
  const [quickMenu, setQuickMenu] = useState(null);
  // Crossing a tier (window resize, iPad rotation, plugging a Cintiq in):
  // re-apply that tier's default, desktop remembers the rail, the compact
  // tiers drop the sheet so the canvas isn't suddenly half-covered.
  // Desktop-only: remember whether the docked rail is open. (Sheet tiers are
  // transient, opening the phone drawer shouldn't pin the desktop rail.)
  const prevTierRef = useRef(layoutTier);
  useEffect(() => {
    if (prevTierRef.current !== layoutTier) {
      prevTierRef.current = layoutTier;
      setToolsOpen(layoutTier === "desktop" ? readRailPreference() : false);
      return; // the value in hand is the OLD tier's, don't persist it
    }
    if (layoutTier === "desktop") {
      writeRailPreference(toolsOpen);
    }
  }, [layoutTier, toolsOpen]);
  const [stepBackPreview, setStepBackPreview] = useState(null);
  const [isPreparingStepBack, setIsPreparingStepBack] = useState(false);
  const stepBackUrlRef = useRef(null);
  const stepBackBusyRef = useRef(false);
  // Public canvas refresh: { wipeAt, keepVotes, keepNeeded } or null off-cycle.
  const [roomWipe, setRoomWipe] = useState(null);
  // A member wipe counting down (or a room vote): the server's payload plus
  // when it arrived: WipeCountdown ticks its own clock from msLeft.
  const [wipeReq, setWipeReq] = useState(null);
  const [wipePanelOpen, setWipePanelOpen] = useState(false);
  const [, setWipeTick] = useState(0); // ticks the countdown label
  const [hypes, setHypes] = useState([]); // live big-reaction bursts (capped, ephemeral)
  const hypeIdRef = useRef(0);
  const [showReport, setShowReport] = useState(false);
  const [showLobby, setShowLobby] = useState(false);
  const [showWelcome, setShowWelcome] = useState(() => {
    // Arrived through a friend's invite link: skip the tour, go straight in.
    if (initialJoinCode) {
      return false;
    }
    try {
      return !window.localStorage.getItem("happypaint:welcomed:v1");
    } catch {
      return false;
    }
  });
  const dismissWelcome = () => {
    setShowWelcome(false);
    try {
      window.localStorage.setItem("happypaint:welcomed:v1", "1");
    } catch {
      /* ignore */
    }
  };
  const [reportReason, setReportReason] = useState("");
  // Coloring sheet: a shared, locked line-art overlay artists color under/over.
  const sheetImageRef = useRef(null);
  const sheetLoadVersion = useRef(0);
  const sheetRectRef = useRef(null);
  const sheetModeRef = useRef("over"); // 'over' = lines on top (color under)
  const [sheetId, setSheetId] = useState(null);
  const [removedAiSheets, setRemovedAiSheets] = useState(() => new Set());
  // The Jam Pass paint buddy (hooks/usePaintBuddy): the hook, and what it may do to the studio.
  const paintBuddyRef = useRef(null);
  const paintBuddyApiRef = useRef({});
  // Flag rooms pin their sheet server-side; the rail hides swap/remove for them.
  const pinnedFlagSheet = typeof sheetId === "string" && /^flag:[A-Z]{2}$/.test(sheetId);
  const [sheetMode, setSheetMode] = useState("over");
  const [, setSheets] = useState([]);
  // Trace-a-photo: upload a photo as the room's traced underlay.
  const tracePhotoInputRef = useRef(null);
  const [traceBusy, setTraceBusy] = useState(false);
  // Film soundtrack: server-synced meta {id, mime, name, durationMs}; every
  // client fetches + decodes the bytes itself (utils/soundtrack.js).
  const [soundtrack, setSoundtrack] = useState(null);
  const soundtrackRef = useRef({ meta: null, buffer: null, stop: null });
  const soundtrackInputRef = useRef(null);
  const [soundtrackBusy, setSoundtrackBusy] = useState(false);
  // Rotoscope clip: LOCAL to this browser only (utils/videoTrace.js): never
  // uploaded, never shown to friends, never exported. Meta mirrors the ref
  // for the tools panel; the ref holds the <video>.
  const [videoTrace, setVideoTrace] = useState(null);
  const videoTraceRef = useRef(null);
  const videoTraceInputRef = useRef(null);
  const syncVideoTraceRef = useRef(null);
  const brushSectionRef = useRef(null); // scroll target when "Paint" opens the tools
  const lastPaintBrushRef = useRef("marker"); // remember the brush to restore after erasing
  const [savingArt, setSavingArt] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  const [layers, setLayers] = useState([]);
  const [activeLayerId, setActiveLayerId] = useState(null);

  const [frames, setFrames] = useState([]);
  const [activeFrameIndex, setActiveFrameIndex] = useState(0);
  const [frameThumbnails, setFrameThumbnails] = useState({});
  const [isPlaying, setIsPlaying] = useState(false);
  const [onionSkin, setOnionSkin] = useState(false);
  const [isExportingGif, setIsExportingGif] = useState(false);
  const [hiddenFrameIds, setHiddenFrameIds] = useState(() => new Set());

  const [paintSpaceAssets, setPaintSpaceAssets] = useState([]);
  const [showPaintSpace, setShowPaintSpace] = useState(false);
  const [recentColors, setRecentColors] = useState([]);

  const [selectedTool, setSelectedTool] = useState("brush");
  const [selectedBrush, setSelectedBrush] = useState("marker");
  const [activeBrushRecipe, setActiveBrushRecipe] = useState(null);
  const [selectedColor, setSelectedColor] = useState("#111827");
  const [selectedTexture, setSelectedTexture] = useState("linen");
  const [brushSize, setBrushSize] = useState(24);
  const [brushOpacity, setBrushOpacity] = useState(0.86);
  const [brushVariation, setBrushVariation] = useState(0.08);
  // Smudge carries no pigment, it just BLENDS. Its own "strength" (how hard it
  // pulls paint), independent of brush opacity so switching brushes doesn't
  // clobber it. Rides the op so replay is deterministic.
  const [smudgeStrength, setSmudgeStrength] = useState(0.5);
  // Gooeyness: the goo brush's viscosity (0 = runny tempera, 1 = thick
  // pudding). Session-local like smudge strength; rides the op as
  // settings.gooiness so replay is deterministic.
  const [gooiness, setGooiness] = useState(0.5);
  // Smudge | Blend (brush engine Stage 4): "drag" pushes paint along with
  // the finger and carries color; "blend" softens in place. Rides the op as
  // settings.smudgeMode (with v: 3) so every consumer renders the same mode.
  // Session-local on purpose, no localStorage.
  const [smudgeMode, setSmudgeMode] = useState("drag");
  const [fillShape, setFillShape] = useState(false);
  const [penMode, setPenMode] = useState(false);
  // Taper the pen path's ends (session state). Its checkbox moves from the old
  // pen bar to the brush menu's "Draw with" row (pen path spec, step 9); a
  // path Undo brings back keeps the taper it had.
  const [penTaper, setPenTaper] = useState(true);
  // What the pen path controls show, set from penTouched only when a field
  // changes (press, release and edits, never per move).
  const [penUi, setPenUi] = useState({
    count: 0,
    chosenKind: null,
    closed: false,
    reEdit: false,
    canUndo: false,
    canRedo: false,
    memo: false, // false | "cancelled" | "inked": the note Undo would use now
    curved: false,
    inking: false,
  });
  // What the Undo buttons do while the pen path owns Undo (null: the stroke).
  const penUndoLabel =
    penUi.count > 0
      ? "Undo path change"
      : penUi.memo === "cancelled"
        ? "Bring the path back"
        : penUi.memo === "inked"
          ? "Undo the line and change its path"
          : null;
  // The tips fading out after the first ink (then inputPrefs.penTips -> 1).
  const [penHintFading, setPenHintFading] = useState(false);
  const isMac = useMemo(
    () => /^Mac/.test(navigator.userAgentData?.platform || navigator.platform || ""),
    [],
  );
  const [textSize, setTextSize] = useState(64);
  // For callbacks that must not re-create on every render (importImage's "fit: page");
  // set right after fitViewToRect is declared below.
  const fitViewToRectRef = useRef(null);

  const [galleryItems, setGallery] = useState([]);
  const gallerySessionRef = useRef(null);
  const galleryEpochRef = useRef(0);
  const [status, setStatus] = useState("Ready");
  const statusRef = useRef("Ready");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const [historyCount, setHistoryCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  // Economy state (mock wallet, ledger, store ownership, entitlements). Loaded
  // async from IndexedDB. The studio brush/paper tier now unlocks via the
  // "studio" entitlement (owning the Creator Brushes pack) instead of a boolean.
  const [economy, setEconomy] = useState(null);
  const economyRef = useRef(null); // latest economy, for the earn-by-painting hook
  const earnPaintDropsRef = useRef(null); // set below; called from deep in endStroke
  const earnQuestDropsRef = useRef(null);
  const bumpStreakRef = useRef(null); // drawing-streak tick; same pattern
  const streakDoneRef = useRef(null); // day string once today's streak is counted
  const lastPaintEarnRef = useRef(0); // throttle: at most one earned Drop / few seconds
  const [showWallet, setShowWallet] = useState(false);
  const [showStore, setShowStore] = useState(false);
  const [showCreator, setShowCreator] = useState(false);

  // Studio feature panels: replay/timelapse, AI assist, brush studio.
  const [showReplay, setShowReplay] = useState(false);
  const [replaySnapshots, setReplaySnapshots] = useState([]);
  const [replayCount, setReplayCount] = useState(0);
  const [isExportingTimelapse, setIsExportingTimelapse] = useState(false);
  // Prepared share artifact parked when the encode ate the tap's user
  // activation (see shareTimelapse); completed by a fresh "tap to share".
  const [preparedShare, setPreparedShare] = useState(null);
  const shareAbortRef = useRef(null);
  const [showAiAssist, setShowAiAssist] = useState(false);
  const [aiConsent, setAiConsent] = useState(null);
  const [showBrushStudio, setShowBrushStudio] = useState(false);
  const [showPublishPack, setShowPublishPack] = useState(false);
  const [showAccount, setShowAccount] = useState(false);

  // Supabase session (null when signed out / cloud unconfigured), lifted to state
  // so the access token can ride the multiplayer socket and the host UI can read
  // identity. Room ownership/host flags are learned live from the WS server.
  const [session, setSession] = useState(null);
  // Filter during render, not in a later effect: no previous-account artwork frame.
  const gallery = getVisibleGallery(galleryItems, session?.user?.id || null);
  const myDrawingKey = session?.user?.id ? `pb_${session.user.id}` : deviceKeyRef.current;
  const myDrawings = myDrawingItems.filter(item => item.galleryKey === myDrawingKey);
  // Did this studio mount WITHOUT a stored sign-in? The guest-sketchbook claim
  // path needs it: a socket opened guest-first can't be re-authorized by a
  // client-side session lift alone, so onSaved reloads once (below); a socket
  // opened WITH the session already present (the sign-up return landing on
  // /join/CODE) is authoritative already and needs no reload.
  const joinedWithoutSessionRef = useRef(!hasStoredSession());
  // Has the stored sign-in (if any) finished loading? The room socket waits for
  // it, so a signed-in person joins AS themselves, never as a guest first (a
  // private room turns a guest away with the sign-in gate). Guests settle at once.
  const [authSettled, setAuthSettled] = useState(() => !hasStoredSession());
  // Cross-room @mention inbox (shown in the profile menu). Persisted in
  // localStorage so it survives the reload that happens when hopping rooms.
  const [notifications, setNotifications] = useState(() => getNotifications());
  const [isRoomHost, setIsRoomHost] = useState(false);
  const isRoomHostRef = useRef(false); // mirror for reads inside the mp message handler
  const [isRoomOwner, setIsRoomOwner] = useState(false);
  const [roomLocked, setRoomLocked] = useState(false);
  const [roomTitle, setRoomTitle] = useState(null);
  // 'kid_safe' = public room (brush-only tools); anything else = private.
  const [roomAudience, setRoomAudience] = useState(null);
  // Sketchbook page-room flags from the WS handshake: `sketchbook` marks a
  // page of a saved OR unsaved book (an unsaved page is a kid_safe room, so
  // the audience alone can't identify it); `sketchbookUnsaved` narrows it to
  // a device-owned guest book. Both drive the banner mount + watcher notice.
  const [mpSketchbookPage, setMpSketchbookPage] = useState(false);
  const [mpSketchbookUnsaved, setMpSketchbookUnsaved] = useState(false);
  const [mutedSelf, setMutedSelf] = useState(false);
  // "Hide this painter": MY mute button, no host needed: locally hides a
  // user's chat, cursor, reactions and hype for this session. Client-only
  // agency (the audit's quick-win): nothing is sent to the server, their
  // strokes still land (that's the host's mute/kick domain).
  const [hiddenPainters, setHiddenPainters] = useState(() => new Set());
  const hiddenPaintersRef = useRef(hiddenPainters);
  hiddenPaintersRef.current = hiddenPainters;
  const toggleHiddenPainter = useCallback((userId) => {
    setHiddenPainters((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) {
        next.delete(userId);
      } else {
        next.add(userId);
        // Drop any cursor already on screen so they vanish immediately.
        remoteCursorsRef.current.delete(userId);
      }
      return next;
    });
  }, []);
  const [showHostPanel, setShowHostPanel] = useState(false);
  const [kicked, setKicked] = useState(false);
  const [blockedByMod, setBlockedByMod] = useState(false); // moderation console blocked this person everywhere
  const [signinGate, setSigninGate] = useState(null); // server says this room needs a real account
  const [roomFull, setRoomFull] = useState(false); // server said the room is at capacity
  const [roomBlocked, setRoomBlocked] = useState(false); // server refused this room
  // { reason: "board_limit", owned, limit, plan, fromLink } while the board limit card is up, else null.
  const [roomBlockedInfo, setRoomBlockedInfo] = useState(null);
  // Join curtain: how far this room has got hooking up, as milestones rather
  // than a timer: 0 opening the socket, 1 socket open, 2 handshake in,
  // 3 the shared history is on the canvas. RoomLoadingCurtain paints the bar.
  const [joinStep, setJoinStep] = useState(0);
  const joinStepRef = useRef(0);
  useEffect(() => {
    joinStepRef.current = joinStep;
  }, [joinStep]);
  // Dev/test-only introspection for the checkpoint fixture harness (the
  // scripts/checkpoint-client-realtime-verify suite reads layer pixels +
  // join progress). import.meta.env.DEV is statically false in production
  // builds, so this compiles out, it is never a runtime surface.
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    window.__drawesomeCheckpoint = {
      layers: () => layersRef.current,
      mixMap: () => mixMapRef.current,
      joinStep: () => joinStepRef.current,
      // Phase 4 harness extras (same DEV-only surface): the doc canvas for
      // pixel sampling, playback/export state, and the status line.
      docCanvas: () => docContextRef.current?.canvas || null,
      playback: () => ({ film: !!filmPlaybackRef.current, raf: !!playTimerRef.current }),
      scene: () => activeSceneIdRef.current,
      status: () => statusRef.current,
      frameTiming: () => frameTimingRef.current,
    };
    return () => { delete window.__drawesomeCheckpoint; };
  }, []);
  // Only ever true for the FIRST join of this room instance. A later reconnect
  // (or a scene switch) re-runs the handshake, and throwing a curtain over
  // someone mid-drawing would be worse than the blank canvas this fixes.
  const [joinCurtain, setJoinCurtain] = useState(!initialLocal);
  // Today's drawing prompt for this room (sent in the 'connected' payload),
  // shown as a dismissible chip over the canvas top.
  const [roomPrompt, setRoomPrompt] = useState(null);
  // Seasonal (Inktober) room state from the server handshake / seasonal_prompt
  // pushes: inkOnly restricts the studio to ink/pencil/eraser, seasonalEvent
  // marks the room as part of the event (export theming, share copy).
  const inkOnlyRef = useRef(false);
  const [inkOnly, setInkOnly] = useState(false);
  const [seasonalEvent, setSeasonalEvent] = useState(null);
  // The calendar event holding this room now ({ id, title, emoji, href } from the
  // handshake and seasonal_prompt; calendar rooms only): the publish dialog offers it.
  const [roomCalendarEvent, setRoomCalendarEvent] = useState(null);
  // Planned events: may this person plan one for this room (handshake canPlan: its
  // signed-in host, planning switched on), and is the plan sheet open.
  const [canPlanHere, setCanPlanHere] = useState(false);
  const [showPlanSheet, setShowPlanSheet] = useState(false);
  // Artist studios (audience 'artist_public'): whether THIS client may draw,
  // server-authoritative via the handshake (connected.canPaint) and
  // role_changed. Default TRUE, the anonymous commons and every non-artist
  // room keep working exactly as before; an artist room's handshake flips it
  // to false until the owner approves. The ref is the hot-path truth (pointer
  // handlers), the mp hook's state drives the UI.
  const canPaintRef = useRef(true);
  // Throttle for the "watching only" notice on the draw hot path, and the
  // owner's new-request toast baseline.
  const paintAccessNoticeAtRef = useRef(0);
  const paintRequestCountRef = useRef(0);
  const [showArtistStudio, setShowArtistStudio] = useState(false);
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [privateNoticeDismissed, setPrivateNoticeDismissed] = useState(false);
  const [showSheetModal, setShowSheetModal] = useState(false);
  const colorEntryRef = useRef(initialColoring ? "joining" : "");
  const requestedOutline = useRef(/^ai_[a-f0-9]{24}$/.test(initialBookOutline || "") ? initialBookOutline : null);
  // "Color it" from an advent day page (/advent/N): the room opens on that page.
  const requestedAdvent = useRef(Number.isInteger(initialAdventDay) && initialAdventDay >= 1 && initialAdventDay <= 25 ? initialAdventDay : null);
  const [startWithGenerator, setStartWithGenerator] = useState(initialMakePage);
  const [awaitingBookSheet, setAwaitingBookSheet] = useState("");

  // ---- Artist studios: the local mutation gate -----------------------------
  // A watcher in an artist studio must never change local canvas state, the
  // server already drops their ops, and any local-only change would diverge
  // from the shared truth (the "ghost drawing" a reload then wipes). EVERY
  // local mutation entrypoint (pointer strokes, fill/text, image import,
  // draft/gallery/replay restores, sheets, trace-a-photo, undo/redo, local
  // clear, undo-clear restore) calls paintGate first. Pan/zoom, chat,
  // reactions and all view paths stay open. Non-artist rooms: canPaintRef is
  // always true and this is a no-op.
  const paintGate = useCallback((action = null) => {
    if (canPaintRef.current) return false;
    const now = Date.now();
    if (now - paintAccessNoticeAtRef.current > 2500) {
      paintAccessNoticeAtRef.current = now;
      setStatus(action
        ? `👀 Watching only, ${action} stays off until the artist approves you`
        : "👀 Watching only, the artist hasn't approved painting here");
    }
    return true;
  }, []);

  // Ink-only tool snap, shared by the handshake, friends->artist conversions
  // (room_profile) and Inktober phase flips (seasonal_prompt): force the
  // brush tool + an ink-safe brush so nothing already in hand can paint
  // divergent art the room would refuse at the boundary.
  const applyInkOnlyTools = useCallback((on) => {
    inkOnlyRef.current = on;
    setInkOnly(on);
    if (on) {
      setActiveBrushRecipe(null);
      setSelectedTool("brush");
      setSelectedBrush((prev) => inkSafeBrush(prev));
      if (!INK_ONLY_PAINT_BRUSHES.has(lastPaintBrushRef.current)) {
        lastPaintBrushRef.current = "ink";
      }
    }
  }, []);
  // Fridge Wall post dialog: null, or {frames: [dataURL...], durationMs}.
  const [wallPostDraft, setWallPostDraft] = useState(null);
  const [showPostcard, setShowPostcard] = useState(false);
  const [showShareInvite, setShowShareInvite] = useState(false); // "Invite friends" sheet (copy / share / Instagram / X)
  const [showInviteFriend, setShowInviteFriend] = useState(false); // "Invite a friend" to this room through the inbox (chat spec 2.6)
  const inboxToastAtRef = useRef(0); // the last "something new in your Inbox" note (inbox_hint), at most one a minute
  const [showShareArt, setShowShareArt] = useState(false); // "Share this picture" sheet (the painting only, no room link)
  // Inktober sketchbook page rooms (docs/SKETCHBOOKS-CONTRACT.md): the banner
  // under the room bar resolves the pinned page metadata ONCE per room/auth
  // and hands it up, so the invite sheet pins its card to THIS page's
  // server-stamped year/day/prompt, never the rotating daily prompt. Null =
  // ordinary room (or unresolved/failed lookup): the sheet falls back to the
  // live event. App remounts per room (Router keys on the room code), and the
  // banner re-reports on auth changes, so this can never go stale.
  const [sketchbookPageMeta, setSketchbookPageMeta] = useState(null);
  const handleSketchbookPageChange = useCallback((meta) => {
    setSketchbookPageMeta((prev) => {
      const a = prev ? JSON.stringify(prev) : null;
      const b = meta ? JSON.stringify(meta) : null;
      return a === b ? prev : meta; // identical re-report: no re-render churn
    });
  }, []);

  // The device's unsaved guest book was just claimed under the signed-in
  // account (SketchbookRoomBanner auto-claim). If THIS studio's socket was
  // opened without a session (a guest-first join), reload ONCE so the fresh
  // session owns the page on the wire; a socket that already carried the
  // session (the sign-up return landing on /join/CODE) is authoritative as-is.
  const guestBookSavedReloadRef = useRef(false);
  const handleGuestSketchbookSaved = useCallback(() => {
    if (!joinedWithoutSessionRef.current || guestBookSavedReloadRef.current) return;
    guestBookSavedReloadRef.current = true;
    window.location.reload();
  }, []);
  // The studio has no Router onNavigate prop; room/page hops are full loads
  // (the same pattern the room switcher and Part-hops already use).
  const navigateToPath = useCallback((path) => { window.location.href = path; }, []);
  // Sketchbook page rooms: chat and the shared animation room mode are OFF
  // (performance), the server refuses them, and the client hides every
  // entry point (chat overlay/panel/pill, quickbar chat button, floating
  // vote card, host animation toggle). Ordinary rooms are untouched.
  const sketchbookPage = Boolean(sketchbookPageMeta?.isSketchbook);
  const [remixSource, setRemixSource] = useState(null);
  // Wet canvas (shared paint-mixing mode). The ref mirrors state for the
  // pointer handlers: startStroke captures it INTO the op settings, so a
  // stroke's wetness is frozen at pen-down and replays deterministically.
  const [roomWet, setRoomWet] = useState(false);
  const roomWetRef = useRef(false);
  // Brush mode (realistic | fun): which palette the room shows + whether the
  // room forces wet. Palette-only, the mode never rides an op, so flipping it
  // never repaints history (see the wet toggle comment).
  const [roomBrushMode, setRoomBrushMode] = useState("realistic");
  const roomBrushModeRef = useRef("realistic");
  const [roomSymmetry, setRoomSymmetry] = useState(() => normalizeSymmetry("none"));
  const roomSymmetryRef = useRef(normalizeSymmetry("none"));
  const [roomOrchestra, setRoomOrchestra] = useState(false);
  const [orchestraEnabled, setOrchestraEnabled] = useState(false);
  const [orchestraMuted, setOrchestraMuted] = useState(false);
  const [orchestraVolume, setOrchestraVolume] = useState(0.55);
  const orchestraRef = useRef(null);
  if (!orchestraRef.current) orchestraRef.current = createPaintOrchestra();
  const [roomQuest, setRoomQuest] = useState(null);
  const [storybook, setStorybook] = useState(null);
  useEffect(() => () => {
    void orchestraRef.current?.dispose();
  }, []);
  // Shared animation: whether THIS room has the film strip (the FLIPBOOK
  // public room, or a private room whose host enabled it). When on, frames are
  // shared state, ops carry frameId and frame CRUD relays through the server,
  // so everyone sees the same flipbook and rejoiners catch up like a document.
  const [roomAnimation, setRoomAnimation] = useState(false);
  // Per-scene frame cap for server-synced rooms (the handshake sends it; cold
  // frames, utils/frameRasters.js, are what let it exceed the local 8).
  const [animMaxFrames, setAnimMaxFrames] = useState(MAX_FRAMES);
  // The cold-frame machinery (hydrate / cool / raster queue) is defined later
  // than some of its callers (message handlers, activateFrame); reach it by ref.
  const coldFramesRef = useRef(null);
  const roomAnimationRef = useRef(false);
  // Finger-paint room (FINGERS): smudge allowed, always wet, no chat, chunky
  // wet brushes only.
  const [roomFingerPaint, setRoomFingerPaint] = useState(false);
  const roomFingerPaintRef = useRef(false);
  // Draw & Guess: `roomGame` = this room plays the game; `game` = the live
  // public round (phase/drawer/timer/scores, NO word); `myWord` = the secret,
  // present only while I'm the drawer; `gamePop` = a transient "guessed it!"
  // celebration. All ephemeral, server-authoritative.
  const [roomGame, setRoomGame] = useState(false);
  const roomGameRef = useRef(false);
  const [game, setGame] = useState(null);
  const gameRef = useRef(null);
  const [myWord, setMyWord] = useState(null);
  const [gamePop, setGamePop] = useState(null); // { name, points } | { reveal, word }
  const gamePopTimer = useRef(null);
  // Match-over podium: { standings: [{name, score}], rounds }, auto-dismissed.
  const [gamePodium, setGamePodium] = useState(null);
  const gamePodiumTimer = useRef(null);
  // Draw Phone (telephone): whether this room plays it, the public game state,
  // my PRIVATE task this round (draw a prompt / describe a drawing), whether I
  // submitted, my current guess text, and the reveal books once the game ends.
  const [roomPhone, setRoomPhone] = useState(false);
  const roomPhoneRef = useRef(false);
  const [phone, setPhone] = useState(null);
  const phoneRef = useRef(null);
  const [phoneTask, setPhoneTask] = useState(null); // { phase, round, prompt|image, deadline }
  const phoneTaskRef = useRef(null);
  const [phoneSubmitted, setPhoneSubmitted] = useState(false);
  const [phoneGuess, setPhoneGuess] = useState("");
  const [phoneReveal, setPhoneReveal] = useState(null); // [{ ownerName, pages:[...] }]
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  // Multi-scene export pages scenes UNDER the user, freeze drawing + frame/
  // scene navigation while it runs so strokes can't land in scenes the artist
  // never opened (guards read this ref, not state, on the hot paths).
  const isExportingVideoRef = useRef(false);
  const exportShotCanvasRef = useRef(null); // reusable export-size canvas for camera moves
  // Async op assets (image dataURLs) still decoding when a scene's history
  // finishes replaying, hydration isn't "done" until these settle.
  const pendingAssetLoadsRef = useRef([]);
  // Paint bots and the Messy Bots round (hooks/useRoomBots). The first ref is
  // the hook's latest result, for code above the hook call (undo, the message
  // handler); the second is filled every render with what the hook may use.
  const roomBotsRef = useRef(null);
  const roomBotsApiRef = useRef({});
  // Scenes: a film is pages ("scenes") of up to 8 frames; only the ACTIVE
  // scene's frames are hydrated as canvases, paging swaps them via
  // scene_fetch, so memory stays at one scene's worth (~30s of film per room).
  const [scenes, setScenes] = useState([]); // [{id, name, frames:[{id,durationMs}]}]
  const scenesRef = useRef([]);
  const [activeSceneId, setActiveSceneId] = useState(null);
  const activeSceneIdRef = useRef(null);
  const sceneWaitersRef = useRef(new Map());
  // Server-negotiated per-frame hold bounds (FLIPBOOK: 1000..3000ms, default
  // 1000). Null everywhere else, private/local films keep the 40..10000ms
  // ladder. Rides `connected` and `room_animation` (see utils/frameTiming).
  const frameTimingRef = useRef(null);
  const [roomFrameTiming, setRoomFrameTiming] = useState(null);
  // Bounded backoff for `resync` reason=rate_limited scene refetches (Phase 2
  // retried on the next RTT, a self-made storm). One pending timer at a time;
  // attempts reset when the scene's history actually lands.
  const resyncBackoffRef = useRef({ timer: 0, target: null, attempts: 0 });
  // Whole-film playback across scenes (Phase 4): an async plan walker that
  // pages scenes in the background and paints snapshot bitmaps. Null while
  // stopped; `token.cancelled` is THE stop signal every await checks.
  const filmPlaybackRef = useRef(null);
  // Our own session id (from the connected handshake), used to recognize our
  // echoed frame mutations without depending on the mp hook object.
  const myUserIdRef = useRef(null);
  // Production (multi-room film) this room belongs to, + the storyboard modal.
  const [production, setProduction] = useState(null);
  const productionRef = useRef(null);
  const [showStoryboard, setShowStoryboard] = useState(false);
  // Crew presence: which cel each teammate is on (animation rooms). Ref is the
  // source of truth (userId -> {sceneId, frameId, name, color, ts}); the state
  // snapshot drives the pips/chips render (cold path, updated on presence
  // messages + the shared 4s cursor-stale sweep, never in the draw loop).
  const crewPresenceRef = useRef(new Map());
  const [crewPresence, setCrewPresence] = useState([]); // [{userId, sceneId, frameId, name, color}]
  const publishCrewPresence = useCallback(() => {
    setCrewPresence(Array.from(crewPresenceRef.current.entries()).map(([userId, p]) => ({ userId, ...p })));
  }, []);
  // Confetti cheers bursting on a cel: [{ id, frameId, emoji }], auto-removed.
  const [cheers, setCheers] = useState([]);
  const cheerIdRef = useRef(0);
  // "Come look at my frame!" beacon: a friendly tap-to-jump card (auto-dismiss).
  const [beacon, setBeacon] = useState(null); // { name, color, target } | null
  const beaconTimerRef = useRef(0);
  const showBeacon = useCallback((name, color, target) => {
    setBeacon({ name, color, target });
    window.clearTimeout(beaconTimerRef.current);
    beaconTimerRef.current = window.setTimeout(() => setBeacon(null), 9000);
  }, []);
  // Open theme vote: { options, endsAt, counts, myChoice } (null when closed).
  const [roomVote, setRoomVote] = useState(null);
  const [voteSecondsLeft, setVoteSecondsLeft] = useState(0);

  // Saved brush recipes are the kind === "brush" Paint Space assets.
  const savedBrushAssets = useMemo(
    () => paintSpaceAssets.filter((asset) => asset.kind === "brush"),
    [paintSpaceAssets],
  );

  const studioUnlocked = hasEntitlement(economy, "studio");

  const activePalette = paletteCatalog[studioUnlocked ? 2 : 0];

  // Write the live layer view back into the active frame so frame switches and
  // exports always see the latest pixels/meta.
  const commitLayersToFrame = useCallback(() => {
    const frame = framesRef.current[activeFrameIndexRef.current];
    if (frame) {
      frame.layers = layersRef.current;
      frame.activeLayerId = activeLayerIdRef.current;
    }
  }, []);

  // Mirror live refs into state so React components stay in sync.
  const syncLayerState = useCallback(() => {
    commitLayersToFrame();
    setLayers(layersRef.current.map((layer) => ({ ...layer })));
    setActiveLayerId(activeLayerIdRef.current);
  }, [commitLayersToFrame]);

  // Render a small thumbnail data URL for one frame, on a white page so it
  // matches the canvas (transparent layers were showing through as junk).
  const renderFrameThumbnail = useCallback((frame) => {
    const canvas = document.createElement("canvas");
    canvas.width = FRAME_THUMB_WIDTH;
    canvas.height = FRAME_THUMB_HEIGHT;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT);
    if (frame.layers) {
      const composed = compositeFrameToCanvas(frame, { width: FRAME_THUMB_WIDTH, height: FRAME_THUMB_HEIGHT });
      ctx.drawImage(composed, 0, 0);
    } else if (frame.raster) {
      // Cold frame: paint its raster if it's decoded; otherwise keep the old
      // thumb (null), the decode we just kicked off re-queues this frame.
      const bitmap = peekFrameBitmap(frame);
      if (!bitmap) return null;
      ctx.drawImage(bitmap, 0, 0, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT);
    } else if ((frame.ops || []).length) {
      return null; // cold + no raster yet: the idle rasterizer lands it soon
    }
    return canvas.toDataURL("image/png");
  }, []);

  // Mirror frame meta into React state (shallow refs; canvases stay in refs)
  // and refresh thumbnails for the strip. To avoid recompositing + PNG-encoding
  // every frame on any structural change (W9), only frames whose id is NOT
  // already in the thumbnail cache (i.e. newly created/duplicated) are
  // regenerated; `regenerateIds` forces specific existing ids (e.g. the active
  // frame after an edit, or all frames on a full reset). Untouched frames reuse
  // their existing dataURL, and stale entries for removed frames are dropped.
  const syncFrameState = useCallback(
    ({ regenerateIds = null } = {}) => {
      commitLayersToFrame();
      const snapshot = framesRef.current.map((frame) => ({ id: frame.id, durationMs: frame.durationMs }));
      setFrames(snapshot);
      setActiveFrameIndex(activeFrameIndexRef.current);
      const forced = regenerateIds === "all" ? null : new Set(regenerateIds || []);
      setFrameThumbnails((current) => {
        const thumbs = {};
        for (const frame of framesRef.current) {
          const needsRegen = regenerateIds === "all" || !current[frame.id] || forced?.has(frame.id);
          thumbs[frame.id] = needsRegen ? renderFrameThumbnail(frame) ?? current[frame.id] : current[frame.id];
        }
        return thumbs;
      });
      // Structural changes are a housekeeping moment for the per-frame caches
      // and the eyeball-hidden set (drop ids that no longer exist). In a
      // scene-paged room "exists" means ANY scene's frame, eyeball marks must
      // survive paging away and back.
      pruneOnionCache();
      const liveIds = new Set(framesRef.current.map((frame) => frame.id));
      if (roomAnimationRef.current) {
        for (const scene of scenesRef.current) {
          for (const meta of scene.frames || []) {
            liveIds.add(meta.id);
          }
        }
      }
      if ([...hiddenFramesRef.current].some((id) => !liveIds.has(id))) {
        const pruned = new Set([...hiddenFramesRef.current].filter((id) => liveIds.has(id)));
        hiddenFramesRef.current = pruned;
        setHiddenFrameIds(pruned);
      }
    },
    [commitLayersToFrame, pruneOnionCache, renderFrameThumbnail],
  );

  // A COLD frame's raster is a composite of its layer stack, the ordered
  // ids, visibility and opacity are part of its identity (layerRenderSig).
  // When the server syncs a render-affecting layer change onto a cold cel the
  // raster stops matching even though the op count never moved: drop the
  // raster AND its decoded bitmap, bump the build generation (so an in-flight
  // rasterizeOps can't install the now-stale blob), and queue a rebuild.
  // Name/lock-only changes don't reach here (the sig is unchanged) and a
  // hydrated frame repaints from its live layers, so neither rebuilds.
  const invalidateColdRaster = useCallback((frame) => {
    if (!frame || frame.layers) return;
    frame.raster = null;
    frame.rasterCount = -1;
    frame.rasterGen = (frame.rasterGen || 0) + 1;
    dropFrameBitmap(frame);
    coldFramesRef.current?.scheduleRasterQueue?.();
  }, []);

  // Snap ONE frame's live layer stack to the server's canonical list. Pixels are
  // preserved for every layer whose id survives; a local layer the server doesn't
  // know about is RE-KEYED onto the matching slot when that slot is otherwise
  // free (that is what carries a restored local draft's pixels into a room's
  // stack) and dropped otherwise; a new id gets a blank canvas. `sync` repaints
  // and refreshes the panel now, a bulk frame reconcile defers to one final sync.
  const reconcileFrameLayers = useCallback((frame, serverLayers, sync = true) => {
    if (!frame || !Array.isArray(serverLayers) || serverLayers.length === 0) {
      return false;
    }
    const existing = Array.isArray(frame.layers) ? frame.layers : null;
    if (!existing) {
      const before = layerRenderSig(frame.layerMeta);
      frame.layerMeta = serverLayers; // cold cel: built from this meta on hydrate
      if (layerRenderSig(serverLayers) !== before) {
        invalidateColdRaster(frame); // the stack's pixels changed under a cold raster
      }
      return false;
    }
    const byId = new Map(existing.map((layer) => [layer.id, layer]));
    const claimed = new Set();
    let changed = false;
    const next = serverLayers.map((meta, index) => {
      let layer = byId.get(meta.id) || null;
      if (layer) {
        claimed.add(meta.id);
      } else {
        const candidate = existing[index];
        if (candidate && !claimed.has(candidate.id) && !serverLayers.some((item) => item.id === candidate.id)) {
          claimed.add(candidate.id);
          layer = candidate;
          layer.id = meta.id; // adopt the canonical id, keep the pixels
        }
      }
      if (!layer) {
        layer = createLayer({ name: meta.name, width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
        layer.id = meta.id;
        changed = true;
      }
      if (layer.name !== meta.name) { layer.name = meta.name; changed = true; }
      if (layer.visible !== meta.visible) { layer.visible = meta.visible; changed = true; }
      if (layer.opacity !== meta.opacity) { layer.opacity = meta.opacity; changed = true; }
      if (layer.locked !== meta.locked) { layer.locked = meta.locked; changed = true; }
      return layer;
    });
    if (existing.length !== next.length || existing.some((layer, i) => layer !== next[i])) {
      changed = true;
    }
    frame.layers = next;
    frame.layerMeta = serverLayers;
    if (!next.some((layer) => layer.id === frame.activeLayerId)) {
      frame.activeLayerId = next[next.length - 1].id;
    }
    if (!sync) {
      return changed;
    }
    if (framesRef.current[activeFrameIndexRef.current] === frame) {
      layersRef.current = next;
      activeLayerIdRef.current = frame.activeLayerId;
      renderDisplayRef.current();
      syncLayerState();
    }
    return true;
  }, [invalidateColdRaster, syncLayerState]);

  // Snap the local frame list to the server's authoritative metadata (ids,
  // order, durations), the Google-Docs invariant: everyone runs the same
  // flipbook. Canvases are preserved for frames whose id survives (reconnects
  // keep pixels; the history replay right after repaints them anyway); frames
  // the server dropped disappear, new ones arrive blank until replayed into.
  // Each frame's LAYER STACK arrives the same way and is reconciled per frame.
  const reconcileFrames = useCallback(
    (serverFrames) => {
      if (!Array.isArray(serverFrames) || serverFrames.length === 0) {
        return;
      }
      commitLayersToFrame();
      const currentById = new Map(framesRef.current.map((frame) => [frame.id, frame]));
      const activeId = framesRef.current[activeFrameIndexRef.current]?.id;
      let layersChanged = false;
      const next = serverFrames.map((meta) => {
        const existing = currentById.get(meta.id);
        if (existing) {
          existing.durationMs = meta.durationMs;
          if (Array.isArray(meta.layers) && meta.layers.length) {
            if (existing.layers) {
              if (reconcileFrameLayers(existing, meta.layers, false)) layersChanged = true;
            } else {
              const before = layerRenderSig(existing.layerMeta);
              existing.layerMeta = meta.layers; // cold cel, hydrate builds from it
              if (layerRenderSig(meta.layers) !== before) {
                invalidateColdRaster(existing); // render-affecting sync under a cold raster
              }
            }
          }
          return existing;
        }
        if (roomAnimationRef.current) {
          // Server-synced flipbook: frames arrive COLD (ops + raster, no
          // canvases). The window around the active frame is allocated below
          // and the history replay that follows paints into it.
          return createColdFrame(meta.id, meta.durationMs, meta.layers);
        }
        const frame = createFrame({ layers: layersFromMeta(meta.layers, CANVAS_WIDTH, CANVAS_HEIGHT), durationMs: meta.durationMs });
        frame.id = meta.id; // server ids are canonical
        return frame;
      });
      const previousLayers = layersRef.current;
      framesRef.current = next;
      const keptIndex = next.findIndex((frame) => frame.id === activeId);
      activeFrameIndexRef.current = keptIndex >= 0 ? keptIndex : Math.max(0, Math.min(activeFrameIndexRef.current, next.length - 1));
      const admitted = hydrationWindow(next, activeFrameIndexRef.current, HYDRATED_FRAME_BUDGET_BYTES, HYDRATED_RADIUS);
      releaseUnselectedFrames(next, admitted);
      for (const index of admitted) allocateFrameLayers(next[index]);
      const active = next[activeFrameIndexRef.current];
      if (!active.layers.some((layer) => layer.id === active.activeLayerId)) {
        active.activeLayerId = active.layers[active.layers.length - 1].id;
      }
      layersRef.current = active.layers;
      activeLayerIdRef.current = active.activeLayerId;
      syncFrameState();
      // The panel's React state must follow the live stack whenever the ACTIVE
      // frame's layer array is new (a fresh join, a re-keyed stack, or a layer
      // list that changed shape), syncFrameState only refreshes the film strip.
      if (layersChanged || previousLayers !== active.layers) {
        syncLayerState();
        renderDisplayRef.current();
      }
    },
    [commitLayersToFrame, invalidateColdRaster, reconcileFrameLayers, syncFrameState, syncLayerState],
  );

  // Queue a frame's thumbnail regen for idle time. Dirty ids are tracked per
  // FRAME (not "whoever is active when idle fires"), so switching cels inside
  // the idle window can't strand an edited frame's thumbnail; bursts coalesce
  // into one drain (W20).
  const thumbIdleRef = useRef({ pending: false, ids: new Set() });
  const queueThumbnailRefresh = useCallback(
    (frameId) => {
      if (!frameId) {
        return;
      }
      const job = thumbIdleRef.current;
      job.ids.add(frameId);
      if (job.pending) {
        return; // a rapid burst collapses into one drain
      }
      job.pending = true;
      scheduleIdle(() => {
        job.pending = false;
        const ids = [...job.ids];
        job.ids.clear();
        const updates = {};
        for (const id of ids) {
          const frame = framesRef.current.find((item) => item.id === id);
          if (frame) {
            const thumb = renderFrameThumbnail(frame);
            if (thumb) {
              updates[id] = thumb;
            } else if (!frame.layers && frame.raster) {
              // Decode in flight: come back once it lands (a failed decode
              // resolves null and stops the loop).
              getFrameBitmap(frame).then((bitmap) => bitmap && queueThumbnailRefresh(id));
            }
          }
        }
        if (Object.keys(updates).length) {
          setFrameThumbnails((existing) => ({ ...existing, ...updates }));
        }
      });
    },
    [renderFrameThumbnail],
  );

  // Refresh the active frame's thumbnail after an edit. The alias writeback +
  // onion-stamp bump stay synchronous (cheap); the composite + PNG encode is
  // deferred, so pen-up never pays for it. Every local edit signal funnels
  // through here, this is the onion cache's invalidation hook too.
  const refreshActiveThumbnail = useCallback(() => {
    commitLayersToFrame();
    const frame = framesRef.current[activeFrameIndexRef.current];
    if (!frame) {
      return;
    }
    bumpFrameStamp(frame.id);
    queueThumbnailRefresh(frame.id);
  }, [bumpFrameStamp, commitLayersToFrame, queueThumbnailRefresh]);

  // Remote counterpart: a remote mutation landed on some frame, stale-mark
  // its onion proxy and queue its cel thumbnail, whichever frame this client
  // is viewing. Pass the op's frameId (undefined = first frame, legacy).
  const touchFrame = useCallback(
    (frameId) => {
      const frame = resolveOpFrame(frameId);
      if (!frame) {
        return;
      }
      bumpFrameStamp(frame.id);
      queueThumbnailRefresh(frame.id);
    },
    [bumpFrameStamp, queueThumbnailRefresh, resolveOpFrame],
  );

  const getActiveLayer = useCallback(() => {
    return layersRef.current.find((layer) => layer.id === activeLayerIdRef.current) || null;
  }, []);

  // ---- Wet-canvas mix map (1/8-scale LAYER-0 mirror; see utils/mixMap) -----
  // sampleMix is the sampler injected into every makeStrokeRenderer; it only
  // materializes the map once a wet dab actually samples (born fully dirty, so
  // whatever is already on layer 0 is mirrored on first use). The mark* calls
  // below are O(1) bbox unions, the pixel refresh happens lazily in sample().
  const ensureMixMap = useCallback(() => {
    if (!mixMapRef.current) {
      mixMapRef.current = createMixMap(() => layersRef.current[0]?.canvas || null, CANVAS_WIDTH, CANVAS_HEIGHT);
    }
    return mixMapRef.current;
  }, []);
  const sampleMix = useCallback((x, y) => ensureMixMap().sample(x, y), [ensureMixMap]);
  // Idle PREFETCH of the mirror refresh: after a commit dirties layer 0's
  // mirror, re-read it while the pen is up instead of on the first wet dab of
  // the next stroke (that read, a downscaled drawImage + a small
  // getImageData, was the one stroke-start stall the wet path had). Strictly
  // a prefetch: sample() still flushes itself when dirty, so a dab never reads
  // a stale mirror, and a flush that lands mid-stroke (pointer down) is
  // skipped, the lazy path handles it in op order, exactly as before.
  const mixPrefetchRef = useRef(0);
  const scheduleMixPrefetch = useCallback(() => {
    if (mixPrefetchRef.current) {
      return;
    }
    mixPrefetchRef.current = scheduleIdle(() => {
      mixPrefetchRef.current = 0;
      if (activePointerRef.current == null) {
        ensureMixMap().flush();
      }
    });
  }, [ensureMixMap]);
  // A stroke-buffer/image commit landed on `layer`, if that's layer 0, the
  // mix map's mirror of that bbox is stale now (and worth prefetching).
  const markMixDirty = useCallback((layer, bounds) => {
    if (layer && layer === layersRef.current[0]) {
      mixMapRef.current?.markDirty(bounds);
      scheduleMixPrefetch();
    }
  }, [scheduleMixPrefetch]);
  // An UNMARKED write landed on `layer` (eraser / smudge / shape / text /
  // sticker, the paths that draw the layer directly and never markDirty):
  // if that's layer 0, anything the idle prefetch read since the last wet
  // sample may be stale, and history / spectators / the other clients (lazy
  // maps, no prefetch) would re-read it at their next sample. Hand it back
  // to the dirty list so we read it at the same op-order point (P5). O(1);
  // calling it for a write that no prefetch preceded is a no-op.
  const invalidateMixPrefetch = useCallback((layer) => {
    if (layer && layer === layersRef.current[0]) {
      mixMapRef.current?.invalidatePrefetch();
    }
  }, []);
  // The brush sprite atlases (Stage 2) are built in idle time so no first
  // stroke pays for them. The IdleDeadline goes through to the prebuild so
  // it builds one piece per idle slice and re-schedules itself for the rest
  // (undefined on the setTimeout fallback: one synchronous build), and the
  // busy predicate makes it defer a slice while a pointer is down, the
  // build must never land inside a stroke. No timeout on the first schedule
  // either: forced through App's usual 200 ms it fired at mount, exactly
  // when a kid's first stroke starts. Scheduled on mount and again whenever
  // the tab comes back (release on hidden frees the atlases, and without a
  // re-schedule the first dab of each family paid a synchronous lazy build).
  const prebuildIdleRef = useRef(0);
  const schedulePrebuild = useCallback(() => {
    if (prebuildIdleRef.current) {
      cancelIdle(prebuildIdleRef.current);
    }
    prebuildIdleRef.current = scheduleIdle((deadline) => {
      prebuildIdleRef.current = 0;
      prebuildBrushSprites(deadline, () => activePointerRef.current != null);
    }, {});
  }, []);
  const cancelPrebuild = useCallback(() => {
    if (prebuildIdleRef.current) {
      cancelIdle(prebuildIdleRef.current);
      prebuildIdleRef.current = 0;
    }
  }, []);
  // Studio mount: build the wet-mix mirror (born fully dirty) and the sprite
  // atlases in idle time. Released again on unmount / tab hidden (see the
  // effects below).
  useEffect(() => {
    schedulePrebuild();
    const handle = scheduleIdle(() => {
      scheduleMixPrefetch();
    });
    return () => {
      cancelIdle(handle);
      cancelPrebuild();
      if (mixPrefetchRef.current) {
        cancelIdle(mixPrefetchRef.current);
        mixPrefetchRef.current = 0;
      }
    };
  }, [cancelPrebuild, schedulePrebuild, scheduleMixPrefetch]);

  useEffect(() => {
    // Ink-only rooms: saved brush recipes stay on the shelf (a recipe's dab
    // would fail the server's native-dab check), and the tool/brush pair is
    // forced inside ink/pencil/eraser no matter how state got set.
    const recipeSettings = activeBrushRecipe && !inkOnly ? recipeToBrushSettings(activeBrushRecipe, { color: selectedColor }) : null;
    settingsRef.current = {
      tool: inkOnly ? "brush" : selectedTool,
      brush: inkOnly ? inkSafeBrush(recipeSettings?.brush || selectedBrush) : recipeSettings?.brush || selectedBrush,
      color: selectedColor,
      opacity: brushOpacity,
      size: brushSize,
      variation: brushVariation,
      strength: smudgeStrength, // smudge blend strength (ignored by other brushes)
      smudgeMode, // smudge only: "drag" | "blend"
      gooiness, // goo only: 0 = runny, 1 = thick
      // What pen pressure drives (Hand & pen → Pressure); rides each op.
      ...pressureFlagsFor(inputPrefs.pressure),
      v: recipeSettings?.v,
      dab: recipeSettings?.dab,
      texture: selectedTexture,
      fillShape,
      textSize,
      studioUnlocked,
    };
  }, [
    activeBrushRecipe,
    brushOpacity,
    brushSize,
    brushVariation,
    fillShape,
    inkOnly,
    inputPrefs.pressure,
    selectedBrush,
    selectedColor,
    selectedTexture,
    selectedTool,
    smudgeMode,
    smudgeStrength,
    gooiness,
    studioUnlocked,
    textSize,
  ]);

  useEffect(() => {
    sentStampIdsRef.current.clear();
  }, [roomId]);

  const updateHistoryCounts = useCallback(() => {
    setHistoryCount(historyRef.current.length);
    setRedoCount(redoRef.current.length);
  }, []);

  const markChanged = useCallback((message = "Saved locally") => {
    dirtyRef.current = true;
    // Commit-level signal (never per-frame), lets the NSFW watcher know the
    // mural changed so it can schedule an idle re-scan. O(1), no-op when inactive.
    nsfwWatcherRef.current?.markDirty();
    setStatus(message);
  }, []);

  const getViewportSize = () => {
    const display = displayCanvasRef.current;
    if (!display) {
      return { w: 1, h: 1 };
    }
    const rect = display.getBoundingClientRect();
    return { w: rect.width || 1, h: rect.height || 1 };
  };

  // "Fit" leaves a gutter of table around the page so there is always somewhere
  // OFF the page to start a stroke that sweeps onto it (an edge-to-edge page
  // makes the first dab land inside the page, never across its edge) and so
  // the page border never sits under the floating chrome.
  const fitGutterFor = (w, h) => Math.max(12, Math.min(28, Math.min(w, h) * 0.04));
  const fitScaleFor = (w, h) => {
    const pad = fitGutterFor(w, h);
    return Math.min(Math.max(1, w - pad * 2) / CANVAS_WIDTH, Math.max(1, h - pad * 2) / CANVAS_HEIGHT);
  };

  // The page's four corners in screen space under view `v` (rotation-aware).
  const pageCornersScreen = (v) => {
    return [
      [0, 0],
      [CANVAS_WIDTH, 0],
      [CANVAS_WIDTH, CANVAS_HEIGHT],
      [0, CANVAS_HEIGHT],
    ].map(([x, y]) => worldToScreen(v, x, y));
  };

  // Zoom range: down to a third of "fit" (the page floats small in the middle
  // of the table, so the whole thing plus a wide gutter is reachable) and up
  // to 8x.
  const MIN_ZOOM_OF_FIT = 0.3;
  const clampScale = (v) => {
    const { w, h } = getViewportSize();
    const fit = fitScaleFor(w, h);
    v.scale = Math.max(fit * MIN_ZOOM_OF_FIT, Math.min(8, v.scale));
    return v;
  };

  // Keep the page reachable using its screen-space bounding box (so it works
  // at any rotation). The page may be pushed anywhere as long as a decent
  // slice of it (`keep` px: a third of the viewport axis, or the whole page
  // if that is smaller) stays inside the viewport. That slack is what lets
  // you drag an edge out from under the floating tool chrome, or park the
  // page half off-screen to work its border from the table side; it is never
  // possible to lose the page entirely. tx/ty are a pure screen-space
  // translation, so we correct by shifting them by a screen delta.
  const clampPan = (v) => {
    const { w, h } = getViewportSize();
    const pts = pageCornersScreen(v);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const bw = maxX - minX;
    const bh = maxY - minY;
    const keepX = Math.min(bw, Math.max(64, w / 3));
    const keepY = Math.min(bh, Math.max(64, h / 3));
    if (maxX < keepX) {
      v.tx += keepX - maxX; // too far left: pull the right edge back in
    } else if (minX > w - keepX) {
      v.tx -= minX - (w - keepX); // too far right: pull the left edge back in
    }
    if (maxY < keepY) {
      v.ty += keepY - maxY;
    } else if (minY > h - keepY) {
      v.ty -= minY - (h - keepY);
    }
    return v;
  };

  // Keep scale in range AND the page framed. (rot is free, it's the user's own
  // orientation.) Split helpers above let zoomAt/rotateAt anchor before reframing.
  const clampView = (v) => {
    clampScale(v);
    clampPan(v);
    return v;
  };

  const syncZoomLabel = () => {
    const { w, h } = getViewportSize();
    const fit = fitScaleFor(w, h) || 1;
    setZoomPct(Math.round((viewRef.current.scale / fit) * 100));
  };

  const fitView = () => {
    const { w, h } = getViewportSize();
    const fit = fitScaleFor(w, h);
    // "Fit whole canvas" also resets the orientation to upright.
    viewRef.current = {
      scale: fit,
      tx: (w - CANVAS_WIDTH * fit) / 2,
      ty: (h - CANVAS_HEIGHT * fit) / 2,
      rot: 0,
    };
    // Repaint through the new view at once. Without this the picture stayed
    // where it was while the pointer already mapped through the fitted view,
    // so the next stroke or shape landed away from what was on screen.
    applyView();
  };

  // The first view people see: zoomed in past "fit" and centered, so there's a
  // comfortable drawing area instead of the whole tiny mural.
  const startView = () => {
    const { w, h } = getViewportSize();
    const scale = fitScaleFor(w, h) * 1.9;
    viewRef.current = {
      scale,
      tx: w / 2 - (CANVAS_WIDTH / 2) * scale,
      ty: h / 2 - (CANVAS_HEIGHT / 2) * scale,
      rot: 0,
    };
    clampView(viewRef.current);
    startViewRef.current = { ...viewRef.current };
    syncZoomLabel();
  };

  // Is the view still the untouched first view? Exact numbers on purpose: any
  // pan, zoom, rotation, Fit or framing changes at least one of them.
  const isUntouchedStartView = () => {
    const a = viewRef.current;
    const b = startViewRef.current;
    return !!b && a.scale === b.scale && a.tx === b.tx && a.ty === b.ty && (a.rot || 0) === (b.rot || 0);
  };

  // Bring one world rectangle (a Messy Bots play area) wholly into view,
  // upright, with some table left around it. The round's HUD floats over the
  // top of the canvas and the quick bar over the bottom, and paint under
  // either cannot be reached, so the rectangle is centred in what is left
  // between them.
  const fitViewToRect = (rect) => {
    if (!rect || !(rect.w > 0) || !(rect.h > 0)) {
      return;
    }
    const { w, h } = getViewportSize();
    const compact = layoutTierRef.current !== "desktop";
    // A phone held sideways has very little height: the HUD is one line there
    // (room-bots.css, max-height 480px) and less is kept free around it.
    const short = compact && h < 480;
    const top = compact ? (short ? 116 : 160) : 112; // the HUD (below the rooms FAB on compact tiers)
    const bottom = compact ? (short ? 80 : 140) : 76; // the quick bar and the zoom buttons above it
    const room = Math.max(120, h - top - bottom);
    const scale = Math.min(w / rect.w, room / rect.h) * 0.86;
    viewRef.current = {
      scale,
      tx: w / 2 - (rect.x + rect.w / 2) * scale,
      ty: top + room / 2 - (rect.y + rect.h / 2) * scale,
      rot: 0,
    };
    clampView(viewRef.current);
    syncZoomLabel();
    blitToDisplay();
  };
  fitViewToRectRef.current = fitViewToRect;

  // Blit the document through the current view: a neutral backdrop (the "table"),
  // a white mural page, then the composited drawing, with a soft page border.
  const blitToDisplay = useCallback(() => {
    const context = displayContextRef.current;
    const doc = docCanvasRef.current;
    const display = displayCanvasRef.current;
    if (!context || !doc || !display) {
      return;
    }
    const dpr = displayDprRef.current || 1;
    const v = viewRef.current;
    const { scale, tx, ty } = v;
    const rot = v.rot || 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, display.width, display.height);
    context.fillStyle = "#e9eef4";
    context.fillRect(0, 0, display.width, display.height);
    // screen(device px) = scale * R(rot) * world + t, all * dpr.
    context.setTransform(scale * cos * dpr, scale * sin * dpr, -scale * sin * dpr, scale * cos * dpr, tx * dpr, ty * dpr);
    context.imageSmoothingEnabled = scale < 2.5;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    context.drawImage(doc, 0, 0);
    // Page border: stroke the (possibly rotated) page quad in device px so it
    // stays a crisp ~1px line regardless of zoom/rotation.
    context.setTransform(1, 0, 0, 1, 0, 0);
    const corners = [
      [0, 0],
      [CANVAS_WIDTH, 0],
      [CANVAS_WIDTH, CANVAS_HEIGHT],
      [0, CANVAS_HEIGHT],
    ].map(([x, y]) => worldToScreen(v, x, y));
    context.strokeStyle = "rgba(45,108,223,0.35)";
    context.lineWidth = Math.max(1, dpr);
    context.beginPath();
    context.moveTo(corners[0].x * dpr, corners[0].y * dpr);
    for (let i = 1; i < corners.length; i += 1) {
      context.lineTo(corners[i].x * dpr, corners[i].y * dpr);
    }
    context.closePath();
    context.stroke();
  }, []);

  // Wipe the shape-preview overlay (device px, whatever its transform was).
  const clearShapePreview = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const ctx = overlayContextRef.current;
    if (!canvas || !ctx) {
      return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  // Draw the rectangle / ellipse / line being dragged. The overlay's backing
  // store matches its CSS box, and the preview goes through the SAME transform
  // blitToDisplay uses, so it sits exactly under the pointer at any pan, zoom
  // or rotation and looks like what pen-up will commit. (It used to be drawn
  // in raw document coordinates on a document-sized canvas that CSS stretched
  // over the stage, which only lined up when the page exactly filled it.)
  const paintShapePreview = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const ctx = overlayContextRef.current;
    const start = shapeStartRef.current;
    const client = shapeClientRef.current;
    const settings = settingsRef.current;
    if (!canvas || !ctx || !start || !client || !settings) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const rect = canvas.getBoundingClientRect();
    const v = viewRef.current;
    const end = screenToWorld(v, client.x - rect.left, client.y - rect.top);
    const cos = Math.cos(v.rot || 0);
    const sin = Math.sin(v.rot || 0);
    const k = v.scale * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    // A tap (no real drag yet) commits nothing, so nothing is shown.
    if (isZeroLengthShape(start, end, v.scale, activePointerTypeRef.current)) {
      return;
    }
    ctx.setTransform(k * cos, k * sin, -k * sin, k * cos, v.tx * dpr, v.ty * dpr);
    // Only the part on the page will be committed, so only that part is shown.
    // In a symmetry room every copy shows, as pen-up will commit them.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    ctx.clip();
    drawShapeSymmetric(ctx, shapeToolRef.current, start, end, shapeOptsFor(settings, roomSymmetryRef.current), CANVAS_WIDTH, CANVAS_HEIGHT);
    ctx.restore();
  }, []);

  // Put the brush-size ring back under a resting pointer after the view or
  // the canvas box changed. Only a ring that is already showing: a
  // button-pan or a pinch hides it, and a repaint must not bring it back at
  // a stale position.
  const refreshRestingRing = () => {
    const hover = brushHoverPointRef.current;
    if (hover && brushCursorRef.current?.classList.contains("is-visible")) {
      brushRingRefreshRef.current?.(hover.x, hover.y);
    }
  };

  const applyView = () => {
    clampView(viewRef.current);
    syncZoomLabel();
    blitToDisplay();
    // A shape being dragged follows the page when the view moves under it,
    // and the brush-size ring under a resting pointer follows the zoom.
    paintShapePreview();
    refreshRestingRing();
  };

  // Coalesce gesture-driven repaints (mirrors scheduleStrokeFrame): two moving
  // fingers can fire two pointermoves per frame, and applyView blits the whole
  // mural, so pan/pinch schedules at most ONE applyView per rAF instead.
  const scheduleViewFrame = () => {
    if (viewRafRef.current) {
      return;
    }
    viewRafRef.current = window.requestAnimationFrame(() => {
      viewRafRef.current = 0;
      applyView();
    });
  };

  // Reposition tx/ty so the WORLD point `wp` lands at screen px (fx, fy) under
  // the current scale + rotation. Shared by zoom + rotate so both anchor cleanly.
  const anchorWorldToScreen = (v, wp, fx, fy) => {
    const c = Math.cos(v.rot || 0);
    const s = Math.sin(v.rot || 0);
    v.tx = fx - v.scale * (c * wp.x - s * wp.y);
    v.ty = fy - v.scale * (s * wp.x + c * wp.y);
  };

  // In-place cores (mutate the view, no clamp/blit) so a multi-touch frame can
  // compose pan + zoom + rotate and repaint the canvas exactly ONCE, repainting
  // blits the full mural, so doing it per sub-step would jank the gesture.
  const zoomCore = (v, factor, fx, fy) => {
    const wp = screenToWorld(v, fx, fy); // world point under the focal point
    v.scale = v.scale * factor;
    clampScale(v);
    anchorWorldToScreen(v, wp, fx, fy); // keep that world point under the finger
  };
  const rotateCore = (v, angleDelta, fx, fy) => {
    if (!angleDelta) {
      return;
    }
    const wp = screenToWorld(v, fx, fy);
    v.rot = (v.rot || 0) + angleDelta;
    anchorWorldToScreen(v, wp, fx, fy);
  };

  // Zoom by `factor` about a focal point given in CSS px within the display box.
  const zoomAt = (factor, fx, fy) => {
    zoomCore(viewRef.current, factor, fx, fy);
    applyView();
  };

  const zoomByButton = (factor) => {
    const { w, h } = getViewportSize();
    zoomAt(factor, w / 2, h / 2);
  };

  const panBy = (dx, dy) => {
    const v = viewRef.current;
    v.tx += dx;
    v.ty += dy;
    scheduleViewFrame();
  };

  // Fetch (or lazily build) a frame's half-res onion proxy. Valid while the
  // frame's edit stamp matches; stale entries recomposite once, not per call.
  const getOnionProxy = useCallback((frame) => {
    const stamp = frameStampRef.current.get(frame.id) || 0;
    const cached = onionCacheRef.current.get(frame.id);
    if (cached && cached.stamp === stamp) {
      return cached.canvas;
    }
    let canvas;
    if (frame.layers) {
      canvas = compositeFrameToCanvas(frame, { width: CANVAS_WIDTH / 2, height: CANVAS_HEIGHT / 2 });
    } else {
      // Cold neighbor: its raster (decoded or not yet, null skips this pass).
      const bitmap = peekFrameBitmap(frame);
      if (!bitmap) return null;
      canvas = document.createElement("canvas");
      canvas.width = CANVAS_WIDTH / 2;
      canvas.height = CANVAS_HEIGHT / 2;
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }
    onionCacheRef.current.set(frame.id, { canvas, stamp });
    return canvas;
  }, []);

  // Paint the onion-skin neighbor frames faintly onto the document context.
  // Shared by the full recomposite and the "below" stroke cache so the result
  // is identical whether or not a stroke is in progress. Neighbors hidden via
  // the film-strip eyeball are skipped (local preview mute).
  const paintOnionSkin = useCallback((context) => {
    if (!onionSkinRef.current || framesRef.current.length <= 1) {
      return;
    }
    const index = activeFrameIndexRef.current;
    const hidden = hiddenFramesRef.current;
    const previous = framesRef.current[index - 1];
    const next = framesRef.current[index + 1];
    const before = previous && !hidden.has(previous.id) ? getOnionProxy(previous) : null;
    if (before) {
      context.globalAlpha = 0.28;
      context.drawImage(before, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    }
    const after = next && !hidden.has(next.id) ? getOnionProxy(next) : null;
    if (after) {
      context.globalAlpha = 0.2;
      context.drawImage(after, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    }
    context.globalAlpha = 1;
  }, [getOnionProxy]);

  // Full recomposite of the active frame (onion + every layer) into the document
  // canvas, then blit to the display. Used on stroke-end and on any structural /
  // opacity / visibility / frame change. Invalidates the per-stroke caches since
  // the layer stack they were built from may have changed.
  // Draw the room's coloring sheet (a locked line-art overlay) at the given size.
  const drawSheet = useCallback((context, width = CANVAS_WIDTH, height = CANVAS_HEIGHT) => {
    const img = sheetImageRef.current;
    const rect = sheetRectRef.current;
    if (!img || !rect) {
      return;
    }
    const sx = width / CANVAS_WIDTH;
    const sy = height / CANVAS_HEIGHT;
    context.globalAlpha = 1;
    context.drawImage(img, rect.x * sx, rect.y * sy, rect.w * sx, rect.h * sy);
  }, []);

  // Overlay friends' in-progress buffered strokes onto the doc composite, each
  // at its stroke's uniform opacity (#62). Accepted transient (Stage 1): until
  // its end-op commits it into the base layer, a remote stroke renders above
  // the local upper layers. No-op (one size check) when nobody else is drawing.
  const paintRemoteStrokeOverlays = useCallback((context) => {
    const strokes = remoteStrokesRef.current;
    if (strokes.size === 0) {
      return;
    }
    // Only overlay in-progress strokes that belong to the frame ON SCREEN -
    // a friend inking cel 3 shouldn't ghost over your view of cel 5.
    const activeId = framesRef.current[activeFrameIndexRef.current]?.id;
    for (const entry of strokes.values()) {
      const entryFrameId = entry.frameId || framesRef.current[0]?.id;
      if (entryFrameId !== activeId) {
        continue;
      }
      if (entry.buf && entry.buf.has()) {
        // At the stroke's opacity AND its commit composite (entry.composite,
        // from the shared entry core), so the pen-up commit can't "pop".
        context.save();
        context.globalAlpha = entry.opacity;
        context.globalCompositeOperation = entry.composite;
        context.drawImage(entry.buf.canvas, entry.buf.x0, entry.buf.y0);
        context.restore();
      }
    }
  }, []);

  // Drop all in-progress remote stroke buffers WITHOUT committing (history
  // rebuilds and clears repaint/wipe the layers, so the buffered pixels are
  // either re-delivered by the replay or gone with the mural).
  const dropRemoteStrokes = useCallback(() => {
    for (const entry of remoteStrokesRef.current.values()) {
      entry.buf?.dispose();
    }
    remoteStrokesRef.current.clear();
    remoteStampQueueRef.current.clear();
  }, []);

  const renderDisplay = useCallback(() => {
    const context = docContextRef.current;
    if (!context) {
      return;
    }
    // Whole-film playback owns the display: recomposites from editing signals
    // (history finalizes of prefetched scenes, cold hydrates, remote ops)
    // must not clobber the projected cel mid-hold. The walker's finally-block
    // repaints the editable composite when the film stops.
    if (filmPlaybackRef.current) {
      return;
    }
    // Mid-scrub the display shows a transient frame preview; the editable
    // composite is restored by handleScrubEnd, so skip races from other paths.
    if (scrubStateRef.current.active) {
      return;
    }
    context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    paintOnionSkin(context);
    if (sheetModeRef.current === "under") {
      drawSheet(context);
    }
    drawVideoTrace(context, videoTraceRef.current); // rotoscope clip, editing view only
    compositeLayers(context, layersRef.current);
    paintRemoteStrokeOverlays(context);
    if (sheetModeRef.current !== "under") {
      drawSheet(context);
    }
    compositeCacheValidRef.current = false;
    blitToDisplay();
  }, [blitToDisplay, drawSheet, paintOnionSkin, paintRemoteStrokeOverlays]);

  // Keep the late-bound repaint pointer current (see renderDisplayRef).
  useEffect(() => {
    renderDisplayRef.current = renderDisplay;
  }, [renderDisplay]);

  // Drop the cached below/above composites so the next stroke rebuilds them.
  const invalidateCompositeCache = useCallback(() => {
    compositeCacheValidRef.current = false;
  }, []);

  // Pre-render the static content around the active layer once at stroke-start
  // (W1/W2): "below" = onion neighbors + all visible layers under the active
  // layer; "above" = all visible layers above it. During the stroke each move
  // only blits below + activeLayer + above into the document canvas.
  const buildCompositeCache = useCallback(() => {
    const activeId = activeLayerIdRef.current;
    const layers = layersRef.current;
    const activeIndex = layers.findIndex((layer) => layer.id === activeId);
    if (activeIndex < 0) {
      compositeCacheValidRef.current = false;
      return false;
    }

    if (!belowCacheRef.current) {
      belowCacheRef.current = createLayerCanvas();
    }
    if (!aboveCacheRef.current) {
      aboveCacheRef.current = createLayerCanvas();
    }

    const belowCtx = belowCacheRef.current.getContext("2d");
    belowCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    paintOnionSkin(belowCtx);
    compositeLayerRange(belowCtx, layers, 0, activeIndex);

    const aboveCtx = aboveCacheRef.current.getContext("2d");
    aboveCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    compositeLayerRange(aboveCtx, layers, activeIndex + 1, layers.length);

    activeStrokeLayerIdRef.current = activeId;
    compositeCacheValidRef.current = true;
    return true;
  }, [paintOnionSkin]);

  // Fast per-move composite while a stroke is live: below cache + active layer
  // (at its own opacity) + above cache, into the document canvas, then blit.
  // Falls back to a full recomposite if the cache is stale.
  const renderStrokeFrame = useCallback(() => {
    const context = docContextRef.current;
    if (!context) {
      return;
    }
    if (!compositeCacheValidRef.current || activeStrokeLayerIdRef.current !== activeLayerIdRef.current) {
      // Cache invalidated MID-stroke (a remote clear/history rebuild landed
      // while painting): rebuild the caches once and stay on the cached path.
      // The renderDisplay fallback can't show the live stroke, its buffer
      // isn't in the layer stack until the pen-up commit (#62). One-off cost
      // per invalidation, not per move (the rebuild re-validates the cache).
      const stroke = localStrokeRef.current;
      const rebuilt =
        stroke != null &&
        activePointerRef.current != null &&
        stroke.layer.id === activeLayerIdRef.current &&
        buildCompositeCache();
      if (!rebuilt) {
        renderDisplay();
        return;
      }
    }
    const active = layersRef.current.find((layer) => layer.id === activeLayerIdRef.current);
    if (!active) {
      renderDisplay();
      return;
    }
    context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    context.globalAlpha = 1;
    if (sheetModeRef.current === "under") {
      drawSheet(context);
    }
    drawVideoTrace(context, videoTraceRef.current); // rotoscope clip, editing view only
    context.drawImage(belowCacheRef.current, 0, 0);
    if (active.visible && active.opacity > 0) {
      context.globalAlpha = active.opacity;
      context.drawImage(active.canvas, 0, 0);
      context.globalAlpha = 1;
      // Live preview of the buffered local stroke (#62): the buffer holds the
      // stroke at full opacity, so drawing it here at strokeOpacity x layer
      // opacity, with the stroke's own commit composite, matches exactly what
      // the pen-up commit will look like. Symmetry strokes preview every
      // copy's buffer.
      const stroke = localStrokeRef.current;
      if (stroke) {
        context.save();
        context.globalAlpha = stroke.opacity * active.opacity;
        context.globalCompositeOperation = stroke.composite;
        // Branch instead of allocating a one-element array per frame.
        if (stroke.copies) {
          for (const part of stroke.copies) {
            if (part.buf.has()) {
              context.drawImage(part.buf.canvas, part.buf.x0, part.buf.y0);
            }
          }
        } else if (stroke.buf.has()) {
          context.drawImage(stroke.buf.canvas, stroke.buf.x0, stroke.buf.y0);
        }
        context.restore();
      }
    }
    context.drawImage(aboveCacheRef.current, 0, 0);
    paintRemoteStrokeOverlays(context);
    if (sheetModeRef.current !== "under") {
      drawSheet(context);
    }
    blitToDisplay();
  }, [blitToDisplay, buildCompositeCache, drawSheet, paintRemoteStrokeOverlays, renderDisplay]);

  // Schedule a single per-move composite per painted frame (W5). Coalesces
  // bursts of pointermove handlers into at most one composite per rAF.
  const scheduleStrokeFrame = useCallback(() => {
    if (rafPendingRef.current) {
      return;
    }
    rafPendingRef.current = window.requestAnimationFrame(() => {
      rafPendingRef.current = 0;
      renderStrokeFrame();
    });
  }, [renderStrokeFrame]);

  // Flush any pending rAF composite immediately (used on stroke-end).
  const flushStrokeFrame = useCallback(() => {
    if (rafPendingRef.current) {
      window.cancelAnimationFrame(rafPendingRef.current);
      rafPendingRef.current = 0;
    }
  }, []);

  // Coalesce remote-op recomposites: N ops arriving in the same frame trigger
  // ONE full renderDisplay instead of one synchronous recomposite per message.
  const scheduleRemoteRender = useCallback(() => {
    if (remoteRenderRafRef.current) {
      return;
    }
    remoteRenderRafRef.current = window.requestAnimationFrame(() => {
      remoteRenderRafRef.current = 0;
      renderDisplay();
    });
  }, [renderDisplay]);

  // Size the visible display canvas backing store to its CSS box * devicePixel-
  // Ratio so the document blits in crisp on Retina/tablet screens (W6). The
  // overlay sizes itself the same way when a shape preview is drawn (see
  // paintShapePreview); pointer mapping never depends on either backing store.
  // Re-blits after resizing.
  const resizeDisplayCanvas = useCallback(() => {
    const display = displayCanvasRef.current;
    if (!display) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const rect = display.getBoundingClientRect();
    const cssWidth = rect.width || display.clientWidth || CANVAS_WIDTH;
    const cssHeight = rect.height || display.clientHeight || CANVAS_HEIGHT;
    const backingWidth = Math.max(1, Math.round(cssWidth * dpr));
    const backingHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (display.width !== backingWidth || display.height !== backingHeight) {
      display.width = backingWidth;
      display.height = backingHeight;
      const context = display.getContext("2d", { alpha: true, desynchronized: true });
      context.imageSmoothingEnabled = true;
      displayContextRef.current = context;
    }
    displayDprRef.current = dpr;
    // The canvas box moved or changed size (tool rail toggled, the top bar
    // wrapped because someone joined, the window resized). A stroke or shape
    // in progress keeps mapping the pointer through the box as it is NOW, not
    // as it was at pointer-down.
    if (activeCanvasRectRef.current) {
      activeCanvasRectRef.current = rect;
    }
    if (!viewInitRef.current) {
      viewInitRef.current = true;
      startView();
    } else if (isUntouchedStartView() && !activePointerRef.current && !gestureRef.current && !panPointerRef.current) {
      // Nobody has moved the view yet: centre the first view in the box as it
      // is now (until the person pans or zooms).
      startView();
    } else {
      const untouched = isUntouchedStartView();
      clampView(viewRef.current);
      syncZoomLabel();
      // A stroke or gesture was live: the page stays put under it, and the
      // view still counts as untouched for the next layout change.
      if (untouched) {
        startViewRef.current = { ...viewRef.current };
      }
    }
    blitToDisplay();
    // A shape drag in progress is redrawn through the view onto the resized
    // overlay (an orientation flip, the rail toggling), and the size ring
    // under a resting pointer moves back under it with the canvas box.
    paintShapePreview();
    refreshRestingRing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blitToDisplay, paintShapePreview]);

  // ---- Undo in a shared room -----------------------------------------------
  // Since layers became shared state, a friend's op paints into the SAME stack
  // we do, there is no separate "remote" canvas any more. So the snapshot an
  // undo entry holds is "my layer, plus whatever friends had drawn by then",
  // and restoring it verbatim rubs off every stroke they have added SINCE: an
  // undo that undoes other people. Each entry therefore also marks its place
  // in the shared op log (utils/sharedOpLog), and a restore re-applies the ops
  // that landed after that mark. Only our own stroke actually disappears.
  const sharedOpLogRef = useRef(createSharedOpLog());
  const replaySharedOpsSince = useCallback(
    (mark) => {
      if (mark == null) {
        return;
      }
      const frame = framesRef.current[activeFrameIndexRef.current];
      const layers = layersRef.current;
      if (!frame || !layers.length) {
        return;
      }
      // A stroke with a live buffer has NO pixels on the layer yet: the restore
      // left its buffer alone and it commits on its own end op, so replaying it
      // would paint it twice. Symmetry copies are buffered under ":symN" ids by
      // whichever interpreter expanded them.
      const isOpen = (strokeId) =>
        remoteStrokesRef.current.has(strokeId)
        || remoteStrokesRef.current.has(`${strokeId}:sym0`)
        || remoteStampQueueRef.current.has(strokeId);
      const ops = sharedOpLogRef.current.replaySince(mark, isOpen);
      // null = the log rolled past this entry (a very long session between two
      // of our strokes): fall back to the plain restore rather than replaying
      // a partial room.
      if (!ops || !ops.length) {
        return;
      }
      const firstFrameId = framesRef.current[0]?.id;
      const byLayerId = new Map(layers.map((layer) => [layer.id, layer]));
      // Same routing as applyRemoteOp: the layer the op names, else the bottom
      // one (where every untagged legacy stroke has always gone).
      const canvasFor = (op) => (byLayerId.get(op.layerId) || layers[0]).canvas;
      const targetFor = (op) => canvasFor(op).getContext("2d");
      const ctx0 = layers[0].canvas.getContext("2d");
      const mix = ensureMixMap();
      const lastMap = new Map();
      const strokes = new Map();
      const deferred = new Map();
      const destFor = new Map(); // strokeId -> ctx, for the tail commit below
      for (const op of ops) {
        // Only THIS frame's ops: the restore only touched this frame's layers.
        if ((op.frameId || firstFrameId) !== frame.id) {
          continue;
        }
        if (op.strokeId) {
          destFor.set(op.strokeId, targetFor(op));
        }
        // The parity-tested offline interpreter, the same pixels every peer
        // sees, and independent of the live remote-stroke buffers, which this
        // must not disturb.
        applyOp(ctx0, op, lastMap, strokes, renderDisplay, mix, deferred, CANVAS_WIDTH, CANVAS_HEIGHT, targetFor);
      }
      // Every stroke we replay is one that already landed, so its end op came
      // with it, except a stroke the idle sweep committed without one. Bank
      // those rather than leak the buffer.
      for (const [strokeId, entry] of strokes) {
        if (entry.buf) {
          prepareStrokeCommit(entry.buf, entry.renderer, entry.fx);
          entry.buf.commit(destFor.get(strokeId) || ctx0, entry.opacity);
          entry.buf.dispose();
        }
        strokes.delete(strokeId);
      }
    },
    [ensureMixMap, renderDisplay],
  );

  // Push an undo entry. Brush/fill/shape/text ops only touch the ACTIVE layer,
  // so they snapshot just that layer + a lightweight structural descriptor (W4)
  //, roughly Nx less memory than cloning the whole stack. Structural ops
  // (add/delete/reorder/merge/duplicate/visibility) pass scope="full".
  const pushHistory = useCallback(
    (scope = "active") => {
      flushRemoteFillsRef.current?.(); // a friend's fill that came first goes under this change
      const entry =
        scope === "full"
          ? snapshotLayers(layersRef.current, activeLayerIdRef.current)
          : snapshotActiveLayer(layersRef.current, activeLayerIdRef.current);
      // Where the room was when these pixels were captured (see above).
      entry.sharedMark = sharedOpLogRef.current.mark();
      const redo = redoRef.current;
      historyRef.current.push(entry);

      const dropped = historyRef.current.length > MAX_HISTORY ? historyRef.current.shift() : null;

      redoRef.current = [];
      updateHistoryCounts();
      // What this push displaced, so a finger stroke that turns out to be the
      // start of a pinch can put it all back (see discardTouchStroke).
      return { dropped, redo };
    },
    [updateHistoryCounts],
  );

  // Capture the current state in the SAME shape as the entry we are about to
  // apply, so undo/redo round-trips correctly for both snapshot kinds.
  const captureInverse = useCallback((entry) => {
    const inverse = entry.kind === "active"
      ? snapshotActiveLayer(layersRef.current, activeLayerIdRef.current)
      : snapshotLayers(layersRef.current, activeLayerIdRef.current);
    // Friends keep drawing between an undo and its redo, so the inverse needs
    // its own mark for the same reason the forward entry does.
    inverse.sharedMark = sharedOpLogRef.current.mark();
    return inverse;
  }, []);

  // Apply a layer snapshot (used by undo/redo). Full snapshots rebuild the whole
  // stack; active snapshots only swap the active layer's pixels back in, leaving
  // every other layer untouched. Ensures the active id still points at a layer.
  const applySnapshot = useCallback(
    (snapshot) => {
      flushRemoteFillsRef.current?.();
      if (snapshot.kind === "active") {
        const target = layersRef.current.find((layer) => layer.id === snapshot.activeLayerId);
        if (target && snapshot.activeCanvas) {
          target.canvas = cloneLayerCanvas(snapshot.activeCanvas);
        } else if (target && !snapshot.activeCanvas) {
          target.canvas.getContext("2d").clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        }
        const stillExists = layersRef.current.some((layer) => layer.id === snapshot.activeLayerId);
        if (stillExists) {
          activeLayerIdRef.current = snapshot.activeLayerId;
        }
      } else {
        layersRef.current = restoreLayersFromSnapshot(snapshot);
        const stillExists = layersRef.current.some((layer) => layer.id === snapshot.activeLayerId);
        activeLayerIdRef.current = stillExists
          ? snapshot.activeLayerId
          : layersRef.current[layersRef.current.length - 1]?.id || null;
      }
      // Undo/redo can swap layer 0's pixels wholesale, re-mirror on next wet sample.
      mixMapRef.current?.markAllDirty();
      // …then put the room back: the snapshot is OUR layer as it was, so every
      // stroke a friend has added since is missing from it. Re-applied AFTER
      // markAllDirty so a wet dab in the replay samples the restored paper.
      replaySharedOpsSince(snapshot.sharedMark);
      // The active frame's pixels changed outside the stroke path, its onion
      // proxy is stale for when it next becomes someone's neighbor.
      bumpFrameStamp(framesRef.current[activeFrameIndexRef.current]?.id);
      invalidateCompositeCache();
      renderDisplay();
      syncLayerState();
      updateHistoryCounts();
    },
    [bumpFrameStamp, invalidateCompositeCache, renderDisplay, replaySharedOpsSince, syncLayerState, updateHistoryCounts],
  );

  const undo = useCallback(() => {
    if (roomBotsRef.current?.blockUndo()) return; // a Messy Bots round is on
    if (historyReplayActiveRef.current || isExportingVideoRef.current) return;
    if (paintGate("undo")) return; // artist-studio watchers: local pixels stay shared-truth only
    const previous = historyRef.current.pop();
    if (!previous) {
      return;
    }
    redoRef.current.push(captureInverse(previous));
    applySnapshot(previous);
    markChanged("Undo");
  }, [applySnapshot, captureInverse, markChanged, paintGate]);

  const redo = useCallback(() => {
    if (roomBotsRef.current?.blockUndo()) return;
    if (historyReplayActiveRef.current || isExportingVideoRef.current) return;
    if (paintGate("redo")) return;
    const next = redoRef.current.pop();
    if (!next) {
      return;
    }
    historyRef.current.push(captureInverse(next));
    applySnapshot(next);
    markChanged("Redo");
  }, [applySnapshot, captureInverse, markChanged, paintGate]);

  // Show the "mural cleared, bring it back" banner for a while (whoever cleared).
  const showClearBanner = useCallback((by) => {
    setClearBanner({ by });
    if (clearBannerTimerRef.current) {
      window.clearTimeout(clearBannerTimerRef.current);
    }
    clearBannerTimerRef.current = window.setTimeout(() => setClearBanner(null), 30000);
  }, []);

  // Ask the room to undo the most recent clear (restores it for everyone).
  const restoreCanvas = useCallback(() => {
    if (paintGate("restore")) return;
    mpRef.current?.sendRestore?.();
    setStatus("Bringing the canvas back…");
  }, [paintGate]);

  // A whole-mural wipe starts a new drawing, so the timelapse starts over too:
  // the recorder empties and the (empty) series is flushed via onChange.
  const resetReplay = useCallback(() => {
    replayRecorderRef.current?.reset();
  }, []);

  const clearCanvas = useCallback(() => {
    if (historyReplayActiveRef.current || isExportingVideoRef.current) return;
    if (paintGate("clearing")) return;
    if (layersRef.current.length === 0) {
      return;
    }
    // Clear is a shared wipe ON THE LIVE FRAME: clear every layer, snapshot for
    // local undo, and tell the room. On frames 2+ (the local flipbook) it only
    // clears YOUR frame, the room's mural is untouched.
    const animated = roomAnimationRef.current;
    const activeFrame = framesRef.current[activeFrameIndexRef.current];
    const onLiveFrame = activeFrameIndexRef.current === 0;
    pushHistory("full");
    layersRef.current.forEach((layer) => layer.canvas.getContext("2d").clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT));
    // The wet-mix mirror tracks the ACTIVE frame's layer 0, whichever frame
    // this is, its layer 0 is blank now, so the mirror must empty too.
    mixMapRef.current?.clear();
    if (animated && activeFrame) {
      // Animation rooms: every frame is shared, clear THIS frame for everyone.
      remoteStrokeLastRef.current.clear();
      dropRemoteStrokes(); // in-flight strokes for this frame are wiped with it
      mpRef.current?.sendClear(activeFrame.id);
    } else if (onLiveFrame) {
      remoteStrokeLastRef.current.clear();
      dropRemoteStrokes(); // friends' in-progress strokes are wiped with the mural
      mpRef.current?.sendClear();
    }
    renderDisplay();
    refreshActiveThumbnail();
    markChanged(animated || onLiveFrame ? "Canvas cleared" : "Frame cleared");
    if (animated || onLiveFrame) {
      showClearBanner("You");
    }
    // The server doesn't echo our own clear back, so reset here. Only a
    // whole-mural wipe restarts the timelapse; clearing one frame of a
    // flipbook or a local frame 2+ leaves the room's story intact.
    if (!animated && onLiveFrame) {
      resetReplay();
    }
  }, [dropRemoteStrokes, markChanged, paintGate, pushHistory, refreshActiveThumbnail, renderDisplay, resetReplay, showClearBanner]);

  // Build the paper-texture background as an offscreen canvas at any size.
  const renderPaper = useCallback(async (context, { width, height, textureId }) => {
    const texture = getTexture(textureId);
    const scaleX = width / CANVAS_WIDTH;
    const scaleY = height / CANVAS_HEIGHT;

    context.fillStyle = texture.background || "#ffffff";
    context.fillRect(0, 0, width, height);

    if (texture.file) {
      try {
        const image = await createImage(texture.file);
        const patternCanvas = document.createElement("canvas");
        const patternContext = patternCanvas.getContext("2d");
        const patternSize = Math.max(96, Math.round(320 * Math.min(scaleX, scaleY)));
        patternCanvas.width = patternSize;
        patternCanvas.height = patternSize;
        patternContext.drawImage(image, 0, 0, patternSize, patternSize);
        context.fillStyle = context.createPattern(patternCanvas, "repeat");
        context.fillRect(0, 0, width, height);
      } catch {
        context.fillStyle = texture.background || "#ffffff";
        context.fillRect(0, 0, width, height);
      }
    }
  }, []);

  // Flatten the layer stack into a single export canvas.
  // transparent = true skips the paper fill (layers only on a clear background).
  const composeCanvas = useCallback(
    async ({ width = CANVAS_WIDTH, height = CANVAS_HEIGHT, textureId = selectedTexture, transparent = false } = {}) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      canvas.width = width;
      canvas.height = height;

      if (!transparent) {
        await renderPaper(context, { width, height, textureId });
      }

      if (sheetModeRef.current === "under") {
        drawSheet(context, width, height);
      }
      compositeLayers(context, layersRef.current, { width, height });
      if (sheetModeRef.current !== "under") {
        drawSheet(context, width, height);
      }
      return canvas;
    },
    [drawSheet, renderPaper, selectedTexture],
  );

  // ---- Replay snapshot recorder (snapshot-based, NOT per-stroke) ----

  // Synchronously paint the current composite (a flat paper-tint background plus
  // the live layer stack) into a snapshot-sized context. Synchronous so the
  // recorder can call it off the draw hot path without awaiting an async paper
  // image load (the tinted fill keeps GIFs/replay readable without alpha).
  const paintReplayComposite = useCallback(
    (context, width, height) => {
      const texture = getTexture(settingsRef.current?.texture || selectedTexture);
      context.fillStyle = texture.background || "#ffffff";
      context.fillRect(0, 0, width, height);
      compositeLayers(context, layersRef.current, { width, height });
    },
    [selectedTexture],
  );

  // Debounced persist of the snapshot series to IndexedDB (idle, off hot path).
  const scheduleReplayFlush = useCallback(() => {
    if (replayFlushTimerRef.current) {
      return;
    }
    replayFlushTimerRef.current = window.setTimeout(() => {
      replayFlushTimerRef.current = 0;
      replayRecorderRef.current?.flush();
    }, 5000);
  }, []);

  // Note that the canvas changed so the recorder may take a (debounced, idle)
  // keyframe; capture on a meaningful event when `event` is true (stroke-batch
  // end / layer or frame change). Never blocks the draw hot path, the recorder
  // itself debounces and renders the downscaled snapshot asynchronously.
  const recordReplay = useCallback(
    (event = false) => {
      const recorder = replayRecorderRef.current;
      if (!recorder) {
        return;
      }
      if (event) {
        recorder.captureEvent();
      } else {
        recorder.markDirty();
      }
      scheduleReplayFlush();
    },
    [scheduleReplayFlush],
  );

  // Honest, async draft autosave (W3). Layers are encoded to PNG Blobs and
  // written to IndexedDB (large quota, no base64 inflation). `dirtyRef` is only
  // cleared and "Autosaved" shown when the write actually SUCCEEDS; on any
  // failure (quota, IndexedDB unavailable) we keep `dirtyRef` true so the timer
  // retries and surface a clear "couldn't autosave" status. If IndexedDB is
  // unavailable we fall back to localStorage with the same honest behavior
  // (this can still hit the ~5MB quota, hence the IndexedDB primary path).
  const saveDraft = useCallback(async () => {
    if (saveInFlightRef.current || layersRef.current.length === 0) {
      return;
    }

    saveInFlightRef.current = true;
    try {
      const savedAt = new Date().toISOString();
      const activeLayerId = activeLayerIdRef.current;
      const settings = settingsRef.current;

      if (isIdbAvailable()) {
        let blobPutFailed = draftBlobStoreUnsupported;
        if (!blobPutFailed) {
          // Encode each layer to a PNG Blob; store Blobs directly (no base64).
          const layerData = [];
          for (const layer of layersRef.current) {
            const blob = await canvasToBlob(layer.canvas);
            layerData.push({
              id: layer.id,
              name: layer.name,
              visible: layer.visible,
              opacity: layer.opacity,
              locked: layer.locked,
              blob,
            });
          }

          try {
            await idbSet(`${DRAFT_IDB_KEY}:${roomId}`, {
              version: 4,
              layers: layerData,
              activeLayerId,
              settings,
              savedAt,
            });
          } catch (error) {
            // The Blobs wouldn't serialize (see warnDraftBlobFallback). That's a
            // storage-SHAPE problem, not "out of room", so re-encode the same
            // layers as base64 dataURLs and try once more, restoreLayersFromDraft
            // reads either form. If this throws too, the outer catch reports it.
            warnDraftBlobFallback(error);
            blobPutFailed = true;
          }
        }
        if (blobPutFailed) {
          const fallbackLayers = [];
          for (const layer of layersRef.current) {
            fallbackLayers.push({
              id: layer.id,
              name: layer.name,
              visible: layer.visible,
              opacity: layer.opacity,
              locked: layer.locked,
              image: await canvasToDataUrl(layer.canvas),
            });
          }
          await idbSet(`${DRAFT_IDB_KEY}:${roomId}`, {
            version: 4,
            layers: fallbackLayers,
            activeLayerId,
            settings,
            savedAt,
          });
        }
        // The IndexedDB write is now the source of truth. Drop this room's
        // localStorage fallback (it would only shadow the IDB copy), and for MAIN
        // also drop the pre-per-room global draft that was migrated forward into
        // draft:v4:MAIN, so neither the legacy blob nor a stale fallback lingers.
        try {
          window.localStorage.removeItem(`${STORAGE_KEYS.draft}:${roomId}`);
          if (roomId === "MAIN") {
            window.localStorage.removeItem(STORAGE_KEYS.draft);
          }
        } catch {
          // ignore, removing a stale key failing is non-fatal
        }
        if (roomId === "MAIN" && !legacyDraftPurgedRef.current) {
          legacyDraftPurgedRef.current = true;
          idbDelete(DRAFT_IDB_KEY).catch(() => {}); // drop the migrated legacy blob (once)
        }
      } else {
        // Fallback: localStorage with base64 dataURLs. Throw on quota failure so
        // we report honestly instead of swallowing it.
        const layerData = [];
        for (const layer of layersRef.current) {
          const dataUrl = await canvasToDataUrl(layer.canvas);
          layerData.push({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            opacity: layer.opacity,
            locked: layer.locked,
            image: dataUrl,
          });
        }
        window.localStorage.setItem(
          `${STORAGE_KEYS.draft}:${roomId}`,
          JSON.stringify({ layers: layerData, activeLayerId, settings, savedAt }),
        );
      }

      dirtyRef.current = false;
      setStatus("Autosaved");
    } catch {
      // Keep dirtyRef true so the next interval retries, and tell the truth.
      setStatus("Couldn't autosave, storage full");
    } finally {
      saveInFlightRef.current = false;
    }
  }, [roomId]);

  const applyDraftSettings = useCallback((draftSettings) => {
    if (!draftSettings) {
      return;
    }
    // The studio ALWAYS opens on the brush. Restoring a saved fill/text/shape
    // tool means a kid's first touch does something other than draw, and on a
    // phone there is no hover to tell them why. Brush, color, size and the rest
    // below still persist; only the tool resets. (handTool is never persisted.)
    setSelectedTool("brush");
    setSelectedBrush(inkOnlyRef.current ? inkSafeBrush(draftSettings.brush) : draftSettings.brush || "marker");
    setSelectedColor(draftSettings.color || "#111827");
    setSelectedTexture(draftSettings.texture || "linen");
    setBrushSize(draftSettings.size || 24);
    setBrushOpacity(draftSettings.opacity || 0.86);
    setBrushVariation(draftSettings.variation || 0.08);
    setFillShape(Boolean(draftSettings.fillShape));
    setTextSize(draftSettings.textSize || 64);
  }, []);

  // A locally-created document (draft / gallery / remix / template / saved art)
  // must keep the ROOM's frame identity: ops and layer messages resolve by frame
  // id, so a freshly minted local id would leave this client deaf to its own
  // room's layer structure (its layer patches would find no frame to apply to).
  // Animation rooms bail out of these paths entirely.
  const adoptRoomFrameId = useCallback((frame) => {
    const sharedId = framesRef.current[0]?.id;
    if (frame && sharedId) {
      frame.id = sharedId;
    }
    return frame;
  }, []);

  // Rebuild the live layer stack from saved draft layer data.
  const restoreLayersFromDraft = useCallback(
    async (draftLayers) => {
      const rebuilt = [];
      for (const item of draftLayers) {
        const layer = createLayer({
          name: item.name,
          visible: item.visible,
          opacity: typeof item.opacity === "number" ? item.opacity : 1,
          locked: Boolean(item.locked),
          width: CANVAS_WIDTH,
          height: CANVAS_HEIGHT,
        });
        if (item.id) {
          layer.id = item.id;
        }
        // New drafts store a PNG Blob; legacy localStorage drafts store a
        // base64 dataURL under `image`. Support both.
        let image = null;
        if (item.blob) {
          image = await createImageFromBlob(item.blob).catch(() => null);
        } else if (item.image) {
          image = await createImage(item.image).catch(() => null);
        }
        if (image) {
          layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        }
        rebuilt.push(layer);
      }

      if (rebuilt.length === 0) {
        return;
      }
      // Shared flipbooks are server state, swapping in locally-id'd frames
      // would silently fork this client (nothing drawn after would be shared).
      if (roomAnimationRef.current) {
        setStatus("Drafts can't replace a shared animation, restore in a drawing room instead");
        return;
      }

      // Drafts restore as a single frame holding the saved layer stack.
      const frame = adoptRoomFrameId(createFrame({ layers: rebuilt }));
      framesRef.current = [frame];
      activeFrameIndexRef.current = 0;
      layersRef.current = frame.layers;
      activeLayerIdRef.current = frame.activeLayerId;
      renderDisplay();
      syncLayerState();
      syncFrameState({ regenerateIds: "all" });
    },
    [adoptRoomFrameId, renderDisplay, syncFrameState, syncLayerState],
  );

  // Load the saved draft from IndexedDB; if none exists there but a legacy
  // localStorage draft does, fall back to it and migrate it into IndexedDB so
  // existing users never lose their work (W3 back-compat). Returns the draft
  // object (with `layers`) or null. `migrated` tracks whether we already wrote
  // the legacy draft forward so we only delete the localStorage copy once a
  // fresh IndexedDB save has actually succeeded.
  const loadDraft = useCallback(async () => {
    if (isIdbAvailable()) {
      const idbDraft = await idbGet(`${DRAFT_IDB_KEY}:${roomId}`).catch(() => null);
      if (idbDraft?.layers?.length) {
        return idbDraft;
      }
      // MAIN (our default room) inherits the pre-per-room global draft once, so
      // existing users' studio work migrates forward on the next autosave. Other
      // rooms never read the shared global key, that's what stops one room's
      // canvas from bleeding into another.
      if (roomId === "MAIN") {
        const legacyIdb = await idbGet(DRAFT_IDB_KEY).catch(() => null);
        if (legacyIdb?.layers?.length) {
          return { ...legacyIdb, fromLegacy: true };
        }
      }
    }
    // Legacy localStorage draft (base64 layers): the room-scoped key first, then
    // the old un-suffixed global key for MAIN only (one-time migration).
    const legacy =
      readJson(`${STORAGE_KEYS.draft}:${roomId}`, null) ||
      (roomId === "MAIN" ? readJson(STORAGE_KEYS.draft, null) : null);
    if (legacy?.layers?.length) {
      return { ...legacy, fromLegacy: true };
    }
    return null;
  }, [roomId]);

  // A host locked the room, or this story page is finished: nobody but a host
  // may paint (brush, shapes, Fill or Text). The server also drops these ops;
  // this is the immediate feedback, so paint never shows here and then
  // vanishes on the next history replay. Answers true (and says why) when
  // painting is refused.
  const roomRefusesPaint = useCallback(() => {
    if (roomLocked && !isRoomHost) {
      setStatus("🔒 A host locked the canvas");
      return true;
    }
    const storyPage = storybook?.pages?.find((page) => page.sceneId === activeSceneIdRef.current);
    if (storyPage?.locked && !isRoomHost) {
      setStatus("🔒 This story page is finished");
      return true;
    }
    return false;
  }, [roomLocked, isRoomHost, storybook]);

  const restoreDraft = useCallback(async () => {
    // Artist-studio watchers: a restored draft pastes divergent local pixels.
    if (paintGate("draft restore")) return;
    // A locked room or a finished story page refuses a guest's paint: pixels
    // pasted here would show on this screen only.
    if (roomRefusesPaint()) return;
    // Ink-only rooms: restoring a saved draft would paste pixels (possibly
    // non-ink, definitely not this room's op truth) into a shared mural that
    // only accepts ink/pencil ops, divergent art. Closed here.
    if (inkOnlyRef.current) {
      setStatus("Drafts stay on the shelf in the Ink & Pencil room ✒️");
      return;
    }
    const draft = await loadDraft();

    if (!draft?.layers?.length) {
      setStatus("No saved draft yet");
      return;
    }

    pushHistory("full");
    await restoreLayersFromDraft(draft.layers);

    if (draft.activeLayerId && layersRef.current.some((layer) => layer.id === draft.activeLayerId)) {
      activeLayerIdRef.current = draft.activeLayerId;
      syncLayerState();
    }

    applyDraftSettings(draft.settings);
    // Restoring a legacy localStorage draft schedules a migration to IndexedDB:
    // mark dirty so the autosave timer rewrites it forward (and clears the
    // localStorage copy) on its next tick.
    if (draft.fromLegacy) {
      dirtyRef.current = true;
    }
    markChanged("Draft restored");
  }, [applyDraftSettings, loadDraft, markChanged, paintGate, roomRefusesPaint, pushHistory, restoreLayersFromDraft, syncLayerState]);

  const saveToGallery = useCallback(async () => {
    const epoch = galleryEpochRef.current;
    if (layersRef.current.length === 0) {
      return;
    }

    const fullCanvas = await composeCanvas();
    const previewCanvas = await composeCanvas({ width: QUICK_SAVE_PREVIEW_WIDTH, height: QUICK_SAVE_PREVIEW_HEIGHT });
    const item = {
      id: makeId("gallery"),
      localOnly: initialLocal,
      name: `Drawesome ${todayName()}`,
      layer: await canvasToDataUrl(fullCanvas),
      textureId: selectedTexture,
      preview: await canvasToDataUrl(previewCanvas),
      createdAt: new Date().toISOString(),
    };

    if (epoch !== galleryEpochRef.current) return;
    const next = [item, ...getVisibleGallery(galleryRef.current, gallerySessionRef.current)].slice(0, MAX_GALLERY_ITEMS);
    let saved;
    try {
      saved = await persistGallery(next);
    } catch {
      // Honest failure: don't pretend the save worked.
      setStatus("Couldn't save gallery, storage full");
      return;
    }
    if (saved === false || epoch !== galleryEpochRef.current) return;
    galleryRef.current = saved;
    setGallery(saved);
    setStatus("Saved to gallery");
    signalNaturalAdBreak("gallery_save");
    // Best-effort cloud push (debounced; no-op when signed out / local-only).
    if (!initialLocal) schedulePush();
  }, [composeCanvas, selectedTexture, initialLocal]);

  // Account gate for every export/share path (product UX gate, not DRM):
  // exports leave the device, so they need a signed-in account. Anonymous
  // drawing, spectating, autosave/draft recovery and local Paint Space saves
  // stay ungated. Sign-in happens in the existing AccountPanel and returns to
  // the drawing/replay untouched; a cloud-unconfigured deployment explains
  // instead of silently bypassing.
  const gateExport = useCallback(async () => {
    const verdict = await checkExportAllowed();
    if (verdict.ok) {
      return true;
    }
    setStatus(verdict.message);
    if (verdict.reason === "sign-in") {
      setShowAccount(true);
    }
    return false;
  }, []);

  const exportPng = useCallback(async () => {
    if (!(await gateExport())) {
      return;
    }
    const exportCanvas = await composeCanvas();
    const blob = await canvasToBlob(exportCanvas);

    if (blob) {
      downloadBlob(blob, `drawesome-${Date.now()}.png`);
      setStatus("PNG exported");
      signalNaturalAdBreak("png_export");
    }
  }, [composeCanvas, gateExport]);

  const exportTransparentPng = useCallback(async () => {
    if (!(await gateExport())) {
      return;
    }
    const exportCanvas = await composeCanvas({ transparent: true });
    const blob = await canvasToBlob(exportCanvas);

    if (blob) {
      downloadBlob(blob, `drawesome-transparent-${Date.now()}.png`);
      setStatus("Transparent PNG exported");
      signalNaturalAdBreak("transparent_export");
    }
  }, [composeCanvas, gateExport]);

  // ---- Saved artwork on the server ("My Art") ----
  // `ms` lets a longer explanation (e.g. why the + is done) stay up long enough
  // to read; every existing caller keeps the 3.6s default.
  const showToast = useCallback((message, ms = 3600) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  // Watcher's escape hatch on an unsaved (kid_safe) sketchbook page: start
  // THIS device's own unsaved book for the page's pinned day and jump straight
  // into it. Same guest flow the Inktober CTAs use; no account anywhere.
  const guestStartBusyRef = useRef(false);
  const handleStartOwnGuestPage = useCallback(async (day) => {
    if (guestStartBusyRef.current) return;
    guestStartBusyRef.current = true;
    try {
      const session = await getSession();
      const device = getDeviceKey();
      if (!session && !device) {
        showToast("This browser blocks local storage, so we can't keep your sketchbook. The shared Ink & Pencil room still works.");
        return;
      }
      const r = await openSketchbookPrompt({ session, device, day });
      if (!r.ok || !r.json?.room) {
        showToast(r.error === "need_day" || r.error === "bad_day"
          ? "That prompt day isn't open right now. Try today's prompt or the shared Ink & Pencil room."
          : "Couldn't start your sketchbook just now. Try again in a moment.");
        return;
      }
      if (!session) saveGuestSketchbook({ bookId: r.json.bookId, token: r.json.token });
      window.location.href = `/join/${r.json.room}`;
    } catch {
      showToast("Couldn't start your sketchbook just now. Try again in a moment.");
    } finally {
      guestStartBusyRef.current = false;
    }
  }, [showToast]);

  // The toolbar Clear. The shared mural is never wiped on the spot any more:
  // this ASKS the server, which counts down (10s alone, 30s with company) or
  // runs a room vote at 3+ people, and the canvas waits for its `clear` (see
  // WipeCountdown). Clears that touch only one frame, a flipbook cel, a local
  // frame 2+, and the Draw & Guess drawer scrapping their own turn keep the
  // old confirm-and-clear.
  const requestClear = useCallback(() => {
    const game = gameRef.current;
    const drawerScrap = roomGameRef.current && game?.phase === "playing" && game?.drawerId === myUserIdRef.current;
    if (initialLocal || roomAnimationRef.current || activeFrameIndexRef.current !== 0 || drawerScrap) {
      setShowClearConfirm(true);
      return;
    }
    if (!mpConnectedRef.current) {
      showToast("Reconnecting to the room, try again in a moment.");
      return;
    }
    mpRef.current?.sendWipeRequest?.();
    // The phone/tablet sheet would cover the countdown and its Cancel.
    if (layoutTierRef.current !== "desktop") setToolsOpen(false);
  }, [showToast, initialLocal]);

  const closeStepBackPreview = useCallback(() => {
    if (stepBackUrlRef.current) {
      URL.revokeObjectURL(stepBackUrlRef.current);
      stepBackUrlRef.current = null;
    }
    setStepBackPreview(null);
  }, []);

  useEffect(() => () => {
    if (stepBackUrlRef.current) {
      URL.revokeObjectURL(stepBackUrlRef.current);
    }
  }, []);

  // "Step back" uses one downscaled WebP snapshot, not another full-size
  // canvas. The live editable layers stay exactly where they are underneath.
  const openStepBackPreview = useCallback(async () => {
    if (stepBackBusyRef.current || layersRef.current.length === 0) {
      return;
    }

    stepBackBusyRef.current = true;
    setIsPreparingStepBack(true);
    try {
      const canvas = await composeCanvas({ width: 1280, height: 800 });
      const palette = extractCanvasPalette(canvas);
      const blob = await canvasToBlob(canvas, "image/webp", 0.9);
      if (!blob) {
        throw new Error("Preview encoding failed");
      }

      if (stepBackUrlRef.current) {
        URL.revokeObjectURL(stepBackUrlRef.current);
      }
      const src = URL.createObjectURL(blob);
      stepBackUrlRef.current = src;
      setStepBackPreview({
        src,
        palette,
        roomTitle,
        roomPrompt,
        theme: resolvePreviewTheme({ roomId, roomTitle, roomPrompt }),
      });
      setDesktopHeaderOpen(false);
      setToolsOpen(false);
    } catch {
      showToast("Couldn't open the full-art view");
    } finally {
      stepBackBusyRef.current = false;
      setIsPreparingStepBack(false);
    }
  }, [composeCanvas, roomId, roomPrompt, roomTitle, showToast]);

  // Jump OUR canvas to a friend's last cursor position and pulse it for a moment.
  // Wired to the tappable participant chips in chat. Each person keeps their own
  // orientation/zoom, we only move our own view to find them.
  const focusUser = (userId) => {
    if (!userId) {
      return;
    }
    const pos = userPosRef.current.get(userId);
    if (!pos) {
      showToast("Can't see them on the canvas yet, ask them to draw! ✏️");
      return;
    }
    const { w, h } = getViewportSize();
    const v = viewRef.current;
    const wx = pos.x * CANVAS_WIDTH;
    const wy = pos.y * CANVAS_HEIGHT;
    const c = Math.cos(v.rot || 0);
    const s = Math.sin(v.rot || 0);
    // Center their world point in our viewport (keeping our own scale + rotation).
    v.tx = w / 2 - v.scale * (c * wx - s * wy);
    v.ty = h / 2 - v.scale * (s * wx + c * wy);
    clampPan(v);
    syncZoomLabel();
    blitToDisplay();
    focusedUserIdRef.current = userId;
    if (focusTimerRef.current) {
      window.clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = window.setTimeout(() => {
      focusedUserIdRef.current = null;
    }, 2600);
    showToast(`Found ${pos.name || "your friend"} ✨`);
  };
  // Stable wrapper for CanvasChat (its Bubbles are memoized; a fresh closure
  // per render would defeat that). Reads focusUser via a ref.
  const focusUserRef = useRef(focusUser);
  focusUserRef.current = focusUser;
  const focusChatUser = useCallback((userId) => {
    if (userId && userId !== "system") focusUserRef.current(userId);
  }, []);

  const loadMyDrawings = useCallback(async () => {
    const epoch = tokenRef.epoch;
    const key = userKeyRef.current;
    if (!key) {
      return;
    }
    try {
      const token = tokenRef.current;
      const res = await fetch("/api/artworks", {
        cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : { "X-Drawesome-Device-Key": key },
      });
      const data = await res.json();
      if (epoch !== tokenRef.epoch || key !== userKeyRef.current || token !== tokenRef.current) return;
      setMyDrawings(Array.isArray(data.items) ? data.items.map(item => ({ ...item, galleryKey: key })) : []);
      if (data.max) {
        setSavesMax(data.max);
      }
    } catch {
      // Offline / server down, leave the list as-is.
    }
  }, []);

  const saveToServer = useCallback(async () => {
    const epoch = tokenRef.epoch;
    const token = tokenRef.current;
    const key = userKeyRef.current;
    if (!key || savingArt) {
      return;
    }
    setSavingArt(true);
    showToast("Saving…");
    try {
      const full = await composeCanvas({ width: 1600, height: 1000 });
      const preview = await composeCanvas({ width: 320, height: 200 });
      const image = await canvasToDataUrl(full);
      const thumb = await canvasToDataUrl(preview);
      if (epoch !== tokenRef.epoch || key !== userKeyRef.current || token !== tokenRef.current) return;
      const res = await fetch("/api/artworks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ userKey: key, name: `Drawing ${todayName()}`, image, thumb }),
      });
      if (res.status === 409) {
        const data = await res.json().catch(() => ({ max: savesMax }));
        showToast(`You've saved the max (${data.max}). Open 🖼️ Gallery and delete one first.`);
        return;
      }
      if (!res.ok) {
        throw new Error("save failed");
      }
      const data = await res.json();
      if (epoch !== tokenRef.epoch) return;
      showToast(`Saved! 🎉 (${data.count}/${data.max}), find it in 🖼️ Gallery`);
      await loadMyDrawings();
      signalNaturalAdBreak("server_save");
    } catch {
      showToast("Couldn't save, please try again");
    } finally {
      setSavingArt(false);
    }
  }, [composeCanvas, loadMyDrawings, savesMax, savingArt, showToast]);

  // Capture what's on the easel as Fridge Wall frames: one composed PNG for a
  // drawing (coloring sheet included), or up to 8 frame PNGs for an animation
  // so the wall can play it. Capture happens here (not in the modal) because
  // only the studio owns the layer/frame refs.
  const openWallPost = useCallback(async () => {
    commitLayersToFrame();
    try {
      let frames;
      let durationMs = 400;
      if (roomAnimationRef.current && framesRef.current.length > 1) {
        frames = [];
        for (const f of framesRef.current.slice(0, 8)) {
          const canvas = document.createElement("canvas");
          canvas.width = WALL_POST_WIDTH;
          canvas.height = WALL_POST_HEIGHT;
          const context = canvas.getContext("2d");
          await renderPaper(context, { width: WALL_POST_WIDTH, height: WALL_POST_HEIGHT, textureId: selectedTexture });
          await paintFrameInto(context, f, WALL_POST_WIDTH, WALL_POST_HEIGHT);
          frames.push(await canvasToDataUrl(canvas));
        }
        durationMs = framesRef.current[0]?.durationMs || 400;
      } else {
        const canvas = await composeCanvas({ width: WALL_POST_WIDTH, height: WALL_POST_HEIGHT });
        frames = [await canvasToDataUrl(canvas)];
      }
      setWallPostDraft({ frames, durationMs });
    } catch {
      showToast("Couldn't get your art ready for the wall, try again");
    }
  }, [commitLayersToFrame, composeCanvas, renderPaper, selectedTexture, showToast]);

  const openDrawing = useCallback(
    async (id, expectedKey = userKeyRef.current) => {
      const epoch = tokenRef.epoch;
      const key = userKeyRef.current;
      if (!key || expectedKey !== key) {
        return;
      }
      try {
        const token = tokenRef.current;
        const res = await fetch(`/api/artworks/${id}`, {
          cache: "no-store",
          headers: token ? { Authorization: `Bearer ${token}` } : { "X-Drawesome-Device-Key": key },
        });
        if (!res.ok) {
          throw new Error("not found");
        }
        const data = await res.json();
        const image = await createImage(data.image).catch(() => null);
        if (epoch !== tokenRef.epoch || key !== userKeyRef.current || token !== tokenRef.current) return;
        if (!image) {
          throw new Error("decode failed");
        }
        if (roomAnimationRef.current) {
          showToast("Open saved art in a drawing room, this room is a shared animation");
          setShowMyArt(false);
          return;
        }
        pushHistory("full");
        const layer = createLayer({ name: "Saved art", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
        layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        const frame = adoptRoomFrameId(createFrame({ layers: [layer] }));
        framesRef.current = [frame];
        activeFrameIndexRef.current = 0;
        layersRef.current = frame.layers;
        activeLayerIdRef.current = frame.activeLayerId;
        renderDisplay();
        syncLayerState();
        syncFrameState();
        setShowMyArt(false);
        markChanged("Opened your saved drawing");
        showToast("Opened, keep drawing! ✏️");
      } catch {
        showToast("Couldn't open that drawing");
      }
    },
    [adoptRoomFrameId, markChanged, pushHistory, renderDisplay, showToast, syncFrameState, syncLayerState],
  );

  const deleteDrawing = useCallback(
    async (id, expectedKey = userKeyRef.current) => {
      const epoch = tokenRef.epoch;
      const key = userKeyRef.current;
      if (!key || expectedKey !== key) {
        return;
      }
      try {
        const token = tokenRef.current;
        await fetch(`/api/artworks/${id}`, {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ userKey: key }),
        });
      } catch {
        // ignore
      }
      if (epoch !== tokenRef.epoch) return;
      await loadMyDrawings();
    },
    [loadMyDrawings],
  );

  // Import a GIF / image (open to everyone) and stamp it onto the active layer,
  // centered in the current view (kept on the page, see utils/importPlacement),
  // then broadcast it so friends see it too. With { fit: "page" } (a sketchbook
  // page, "Draw on this page") the picture fills 90% of the page, centered, and
  // the view fits it. Resolves true when the picture was placed, false otherwise.
  const importImage = useCallback(
    async (file, opts = {}) => {
      if (!file) {
        return false;
      }
      // Artist-studio watchers: no imports (local-only divergent pixels).
      if (paintGate("image import")) return false;
      if (roomRefusesPaint()) return false; // locked room / finished story page (see restoreDraft)
      // Ink-only rooms: no image/stamp imports (the server drops image ops).
      if (inkOnlyRef.current) {
        setStatus("The Ink & Pencil room is hand-drawn only, no image imports ✒️");
        return false;
      }
      const active = getActiveLayer();
      if (!active) {
        return false;
      }
      if (active.locked || !active.visible) {
        setStatus(active.locked ? "Layer is locked" : "Layer is hidden");
        return false;
      }
      setStatus("Importing…");
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => resolve("");
        reader.readAsDataURL(file);
      });
      const image = dataUrl ? await createImage(dataUrl).catch(() => null) : null;
      if (!image) {
        setStatus("Couldn't load that image");
        return false;
      }
      const fitPage = opts.fit === "page";
      const maxW = CANVAS_WIDTH * (fitPage ? 0.9 : 0.45);
      const maxH = CANVAS_HEIGHT * (fitPage ? 0.9 : 0.45);
      const ratio = Math.min(maxW / image.width, maxH / image.height, 1);
      const w = Math.max(1, Math.round(image.width * ratio));
      const h = Math.max(1, Math.round(image.height * ratio));
      // The middle of the view, kept on the page: over the table it moves to
      // the part of the page on screen, so the picture always shows up.
      const vs = getViewportSize();
      const v = viewRef.current;
      const { x, y } = fitPage
        ? { x: Math.round((CANVAS_WIDTH - w) / 2), y: Math.round((CANVAS_HEIGHT - h) / 2) }
        : placeImport({
          viewCorners: [[0, 0], [vs.w, 0], [vs.w, vs.h], [0, vs.h]].map(([cx, cy]) => screenToWorld(v, cx, cy)),
          center: screenToWorld(v, vs.w / 2, vs.h / 2),
          w,
          h,
          pageW: CANVAS_WIDTH,
          pageH: CANVAS_HEIGHT,
        });
      pushHistory();
      active.canvas.getContext("2d").drawImage(image, x, y, w, h);
      markMixDirty(active, { x0: x, y0: y, w, h }); // wet-mix mirror (layer 0 only)
      renderDisplay();
      refreshActiveThumbnail();
      // The room only relays inline PNG/JPEG/GIF/WebP (the server checks the
      // bytes). An SVG, AVIF, BMP… or a file too heavy for one op is sent as a
      // PNG of exactly what was just placed, so friends still see it.
      let wireUrl = dataUrl;
      if (!isInlineRaster(wireUrl) || wireUrl.length > 7_500_000) {
        try {
          const flat = document.createElement("canvas");
          flat.width = w;
          flat.height = h;
          flat.getContext("2d").drawImage(image, 0, 0, w, h);
          wireUrl = flat.toDataURL("image/png");
        } catch {
          wireUrl = "";
        }
      }
      if (!wireUrl) {
        // placed locally, but there is nothing safe to share
      } else if (roomAnimationRef.current) {
        mpRef.current?.sendOp({ kind: "image", dataUrl: wireUrl, x, y, w, h, frameId: framesRef.current[activeFrameIndexRef.current]?.id });
      } else if (activeFrameIndexRef.current === 0) {
        mpRef.current?.sendOp({ kind: "image", dataUrl: wireUrl, x, y, w, h });
      }
      markChanged("Image added");
      if (fitPage) fitViewToRectRef.current?.({ x, y, w, h });
      return true;
    },
    [getActiveLayer, markChanged, markMixDirty, paintGate, roomRefusesPaint, pushHistory, refreshActiveThumbnail, renderDisplay],
  );

  // "Share this picture": the painting itself to X / Instagram / a file. A file
  // leaves the device, so it runs the export gate first (a guest gets the
  // sign-in panel). The image never carries a room code or join link.
  const getShareArt = useCallback(() => composeCanvas({ width: 1600, height: 1000 }), [composeCanvas]);
  const openShareArt = useCallback(async () => {
    if (!(await gateExport())) return;
    setShowShareArt(true);
  }, [gateExport]);

  // Every "Share" / "Invite" button opens the invite sheet (copy link, OS share,
  // Instagram, X). The sheet renders an invite card from the current art so
  // Instagram, which has no share URL and drops text, still gets the invite.
  // On a local /draw page with accounts, Share opens "Share this picture".
  const shareRoomLink = useCallback(() => {
    if (initialLocal && isCloudConfigured) {
      openShareArt();
      return;
    }
    if (initialLocal) {
      showToast("This drawing is just for you. Use the Wall preview to share a finished picture, not a room.");
      return;
    }
    // A solo practice room (Play Messy Bots without an account) lets nobody
    // else in, so a link to it would only lead a friend to a closed door.
    if (roomBotsRef.current?.state?.solo) {
      showToast("This practice room is just for you. Sign in to play with friends.");
      return;
    }
    setShowShareInvite(true);
  }, [initialLocal, openShareArt, showToast]);

  const getInviteArt = useCallback(() => composeCanvas({ width: 1280, height: 800 }), [composeCanvas]);

  // Restore a flattened gallery item onto a fresh single layer.
  const restoreGalleryItem = useCallback(
    async (item) => {
      if (!getVisibleGallery([item], gallerySessionRef.current).length) return;
      const epoch = galleryEpochRef.current;
      if (paintGate("pasting saved art")) return;
      if (roomRefusesPaint()) return; // locked room / finished story page (see restoreDraft)
      if (inkOnlyRef.current) {
        setStatus("Saved art can't be pasted into the Ink & Pencil room ✒️");
        return;
      }
      if (roomAnimationRef.current) {
        setStatus("Open gallery art in a drawing room, this room is a shared animation");
        return;
      }
      pushHistory("full");
      setSelectedTexture(item.textureId || "linen");

      const layer = createLayer({ name: "Artwork", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
      const image = await createImage(item.layer).catch(() => null);
      if (epoch !== galleryEpochRef.current) return;
      if (image) {
        layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      }
      const frame = adoptRoomFrameId(createFrame({ layers: [layer] }));
      framesRef.current = [frame];
      activeFrameIndexRef.current = 0;
      layersRef.current = frame.layers;
      activeLayerIdRef.current = frame.activeLayerId;
      renderDisplay();
      syncLayerState();
      syncFrameState();
      markChanged("Artwork restored");
    },
    [adoptRoomFrameId, markChanged, paintGate, roomRefusesPaint, pushHistory, renderDisplay, syncFrameState, syncLayerState],
  );

  const chooseBrush = useCallback(
    (brushId) => {
      // Ink-only rooms: ink, pencil and the eraser, nothing else may paint.
      if (inkOnlyRef.current && !INK_ONLY_BRUSHES.has(brushId)) {
        setStatus("This room is ink, pencil and eraser only ✒️");
        return;
      }
      const brush = brushCatalog.find((item) => item.id === brushId);

      if (brush?.tier === "studio" && !studioUnlocked) {
        setShowStore(true);
        setStatus("Studio brush, unlock with the Creator Brushes pack");
        return;
      }

      // Private-room-only brushes (smudge) are ghosted in public rooms; the
      // picker routes their taps to a toast, but guard here too. The
      // finger-paint room is the exception, smearing is the toy there.
      if (brush?.privateOnly && roomAudienceRef.current === "kid_safe" && !roomFingerPaintRef.current) {
        showToast("Smudge works in private rooms, start one from Rooms!");
        return;
      }

      setSelectedBrush(brushId);
      setActiveBrushRecipe(null);
      setSelectedTool("brush");
      // Picking a brush means you want to draw, drop out of the pan/hand tool.
      handToolRef.current = false;
      setHandTool(false);
    },
    [showToast, studioUnlocked],
  );

  const chooseTexture = useCallback(
    (textureId) => {
      const texture = paperTextures.find((item) => item.id === textureId);

      if (texture?.tier === "studio" && !studioUnlocked) {
        setShowStore(true);
        setStatus("Studio paper, unlock with the Creator Brushes pack");
        return;
      }

      setSelectedTexture(textureId);
    },
    [studioUnlocked],
  );

  // Track recently used colors so palettes can be saved to the Paint Space.
  const rememberColor = useCallback((color) => {
    setRecentColors((current) => {
      const next = [color, ...current.filter((item) => item !== color)];
      return next.slice(0, MAX_PALETTE_COLORS);
    });
  }, []);

  const choosePaletteColor = useCallback(
    (color) => {
      setSelectedColor(color);
      rememberColor(color);
      handToolRef.current = false;
      setHandTool(false);
    },
    [rememberColor],
  );

  const getPoint = useCallback((event) => {
    // A finished pen path replays document-space points it already resolved.
    if (event.world) {
      return event.world;
    }
    const canvas = displayCanvasRef.current;
    const rect = activeCanvasRectRef.current || canvas.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;

    // Screen (CSS px) -> world coords through the current view (incl. rotation).
    const world = screenToWorld(viewRef.current, cssX, cssY);

    let rawPressure;
    if (event.pointerType === "pen") {
      // Real pen pressure, stretched to the band THIS stylus actually reports
      // (utils/penInput): Apple Pencil floors near ~0.03 and rarely passes
      // ~0.75 in normal drawing; a Wacom Cintiq fills the band to 1.0. The
      // ceiling starts on the Pencil band and learns upward from sustained
      // heavier pressure, then sticks per device. Without the stretch a hard
      // press only reached ~3/4 of the brush's size range and felt dead; with
      // a fixed Pencil band a Wacom would max out at three-quarter pressure.
      // Zero-pressure pen samples must stay on the pen band floor rather
      // than falling through to the mouse/finger velocity synthesizer's
      // 0.65 baseline. This also handles pen-down/up boundary samples; the
      // physical device's pressure curve remains a separate concern.
      if (!penCalRef.current) {
        penCalRef.current = loadPenCalibration();
      }
      const cal = penCalRef.current;
      rawPressure = resolvePointPressure(event, {
        worldX: world.x,
        worldY: world.y,
        penCal: cal,
        velocity: velocityRef.current,
        now: performance.now(),
      });
      if (cal.dirty && !penCalSaveRef.current) {
        penCalSaveRef.current = window.setTimeout(() => {
          penCalSaveRef.current = 0;
          savePenCalibration(penCalRef.current);
        }, 1200);
      }
    } else {
      // No real pressure (mouse reports a UA-constant 0.5/0, fingers a
      // constant too, the old hardcoded 0.62/0.72 fallbacks): synthesize it
      // from stroke speed (#63), slow, deliberate = heavy; fast flicks =
      // light. EMA-smoothed so width breathes instead of flickering.
      rawPressure = resolvePointPressure(event, {
        worldX: world.x,
        worldY: world.y,
        penCal: penCalRef.current,
        velocity: velocityRef.current,
        now: performance.now(),
      });
    }
    // Quantize to 2 decimals: plenty for brush dynamics, smaller op payloads.
    const pressure = Math.round(rawPressure * 100) / 100;

    return { x: world.x, y: world.y, pressure };
  }, []);

  // Send the buffered points of the in-progress stroke to the room. Throttled
  // to WIRE_FLUSH_MS mid-stroke so volume stays sane while feeling live. `end = true`
  // (pen-up) bypasses the throttle AND always sends, even with zero pending
  // points, because the end marker is what tells every peer to commit their
  // buffered copy of this stroke at its uniform opacity (#62).
  const flushStrokeNet = useCallback((end = false) => {
    const net = strokeNetRef.current;
    const mp = mpRef.current;
    if (!net || !mp) {
      return;
    }
    if (!end) {
      // A finger stroke that may still be the first finger of a pinch keeps
      // its points here until it is known to be paint (see startStroke).
      if (net.tentative) {
        return;
      }
      if (net.pending.length === 0) {
        return;
      }
      const now = Date.now();
      // Larger flush window + point cap: fewer, denser ops for the same stroke.
      if (net.pending.length < WIRE_POINTS_PER_OP && now - net.lastSent < WIRE_FLUSH_MS) {
        return;
      }
      net.lastSent = now;
    }
    const points = net.pending;
    net.pending = [];
    // Animation rooms share EVERY frame: the op is tagged with its frame so
    // peers ink the right cel. Elsewhere only the first frame (the mural) is
    // shared, extra frames shouldn't exist there, but never leak them.
    // (activateFrame aborts in-flight strokes, so the frame is stroke-stable.)
    const animated = roomAnimationRef.current;
    if (!animated && activeFrameIndexRef.current !== 0) {
      return;
    }
    const stampId = net.settings?.dab?.stampId;
    const hasInlineStamp = !!net.settings?.dab?.stampDataUrl && !!stampId;
    // Scene histories are fetched independently, someone who pages into
    // scene 3 never replays scene 1's ops, so the full tip pixels must ride
    // at least once PER SCENE (not per session) or their replay of this
    // brush bakes a plain line into the cel.
    const stampScope = hasInlineStamp ? `${stampId}::${(animated && activeSceneIdRef.current) || "main"}` : null;
    const sendFullStamp = hasInlineStamp && !sentStampIdsRef.current.has(stampScope);
    // Preserve the existing inline-stamp optimization. Ordinary settings must
    // travel on every op: erasers and late joiners may have no open buffer.
    const settingsOnce = hasInlineStamp;
    const op = { kind: "draw", strokeId: net.id, points };
    if (!settingsOnce || !net.sentSettings) {
      op.settings = sendFullStamp
        ? net.settings
        : hasInlineStamp
          ? { ...net.settings, dab: { ...net.settings.dab, stampDataUrl: undefined } }
          : net.settings;
      net.sentSettings = true;
      if (sendFullStamp) {
        sentStampIdsRef.current.add(stampScope);
      }
    }
    if (animated) {
      op.frameId = framesRef.current[activeFrameIndexRef.current]?.id;
    }
    if (end) {
      op.end = true;
    }
    mp.sendOp(op);
  }, []);

  // Land the local buffered stroke on its layer ONCE at the stroke's opacity
  // (the #62 fix), then drop the buffer. Safe to call when nothing is open.
  const commitLocalStroke = useCallback(() => {
    const stroke = localStrokeRef.current;
    if (!stroke) {
      return;
    }
    localStrokeRef.current = null;
    if (stroke.copies) {
      for (const copy of stroke.copies) {
        if (copy.buf.has()) {
          prepareStrokeCommit(copy.buf, copy.renderer, copy.fx);
          copy.buf.commit(stroke.layer.canvas.getContext("2d"), stroke.opacity);
          markMixDirty(stroke.layer, copy.buf.bounds());
        }
        copy.buf.dispose();
      }
      return;
    }
    if (stroke.buf.has()) {
      // Stage-2/3: flush the dab renderer + run the brush's commit passes
      // (wet edge / impasto / paper grain) INSIDE the buffer, then stamp once
      // at the stroke's opacity with the buffer's own composite (legacy
      // strokes: no-op passes, source-over).
      prepareStrokeCommit(stroke.buf, stroke.renderer, stroke.fx);
      stroke.buf.commit(stroke.layer.canvas.getContext("2d"), stroke.opacity);
      markMixDirty(stroke.layer, stroke.buf.bounds()); // wet-mix mirror (layer 0 only)
      if (stroke.layer.id !== activeLayerIdRef.current) {
        // A smudge lands on layer 0 while another layer is active: its
        // pixels now sit inside the "below" composite cache, invalidate so
        // the next frame recomposites (same cost remote ops already pay).
        invalidateCompositeCache();
      }
    }
    stroke.buf.dispose();
  }, [invalidateCompositeCache, markMixDirty]);

  // Relay this pointer's position to the room as a live cursor (throttled to
  // ~50ms). Coordinates are normalized 0..1 so each friend can place the cursor
  // correctly regardless of their own canvas size. `drawing` reflects whether a
  // stroke is in progress so the cursor can pulse while painting.
  const sendCursorThrottled = useCallback(
    (event) => {
      const mp = mpRef.current;
      if (!mp) {
        return;
      }
      const now = Date.now();
      if (now - cursorSentAtRef.current < 50) {
        return;
      }
      cursorSentAtRef.current = now;
      const p = getPoint(event.nativeEvent);
      mp.sendCursor(p.x / CANVAS_WIDTH, p.y / CANVAS_HEIGHT, activePointerRef.current === event.pointerId);
    },
    [getPoint],
  );

  const drawBrushFromEvent = useCallback(
    (event) => {
      const settings = settingsRef.current;
      const active = getActiveLayer();

      if (!settings || !active || activePointerRef.current !== event.pointerId) {
        return;
      }

      const context = active.canvas.getContext("2d");
      const nativeEvent = event.nativeEvent;
      const coalescedEvents = typeof nativeEvent.getCoalescedEvents === "function" ? nativeEvent.getCoalescedEvents() : [];
      const events = coalescedEvents.length > 0 ? coalescedEvents : [nativeEvent];

      const net = strokeNetRef.current;
      // Non-eraser strokes paint into the offscreen stroke buffer at FULL
      // opacity with coordinate-seeded randomness (#62); the eraser stays on
      // the legacy direct destination-out path (stroke === null). A v3
      // smudge is a buffered stroke too, its renderer samples layer 0 and
      // its buffer commits to layer 0 (see startStroke).
      const stroke = localStrokeRef.current;
      // Dab walks (makeStrokeRenderer / makeSmudgeRenderer) must see EXACTLY
      // the point sequence the wire carries, see wirePoint below.
      const dabWalk = stroke ? (stroke.copies ? stroke.copies[0].renderer : stroke.renderer) != null : false;
      for (const pointerEvent of events) {
        const point = getPoint(pointerEvent);
        const lastPoint = lastPointRef.current || point;
        // The WIRE point is computed FIRST: quarter-px quantized (dab
        // placement integrates spacing along the path, so sub-px fidelity is
        // visible) and deduped against the previous sent point (a point that
        // quantizes onto it with the same pressure repaints nothing on replay,
        // so it costs no op bytes). `wirePoint` IS the object pushed to
        // net.pending, and it is the object the dab renderers, buf.ensure()
        // and the symmetry expansion are fed below, so the local dab walk,
        // buffer-grow history and copy paths are byte-identical to what every
        // remote / spectator / replay consumer derives from the op. A point
        // the dedupe drops is not fed at all (remotes never see it; the walk
        // would skip it as stationary anyway). Seeded legacy drawBrushSegment
        // strokes (spray / custom, buffered; the eraser, direct) walk the
        // wire points too (see wiredLegacy / wiredEraser below); lastPointRef,
        // the orchestra and the cursor relay stay raw.
        let wirePoint = null;
        const nx = Math.round(point.x * 4) / 4;
        const ny = Math.round(point.y * 4) / 4;
        const prevWirePoint = net ? net.last : null;
        // Pen tilt (Stage 5 reads it): quantized ints, and a lean change of
        // >= 10° survives the dedupe so a twist mid-stroke isn't lost.
        const tiltTx = nativeEvent.pointerType === "pen" ? Math.round(pointerEvent.tiltX || 0) : 0;
        const tiltTy = nativeEvent.pointerType === "pen" ? Math.round(pointerEvent.tiltY || 0) : 0;
        if (
          !prevWirePoint ||
          prevWirePoint.x !== nx ||
          prevWirePoint.y !== ny ||
          Math.abs(prevWirePoint.pressure - point.pressure) >= 0.01 ||
          Math.abs((prevWirePoint.tx || 0) - tiltTx) >= 10 ||
          Math.abs((prevWirePoint.ty || 0) - tiltTy) >= 10
        ) {
          wirePoint = { x: nx, y: ny, pressure: point.pressure };
          // Pen tilt rides the wire as small ints (the Stage-5 tilt dabs
          // read them; dab-less rendering ignores them entirely).
          if (tiltTx !== 0 || tiltTy !== 0) {
            wirePoint.tx = tiltTx;
            wirePoint.ty = tiltTy;
          }
          if (net) {
            net.pending.push(wirePoint);
            net.last = wirePoint;
          }
        }
        // What the painter is fed: the wire object for dab walks, the raw
        // point for legacy segments. Null = deduped, nothing to paint.
        // The SEEDED ERASER is wired too: it paints the exact wire point
        // sequence (quantized, deduped) so the local cut is the op every
        // remote / history replay / cold-frame raster derives, a deduped
        // point paints nothing, because remotes never see it either.
        const wiredEraser = !stroke && net?.settings?.brush === "eraser" && net.settings.seed != null;
        // A buffered stroke of a dab-less brush (Spray, custom) with a seed is
        // wired the same way (fill fix round 4, L1): each segment runs from
        // the PREVIOUS WIRE point to this one (a stroke's first point is a
        // tap on itself) and rolls the stroke seed's dice for the wire point,
        // copy by copy, exactly as opReplay and applyRemoteOp walk the op.
        // Raw points and raw-point dice made the painter's Spray differ from
        // every other screen (~12% of a ring's pixels), and a fill poured
        // into it with them.
        const wiredLegacy = !!stroke && !dabWalk && net?.settings?.seed != null;
        const walkPoint = (dabWalk || wiredEraser || wiredLegacy) ? wirePoint : point;
        if (walkPoint) {
          const activeSymmetry = normalizeSymmetry(net?.settings?.symmetry || "none");
          const symmetricPoints = transformPointBySymmetry(walkPoint, activeSymmetry, CANVAS_WIDTH, CANVAS_HEIGHT);
          const symmetricLastPoints = wiredLegacy
            ? (prevWirePoint ? transformPointBySymmetry(prevWirePoint, activeSymmetry, CANVAS_WIDTH, CANVAS_HEIGHT) : symmetricPoints)
            : transformPointBySymmetry(lastPoint, activeSymmetry, CANVAS_WIDTH, CANVAS_HEIGHT);
          if (stroke?.copies) {
            stroke.copies.forEach((copy, copyIndex) => {
              const copyPoint = symmetricPoints[copyIndex];
              const copyLast = symmetricLastPoints[copyIndex] || copyPoint;
              if (copy.buf.ensure(copyPoint.x, copyPoint.y, stroke.pad).overflow) {
                prepareStrokeCommit(copy.buf, copy.renderer, copy.fx, false); // overflow chunk: no end(), ink bbox restarts
                copy.buf.commit(stroke.layer.canvas.getContext("2d"), stroke.opacity);
                markMixDirty(stroke.layer, copy.buf.bounds());
                stroke.banked = true; // the layer itself now holds part of this stroke
                copy.buf.reset();
                copy.buf.ensure(copyPoint.x, copyPoint.y, stroke.pad);
              }
              if (copy.renderer) {
                copy.renderer.addPoints(copy.buf.getCtx(), [copyPoint], copy.buf.base());
              } else {
                // Wired: every copy rolls the stroke's own seed at its own
                // point, as opReplay's symmetry expansion does.
                drawBrushSegment(copy.buf.getCtx(), copyLast, copyPoint, stroke.drawSettings, pointRand(wiredLegacy ? stroke.seed : stroke.seed + copyIndex, copyPoint.x, copyPoint.y));
              }
            });
          } else if (stroke) {
            if (stroke.buf.ensure(walkPoint.x, walkPoint.y, stroke.pad).overflow) {
              // The stroke outgrew the 2048² buffer cap: bank what we have into
              // the layer and restart the buffer here (a rare, visually-minor
              // opacity seam on giant strokes, intended). Commit passes (wet
              // edge / impasto / grain) run per committed chunk; final = false
              // skips the renderer's end() so the dab walk state
              // (residual/lastPoint) stays alive across the restart, and
              // restarts its ink bbox with the buffer.
              prepareStrokeCommit(stroke.buf, stroke.renderer, stroke.fx, false);
              stroke.buf.commit(stroke.layer.canvas.getContext("2d"), stroke.opacity);
              markMixDirty(stroke.layer, stroke.buf.bounds()); // overflow chunk landed on the layer
              stroke.banked = true;
              stroke.buf.reset();
              stroke.buf.ensure(walkPoint.x, walkPoint.y, stroke.pad);
            }
            if (stroke.renderer) {
              // Stage-2 dab path: the renderer interpolates spaced stamps from
              // its OWN per-stroke lastPoint/residual, feed one point at a time
              // (matching how remote batches are unpacked per point).
              stroke.renderer.addPoints(stroke.buf.getCtx(), [walkPoint], stroke.buf.base());
            } else {
              drawBrushSegment(stroke.buf.getCtx(), wiredLegacy ? symmetricLastPoints[0] : lastPoint, walkPoint, stroke.drawSettings, pointRand(stroke.seed, walkPoint.x, walkPoint.y));
            }
          } else {
            // Seeded eraser: each segment starts at the PREVIOUS WIRE point
            // (the exact from/to the remote replay walks) and rolls the
            // stroke seed's per-point dice, so the local cut is byte-
            // identical to what every remote, history replay and cold-frame
            // raster derives (the #62 wire-point rule, extended to the
            // direct eraser path). A stroke's first wired point starts and
            // ends on itself, the remote's `last || point` tap. The OTHER
            // legacy direct brushes (spray / custom) keep raw points +
            // Math.random: reseeding them would repaint saved history
            // (documented divergence).
            const fromPoints = wiredEraser
              ? (prevWirePoint
                ? transformPointBySymmetry(prevWirePoint, activeSymmetry, CANVAS_WIDTH, CANVAS_HEIGHT)
                : symmetricPoints)
              : symmetricLastPoints;
            symmetricPoints.forEach((copyPoint, copyIndex) => {
              drawBrushSegment(
                context,
                fromPoints[copyIndex] || copyPoint,
                copyPoint,
                settings,
                wiredEraser ? pointRand(net.settings.seed, copyPoint.x, copyPoint.y) : Math.random,
              );
            });
            invalidateMixPrefetch(active); // eraser / spray / custom draw the layer directly
          }
        }
        if (roomOrchestra) {
          orchestraRef.current?.playStroke({
            x: point.x / CANVAS_WIDTH,
            y: point.y / CANVAS_HEIGHT,
            velocity: point.velocity || 0.45,
            pressure: point.pressure,
            brushId: net?.settings?.brush || settings.brush,
            sourceId: "local",
          });
        }
        lastPointRef.current = point;
      }

      // A tentative finger stroke that has moved like a stroke is paint, not
      // the first finger of a pinch: from here on it streams like any other.
      if (net?.tentative && Math.hypot(event.clientX - net.tentative.x, event.clientY - net.tentative.y) >= TOUCH_STROKE_SLOP_PX) {
        net.tentative = null;
      }
      // Stream the buffered points to the room (throttled), so friends see the
      // stroke grow live rather than only on pen-up.
      flushStrokeNet(false);

      // Coalesced, cache-backed display update (W1/W2/W5): at most one
      // below + active + above composite per painted frame.
      scheduleStrokeFrame();
    },
    [flushStrokeNet, getActiveLayer, getPoint, invalidateMixPrefetch, markMixDirty, roomOrchestra, scheduleStrokeFrame],
  );

  // ---- Pointer lifecycle. Branches by tool but shares capture/setup. ----


  const beginInteraction = useCallback(
    (event) => {
      // Pen tip (0) or the stylus eraser end (5) may stroke; barrel / mouse
      // secondary buttons were already routed to a pan drag upstream.
      if (event.button !== undefined && event.button !== 0 && !isEraserPointer(event)) {
        return false;
      }

      if (roomRefusesPaint()) {
        return false;
      }

      const active = getActiveLayer();
      if (!active) {
        return false;
      }

      if (active.locked) {
        setStatus("Layer is locked");
        return false;
      }

      if (!active.visible) {
        setStatus("Layer is hidden");
        return false;
      }

      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        /* capture is best-effort (synthetic / already-released pointer) */
      }
      activePointerRef.current = event.pointerId;
      activePointerTypeRef.current = event.pointerType || null;
      activeCanvasRectRef.current = event.currentTarget.getBoundingClientRect();
      return true;
    },
    [getActiveLayer, roomRefusesPaint],
  );

  // Decide whether to ignore a touch contact for palm rejection / pen priority
  // (W14). The pen always wins: while a pen stroke is live, or for
  // PEN_PRIORITY_MS after any pen activity (contact or hover, a Cintiq and an
  // M2 iPad report the pen in proximity before it lands), touch contacts are
  // ignored, so the resting hand can't paint or pinch. Any touch with a large
  // contact patch is a palm regardless. Mouse and a lone fingertip are never
  // rejected, and fingers come back a moment after the pen is put down.
  const shouldRejectPointer = useCallback((event) => {
    const type = event.pointerType;
    if (type === "pen") {
      lastPenAtRef.current = event.timeStamp || performance.now();
      return false;
    }
    if (type === "touch") {
      if (activePointerRef.current != null && activePointerTypeRef.current === "pen") {
        return true; // a pen stroke is in progress, this is the hand
      }
      const now = event.timeStamp || performance.now();
      if (now - lastPenAtRef.current < PEN_PRIORITY_MS) {
        return true; // pen was just here; ignore resting-hand / second-finger touches
      }
      // Palm heuristic, pen sessions only: a large contact patch while a pen
      // is in use is the drawing hand resting on the glass.
      if (isPalmContact(event, lastPenAtRef.current)) {
        return true;
      }
    }
    return false;
  }, []);

  const startStroke = useCallback(
    (event) => {
      // A pen path inking in slices owns the stroke until it is down: a held
      // finger, a waiting tap or any other press must not take it over.
      if (activePointerRef.current === PEN_PATH_POINTER_ID && event.pointerId !== PEN_PATH_POINTER_ID) {
        return;
      }
      if (shouldRejectPointer(event)) {
        return;
      }
      // Artist-studio watchers: the server drops their ops, so never start a
      // local stroke either, pan/zoom paths return before this point and
      // stay available.
      if (paintGate()) {
        return;
      }
      let settings = settingsRef.current;
      // Stylus eraser end (Wacom / Surface / any pen reporting button 5): erase
      // with whatever is in hand, whatever tool the rail shows. The rail flips
      // to the eraser for the stroke so the UI agrees with the pen, and
      // finishStroke / abortActiveStroke put the previous tool back at pen-up.
      if (
        settings &&
        isEraserPointer(event) &&
        !roomFingerPaintRef.current &&
        !(settings.tool === "brush" && settings.brush === "eraser")
      ) {
        penEraserOverrideRef.current = { tool: settings.tool, brush: settings.brush };
        settings = { ...settings, tool: "brush", brush: "eraser" };
        settingsRef.current = settings;
        handToolRef.current = false;
        setHandTool(false);
        setSelectedTool("brush");
        setSelectedBrush("eraser");
      }
      const tool = settings?.tool || "brush";

      // Ink-only rooms: the settings effect already forces the brush tool,
      // but never let a stale fill/text/shape tool past the draw hot path -
      // those ops are refused by the room and would diverge locally.
      if (inkOnlyRef.current && tool !== "brush") {
        return;
      }
      // Fill is a single click: commit immediately, no drag.
      if (tool === "fill") {
        if (event.button !== undefined && event.button !== 0) {
          return;
        }
        const active = getActiveLayer();
        if (!active) {
          return;
        }
        if (active.locked || !active.visible) {
          setStatus(active.locked ? "Layer is locked" : "Layer is hidden");
          return;
        }
        // A locked room or a finished story page refuses a guest's fill like
        // any other paint (the room would drop the op).
        if (roomRefusesPaint()) {
          return;
        }
        // Public rooms are brush-only: the Tool section is hidden there and the
        // server refuses fills, so a tool left over from before the room's
        // audience arrived must not fill this screen alone.
        if (roomAudienceRef.current === "kid_safe") {
          return;
        }
        // A Messy Bots round takes its mess out when it ends, which would
        // change what a fill made now covers: the room refuses fills meanwhile.
        if (roomBotsRef.current?.blockFill?.()) {
          return;
        }
        event.preventDefault();
        activeCanvasRectRef.current = event.currentTarget.getBoundingClientRect();
        const point = getPoint(event.nativeEvent);
        activeCanvasRectRef.current = null;
        // The fill is shared with the room as one op (utils/fill.js), and this
        // screen fills with exactly the op's numbers, so every peer, late
        // joiner and replay floods the same pixels from the same point.
        const fillOp = normalizeFillOp({
          kind: "fill",
          v: FILL_OP_VERSION,
          x: point.x,
          y: point.y,
          color: settings.color,
          opacity: settings.opacity,
          tolerance: FILL_TOLERANCE,
          // Placeholders until the fill below says what it covered.
          box: [0, 0, CANVAS_WIDTH, CANVAS_HEIGHT],
          n: 1,
        });
        if (!fillOp) {
          return; // off the page, or a colour a fill cannot use
        }
        // The room keeps a budget of fills per painter; this one is a little
        // stricter, so a fill shown here is never one the room then drops.
        const budget = fillBudgetRef.current || (fillBudgetRef.current = createFillBudget(FILL_RATE_STUDIO));
        if (!budget.ready()) {
          showToast("🪣 That's a lot of fills at once! Wait a moment, then tap again.");
          return;
        }
        const pushed = pushHistory();
        const box = floodFill(active.canvas, fillOp.x, fillOp.y, fillOp.color, {
          tolerance: fillOp.tolerance,
          opacity: fillOp.opacity,
          keepMask: true,
        });
        if (box) {
          budget.spend();
          // The op carries the box this fill covered and how many pixels: every
          // peer and replay clips its flood to that box (an outline that later
          // goes can never let it flood the page) and the bots know its area.
          fillOp.box = [box.x0, box.y0, box.w, box.h];
          fillOp.n = box.n;
          // ...and how many of them lie on the box's edges: a replay that spills
          // past both numbers (the outline is gone) paints nothing (utils/fill.js).
          fillOp.e = box.edge;
          // A recolour: exactly the pixels of the last fill on this layer (the
          // mask says so), so a replay can fill them once, in the last colour.
          const lastFill = lastFillRef.current;
          if (
            lastFill
            && lastFill.canvas === active.canvas
            && lastFill.n === box.n
            && lastFill.box.every((value, index) => value === fillOp.box[index])
            && fillMaskCovers(box, lastFill.result)
          ) {
            fillOp.chain = 1;
          }
          lastFillRef.current = { canvas: active.canvas, box: fillOp.box, n: box.n, result: box };
          // A marked write on layer 0 (utils/mixMap.js): its box goes on the
          // wet-mix dirty list, as on every peer that applies the op.
          markMixDirty(active, box);
          if (roomAnimationRef.current || activeFrameIndexRef.current === 0) {
            if (roomAnimationRef.current) {
              fillOp.frameId = framesRef.current[activeFrameIndexRef.current]?.id;
            }
            fillOp.ref = (fillRefSeqRef.current = (fillRefSeqRef.current + 1) % 0x7fffffff);
            mpRef.current?.sendOp(fillOp); // relayOp adds the active layer's id
            const now = Date.now();
            sentFillsRef.current = sentFillsRef.current.filter((sent) => now - sent.at < 20000).slice(-15);
            sentFillsRef.current.push({
              ref: fillOp.ref,
              entry: historyRef.current[historyRef.current.length - 1] || null,
              pushed,
              op: { ...fillOp },
              layerId: active.id,
              at: now,
            });
          }
          renderDisplay();
          refreshActiveThumbnail();
          recordReplay(true);
          markChanged("Filled");
        } else {
          // Nothing changed (the tapped pixel already has this colour): take
          // the undo step back, with whatever the push displaced.
          historyRef.current.pop();
          if (pushed.dropped) {
            historyRef.current.unshift(pushed.dropped);
          }
          redoRef.current = pushed.redo;
          updateHistoryCounts();
        }
        return;
      }

      // Text is placed via a prompt at the click point.
      if (tool === "text") {
        if (event.button !== undefined && event.button !== 0) {
          return;
        }
        const active = getActiveLayer();
        if (!active) {
          return;
        }
        if (active.locked || !active.visible) {
          setStatus(active.locked ? "Layer is locked" : "Layer is hidden");
          return;
        }
        // A locked room or a finished story page refuses a guest's text too.
        if (roomRefusesPaint()) {
          return;
        }
        event.preventDefault();
        activeCanvasRectRef.current = event.currentTarget.getBoundingClientRect();
        const point = getPoint(event.nativeEvent);
        activeCanvasRectRef.current = null;
        const text = window.prompt("Enter text:");
        if (text) {
          pushHistory();
          drawText(active.canvas.getContext("2d"), point, text, {
            color: settings.color,
            opacity: settings.opacity,
            fontSize: settings.textSize,
          });
          invalidateMixPrefetch(active); // direct, unmarked layer write
          if (roomAnimationRef.current || activeFrameIndexRef.current === 0) {
            const textOp = {
              kind: "text",
              point: { x: point.x, y: point.y },
              text,
              opts: { color: settings.color, opacity: settings.opacity, fontSize: settings.textSize },
            };
            if (roomAnimationRef.current) {
              textOp.frameId = framesRef.current[activeFrameIndexRef.current]?.id;
            }
            mpRef.current?.sendOp(textOp);
          }
          renderDisplay();
          refreshActiveThumbnail();
          recordReplay(true);
          markChanged("Text added");
        }
        return;
      }

      if (!beginInteraction(event)) {
        return;
      }

      if (tool === "rect" || tool === "ellipse" || tool === "line") {
        shapeStartRef.current = getPoint(event.nativeEvent);
        shapeClientRef.current = { x: event.clientX, y: event.clientY };
        shapeToolRef.current = tool;
        return;
      }

      // Default: brush / eraser stroke. Pre-render the static below/above
      // composite ONCE here so each move only blits 3 layers (W1/W2).
      // Safety net: if a dropped pointerup ever orphaned a stroke buffer,
      // commit it before opening a new one (no-op in the normal flow).
      commitLocalStroke();
      // Smudge is private-room only EXCEPT the finger-paint room, where smearing
      // is the toy. The picker ghosts it in other kid_safe rooms; this fallback
      // guards restored drafts / audience races, without the fingerPaint
      // exception it would silently turn FINGERS smudge into a colored marker.
      const smudgeBlocked = roomAudienceRef.current === "kid_safe" && !roomFingerPaintRef.current;
      const brushId = (settings.brush === "smudge" || settings.brush === "goo") && smudgeBlocked ? "marker" : settings.brush;
      if (roomAudienceRef.current === "kid_safe" && settings.dab?.shape === "stamp") {
        setStatus("Imported brushes work in private rooms");
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        activePointerRef.current = null;
        activeCanvasRectRef.current = null;
        return;
      }
      const authoringDab = settings.v >= 3 && settings.dab
        ? { version: 3, dab: settings.dab }
        : brushId === "eraser" || brushId === "smudge" || brushId === "goo" ? null : getAuthoringDab(brushId);
      const dab = authoringDab?.dab || null;
      if (dab?.shape === "stamp" && !isBrushStampReady(dab)) {
        setStatus("Brush tip is still loading");
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        activePointerRef.current = null;
        activeCanvasRectRef.current = null;
        return;
      }
      // Velocity-pressure synthesis (#63) starts fresh on every stroke.
      resetVelocityPressure(velocityRef.current);
      lastPointRef.current = getPoint(event.nativeEvent);
      // Smudge + goo edit LAYER 0 even when another layer is active, snapshot
      // the full stack in that case so undo restores the right layer's pixels.
      const undoDisplaced = pushHistory((brushId === "smudge" || brushId === "goo") && activeLayerIdRef.current !== layersRef.current[0]?.id ? "full" : "active");
      buildCompositeCache();
      // Per-stroke randomness seed: rides the wire so every client renders the
      // exact same jitter/scatter for this stroke (see pointRand in brushes).
      const seed = Math.floor(Math.random() * 2 ** 31);
      // Stage-2 routing: brushes with dab params mark their ops settings.v = 2
      // (rides the wire), so every consumer, local, live remote, spectator,
      // history replay, picks the makeStrokeRenderer path for this stroke.
      // Spray/eraser/anything without dab params stays legacy, and legacy
      // history ops (no v) replay pixel-stable forever. (Smudge is routed BY
      // BRUSH ID in every consumer, not via the dab table.)
      const netSettings = {
        brush: brushId,
        color: settings.color,
        size: settings.size,
        opacity: settings.opacity,
        variation: settings.variation,
        seed,
      };
      // Pressure mode rides the op only when it differs from the default
      // (size on, opacity off), so ordinary strokes stay as small as before
      // and every peer / replay lays the same taper and flow.
      if (settings.pressureSize === false) {
        netSettings.pressureSize = false;
      }
      if (settings.pressureOpacity === true) {
        netSettings.pressureOpacity = true;
      }
      const strokeSymmetry = brushId === "smudge" || brushId === "goo"
        ? normalizeSymmetry("none")
        : normalizeSymmetry(roomSymmetryRef.current);
      if (strokeSymmetry.copies > 1) {
        netSettings.symmetry = strokeSymmetry;
      }
      // Smudge's Strength (per-dab blend alpha) rides the wire so the local
      // renderer honors the slider AND every remote/replay/spectator client
      // smears with the identical alpha, deterministic parity. Only smudge
      // reads it, so we don't bloat every other brush's op.
      if (brushId === "smudge") {
        netSettings.opacity = 1; // Strength IS smudge's strength, the opacity slider is hidden for it
        netSettings.strength = settings.strength;
        // Stage 4: v:3 + the Smudge | Blend mode ride the wire too, read
        // through the engine's one normalizer (anything but "blend" is
        // "drag"). Every consumer, this walker included, builds its
        // renderer from these settings, and ops without v keep the legacy
        // square renderer everywhere, so old history never repaints.
        netSettings.v = 3;
        netSettings.smudgeMode = normalizeSmudgeSettings({ v: 3, smudgeMode: settings.smudgeMode }).mode;
      }
      if (brushId === "goo") {
        netSettings.opacity = 1; // Gooeyness IS goo's strength, the opacity slider is hidden for it
        netSettings.gooiness = settings.gooiness;
        // Stage 6: v:3 + gooiness ride the wire, read through the engine's
        // one normalizer, so every consumer lays the identical goo.
        netSettings.v = 3;
      }
      if (authoringDab) {
        netSettings.v = authoringDab.version;
        if (authoringDab.version >= 3) {
          netSettings.dab = authoringDab.dab;
        }
        // The room's wet state is captured INTO the op at pen-down: replay
        // stays deterministic no matter how the toggle flips later. Fun brush
        // mode is always wet, captured the same way (the mode itself is NOT
        // in the op, only its consequence: wetness).
        if (roomWetRef.current || roomBrushModeRef.current === "fun") {
          netSettings.wet = true;
        }
      }
      // Open an outgoing network stroke so each painted point streams to friends.
      const net = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        settings: netSettings,
        pending: [],
        lastSent: 0,
        sentSettings: false,
        last: null, // last appended net point (wire-level dedupe)
        undo: undoDisplaced,
        // A finger may be the first of a pinch: its stroke shows here at once
        // but reaches nobody until it moves like a stroke (drawBrushFromEvent)
        // or the pinch window passes (below). A second finger before that
        // wipes it (discardTouchStroke). Pen-up sends it in any case.
        tentative: event.pointerType === "touch" ? { x: event.clientX, y: event.clientY } : null,
      };
      strokeNetRef.current = net;
      if (net.tentative) {
        window.setTimeout(() => {
          if (strokeNetRef.current === net && net.tentative) {
            net.tentative = null;
            flushStrokeNet(false);
          }
        }, TOUCH_PINCH_WINDOW_MS);
      }
      // Stage-1 buffered stroke (#62) for everything but the eraser. A
      // buffered eraser preview would appear to punch holes through LOWER
      // layers mid-stroke, so erasing keeps the direct destination-out path.
      // Smudge (Stage 4) buffers like every brush but samples AND commits
      // LAYER 0 whatever layer is active: ops carry no layer, every peer
      // replays smudge against layer 0, and a smudge that sampled a
      // different layer than its peers would smear different paint. (Its
      // preview draws above the active layer; paint on higher layers over
      // the smear pops under it at pen-up, the documented multi-layer
      // divergence class, see makeStrokeEntryCore.)
      if (brushId !== "eraser") {
        // ONE shared entry core (buffer / dab renderer / commit passes / pad /
        // opacity / commit composite), the same builder applyRemoteOp and
        // opReplay start from, so nothing about this stroke is decided
        // differently on the local side. Symmetry: one core per copy (each
        // copy has its own buffer + walk state); the shared fields ride on
        // the stroke.
        const layer0 = layersRef.current[0];
        const core = makeStrokeEntryCore(netSettings, sampleMix, { smudgeSource: (brushId === "smudge" || brushId === "goo") && layer0 ? layer0.canvas : null });
        if (!core) {
          // A v3 dab that can't normalize draws nowhere (remotes drop it too).
          setStatus("That brush can't be used here");
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          activePointerRef.current = null;
          activeCanvasRectRef.current = null;
          strokeNetRef.current = null;
          return;
        }
        const sharedStroke = {
          layer: brushId === "smudge" || brushId === "goo" ? layer0 : getActiveLayer(),
          settings: netSettings,
          seed,
          drawSettings: core.drawSettings,
          opacity: core.opacity,
          composite: core.composite,
          pad: core.pad,
        };
        localStrokeRef.current = strokeSymmetry.copies > 1
          ? {
            ...sharedStroke,
            copies: [core, ...Array.from({ length: strokeSymmetry.copies - 1 }, () => makeStrokeEntryCore(netSettings, sampleMix))],
          }
          : { ...sharedStroke, ...core };
      } else {
        localStrokeRef.current = null;
      }
      drawBrushFromEvent(event);
      // Flag the draft dirty WITHOUT the setStatus re-render markChanged does -
      // a full component render mid-pointerdown stalls the first stroke frames.
      // finishStroke's markChanged("Stroke saved") covers the status update.
      dirtyRef.current = true;
    },
    [beginInteraction, buildCompositeCache, commitLocalStroke, drawBrushFromEvent, flushStrokeNet, getActiveLayer, getPoint, invalidateMixPrefetch, markChanged, markMixDirty, paintGate, pushHistory, recordReplay, refreshActiveThumbnail, renderDisplay, roomRefusesPaint, sampleMix, shouldRejectPointer, showToast, updateHistoryCounts],
  );

  const continueStroke = useCallback(
    (event) => {
      // Relay a live cursor even while not painting (hover presence).
      sendCursorThrottled(event);

      if (activePointerRef.current !== event.pointerId) {
        return;
      }

      event.preventDefault();

      // A shape drag owns its moves until it ends, whatever tool a shortcut
      // key selects meanwhile. Preview on the overlay so the layer stays clean.
      if (shapeStartRef.current) {
        shapeClientRef.current = { x: event.clientX, y: event.clientY };
        paintShapePreview();
        return;
      }
      const tool = settingsRef.current?.tool || "brush";
      if (tool === "rect" || tool === "ellipse" || tool === "line") {
        return; // a shape tool picked in the middle of a brush stroke: nothing to draw
      }

      drawBrushFromEvent(event);
    },
    [drawBrushFromEvent, paintShapePreview, sendCursorThrottled],
  );

  // Pen-up after an eraser-end stroke: hand the rail back the tool it showed
  // before the stylus was flipped (see startStroke).
  const restorePenEraserOverride = useCallback(() => {
    const prev = penEraserOverrideRef.current;
    if (!prev) {
      return;
    }
    penEraserOverrideRef.current = null;
    setSelectedTool(prev.tool);
    setSelectedBrush(prev.brush);
  }, []);

  const finishStroke = useCallback(
    (event) => {
      if (activePointerRef.current !== event.pointerId) {
        return;
      }

      event.preventDefault();
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        /* pointer already inactive (interrupted pen sequence), never strand the stroke */
      }

      // A plain tap with Line, Rectangle or Ellipse: no pixels, no undo step,
      // no op, and nothing for the replay, Drops or the streak to count.
      let paintedNothing = false;
      if (shapeStartRef.current) {
        const tool = shapeToolRef.current;
        const start = shapeStartRef.current;
        const active = getActiveLayer();
        const end = start && active ? getPoint(event.nativeEvent) : null;
        if (end && isZeroLengthShape(start, end, viewRef.current.scale, activePointerTypeRef.current)) {
          paintedNothing = true;
        } else if (start && active) {
          pushHistory();
          // The room's symmetry travels in the op's opts (like a draw op's
          // settings), so peers, late joiners and every replay draw the copies.
          const shapeOpts = shapeOptsFor(settingsRef.current, roomSymmetryRef.current);
          drawShapeSymmetric(active.canvas.getContext("2d"), tool, start, end, shapeOpts, CANVAS_WIDTH, CANVAS_HEIGHT);
          invalidateMixPrefetch(active); // direct, unmarked layer write
          if (roomAnimationRef.current || activeFrameIndexRef.current === 0) {
            const shapeOp = {
              kind: "shape",
              tool,
              start: { x: start.x, y: start.y },
              end: { x: end.x, y: end.y },
              opts: shapeOpts,
            };
            if (roomAnimationRef.current) {
              shapeOp.frameId = framesRef.current[activeFrameIndexRef.current]?.id;
            }
            mpRef.current?.sendOp(shapeOp);
          }
          renderDisplay();
          markChanged("Shape added");
        }
        shapeStartRef.current = null;
        shapeClientRef.current = null;
        clearShapePreview();
      } else {
        // Brush/eraser: push the tail of the stroke (+ the end marker peers
        // commit on) to the room, land the buffered stroke on its layer ONCE
        // at the stroke's opacity (#62, a single pen-down/up tap commits its
        // one dab here too), then flush any pending per-move composite and do
        // one full recomposite (this also invalidates the per-stroke caches).
        flushStrokeNet(true);
        strokeNetRef.current = null;
        commitLocalStroke();
        flushStrokeFrame();
        renderDisplay();
        markChanged("Stroke saved");
      }

      // The tool can change under a held pointer (a keyboard shortcut mid-drag):
      // never leave a half-dragged shape or its preview behind.
      if (shapeStartRef.current) {
        shapeStartRef.current = null;
        shapeClientRef.current = null;
        clearShapePreview();
      }
      activePointerRef.current = null;
      activePointerTypeRef.current = null;
      activeCanvasRectRef.current = null;
      lastPointRef.current = null;
      activeStrokeLayerIdRef.current = null;
      invalidateCompositeCache();
      updateHistoryCounts();
      refreshActiveThumbnail();
      restorePenEraserOverride();
      if (paintedNothing) {
        return;
      }
      // Stroke-batch end: mark the recorder dirty so a timed keyframe is taken.
      recordReplay(false);
      // Play-money reward: a finished stroke earns a Drop (throttled internally).
      earnPaintDropsRef.current?.();
      // Drawing streak: the first real stroke of the day ticks it (day-guarded).
      bumpStreakRef.current?.();
    },
    [clearShapePreview, commitLocalStroke, flushStrokeFrame, flushStrokeNet, getActiveLayer, getPoint, invalidateCompositeCache, invalidateMixPrefetch, markChanged, pushHistory, recordReplay, refreshActiveThumbnail, renderDisplay, restorePenEraserOverride, updateHistoryCounts],
  );

  // ---- Pointer routing: draw vs. pan/zoom ----------------------------------
  // One finger / mouse draws (unless the hand tool is on); two fingers pan and
  // pinch-zoom; the wheel zooms about the cursor. We track every active pointer
  // so a second finger can take over a stroke as a gesture.

  const abortActiveStroke = useCallback(() => {
    if (activePointerRef.current != null) {
      // Release the first finger's capture so it doesn't stay captured for the
      // rest of the pinch (which would suppress its later events / leak state).
      try {
        overlayCanvasRef.current?.releasePointerCapture?.(activePointerRef.current);
      } catch {
        /* already released */
      }
      flushStrokeFrame();
      // Termination path: keep what was painted so far (legacy parity, the
      // direct path had already inked the layer). Send the end marker so
      // peers commit their copy, then land the local buffer.
      flushStrokeNet(true);
      strokeNetRef.current = null;
      commitLocalStroke();
      // A shape / line that was mid-drag is dropped with its preview: pen-up
      // for this pointer is ignored from here on, so it could never commit.
      if (shapeStartRef.current) {
        shapeStartRef.current = null;
        shapeClientRef.current = null;
        clearShapePreview();
      }
      activePointerRef.current = null;
      activePointerTypeRef.current = null;
      lastPointRef.current = null;
      activeStrokeLayerIdRef.current = null;
      invalidateCompositeCache();
      renderDisplay();
      restorePenEraserOverride();
    }
  }, [clearShapePreview, commitLocalStroke, flushStrokeFrame, flushStrokeNet, invalidateCompositeCache, renderDisplay, restorePenEraserOverride]);

  // ---- Brush-size preview ring --------------------------------------------
  // A hollow circle sized to the brush (brushSize x current zoom) + tinted with
  // the color, so you can see how big/what color the paint will be BEFORE you
  // commit. Follows the pointer on hover (desktop) and under the finger while
  // drawing (touch); also flashed at canvas center when the size/brush changes.
  // Positioned by direct style mutation (no React state) to stay off the draw
  // hot path. Hidden for non-painting tools and while panning/pinching.
  const hideBrushCursor = () => {
    brushCursorRef.current?.classList.remove("is-visible");
  };

  // Stamp one dab of the current brush into the ring's canvas at the ring's
  // on-screen size. Called ONLY when brush / color / size / zoom change (see
  // the signature check in updateBrushCursor), never per pointer move.
  const renderBrushTip = (d) => {
    const tip = brushTipCanvasRef.current;
    if (!tip) {
      return;
    }
    const extent = brushTipExtent(selectedBrush, selectedTool);
    const box = Math.ceil(d * extent) + 8; // slack for glow halos + flecks
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.ceil(box * dpr);
    if (tip.width !== px || tip.height !== px) {
      tip.width = px;
      tip.height = px;
    }
    tip.style.width = `${box}px`;
    tip.style.height = `${box}px`;
    // Centered on the ring (50% = the ring's padding box, inside its border).
    tip.style.left = `calc(50% - ${box / 2}px)`;
    tip.style.top = `calc(50% - ${box / 2}px)`;
    // Translucent tip: the engine stamps the dab at its own flow alpha, the
    // element's opacity keeps the paint underneath readable.
    tip.style.opacity = String(BRUSH_TIP_ALPHA);
    const ctx = tip.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box, box);
    drawBrushTip(ctx, { brush: selectedBrush, tool: selectedTool, size: d, color: selectedColor, box, smudgeMode });
  };

  const updateBrushCursor = (clientX, clientY) => {
    const ring = brushCursorRef.current;
    const canvas = overlayCanvasRef.current;
    if (!ring || !canvas) {
      return;
    }
    // Artist-studio watchers get no brush ring, there is no brush in hand.
    if (!canPaintRef.current) {
      hideBrushCursor();
      return;
    }
    if (handToolRef.current || selectedTool === "fill" || selectedTool === "text" || (penModeRef.current && selectedTool === "brush")) {
      hideBrushCursor();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scale = viewRef.current.scale || 1;
    const d = Math.max(8, Math.min(brushSize * scale, Math.min(rect.width, rect.height)));
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
    ring.style.setProperty("--bc-color", selectedColor);
    // data-brush picks the ring style (eraser = dashed; shape tools = plain
    // ring); the tip canvas inside shows the brush's actual dab shape.
    const brushKey = selectedTool === "brush" ? selectedBrush : "shape";
    ring.dataset.brush = brushKey;
    // Re-stamp the tip only when what it shows has changed; a plain pointer
    // move just translates the ring (the draw hot path stays clean). The
    // smudge tip differs per mode (streak vs soft pad), so the mode is part
    // of the signature for that brush only.
    const sig = `${brushKey}|${selectedColor}|${Math.round(d * 4)}|${brushKey === "smudge" ? smudgeMode : ""}`;
    if (sig !== brushTipSigRef.current) {
      brushTipSigRef.current = sig;
      renderBrushTip(d);
    }
    ring.style.transform = `translate(${clientX - rect.left - d / 2}px, ${clientY - rect.top - d / 2}px)`;
    ring.classList.add("is-visible");
    if (brushCursorHideRef.current) {
      window.clearTimeout(brushCursorHideRef.current);
      brushCursorHideRef.current = null;
    }
  };

  brushRingRefreshRef.current = updateBrushCursor;

  // Flash the ring at the canvas center for a moment, the "before you paint"
  // size preview that works even on touch (no hover). Re-armed on size changes.
  // If a mouse/pen is hovering the canvas, the ring is resized under the
  // pointer instead (and stays put), the cursor must never jump away from
  // where the user is holding it.
  const flashBrushCursor = () => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) {
      return;
    }
    const hover = brushHoverPointRef.current;
    if (hover) {
      updateBrushCursor(hover.x, hover.y);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    // Upper-center, so the mobile tools drawer (bottom sheet) doesn't cover it
    // while the size slider is being dragged.
    updateBrushCursor(rect.left + rect.width / 2, rect.top + rect.height * 0.22);
    if (brushCursorHideRef.current) {
      window.clearTimeout(brushCursorHideRef.current);
    }
    brushCursorHideRef.current = window.setTimeout(() => {
      hideBrushCursor();
      brushCursorHideRef.current = null;
    }, 900);
  };

  const handleCanvasPointerLeave = (event) => {
    // Mouse left the canvas → drop the hover ring. (Touch has no hover-leave.)
    if (event.pointerType !== "touch") {
      brushHoverPointRef.current = null;
      hideBrushCursor();
      // …and the pen path's hover: highlight, label, rubber band, cursor.
      const pen = penRef.current;
      if (!pen.drag) {
        pen.hover = { type: "none" };
        pen.hoverClient = null;
        setPenHoverAttr(event.currentTarget, null);
        pen.dirty = true;
      }
    }
  };

  // ---- Palm rejection: the held touch --------------------------------------
  // React's synthetic event is only valid during dispatch, and a native
  // pointer event's getCoalescedEvents() empties once it has been dispatched,
  // so a touch that is put on hold is snapshotted into a plain object carrying
  // everything startStroke / continueStroke / finishStroke read.
  const copyPointer = (e) => ({
    pointerId: e.pointerId,
    pointerType: e.pointerType,
    clientX: e.clientX,
    clientY: e.clientY,
    pressure: e.pressure,
    tiltX: e.tiltX,
    tiltY: e.tiltY,
    timeStamp: e.timeStamp,
  });
  const snapshotPointerEvent = (event) => {
    const native = event.nativeEvent;
    const coalesced =
      typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents().map(copyPointer) : [];
    return {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button,
      buttons: event.buttons,
      pressure: event.pressure,
      width: event.width,
      height: event.height,
      timeStamp: event.timeStamp,
      currentTarget: event.currentTarget,
      nativeEvent: { ...copyPointer(native), getCoalescedEvents: () => coalesced },
      preventDefault() {},
    };
  };

  // Fill and Text act on a single click. On touch they wait for the finger to
  // lift (idleTouchRef), so a second finger landing first makes a pinch
  // instead of a second fill or a text prompt.
  const tapToolSelected = () => {
    const tool = settingsRef.current?.tool;
    return tool === "fill" || tool === "text";
  };

  const cancelHeldTouch = () => {
    const held = heldTouchRef.current;
    if (!held) {
      return false;
    }
    heldTouchRef.current = null;
    window.clearTimeout(held.timer);
    return true;
  };

  // The hold expired (or a quick flick lifted): start the stroke from the
  // snapshot and replay every move that arrived meanwhile, so the line the
  // finger drew is complete, just late by the hold. `up` closes it too.
  const releaseHeldTouch = (up = null) => {
    const held = heldTouchRef.current;
    if (!held) {
      return;
    }
    heldTouchRef.current = null;
    window.clearTimeout(held.timer);
    if (!up && tapToolSelected()) {
      // A Fill or Text tap still waits for its lift, like any finger tap.
      idleTouchRef.current = { pointerId: held.pointerId, tap: held.down };
      return;
    }
    updateBrushCursor(held.down.clientX, held.down.clientY);
    startStroke(held.down);
    for (const move of held.moves) {
      updateBrushCursor(move.clientX, move.clientY);
      continueStroke(move);
    }
    if (up) {
      hideBrushCursor();
      finishStroke(up);
    } else if (activePointerRef.current !== held.pointerId) {
      idleTouchRef.current = { pointerId: held.pointerId, tap: null }; // refused: still a pinch candidate
    }
  };

  const holdTouch = (event) => {
    cancelHeldTouch();
    heldTouchRef.current = {
      pointerId: event.pointerId,
      down: snapshotPointerEvent(event),
      moves: [],
      timer: window.setTimeout(() => releaseHeldTouch(), TOUCH_HOLD_MS),
    };
  };

  // A FINGER stroke that was not paint after all: a pen landed (the finger is
  // the hand), or a second finger made it the start of a pinch. Drop it
  // instead of committing it: the buffer is thrown away, and the undo entry
  // it pushed is popped with the redo steps and oldest entry that push had
  // displaced put back, so nothing of it is left behind. A stroke still
  // tentative (startStroke) never reached the room. One that already streamed
  // gets its end marker (peers keep the fragment, there is no retraction op).
  const discardTouchStroke = () => {
    if (activePointerRef.current == null || activePointerTypeRef.current !== "touch") {
      return false;
    }
    try {
      overlayCanvasRef.current?.releasePointerCapture?.(activePointerRef.current);
    } catch {
      /* already released */
    }
    if (shapeStartRef.current) {
      // The finger was dragging a shape. Nothing is on the layer or in the
      // undo stack yet (shapes commit at lift), so drop the drag and its
      // preview and leave the undo history alone.
      shapeStartRef.current = null;
      shapeClientRef.current = null;
      clearShapePreview();
      activePointerRef.current = null;
      activePointerTypeRef.current = null;
      activeCanvasRectRef.current = null;
      return true;
    }
    flushStrokeFrame();
    const net = strokeNetRef.current;
    if (net?.sentSettings) {
      flushStrokeNet(true);
    }
    strokeNetRef.current = null;
    const stroke = localStrokeRef.current;
    localStrokeRef.current = null;
    // Only the eraser (no buffer) and a stroke big enough to bank an overflow
    // chunk have put pixels on the layer itself; any other stroke lives in
    // its buffer until pen-up, so the layer is untouched.
    const inkedLayer = !stroke || stroke.banked;
    if (stroke?.copies) {
      for (const copy of stroke.copies) {
        copy.buf.dispose();
      }
    } else if (stroke) {
      stroke.buf.dispose();
    }
    activePointerRef.current = null;
    activePointerTypeRef.current = null;
    activeCanvasRectRef.current = null;
    lastPointRef.current = null;
    activeStrokeLayerIdRef.current = null;
    restorePenEraserOverride();
    const previous = historyRef.current.pop();
    if (net?.undo) {
      if (net.undo.dropped) {
        historyRef.current.unshift(net.undo.dropped);
      }
      redoRef.current = net.undo.redo;
    }
    if (previous && inkedLayer) {
      // The stroke's own undo snapshot puts the layer back as it was.
      applySnapshot(previous);
    } else {
      invalidateCompositeCache();
      renderDisplay();
    }
    updateHistoryCounts();
    return true;
  };

  // Say once, the first time a palm is actually caught, where the stronger
  // setting lives.
  const notePalmCaught = () => {
    if (inputPrefsRef.current.palmTipShown) {
      return;
    }
    updateInputPrefs({ palmTipShown: true });
    showToast("✋ Ignored a palm touch. Tools ▸ Hand & pen ▸ Pen only keeps fingers from painting.");
  };

  // "Pen only" only means something on a device that has shown us a pen. A
  // kid who taps it on an iPad with no stylus must not end up with a canvas
  // their fingers can't paint on, so without a pen it reads as "Draw too".
  const penOnlyTouch = () => inputPrefsRef.current.touch === "pen" && inputPrefsRef.current.penSeen;

  // First pen contact or hover on this device: remember it, unlock the pen
  // settings (Pressure, Fingers: Pen only) that stay hidden for finger
  // painters, and say where they are. Fires once per device.
  const penSeenNotedRef = useRef(false);
  const notePenSeen = () => {
    if (penSeenNotedRef.current || inputPrefsRef.current.penSeen) {
      return;
    }
    penSeenNotedRef.current = true;
    updateInputPrefs({ penSeen: true });
    showToast("✏️ Pen found! Pressure and Pen-only settings are now in Tools ▸ Hand & pen.");
  };

  // ---- Pen path tool ---------------------------------------------------------
  // An editable Bezier guide. Click places a sharp point, press-and-drag pulls
  // a smooth one, Shift keeps straight angles. Points and handles can be
  // dragged (Alt breaks a smooth point's handles, Alt-click switches a point
  // between sharp and smooth), a click on the line adds a point there, and a
  // click on the first point closes the shape and keeps it editable. Done, a
  // double-click or Enter inks it with the current brush; Esc or Cancel
  // throws it away; Undo steps back the last path change.
  // The path itself never touches a layer or the wire: inking replays sampled
  // points through startStroke / continueStroke / finishStroke, in short
  // slices that are tasks of their own (so a long path never freezes the
  // page), so it is an ordinary brush stroke to undo, peers, replay and room
  // rules.
  const penToolLive = () =>
    penModeRef.current && canPaintRef.current && (settingsRef.current?.tool || "brush") === "brush";

  const penWorldPoint = (event) => {
    const rect = displayCanvasRef.current.getBoundingClientRect();
    return screenToWorld(viewRef.current, event.clientX - rect.left, event.clientY - rect.top);
  };

  // The pointer in canvas CSS px (the space penEdit's hit test works in).
  const penScreenPoint = (event) => {
    const rect = displayCanvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const penToScreen = (x, y) => worldToScreen(viewRef.current, x, y);

  // Where the canvas history stands: a note is valid while both tops are
  // still these same objects.
  const penHistoryMark = () => ({
    historyTop: historyRef.current[historyRef.current.length - 1],
    redoTop: redoRef.current[redoRef.current.length - 1],
  });
  const penMemoValid = (memo) =>
    Boolean(memo) &&
    historyRef.current[historyRef.current.length - 1] === memo.historyTop &&
    redoRef.current[redoRef.current.length - 1] === memo.redoTop;
  // Would Undo use the note now? A thrown-away path anywhere; an inked line
  // only in a drawing that never leaves the device, with pen mode on.
  const penMemoUsable = () => {
    const memo = penMemoRef.current;
    if (!penMemoValid(memo)) {
      return false;
    }
    return memo.kind === "cancelled" || (memo.kind === "inked" && initialLocal && penModeRef.current);
  };
  const penPathCopy = (pen) => ({ nodes: pen.nodes.map((node) => ({ ...node })), closed: pen.closed });

  // A reopened line can come back only while its undo is still on top of the
  // redo stack. Anything that pushes history (a layer action, Clear, an
  // import, a coloring page, a draft restore) or swaps the stack (a frame
  // switch) takes that away: say so, and keep the path as an ordinary one.
  const penReEditLost = () => {
    const pen = penRef.current;
    if (!pen.reEdit || pen.inking || redoRef.current[redoRef.current.length - 1] === pen.reEdit.redoTop) {
      return false;
    }
    pen.reEdit = null;
    showToast("The old line can't come back now. Done inks this path.");
    return true;
  };

  const penTouched = () => {
    const pen = penRef.current;
    pen.dirty = true;
    penReEditLost();
    const chosen = pen.selected != null ? pen.nodes[pen.selected] : null;
    const next = {
      count: pen.nodes.length,
      chosenKind: chosen ? chosen.kind : null,
      closed: pen.closed,
      reEdit: Boolean(pen.reEdit),
      canUndo: pen.past.length > 0,
      canRedo: pen.future.length > 0,
      memo: penMemoUsable() ? penMemoRef.current.kind : false,
      curved: pen.curved,
      inking: Boolean(pen.inking),
    };
    setPenUi((prev) => (Object.keys(next).every((key) => prev[key] === next[key]) ? prev : next));
  };

  // Before a path change: push the current path onto its own history.
  const penRemember = () => {
    const pen = penRef.current;
    pen.past.push(penSnapshot(pen));
    if (pen.past.length > PEN_PAST_MAX) {
      pen.past.shift();
    }
    pen.future = [];
  };

  const penRestore = (snap) => {
    const pen = penRef.current;
    pen.nodes = snap.nodes.map((node) => ({ ...node }));
    pen.closed = snap.closed;
    pen.selected = snap.selected != null && snap.selected < pen.nodes.length ? snap.selected : null;
  };

  const penMarkCurved = () => {
    if (!penRef.current.curved) {
      penRef.current.curved = true;
      penTouched();
    }
  };

  // The tips (inputPrefs.penTips): 0 = three steps until the first ink, which
  // fades them out; 1 = one line about editing, gone once a point is chosen,
  // a point is added on the line or the next path is inked; 2 = none.
  const penTipsAdvance = (from) => {
    if (inputPrefsRef.current.penTips !== from) {
      return;
    }
    if (from === 0) {
      window.clearTimeout(penHintTimerRef.current);
      setPenHintFading(true);
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      penHintTimerRef.current = window.setTimeout(() => {
        setPenHintFading(false);
        updateInputPrefs({ penTips: 1 });
      }, still ? 0 : 400);
    } else if (from === 1) {
      updateInputPrefs({ penTips: 2 });
    }
  };

  // A new sharp point at the end of the path (Shift: at a straight angle
  // from the newest point).
  const penPlacePoint = (point, shift) => {
    const pen = penRef.current;
    penRemember();
    const last = pen.nodes[pen.nodes.length - 1];
    addAnchor(pen, shift && last ? constrainAngle(last, point) : point);
  };

  // Drop the path (no note, no toast).
  const penClear = () => {
    const pen = penRef.current;
    pen.nodes = [];
    pen.closed = false;
    pen.selected = null;
    pen.drag = null;
    pen.lastDown = null;
    pen.hover = { type: "none" };
    pen.past = [];
    pen.future = [];
    pen.reEdit = null;
    pen.chipAt = null;
    penTouched();
  };

  // Throw the path away (Cancel, Esc, P, another tool). A path of 2+ points
  // leaves a note so Undo can bring it back, every time, also when Undo had
  // brought it back before (the toast promises it). Only Undo stepping back
  // past a path's first change drops it with no note (penAwareUndo). A
  // reopened line closes with the line left off (its undo stands; Redo
  // brings the line back), with no note.
  const cancelPenPath = () => {
    const pen = penRef.current;
    if (pen.inking) {
      return; // already on its way to the layer
    }
    if (!pen.reEdit && pen.nodes.length >= 2) {
      penMemoRef.current = { kind: "cancelled", path: penPathCopy(pen), taper: penTaperRef.current, ...penHistoryMark() };
      showToast("Path thrown away. Undo brings it back.");
    }
    penClear();
  };

  const penModeOff = () => {
    penModeRef.current = false;
    setPenMode(false);
  };

  const penModeOn = () => {
    penModeRef.current = true;
    setPenMode(true);
    penRef.current.curved = false;
    handToolRef.current = false;
    setHandTool(false);
    setSelectedTool("brush");
    hideBrushCursor();
    // A reactions menu left open (it opens above the 😀 button) was drawn
    // over the tips' first steps until the first point hid the picker
    // (PFV1-3). The 😀 button stays; a tap opens the menu again.
    setReactionPickerOpen(false);
    // Hand the keyboard back to the canvas: a focused toolbar button would
    // swallow Enter / Space meant for the path.
    if (document.activeElement?.classList?.contains("zoom-pen")) {
      document.activeElement.blur();
    }
  };

  // Open `path` again as the path being edited (nothing chosen, a fresh edit
  // history), with the taper it was made with.
  const penOpen = (path, taper, { reEdit = null } = {}) => {
    const pen = penRef.current;
    pen.nodes = path.nodes.map((node) => ({ ...node }));
    pen.closed = path.closed;
    pen.selected = null;
    pen.drag = null;
    pen.lastDown = null;
    pen.hover = { type: "none" };
    pen.past = [];
    pen.future = [];
    pen.reEdit = reEdit;
    pen.chipAt = null;
    penTaperRef.current = taper;
    setPenTaper(taper);
  };

  // A replayed pointer event carrying document-space points (getPoint reads
  // `world`), so the pixels do not depend on the view or on batch timing.
  const penReplayEvent = (batch) => {
    const overlay = overlayCanvasRef.current;
    const target = {
      getBoundingClientRect: () => overlay.getBoundingClientRect(),
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    return {
      pointerId: PEN_PATH_POINTER_ID,
      pointerType: "mouse",
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      timeStamp: performance.now(),
      currentTarget: target,
      preventDefault() {},
      nativeEvent: {
        pointerType: "mouse",
        world: batch[batch.length - 1],
        getCoalescedEvents: () => batch.map((world) => ({ pointerType: "mouse", world })),
      },
    };
  };

  // Each inking slice is a task of its own (a message to ourselves, no timer
  // clamping), so the browser paints the stroke and handles input between
  // slices, as it does between the pointer moves of a freehand line. (A slice
  // run inside an animation frame shares that task with the stroke's
  // composite, which made one task longer than any of a freehand line's.)
  const penScheduleInk = () => {
    if (!penRef.current.inking) {
      return;
    }
    if (!penInkPortRef.current) {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => penActionsRef.current.inkStep?.();
      penInkPortRef.current = channel;
    }
    penInkPortRef.current.port2.postMessage(0);
  };

  // The ink is down (finished), or something else ended the stroke part way.
  // A finished ink in a drawing that never leaves the device leaves an
  // "inked" note bound to the stroke's own history entry, so Undo straight
  // after it can reopen the path (rooms: Undo only hides a line on this
  // screen, so it is never reopened there).
  const penInkDone = (finished) => {
    const pen = penRef.current;
    const inking = pen.inking;
    pen.inking = null;
    if (finished && inking) {
      penMemoRef.current = initialLocal
        ? { kind: "inked", path: inking.path, taper: inking.taper, ...inking.mark }
        : null;
    }
    penClear();
    if (finished) {
      penTipsAdvance(inputPrefsRef.current.penTips); // 0 -> 1 (fading), 1 -> 2
    }
    inking?.afterInk?.();
  };

  // One slice of inking: continueStroke batches until about PEN_INK_SLICE_MS
  // is used (at least one batch), each batch sized from the average cost of
  // every point fed so far (1 to PEN_INK_BATCH points, at most twice the last
  // batch), so a slow brush never makes one long task. The cost is per dab,
  // not per point: a spaced brush paints on some points only, so a few cheap
  // points say little about the next hundred.
  // finishStroke gets a slice of its own once every point is in (the commit
  // is the heaviest step). Each point carries its own document position and
  // pressure, so where the batches split never changes a pixel.
  // The brush settings fixed at Done are swapped in around the slice:
  // continueStroke reads the live tool and the direct brushes read live size
  // and colour, while the wire carries the settings fixed at startStroke, so
  // a tap on a colour mid-ink would otherwise make this screen differ from
  // friends'.
  const penInkStep = () => {
    const pen = penRef.current;
    const inking = pen.inking;
    if (!inking) {
      return;
    }
    if (activePointerRef.current !== PEN_PATH_POINTER_ID) {
      // Something else ended the stroke (a frame or scene switch, a scrub,
      // painting permission taken away); what was painted stays.
      penInkDone(false);
      showToast("Inking stopped part way.");
      return;
    }
    const { points } = inking;
    const live = settingsRef.current;
    settingsRef.current = inking.settings;
    let finished = false;
    try {
      if (inking.next >= points.length) {
        finishStroke(penReplayEvent([points[points.length - 1]]));
        finished = true;
      } else {
        const started = performance.now();
        do {
          const from = inking.next;
          const to = Math.min(points.length, from + inking.batch);
          const batchStart = performance.now();
          continueStroke(penReplayEvent(points.slice(from, to)));
          inking.spent += performance.now() - batchStart;
          inking.fed += to - from;
          const perPoint = Math.max(0.001, inking.spent / inking.fed);
          inking.next = to;
          inking.batch = Math.max(1, Math.min(PEN_INK_BATCH, inking.batch * 2, Math.floor(PEN_INK_SLICE_MS / perPoint)));
        } while (
          inking.next < points.length &&
          activePointerRef.current === PEN_PATH_POINTER_ID &&
          performance.now() - started < PEN_INK_SLICE_MS
        );
      }
    } finally {
      settingsRef.current = live;
    }
    if (finished) {
      penInkDone(true);
      return;
    }
    penScheduleInk(); // the next slice checks the stroke is still ours
  };

  const commitPenPath = () => {
    const pen = penRef.current;
    if (pen.inking || pen.nodes.length < 2 || activePointerRef.current != null) {
      return false;
    }
    // A pen path is only ever inked as a brush stroke. (The replay below goes
    // through startStroke, which would otherwise treat it as a fill, a text
    // prompt or a shape if another tool were selected.)
    if ((settingsRef.current?.tool || "brush") !== "brush") {
      return false;
    }
    const points = samplePenPath(pen.nodes, { closed: pen.closed, taper: penTaperRef.current });
    if (points.length > PEN_MAX_SAMPLES) {
      showToast("This path is too long to ink in one go. Delete some points or make it shorter.");
      return false;
    }
    if (points.length < 2) {
      return false;
    }
    startStroke(penReplayEvent([points[0]]));
    if (activePointerRef.current !== PEN_PATH_POINTER_ID) {
      // Refused (a locked room or layer, a finished story page): keep the
      // path; the status line says why.
      showToast("Can't ink here right now. Your path is kept.");
      return false;
    }
    pen.drag = null;
    pen.lastDown = null;
    pen.hover = { type: "none" };
    // The stroke's own history entry (startStroke pushed it just now) and the
    // path it came from, for the "inked" note. A reopened line is replaced
    // by this ink.
    pen.reEdit = null;
    pen.inking = {
      points,
      next: 1,
      batch: PEN_INK_FIRST_BATCH,
      spent: 0, // ms spent in continueStroke so far
      fed: 0, // points fed so far
      settings: settingsRef.current,
      afterInk: null,
      path: penPathCopy(pen),
      taper: penTaperRef.current,
      mark: penHistoryMark(),
    };
    penTouched();
    penScheduleInk();
    return true;
  };

  // A tap on a handle that never became a drag is a tap on the canvas there:
  // the newest point's outgoing knob sits where the next tap usually goes.
  const penTapCanvas = (drag) => {
    const pen = penRef.current;
    if (pen.selected != null || pen.closed) {
      pen.selected = null;
    } else if (pen.nodes.length >= PEN_MAX_ANCHORS) {
      showToast("That's the most points one path can hold. Press Done.");
    } else {
      penPlacePoint(drag.startWorld, drag.shift);
    }
    if (pen.lastDown && pen.lastDown === drag.down) {
      pen.lastDown.finishable = true;
    }
  };

  const penPointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) {
      return;
    }
    event.preventDefault();
    // A preventDefault-ed press does not move focus: blur the last control
    // pressed so Enter, Esc, Delete and the arrows reach the path again.
    const focused = document.activeElement;
    if (focused && focused !== document.body && isInteractiveElement(focused)) {
      focused.blur?.();
    }
    const pen = penRef.current;
    if (pen.inking) {
      return;
    }
    // The chrome may have changed since the last measure without a state
    // change A11 watches (a note that came or went): measure it again
    // before this press moves the chip.
    penMeasureRef.current?.();
    const sp = penScreenPoint(event);
    const pointerType = event.pointerType || "mouse";
    const down = { t: event.timeStamp || performance.now(), x: sp.x, y: sp.y, pointerType, finishable: false };
    // Double-click / double-tap finishes, when the first press placed the
    // newest point, landed on it, or landed on empty canvas without placing
    // one (a closed shape, or letting go of a chosen point).
    if (pen.lastDown?.finishable && pen.nodes.length >= 2 && isDoubleDown(pen.lastDown, down)) {
      pen.lastDown = null;
      commitPenPath();
      return;
    }
    const hit = hitTest(pen, sp, penToScreen, { pointerType, selected: pen.selected });
    const last = pen.nodes.length - 1;
    const base = {
      pointerId: event.pointerId,
      pointerType,
      start: sp,
      startWorld: penWorldPoint(event),
      moved: false,
      alt: event.altKey,
      shift: event.shiftKey,
      before: penSnapshot(pen),
      future: pen.future,
      pushed: false,
      down,
    };
    if (hit.type === "point") {
      const node = pen.nodes[hit.index];
      pen.drag = { ...base, kind: "point", index: hit.index, close: hit.close, anchorStart: { x: node.x, y: node.y } };
      down.finishable = hit.index === last && !pen.closed;
    } else if (hit.type === "handle") {
      pen.drag = {
        ...base,
        kind: "handle",
        index: hit.index,
        which: hit.which,
        breakLink: event.altKey || hit.ghost,
      };
    } else if (hit.type === "line") {
      penRemember();
      const index = insertAnchor(pen, hit.seg, hit.t);
      const node = pen.nodes[index];
      pen.selected = index;
      penTipsAdvance(1);
      pen.drag = { ...base, kind: "point", index, inserted: true, pushed: true, anchorStart: { x: node.x, y: node.y } };
    } else if (pen.closed || pen.selected != null) {
      pen.selected = null; // empty canvas: let go of the chosen point
      down.finishable = true;
    } else if (pen.nodes.length >= PEN_MAX_ANCHORS) {
      showToast("That's the most points one path can hold. Press Done.");
      down.finishable = true;
    } else {
      penPlacePoint(base.startWorld, event.shiftKey);
      pen.drag = { ...base, kind: "new", index: pen.nodes.length - 1, pushed: true };
      down.finishable = true;
    }
    pen.lastDown = down;
    pen.hover = { type: "none" };
    penTouched();
  };

  const penPointerMove = (event) => {
    const pen = penRef.current;
    const drag = pen.drag;
    if (drag && drag.pointerId === event.pointerId) {
      if (!drag.moved) {
        const sp = penScreenPoint(event);
        // Nothing moves until the press travels the slop, so a tap never
        // nudges a point.
        if (Math.hypot(sp.x - drag.start.x, sp.y - drag.start.y) < reachFor(drag.pointerType).slop) {
          return;
        }
        drag.moved = true;
        setPenHoverAttr(overlayCanvasRef.current, "busy");
        if (!drag.pushed) {
          penRemember();
          drag.pushed = true;
        }
      }
      const node = pen.nodes[drag.index];
      if (!node) {
        return;
      }
      let point = penWorldPoint(event);
      if (drag.kind === "new" || (drag.kind === "point" && drag.alt && !drag.inserted)) {
        // Pull handles out of the point; a pull of PEN_PULL_PX screen px or
        // less stays a sharp corner. Alt while adding bends only the
        // outgoing side.
        if (event.shiftKey) {
          point = constrainAngle(node, point);
        }
        const pull = Math.hypot(point.x - node.x, point.y - node.y) * (viewRef.current.scale || 1);
        const pulled = pull > PEN_PULL_PX;
        pullHandles(node, pulled ? { x: point.x - node.x, y: point.y - node.y } : { x: 0, y: 0 }, {
          breakLink: drag.kind === "new" && event.altKey,
        });
        if (pulled) {
          penMarkCurved();
        }
      } else if (drag.kind === "point") {
        if (event.shiftKey) {
          point = constrainAngle(drag.anchorStart, point);
        }
        moveAnchor(node, point);
      } else {
        if (event.shiftKey) {
          point = constrainAngle(node, point);
        }
        dragHandle(node, drag.which, { x: point.x - node.x, y: point.y - node.y }, {
          breakLink: drag.breakLink || event.altKey,
        });
        penMarkCurved();
      }
      pen.dirty = true;
      return;
    }
    if (event.pointerType !== "touch") {
      // Kept in client px: the guide loop maps it through the view and runs
      // the hit test each time it paints, so the highlight, the label and
      // the rubber band stay on the pointer when the page moves under it.
      pen.hoverClient = {
        x: event.clientX,
        y: event.clientY,
        shift: event.shiftKey,
        pointerType: event.pointerType || "mouse",
      };
      pen.dirty = true;
    }
  };

  const penPointerUp = (event) => {
    const pen = penRef.current;
    const drag = pen.drag;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    pen.drag = null;
    if (drag.moved) {
      if (drag.kind !== "new") {
        pen.lastDown = null; // a drag is never half of a double-click
      }
    } else if (event.type !== "pointercancel") {
      if (drag.kind === "point" && drag.alt && !drag.inserted) {
        penRemember();
        toggleKind(pen, drag.index); // Alt/Option-click switches sharp / smooth
      } else if (drag.kind === "point" && drag.close) {
        penRemember();
        closePath(pen); // closed, and still editable until Done
        pen.selected = null;
      } else if (drag.kind === "point") {
        pen.selected = drag.index;
        // Choosing ends the editing line only once it has been on show (it
        // appears at 2 points): a lone point chosen leaves it for later.
        if (pen.nodes.length >= 2) {
          penTipsAdvance(1);
        }
      } else if (drag.kind === "handle") {
        penTapCanvas(drag);
      }
    }
    if (event.pointerType === "touch") {
      setPenHoverAttr(overlayCanvasRef.current, null);
    } else {
      pen.hoverClient = {
        x: event.clientX,
        y: event.clientY,
        shift: event.shiftKey,
        pointerType: event.pointerType || "mouse",
      };
    }
    penTouched();
  };

  // A second finger landed during a press: it was the start of a pinch, not
  // an edit. Put the path back exactly as it was before the press.
  const revertPenDrag = () => {
    const pen = penRef.current;
    const drag = pen.drag;
    if (!drag) {
      return;
    }
    penRestore(drag.before);
    if (drag.pushed) {
      pen.past.pop();
    }
    pen.future = drag.future;
    pen.drag = null;
    pen.lastDown = null;
    setPenHoverAttr(overlayCanvasRef.current, null);
    penTouched();
  };

  // Undo straight after inking, in a local drawing: take the line off and
  // reopen its path. Only if undo() really took it off (it does nothing
  // during a video export, a history replay or a paint gate); the line's
  // undo, now on top of the redo stack, is what Put back / Redo restore.
  const penReopen = (memo) => {
    const redoBefore = redoRef.current[redoRef.current.length - 1];
    undo();
    const redoTop = redoRef.current[redoRef.current.length - 1];
    if (historyRef.current.includes(memo.historyTop) || !redoTop || redoTop === redoBefore) {
      return;
    }
    penMemoRef.current = null;
    penOpen(memo.path, memo.taper, { reEdit: { redoTop, path: memo.path, taper: memo.taper } });
    showToast("Path back. Change it, then press Done.");
    penTouched();
  };

  // Put back (the chip, or Redo with no path redo left): close the reopened
  // path and redo the line as it was, then renew the note so Undo can
  // reopen it again.
  const penPutBack = () => {
    const pen = penRef.current;
    if (pen.inking || pen.drag || !pen.reEdit) {
      return;
    }
    if (penReEditLost()) {
      penTouched();
      return;
    }
    const { redoTop, path, taper } = pen.reEdit;
    redo();
    if (redoRef.current[redoRef.current.length - 1] === redoTop) {
      return; // redo() refused: the path stays open
    }
    penMemoRef.current = { kind: "inked", path, taper, ...penHistoryMark() };
    penClear();
    showToast("Line put back.");
  };

  // Undo / Redo with a path open step through the path's own changes; with
  // no path open, a valid note comes first (the thrown-away path comes back;
  // in a local drawing the line just inked is reopened), else the canvas
  // undo / redo.
  const penAwareUndo = () => {
    const pen = penRef.current;
    if (pen.inking || pen.drag) {
      return;
    }
    if (pen.nodes.length) {
      const snap = pen.past.pop();
      if (!snap) {
        // Nothing left to step back: the path goes away, with no note (a
        // brought-back path goes again; a reopened line stays off).
        penClear();
        return;
      }
      pen.future.push(penSnapshot(pen));
      penRestore(snap);
      pen.lastDown = null;
      if (!pen.nodes.length) {
        penClear(); // stepped back past the first point
        return;
      }
      penTouched();
      return;
    }
    const memo = penMemoRef.current;
    if (penMemoValid(memo)) {
      if (memo.kind === "cancelled") {
        // The thrown-away path comes back (pen mode too, if the throw-away
        // was P or another tool).
        penMemoRef.current = null;
        if (!penModeRef.current) {
          penModeOn();
        }
        penOpen(memo.path, memo.taper);
        penTouched();
        return;
      }
      if (memo.kind === "inked" && initialLocal && penModeRef.current) {
        penReopen(memo);
        return;
      }
    }
    undo();
  };

  const penAwareRedo = () => {
    const pen = penRef.current;
    if (pen.inking || pen.drag) {
      return;
    }
    if (pen.nodes.length && pen.future.length) {
      pen.past.push(penSnapshot(pen));
      penRestore(pen.future.pop());
      pen.lastDown = null;
      penTouched();
      return;
    }
    if (pen.nodes.length && pen.reEdit) {
      penPutBack(); // a reopened line with no path redo left: Put back
      return;
    }
    redo();
  };

  // Delete the chosen point; with none chosen, the last one.
  const penDeleteChosen = () => {
    const pen = penRef.current;
    if (pen.inking || pen.drag || !pen.nodes.length) {
      return;
    }
    penRemember();
    if (pen.selected != null) {
      deleteAnchor(pen, pen.selected);
      pen.selected = null;
    } else {
      pen.nodes.pop();
      if (pen.closed && pen.nodes.length < 3) {
        pen.closed = false;
      }
    }
    pen.lastDown = null;
    if (!pen.nodes.length) {
      penClear();
      return;
    }
    penTouched();
  };

  // Let go of the chosen point. False when none was chosen.
  const penDeselect = () => {
    const pen = penRef.current;
    if (pen.inking) {
      return true; // swallowed: Esc does nothing while inking
    }
    if (pen.selected == null || pen.drag) {
      return false;
    }
    pen.selected = null;
    penTouched();
    return true;
  };

  const penSetKind = (kind) => {
    const pen = penRef.current;
    if (pen.inking || pen.drag || pen.selected == null) {
      return;
    }
    const node = pen.nodes[pen.selected];
    if (!node || node.kind === kind) {
      return;
    }
    penRemember();
    toggleKind(pen, pen.selected);
    penTouched();
  };

  // Nudge the chosen point by (dx, dy) SCREEN px, so Right moves right on
  // screen even in a rotated or zoomed view.
  const penNudge = (dx, dy) => {
    const pen = penRef.current;
    if (pen.inking || pen.drag || pen.selected == null) {
      return;
    }
    const node = pen.nodes[pen.selected];
    if (!node) {
      return;
    }
    const v = viewRef.current;
    const a = screenToWorld(v, 0, 0);
    const b = screenToWorld(v, dx, dy);
    penRemember();
    moveAnchor(node, { x: node.x + (b.x - a.x), y: node.y + (b.y - a.y) });
    penTouched();
  };

  const togglePenMode = () => {
    const inking = penRef.current.inking;
    if (inking) {
      // Pen mode goes off once the line is down; P again keeps it on.
      inking.afterInk = inking.afterInk ? null : penModeOff;
      return;
    }
    if (!penModeRef.current) {
      penModeOn();
      penTouched(); // an inked note is usable again with pen mode on
    } else {
      penModeOff();
      cancelPenPath();
    }
  };

  penTaperRef.current = penTaper;
  penActionsRef.current = {
    commit: commitPenPath,
    cancel: cancelPenPath,
    toggle: togglePenMode,
    undo: penAwareUndo,
    redo: penAwareRedo,
    putBack: penPutBack,
    touched: penTouched,
    checkReEdit: () => {
      if (penReEditLost()) {
        penTouched();
      }
    },
    deleteChosen: penDeleteChosen,
    deselect: penDeselect,
    nudge: penNudge,
    setKind: penSetKind,
    inkStep: penInkStep,
    afterInk: (fn) => {
      if (penRef.current.inking) {
        penRef.current.inking.afterInk = fn;
        return true;
      }
      return false;
    },
    // The studio is going away: stop the inking slices (what is painted
    // stays, and peers get the stroke's end marker) and the tips' timer.
    unmount: () => {
      window.clearTimeout(penHintTimerRef.current);
      const pen = penRef.current;
      if (pen.inking) {
        pen.inking = null;
        if (activePointerRef.current === PEN_PATH_POINTER_ID) {
          try {
            abortActiveStroke();
          } catch {
            /* the canvas is already torn down */
          }
        }
      }
      const channel = penInkPortRef.current;
      penInkPortRef.current = null;
      if (channel) {
        channel.port1.onmessage = null;
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
  useEffect(() => () => penActionsRef.current.unmount?.(), []);

  const handleCanvasPointerDown = (event) => {
    if (isExportingVideoRef.current || historyReplayActiveRef.current) {
      return; // don't start a stroke on a scene that is still being rebuilt
    }
    if (framesRef.current[activeFrameIndexRef.current]?.hydrating) {
      setStatus("Loading this frame…"); // its ops are still replaying in
      return;
    }
    // Capture EVERY pointer, draw, pan, AND pinch fingers, so the browser
    // guarantees its pointerup/pointercancel comes back here even if the finger
    // slides off-canvas or a system gesture interrupts. Without this, a lost
    // touch-up on iOS strands a stale entry in pointersRef, and the next single
    // touch is misread as a 2nd pinch finger, so it silently refuses to draw.
    // Best-effort: a capture failure must never abort the pointerdown.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* capture unavailable, pointer tracking + the safety nets still apply */
    }
    // Palm / pen-priority filtering happens HERE, before the contact is
    // registered as a pointer. Two hard rejections: a big contact patch is a
    // palm, and while a pen stroke is actually IN PROGRESS nothing touch may
    // interfere (a palm used to land in pointersRef, read as a 2nd "finger",
    // and abort the pen stroke into a pinch). But fingers while the pen is
    // merely NEAR (hovering / just lifted) DO register, as gesture-only
    // contacts: two of them pinch/pan/twist like Procreate, they just can't
    // paint (the pen-priority window in startStroke keeps single touches
    // inert). Rejected touches are still captured so their up/cancel returns.
    if (event.pointerType === "touch") {
      if (
        isPalmContact(event, lastPenAtRef.current) ||
        (activePointerRef.current != null && activePointerTypeRef.current === "pen")
      ) {
        return;
      }
    }
    if (event.pointerType === "pen") {
      lastPenAtRef.current = event.timeStamp || performance.now();
      notePenSeen();
      // Pen down: a finger stroke that was on hold, or has just started, was
      // the drawing hand landing first. Drop it (see discardTouchStroke).
      if (cancelHeldTouch() || discardTouchStroke()) {
        notePalmCaught();
      }
    }
    // Defensive prune: a fresh first contact with no live stroke/gesture/pan means
    // any lingering pointersRef entries are stale (a prior touch's up/cancel was
    // dropped by iOS). Clear them so this touch isn't misread as a 2nd pinch finger.
    // EXCEPT inside the pen-priority window: there, a tracked finger with no
    // stroke is a live GESTURE CANDIDATE (it deliberately doesn't paint), the
    // second finger landing next to it is exactly how a pinch starts. Pen only
    // mode makes EVERY finger such a candidate, so it never prunes either. So
    // is a finger that started nothing (a Fill or Text tap waiting for its
    // lift, a guest in a locked room, a locked layer: idleTouchRef) and a
    // finger on hold in a pen session. Either is consumed by the pinch it
    // starts, so a lost up can mislead at most one gesture.
    if (
      activePointerRef.current == null &&
      gestureRef.current == null &&
      panPointerRef.current == null &&
      pointersRef.current.size > 0 &&
      !penOnlyTouch() &&
      !penRef.current.drag && // a finger placing a pen point is live, not stale
      heldTouchRef.current == null &&
      !(idleTouchRef.current && pointersRef.current.has(idleTouchRef.current.pointerId)) &&
      (event.timeStamp || performance.now()) - lastPenAtRef.current >= PEN_PRIORITY_MS
    ) {
      pointersRef.current.clear();
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    viewRectRef.current = event.currentTarget.getBoundingClientRect();

    // Only touch contacts form a gesture, a pen (iPad Pencil) with a resting palm
    // must still draw, not be hijacked into pan/zoom/rotate. Two fingers pinch +
    // twist + pan; three or more pan. Baselined here and on every finger change.
    if (pointersRef.current.size >= 2 && event.pointerType === "touch") {
      cancelHeldTouch(); // a held first finger becomes a pinch finger, cleanly
      idleTouchRef.current = null; // so does a waiting tap: no fill, no text prompt
      // The first finger's stroke is still tentative: it was this pinch's
      // first finger, not paint. Wipe it (nothing of it ever left this
      // screen). A stroke already under way is kept, as before.
      // A pen path inking in slices owns the active stroke (it is not this
      // finger's): the pinch moves the view and the ink carries on.
      if (
        activePointerRef.current !== PEN_PATH_POINTER_ID &&
        !(strokeNetRef.current?.tentative && discardTouchStroke())
      ) {
        abortActiveStroke();
      }
      if (penRef.current.drag) {
        // The first finger of this pinch was editing the pen path: put the
        // path back as it was, the person is moving the page, not drawing.
        revertPenDrag();
      }
      hideBrushCursor();
      const m = gestureMetrics([...pointersRef.current.values()]);
      gestureRef.current = { lastMid: { x: m.cx, y: m.cy }, lastDist: m.dist, lastAngle: m.angle, count: m.n };
      return;
    }

    // Hand tool, OR a secondary button held, pen barrel button, mouse right /
    // middle, pans for the length of the drag without changing the tool (the
    // Wacom / Krita / Photoshop habit). Never starts a stroke mid-stroke.
    const buttonPan = !handToolRef.current && activePointerRef.current == null && isSecondaryButtonPointer(event);
    if (handToolRef.current || buttonPan) {
      event.preventDefault();
      hideBrushCursor();
      panPointerRef.current = event.pointerId;
      panLastRef.current = { x: event.clientX, y: event.clientY };
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        /* capture is best-effort */
      }
      return;
    }

    if (event.pointerType === "touch") {
      const now = event.timeStamp || performance.now();
      const penAt = lastPenAtRef.current;
      // Pen only mode: fingers never paint (two still pinch / pan / twist).
      // Otherwise a lone finger inside the pen-priority window stays a silent
      // gesture candidate, no ring, no stroke (startStroke would reject it
      // anyway, but the ring hopping to a resting finger looks broken).
      if (penOnlyTouch() || now - penAt < PEN_PRIORITY_MS) {
        return;
      }
      // Pen session: hold the stroke briefly in case this is the hand landing
      // ahead of the pen tip. (penAt 0 = no pen yet this page load.)
      if (penAt > 0 && now - penAt < PEN_SESSION_MS) {
        // Pen path mode with a stylus in hand: a lone finger is inert, as in
        // Pen only (no hold, so releaseHeldTouch can never paint a freehand
        // dab mid-path; two fingers still pinch, the chip still takes taps).
        if (penToolLive()) {
          return;
        }
        event.preventDefault();
        holdTouch(event);
        return;
      }
    }

    // From here on, a finger that starts nothing stays a pinch candidate.
    const idleFinger = (tap = null) => {
      if (event.pointerType === "touch") {
        idleTouchRef.current = { pointerId: event.pointerId, tap };
      }
    };

    // A pen path is inking in slices: it owns the stroke until it is down.
    if (penRef.current.inking) {
      event.preventDefault();
      idleFinger();
      return;
    }

    // A LOCKED layer refuses local ink (the server drops it too, belt and
    // braces for a stale/hacked client). Tell the artist why nothing happens.
    // Checked only now, so pans and pinches still move the view.
    const activeLayer = layersRef.current.find((layer) => layer.id === activeLayerIdRef.current);
    if (activeLayer?.locked && !isRoomHostRef.current) {
      setStatus("This layer is locked, ask the host to unlock it");
      showToast("🔒 This layer is locked");
      idleFinger();
      return;
    }

    // Fill and Text on touch: wait for the lift (handleCanvasPointerUp).
    if (event.pointerType === "touch" && tapToolSelected()) {
      event.preventDefault();
      hideBrushCursor();
      idleFinger(snapshotPointerEvent(event));
      return;
    }

    if (penToolLive()) {
      hideBrushCursor();
      penPointerDown(event);
      if (!penRef.current.drag) {
        idleFinger(); // a tap that finished or closed the path
      }
      return;
    }

    updateBrushCursor(event.clientX, event.clientY);
    startStroke(event);
    if (activePointerRef.current !== event.pointerId) {
      idleFinger(); // refused: a locked room, a watcher, a tool this room does not allow…
    }
  };

  const handleCanvasPointerMove = (event) => {
    if (event.pointerType === "pen") {
      // Hover counts: a Cintiq / M2 Pencil in proximity keeps palm touches out
      //, and drops a finger stroke still on hold (the hand rests, the pen
      // approaches).
      lastPenAtRef.current = event.timeStamp || performance.now();
      notePenSeen();
      if (cancelHeldTouch()) {
        notePalmCaught();
      }
    } else if (event.pointerType === "touch" && !pointersRef.current.has(event.pointerId)) {
      return; // a rejected palm (or a contact that began off-canvas): no ring, no cursor relay
    }
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    const held = heldTouchRef.current;
    if (held && held.pointerId === event.pointerId) {
      // The contact patch grew while it waited: a palm settling. Drop it.
      if ((event.width || 0) > PALM_CONTACT_PX || (event.height || 0) > PALM_CONTACT_PX) {
        cancelHeldTouch();
        pointersRef.current.delete(event.pointerId);
        notePalmCaught();
        return;
      }
      if (held.moves.length < 240) {
        held.moves.push(snapshotPointerEvent(event));
      }
      return;
    }

    if (gestureRef.current) {
      hideBrushCursor();
      const pts = [...pointersRef.current.values()];
      if (pts.length < 2) {
        return;
      }
      const rect = viewRectRef.current || event.currentTarget.getBoundingClientRect();
      const m = gestureMetrics(pts);
      const g = gestureRef.current;
      // Finger count changed (e.g. 2->3): rebaseline and skip a frame so the view
      // doesn't jump from the new centroid/spread.
      if (m.n !== g.count) {
        g.lastMid = { x: m.cx, y: m.cy };
        g.lastDist = m.dist;
        g.lastAngle = m.angle;
        g.count = m.n;
        return;
      }
      // Compose pan (+ for 2 fingers, zoom + rotate about the pinch center) into
      // the view, then repaint at most once per frame via scheduleViewFrame.
      const v = viewRef.current;
      v.tx += m.cx - g.lastMid.x; // pan follows the centroid for any finger count
      v.ty += m.cy - g.lastMid.y;
      if (m.n === 2) {
        const fx = m.cx - rect.left;
        const fy = m.cy - rect.top;
        zoomCore(v, m.dist / g.lastDist, fx, fy);
        let dA = m.angle - g.lastAngle;
        if (dA > Math.PI) dA -= 2 * Math.PI;
        else if (dA < -Math.PI) dA += 2 * Math.PI;
        rotateCore(v, dA, fx, fy);
      }
      scheduleViewFrame();
      g.lastMid = { x: m.cx, y: m.cy };
      g.lastDist = m.dist;
      g.lastAngle = m.angle;
      g.count = m.n;
      return;
    }

    if (panPointerRef.current === event.pointerId) {
      hideBrushCursor();
      panBy(event.clientX - panLastRef.current.x, event.clientY - panLastRef.current.y);
      panLastRef.current = { x: event.clientX, y: event.clientY };
      return;
    }

    // A lone gesture-candidate finger (Pen only mode, or inside the
    // pen-priority window): tracked above (it may become a pinch), but it
    // owns neither the ring nor the cursor relay, those follow the pen.
    if (
      event.pointerType === "touch" &&
      (penOnlyTouch() ||
        (event.timeStamp || performance.now()) - lastPenAtRef.current < PEN_PRIORITY_MS)
    ) {
      return;
    }

    if (penToolLive()) {
      hideBrushCursor();
      sendCursorThrottled(event);
      penPointerMove(event);
      return;
    }

    if (event.pointerType !== "touch") {
      brushHoverPointRef.current = { x: event.clientX, y: event.clientY };
    }
    updateBrushCursor(event.clientX, event.clientY);
    continueStroke(event);
  };

  const handleCanvasPointerUp = (event) => {
    const held = heldTouchRef.current;
    if (held && held.pointerId === event.pointerId) {
      pointersRef.current.delete(event.pointerId);
      const traveled = Math.hypot(event.clientX - held.down.clientX, event.clientY - held.down.clientY);
      if (traveled >= TOUCH_HOLD_FLICK_PX) {
        releaseHeldTouch(snapshotPointerEvent(event)); // a real quick flick: draw it
      } else {
        cancelHeldTouch(); // a stray tap while the pen is in play
      }
      return;
    }
    pointersRef.current.delete(event.pointerId);

    const idle = idleTouchRef.current;
    if (idle && idle.pointerId === event.pointerId) {
      // A lone finger that started nothing lifts without having become a
      // pinch: a waiting Fill or Text tap lands now (never on a cancel).
      idleTouchRef.current = null;
      hideBrushCursor();
      if (idle.tap && event.type !== "pointercancel") {
        startStroke(idle.tap);
      }
      return;
    }

    if (gestureRef.current) {
      if (pointersRef.current.size < 2) {
        gestureRef.current = null;
      }
      return;
    }
    if (panPointerRef.current === event.pointerId) {
      panPointerRef.current = null;
      return;
    }
    // Touch has no hover, so drop the ring when the finger lifts; a mouse keeps
    // its hover ring (the next move re-positions it).
    if (event.pointerType === "touch") {
      hideBrushCursor();
    }
    if (penRef.current.drag?.pointerId === event.pointerId) {
      penPointerUp(event);
      return;
    }
    finishStroke(event);
  };

  // A pen barrel button / mouse right-click must never pop the browser context
  // menu over the canvas (Windows fires it on pen long-press and barrel press;
  // the secondary button is a pan drag here instead).
  const handleCanvasContextMenu = (event) => {
    event.preventDefault();
  };

  // Final safety net: when capture is released (after up/cancel, or force-released
  // by the browser during an interrupting gesture) make sure the pointer can never
  // linger as a stale gesture finger.
  const handleCanvasLostPointerCapture = (event) => {
    if (heldTouchRef.current?.pointerId === event.pointerId) {
      cancelHeldTouch();
    }
    if (idleTouchRef.current?.pointerId === event.pointerId) {
      idleTouchRef.current = null;
    }
    pointersRef.current.delete(event.pointerId);
    if (gestureRef.current && pointersRef.current.size < 2) {
      gestureRef.current = null;
    }
    if (panPointerRef.current === event.pointerId) {
      panPointerRef.current = null;
    }
    if (penRef.current.drag?.pointerId === event.pointerId) {
      // Capture lost without a pointerup: end the pen press as a cancel (what
      // it changed stays; it is never read as a click).
      penPointerUp({
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        type: "pointercancel",
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey,
      });
    }
  };

  const toggleHandTool = () => {
    setHandTool((on) => {
      handToolRef.current = !on;
      return !on;
    });
  };

  // Flash the brush-size preview ring whenever the size or brush changes (skipping
  // the first render), the "know how big before you paint" hint that works on
  // touch where there's no hover. Dragging the size slider re-arms it live.
  const brushPreviewInitRef = useRef(false);
  useEffect(() => {
    if (!brushPreviewInitRef.current) {
      brushPreviewInitRef.current = true;
      return;
    }
    flashBrushCursor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brushSize, selectedBrush]);

  // Clear any pending brush-ring hide timer, and a finger stroke still on
  // hold (it must never start against an unmounted canvas), on unmount.
  useEffect(
    () => () => {
      if (brushCursorHideRef.current) {
        window.clearTimeout(brushCursorHideRef.current);
      }
      if (heldTouchRef.current) {
        window.clearTimeout(heldTouchRef.current.timer);
        heldTouchRef.current = null;
      }
    },
    [],
  );

  // Mobile safety net: if the tab is backgrounded or the window loses focus (an
  // app switch, a notification, an interrupting system gesture), iOS may never
  // deliver the pending pointerup/cancel, stranding stale pointers that break the
  // next touch. Reset all pointer + gesture state on those signals.
  useEffect(() => {
    const reset = () => {
      if (heldTouchRef.current) {
        // A finger stroke on hold never started, just forget it.
        window.clearTimeout(heldTouchRef.current.timer);
        heldTouchRef.current = null;
      }
      idleTouchRef.current = null; // a Fill / Text tap still waiting never lands
      pointersRef.current.clear();
      gestureRef.current = null;
      panPointerRef.current = null;
      if (shapeStartRef.current) {
        // A shape that was mid-drag can never be committed now: drop it with
        // its preview instead of leaving a ghost that follows every pan.
        shapeStartRef.current = null;
        shapeClientRef.current = null;
        clearShapePreview();
      }
      if (activePointerRef.current != null) {
        // Termination path: the pointerup will never arrive, so end the
        // stroke properly, tell peers to commit (end marker) and land the
        // local buffer on its layer before dropping the stroke state.
        flushStrokeNet(true);
        commitLocalStroke();
        activePointerRef.current = null;
        strokeNetRef.current = null;
        lastPointRef.current = null;
        activeStrokeLayerIdRef.current = null;
        renderDisplay();
      }
    };
    // Window-level backstop: if iOS drops the canvas element's pointerup/cancel
    // (a re-render or system gesture stole it), still prune that pointer here so
    // it can never linger as a phantom finger. Idempotent with the element handler.
    const onWindowPointerEnd = (event) => {
      pointersRef.current.delete(event.pointerId);
      if (idleTouchRef.current?.pointerId === event.pointerId) {
        idleTouchRef.current = null;
      }
      if (gestureRef.current && pointersRef.current.size < 2) {
        gestureRef.current = null;
      }
      if (panPointerRef.current === event.pointerId) {
        panPointerRef.current = null;
      }
    };
    const onVisibility = () => {
      if (typeof document === "undefined") {
        return;
      }
      if (document.visibilityState === "hidden") {
        reset();
        cancelPrebuild(); // a pending first slice would rebuild what release frees
        releaseBrushSprites(); // backgrounded: give iOS its canvas memory back (rebuilt lazily)
      } else if (document.visibilityState === "visible") {
        schedulePrebuild(); // back in front: rebuild the atlases in idle time, not on the next dab
      }
    };
    window.addEventListener("blur", reset);
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", reset);
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [cancelPrebuild, clearShapePreview, commitLocalStroke, flushStrokeNet, renderDisplay, schedulePrebuild]);

  // ---- Layer actions (mutate refs, snapshot before, then sync state) ----

  const handleSelectLayer = useCallback(
    (id) => {
      activeLayerIdRef.current = id;
      syncLayerState();
    },
    [syncLayerState],
  );

  // Layer STRUCTURE is room state now: the server mints ids, applies the change
  // and echoes the canonical list (see the layer_* echo handlers). These senders
  // are the only writers, a dead socket falls back to the old local-only edit so
  // the studio never feels frozen, and the next join history reconciles the stack
  // with the server's.
  const layersAreShared = useCallback(() => Boolean(mpConnectedRef.current && mpRef.current?.sendLayerAdd), []);
  // The frame a layer mutation targets: the active cel in an animation room, else
  // the room's single shared frame (the server's frames[0]).
  const layerMutationFrameId = useCallback(
    () => (roomAnimationRef.current ? framesRef.current[activeFrameIndexRef.current]?.id || null : null),
    [],
  );

  const handleAddLayer = useCallback(() => {
    const maxLayers = roomAnimationRef.current ? ANIM_MAX_LAYERS : MAX_LAYERS;
    if (layersRef.current.length >= maxLayers) {
      setStatus(
        roomAnimationRef.current
          ? `Animation frames keep ${ANIM_MAX_LAYERS} layers to protect memory`
          : `Layer limit reached (${MAX_LAYERS} max)`,
      );
      return;
    }
    if (layersAreShared()) {
      mpRef.current.sendLayerAdd(layerMutationFrameId(), activeLayerIdRef.current || null);
      markChanged("Layer added"); // the echo applies it for everyone, us included
      return;
    }
    pushHistory("full");
    const layer = createLayer({ name: `Layer ${layersRef.current.length + 1}`, width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
    layersRef.current = [...layersRef.current, layer];
    activeLayerIdRef.current = layer.id;
    renderDisplay();
    syncLayerState();
    recordReplay(true);
    markChanged("Layer added");
  }, [layerMutationFrameId, layersAreShared, markChanged, pushHistory, recordReplay, renderDisplay, syncLayerState]);

  const handleDeleteLayer = useCallback(
    (id) => {
      if (layersRef.current.length <= 1) {
        return;
      }
      const index = layersRef.current.findIndex((layer) => layer.id === id);
      // The bottom layer is load-bearing (goo/smudge and the wet-mix mirror read
      // layer 0, and legacy untagged ops live there), the server refuses it too.
      if (index <= 0) {
        setStatus("The bottom layer can't be deleted");
        return;
      }
      if (layersAreShared()) {
        mpRef.current.sendLayerDel(layerMutationFrameId(), id);
        markChanged("Layer deleted");
        return;
      }
      pushHistory("full");
      layersRef.current = layersRef.current.filter((layer) => layer.id !== id);
      if (activeLayerIdRef.current === id) {
        const fallback = layersRef.current[Math.max(0, index - 1)] || layersRef.current[0];
        activeLayerIdRef.current = fallback?.id || null;
      }
      renderDisplay();
      syncLayerState();
      refreshActiveThumbnail(); // composite changed, stamp + thumb (idle)
      recordReplay(true);
      markChanged("Layer deleted");
    },
    [layerMutationFrameId, layersAreShared, markChanged, pushHistory, recordReplay, refreshActiveThumbnail, renderDisplay, syncLayerState],
  );

  const handleDuplicateLayer = useCallback(
    (id) => {
      const maxLayers = roomAnimationRef.current ? ANIM_MAX_LAYERS : MAX_LAYERS;
      if (layersRef.current.length >= maxLayers) {
        setStatus(
          roomAnimationRef.current
            ? `Animation frames keep ${ANIM_MAX_LAYERS} layers to protect memory`
            : `Layer limit reached (${MAX_LAYERS} max)`,
        );
        return;
      }
      const index = layersRef.current.findIndex((layer) => layer.id === id);
      const source = layersRef.current[index];
      if (!source) {
        return;
      }
      if (layersAreShared()) {
        // The server adds the layer and copies the source's ops under fresh ids
        // (so a rejoin replays the copy); we clone the canvas locally.
        mpRef.current.sendLayerDup(layerMutationFrameId(), id);
        markChanged("Layer duplicated");
        return;
      }
      pushHistory("full");
      const copy = createLayer({
        name: `${source.name} copy`,
        visible: source.visible,
        opacity: source.opacity,
        locked: source.locked,
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
      });
      copy.canvas = cloneLayerCanvas(source.canvas);
      const next = layersRef.current.slice();
      next.splice(index + 1, 0, copy);
      layersRef.current = next;
      activeLayerIdRef.current = copy.id;
      renderDisplay();
      syncLayerState();
      markChanged("Layer duplicated");
    },
    [layerMutationFrameId, layersAreShared, markChanged, pushHistory, renderDisplay, syncLayerState],
  );

  // Merge a layer down onto the one below it (respecting opacity), then remove it.
  const handleMergeDown = useCallback(
    (id) => {
      const index = layersRef.current.findIndex((layer) => layer.id === id);
      if (index <= 0) {
        return;
      }
      if (layersAreShared()) {
        // The server re-tags the layer's ops onto the one below and removes it,
        // then everyone rebuilds from the ops (the ink moves between canvases).
        mpRef.current.sendLayerMerge(layerMutationFrameId(), id);
        markChanged("Merged down");
        return;
      }
      pushHistory("full");
      const upper = layersRef.current[index];
      const lower = layersRef.current[index - 1];
      const context = lower.canvas.getContext("2d");
      context.globalAlpha = upper.opacity;
      context.drawImage(upper.canvas, 0, 0);
      context.globalAlpha = 1;
      layersRef.current = layersRef.current.filter((layer) => layer.id !== id);
      if (activeLayerIdRef.current === id) {
        activeLayerIdRef.current = lower.id;
      }
      renderDisplay();
      syncLayerState();
      markChanged("Merged down");
    },
    [layerMutationFrameId, layersAreShared, markChanged, pushHistory, renderDisplay, syncLayerState],
  );

  // Flatten every layer onto a single layer 0 (respecting visibility + opacity)
  //: "fun" brush mode is single-layer so goo/smudge displacement samples
  // exactly the paint everyone else sees (ops carry no layer; peers already see
  // everything on layer 0). Undoable: a full snapshot restores the stack.
  const flattenLayers = useCallback(() => {
    if (paintGate()) return;
    const stack = layersRef.current;
    if (stack.length <= 1) {
      if (activeLayerIdRef.current !== stack[0]?.id) {
        activeLayerIdRef.current = stack[0]?.id || null;
        syncLayerState();
      }
      return;
    }
    pushHistory("full");
    const flat = createLayer({ name: "Canvas", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
    compositeLayers(flat.canvas.getContext("2d"), stack);
    layersRef.current = [flat];
    activeLayerIdRef.current = flat.id;
    renderDisplay();
    syncLayerState();
    markChanged("Fun mode, flattened to one layer");
  }, [markChanged, paintGate, pushHistory, renderDisplay, syncLayerState]);

  // Entering fun mode (the toggle, or joining a fun/toddler room, or a draft
  // restoring a multi-layer stack into one) collapses the local stack to a
  // single layer 0. `layers.length` watches the layer state so a draft restore
  // after the handshake still triggers it.
  useEffect(() => {
    if (roomBrushMode === "fun" && layers.length > 1) {
      flattenLayers();
    }
  }, [roomBrushMode, layers.length, flattenLayers]);

  const moveLayer = useCallback(
    (id, direction) => {
      const index = layersRef.current.findIndex((layer) => layer.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= layersRef.current.length) {
        return;
      }
      if (layersAreShared()) {
        mpRef.current.sendLayerMove(layerMutationFrameId(), id, target);
        markChanged("Layer reordered");
        return;
      }
      pushHistory("full");
      const next = layersRef.current.slice();
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      layersRef.current = next;
      renderDisplay();
      syncLayerState();
      refreshActiveThumbnail(); // composite order changed, stamp + thumb (idle)
      markChanged("Layer reordered");
    },
    [layerMutationFrameId, layersAreShared, markChanged, pushHistory, refreshActiveThumbnail, renderDisplay, syncLayerState],
  );

  const handleMoveUp = useCallback((id) => moveLayer(id, 1), [moveLayer]);
  const handleMoveDown = useCallback((id) => moveLayer(id, -1), [moveLayer]);

  const handleToggleVisible = useCallback(
    (id) => {
      const layer = layersRef.current.find((item) => item.id === id);
      if (!layer) {
        return;
      }
      if (layersAreShared()) {
        mpRef.current.sendLayerPatch(layerMutationFrameId(), id, { visible: !layer.visible });
        markChanged(layer.visible ? "Layer hidden" : "Layer shown");
        return;
      }
      layer.visible = !layer.visible;
      renderDisplay();
      syncLayerState();
      refreshActiveThumbnail(); // composite changed, stamp + thumb (idle)
      markChanged(layer.visible ? "Layer shown" : "Layer hidden");
    },
    [layerMutationFrameId, layersAreShared, markChanged, refreshActiveThumbnail, renderDisplay, syncLayerState],
  );

  const handleToggleLock = useCallback(
    (id) => {
      const layer = layersRef.current.find((item) => item.id === id);
      if (!layer) {
        return;
      }
      if (layersAreShared()) {
        mpRef.current.sendLayerPatch(layerMutationFrameId(), id, { locked: !layer.locked });
        markChanged(layer.locked ? "Layer unlocked" : "Layer locked");
        return;
      }
      layer.locked = !layer.locked;
      syncLayerState();
      markChanged(layer.locked ? "Layer locked" : "Layer unlocked");
    },
    [layerMutationFrameId, layersAreShared, markChanged, syncLayerState],
  );

  // Take the single undo snapshot for an opacity drag (W13). Called on the
  // slider's pointerdown/focus so the whole drag collapses to one history entry
  // instead of one per tick.
  const handleOpacityDragStart = useCallback(() => {
    if (opacityDragActiveRef.current) {
      return;
    }
    opacityDragActiveRef.current = true;
    pushHistory("full");
  }, [pushHistory]);

  const handleOpacityDragEnd = useCallback(() => {
    opacityDragActiveRef.current = false;
    // Flush the debounced shared patch (the drag is over, send it now).
    if (opacitySharedTimerRef.current) {
      window.clearTimeout(opacitySharedTimerRef.current);
      opacitySharedTimerRef.current = 0;
      const pending = layersRef.current.find((item) => item.id === opacitySharedLayerRef.current);
      if (pending && layersAreShared()) {
        mpRef.current.sendLayerPatch(layerMutationFrameId(), pending.id, { opacity: pending.opacity });
      }
    }
    // Flush any pending throttled recomposite so the final opacity is shown.
    if (opacityRafRef.current) {
      window.cancelAnimationFrame(opacityRafRef.current);
      opacityRafRef.current = 0;
    }
    renderDisplay();
  }, [layerMutationFrameId, layersAreShared, renderDisplay]);

  const handleOpacityChange = useCallback(
    (id, opacity) => {
      const layer = layersRef.current.find((item) => item.id === id);
      if (!layer) {
        return;
      }
      // If the change arrives without a preceding drag-start (e.g. keyboard
      // arrow on the slider), still snapshot once so it stays undoable.
      if (!opacityDragActiveRef.current) {
        handleOpacityDragStart();
      }
      layer.opacity = opacity;
      // Sync the UI state immediately (cheap), but rAF-throttle the heavier full
      // recomposite so dragging the slider doesn't recomposite per tick (W13).
      syncLayerState();
      refreshActiveThumbnail(); // stamp bump is O(1); thumb regen coalesces at idle
      dirtyRef.current = true;
      // Shared stack: one layer_patch per drag, debounced (flushed on release).
      if (layersAreShared()) {
        opacitySharedLayerRef.current = id;
        if (opacitySharedTimerRef.current) {
          window.clearTimeout(opacitySharedTimerRef.current);
        }
        opacitySharedTimerRef.current = window.setTimeout(() => {
          opacitySharedTimerRef.current = 0;
          const pending = layersRef.current.find((item) => item.id === opacitySharedLayerRef.current);
          if (pending && layersAreShared()) {
            mpRef.current.sendLayerPatch(layerMutationFrameId(), pending.id, { opacity: pending.opacity });
          }
        }, 350);
      }
      if (!opacityRafRef.current) {
        opacityRafRef.current = window.requestAnimationFrame(() => {
          opacityRafRef.current = 0;
          renderDisplay();
        });
      }
    },
    [handleOpacityDragStart, layerMutationFrameId, layersAreShared, refreshActiveThumbnail, renderDisplay, syncLayerState],
  );

  const handleRenameLayer = useCallback(
    (id) => {
      const layer = layersRef.current.find((item) => item.id === id);
      if (!layer) {
        return;
      }
      const name = window.prompt("Rename layer:", layer.name);
      if (name && name.trim()) {
        if (layersAreShared()) {
          mpRef.current.sendLayerPatch(layerMutationFrameId(), id, { name: name.trim() });
          markChanged("Layer renamed");
          return;
        }
        layer.name = name.trim();
        syncLayerState();
        markChanged("Layer renamed");
      }
    },
    [layerMutationFrameId, layersAreShared, markChanged, syncLayerState],
  );

  // ---- Frame (Tiny Animation Loops) actions ----

  // ---- Playback preview: cycle frames at their durations on the display. ----

  const stopPlayback = useCallback(() => {
    if (playTimerRef.current) {
      window.cancelAnimationFrame(playTimerRef.current);
      playTimerRef.current = null;
    }
    // Whole-film playback: signal the async plan walker; its finally-block
    // restores the original scene and repaints (idempotent with this call).
    if (filmPlaybackRef.current) {
      filmPlaybackRef.current.token.cancelled = true;
      filmPlaybackRef.current.token.cancelWaiters?.();
    }
    setIsPlaying(false);
    soundtrackRef.current.stop?.();
    soundtrackRef.current.stop = null;
    // Restore the active frame's editable composite.
    renderDisplay();
  }, [renderDisplay]);

  // ---- Cold frames: hydrate / cool / raster queue ---------------------------
  // In a server-synced animation room only the active frame ± HYDRATED_RADIUS
  // hold live canvases. Everything else is an op list + a WebP raster (see
  // utils/frameRasters.js). One idle rasterizer fills rasters nearest the
  // artist first; frames re-hydrate by replaying their ops when activated.
  const rasterQueueRef = useRef({ pending: false, running: false, run: null });
  // A cold frame's retained checkpoint failed to restore (corrupt descriptor,
  // a drifted layer stack): poison it and pull the CURRENT scene in full -
  // the contract's fallback, never a bare tail painted over blank canvases.
  const refetchSceneFull = useCallback(() => {
    if (!roomAnimationRef.current) return;
    const target = activeSceneIdRef.current;
    if (target) {
      setStatus("A saved frame snapshot didn't check out, refreshing the scene…");
      mpRef.current?.sendSceneFetch?.(target);
    }
  }, []);

  const scheduleRasterQueue = useCallback(() => {
    const q = rasterQueueRef.current;
    if (q.pending || !roomAnimationRef.current) return;
    q.pending = true;
    scheduleIdle(() => {
      q.pending = false;
      q.run?.();
    }, { timeout: 1500 });
  }, []);
  const runRasterQueue = useCallback(async () => {
    const q = rasterQueueRef.current;
    if (q.running || !roomAnimationRef.current) return;
    q.running = true;
    try {
      const stale = (frame) => coldRasterStale(frame);
      const active = activeFrameIndexRef.current;
      // Nearest-to-active first: the strip fills in around the artist.
      const next = framesRef.current
        .map((frame, index) => ({ frame, dist: Math.abs(index - active) }))
        .filter(({ frame }) => stale(frame))
        .sort((a, b) => a.dist - b.dist)[0];
      if (next) {
        const { frame } = next;
        const ops = frame.ops || [];
        const count = ops.length;
        const sig = layerRenderSig(frame.layerMeta);
        // Capture the inputs BEFORE the async build: an op arrival, a clear,
        // or a render-affecting layer sync while we replay + encode makes the
        // blob stale, even when the op count is UNCHANGED (a hidden layer, a
        // reorder), which the old count-only check could never catch.
        const ticket = rasterTicket(frame);
        let blob = null;
        try {
          // A retained frame checkpoint restores INSIDE the rasterizer
          // (baseline + mix state, then the tail), never a bare-tail raster.
          blob = await rasterizeOps(ops, frame.layerMeta, frame.checkpoint || null);
        } catch (error) {
          if (frame.checkpoint && !isCanceled(error?.reason)) {
            frame.checkpoint = null; // poisoned descriptor, full scene refetch
            frame.rasterGen = (frame.rasterGen || 0) + 1;
            q.running = false;
            refetchSceneFull();
            return;
          }
          blob = null;
        }
        if (framesRef.current.includes(frame) && !frame.layers && rasterTicketCurrent(frame, ticket)) {
          if (blob) {
            frame.raster = blob;
            frame.rasterCount = count;
            frame.rasterSig = sig;
            bumpFrameStamp(frame.id);
            queueThumbnailRefresh(frame.id);
            renderDisplay(); // it may be an onion neighbor
          } else {
            frame.rasterCount = count; // encode unsupported here, don't spin
            frame.rasterSig = sig;
          }
        }
      }
      q.running = false;
      if (framesRef.current.some(stale)) scheduleRasterQueue();
    } catch {
      q.running = false;
    }
  }, [bumpFrameStamp, queueThumbnailRefresh, refetchSceneFull, renderDisplay, scheduleRasterQueue]);
  useEffect(() => {
    rasterQueueRef.current.run = runRasterQueue;
  }, [runRasterQueue]);

  // Record an op on its frame's own list, both ops we send and ops we receive
  //, so any frame can re-hydrate or re-raster without asking the server. A
  // cold frame's raster is stale from now on.
  const noteFrameOp = useCallback((op) => {
    if (!roomAnimationRef.current || !op) return;
    const frame = op.frameId ? framesRef.current.find((item) => item.id === op.frameId) : framesRef.current[0];
    if (!frame) return;
    (frame.ops || (frame.ops = [])).push(op);
    if (!frame.layers) {
      frame.rasterCount = -1;
      frame.rasterGen = (frame.rasterGen || 0) + 1; // an in-flight raster build must not install
      scheduleRasterQueue();
    }
  }, [scheduleRasterQueue]);

  // Give a cold frame live canvases NOW and replay its ops into layer 0 in the
  // background (the parity-tested offline interpreter, the same pixels every
  // peer sees). A frame carrying a retained checkpoint restores its verified
  // baseline (re-decoded, bounded, cancellable) + mix continuation state
  // BEFORE the tail replays. Resolves when the replay lands.
  const hydrateFrame = useCallback((frame) => {
    if (!frame) return Promise.resolve();
    if (frame.layers) return frame.hydrating || Promise.resolve();
    const admitted = hydrationWindow(framesRef.current, activeFrameIndexRef.current, HYDRATED_FRAME_BUDGET_BYTES, HYDRATED_RADIUS);
    if (!admitted.has(framesRef.current.indexOf(frame))) return Promise.resolve();
    releaseUnselectedFrames(framesRef.current, admitted);
    allocateFrameLayers(frame);
    const layers = frame.layers;
    const ops = frame.ops || [];
    const descriptor = frame.checkpoint || null;
    if (!ops.length && !descriptor) {
      frame.hydrating = null;
      return Promise.resolve();
    }
    const gen = (frame.hydrateGen = (frame.hydrateGen || 0) + 1);
    // Each op replays into the layer it belongs to (op.layerId), so a cold cel
    // comes back with its real stack, not everything piled onto layer 0.
    const layerIndex = new Map(layers.map((layer, index) => [layer.id, index]));
    const targetFor = (op) => layers[layerIndex.has(op.layerId) ? layerIndex.get(op.layerId) : 0].canvas.getContext("2d");
    const isCurrent = () => frame.hydrateGen === gen && frame.layers === layers;
    const job = (async () => {
      let prefixMixState = null;
      let captured = null;
      try {
        if (descriptor) {
          const decoded = await decodeCheckpoint(
            { schemaVersion: 1, rendererVersion: checkpointClientSupport(), frames: [descriptor] },
            {
              rendererVersion: checkpointClientSupport(),
              expectedFrames: [{ id: frame.id, layers: frame.layerMeta || [] }],
              tailOps: ops,
              tailLocalOps: true, // the retained tail may hold locally-originated ops
              isCancelled: () => !isCurrent(),
            },
          );
          if (!isCurrent()) {
            releaseCheckpoint(decoded);
            return;
          }
          installCheckpointLayers(decoded.frames[0], layers);
          prefixMixState = decoded.frames[0].mixState;
          releaseCheckpoint(decoded);
        }
        await replayFrameOnto(layers[0].canvas, ops, CANVAS_WIDTH, CANVAS_HEIGHT, targetFor, {
          ...(descriptor ? { preservePixels: true, mixState: prefixMixState } : {}),
          onMixState: (state) => { captured = state; },
        });
      } catch (error) {
        if (!isCurrent()) return;
        if (descriptor && !isCanceled(error?.reason)) {
          frame.checkpoint = null; // poisoned, full scene refetch rebuilds this cel
          frame.rasterGen = (frame.rasterGen || 0) + 1;
          frame.hydrating = null;
          refetchSceneFull();
        }
        return;
      }
      if (!isCurrent()) return;
      frame.hydrating = null;
      bumpFrameStamp(frame.id);
      queueThumbnailRefresh(frame.id);
      if (isActiveFrame(frame)) {
        // Restore the replay's exact end ledger (birth/prefix + these ops in
        // order) into the shared wet-mix map, the same parity rule as the
        // join finalize; a blanket re-read would only approximate it. Fall
        // back to a full re-mirror only if the capture can't apply.
        try {
          if (captured) ensureMixMap().restoreState(captured);
          else mixMapRef.current?.markAllDirty();
        } catch {
          mixMapRef.current?.markAllDirty();
        }
      }
      renderDisplay(); // the active frame filled in, or an onion neighbor did
    })();
    frame.hydrating = job;
    return job;
  }, [bumpFrameStamp, ensureMixMap, isActiveFrame, queueThumbnailRefresh, refetchSceneFull, renderDisplay]);

  // Drop a far-away frame's canvases after snapshotting them into its raster
  // (exact pixels). Local layer stacks flatten on the way back, the shared
  // truth (ops) is flat anyway. Skipped while the frame is mid-hydration or
  // took edits while we were encoding. `force` (the byte-budget enforcer)
  // overrides the radius keep-alive, but NEVER the active frame.
  const coolFrame = useCallback(async (frame, { force = false } = {}) => {
    if (!roomAnimationRef.current || !frame?.layers || frame.hydrating || isActiveFrame(frame)) return;
    const layers = frame.layers;
    const count = (frame.ops || []).length;
    if (count > 0) {
      const blob = await encodeRaster((ctx, w, h) => compositeLayers(ctx, layers, { width: w, height: h }));
      if (!blob || frame.layers !== layers || !framesRef.current.includes(frame)) return;
      if ((frame.ops || []).length !== count) return; // edited meanwhile, next sweep
      frame.raster = blob;
      frame.rasterCount = count;
      frame.rasterSig = layerRenderSig(frame.layerMeta); // same contract as the cold rasterizer
    } else {
      frame.raster = null;
      frame.rasterCount = 0;
      frame.rasterSig = layerRenderSig(frame.layerMeta);
    }
    const index = framesRef.current.indexOf(frame);
    if (index < 0 || isActiveFrame(frame) || (!force && Math.abs(index - activeFrameIndexRef.current) <= HYDRATED_RADIUS)) return;
    frame.layers = null;
    frame.activeLayerId = null;
    onionCacheRef.current.delete(frame.id);
  }, [isActiveFrame]);

  const enforceHydratedBudget = useCallback(() => {
    const frames = framesRef.current;
    const admitted = hydrationWindow(frames, activeFrameIndexRef.current, HYDRATED_FRAME_BUDGET_BYTES, HYDRATED_RADIUS);
    if (roomAnimationRef.current) releaseUnselectedFrames(frames, admitted);
    return admitted;
  }, []);

  // Keep the hydrated window centered on the active frame: warm one neighbor
  // per idle pass, cool everything outside the radius, then let the rasterizer
  // fill in the rest of the strip.
  const frameWindowRef = useRef({ pending: false });
  const scheduleFrameWindow = useCallback(() => {
    if (!roomAnimationRef.current) return;
    const state = frameWindowRef.current;
    if (state.pending) return;
    state.pending = true;
    scheduleIdle(() => {
      state.pending = false;
      if (!roomAnimationRef.current || isExportingVideoRef.current || historyReplayActiveRef.current) return;
      const frames = framesRef.current;
      const active = activeFrameIndexRef.current;
      const admitted = enforceHydratedBudget(); // reserve BEFORE allocating
      let warmed = false;
      for (const index of admitted) {
        const frame = frames[index];
        if (!frame.layers && !warmed) {
          hydrateFrame(frame);
          warmed = true;
        }
      }
      for (let index = 0; index < frames.length; index += 1) {
        const frame = frames[index];
        if (frame.layers && index !== active && Math.abs(index - active) > HYDRATED_RADIUS) void coolFrame(frame);
      }
      enforceHydratedBudget(); // the byte cap outranks the radius
      if (warmed) scheduleFrameWindow();
      scheduleRasterQueue();
    }, { timeout: 800 });
  }, [coolFrame, enforceHydratedBudget, hydrateFrame, scheduleRasterQueue]);
  useEffect(() => {
    coldFramesRef.current = { noteFrameOp, hydrateFrame, scheduleFrameWindow, scheduleRasterQueue };
    // Read-only diagnostics for the verify harnesses / devtools: which frames
    // are cold, how many ops each holds, whether its raster is current.
    window.__drawesomeFrames = () =>
      framesRef.current.map((frame, index) => ({
        id: frame.id,
        index,
        active: index === activeFrameIndexRef.current,
        cold: !frame.layers,
        hydrating: !!frame.hydrating,
        ops: (frame.ops || []).length,
        raster: !!frame.raster,
        rasterGen: frame.rasterGen || 0,
        rasterFresh: !!frame.raster && !coldRasterStale(frame),
        checkpoint: !!frame.checkpoint, // retained trusted baseline (Phase 4)
        hydratedBytes: frame.layers ? frame.layers.length * CANVAS_WIDTH * CANVAS_HEIGHT * 4 : 0,
      }));
    return () => {
      delete window.__drawesomeFrames;
    };
  }, [noteFrameOp, hydrateFrame, scheduleFrameWindow, scheduleRasterQueue]);

  // Playback uses a requestAnimationFrame loop with a timestamp accumulator
  // (W17) instead of a drifting setTimeout chain: each rAF advances by the real
  // elapsed time, so authored per-frame durations are honored even when the
  // tab was just unthrottled, and timers don't pile up in background tabs.
  const startPlayback = useCallback(() => {
    if (historyReplayActiveRef.current || isExportingVideoRef.current || filmPlaybackRef.current) return;
    if (framesRef.current.length <= 1) {
      return;
    }
    // A multi-scene film plays the WHOLE plan across scenes (Phase 4), the
    // async walker owns the display from here; the rAF loop below stays the
    // single-scene path.
    if (roomAnimationRef.current && scenesRef.current.length > 1 && startFilmPlaybackRef.current) {
      void startFilmPlaybackRef.current(scenesRef.current);
      return;
    }
    commitLayersToFrame();
    setIsPlaying(true);
    const context = docContextRef.current;
    // Soundtrack: play from this scene's start in the film, restarting each
    // time the (looped) scene wraps so picture and sound stay lined up.
    const sceneStartMs = scenesRef.current
      .slice(0, Math.max(0, scenesRef.current.findIndex((s) => s.id === activeSceneIdRef.current)))
      .reduce((sum, s) => sum + sceneRuntimeMs(s), 0);
    const startAudio = () => {
      soundtrackRef.current.stop?.();
      soundtrackRef.current.stop = soundtrackRef.current.buffer ? playSoundtrack(soundtrackRef.current.buffer, sceneStartMs) : null;
    };
    startAudio();
    let cursor = 0;
    let lastTime = 0;
    let accumulator = 0;

    // The active scene's timing: loops multiply the pass, and a camera move
    // glides across the WHOLE looped runtime (what the export will show).
    const sceneMeta = scenesRef.current.find((s) => s.id === activeSceneIdRef.current);
    const sceneLoops = normalizeLoops(sceneMeta?.loops);
    const sceneCamera = normalizeCamera(sceneMeta?.camera);
    const paintFrame = (frame, cameraT) => {
      // Composite the frame into the art-resolution document, then blit it to
      // the DPR-sized display canvas (same path as editing, stays crisp).
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      // A camera move composites the layers straight through the camera
      // window (a transform, not a scratch canvas, no extra 40MB surface).
      if (sceneCamera !== "none") applyCameraTransform(context, sceneCamera, cameraT, CANVAS_WIDTH, CANVAS_HEIGHT);
      paintFrameSync(context, frame, CANVAS_WIDTH, CANVAS_HEIGHT); // cold frames paint their decoded raster
      context.setTransform(1, 0, 0, 1, 0, 0);
      blitToDisplay();
    };
    let sceneElapsed = 0; // ms into the looped scene, for the camera

    const step = (timestamp) => {
      // Eyeball-hidden frames sit out of playback (local preview mute). If
      // everything is hidden, play as if nothing were, never a blank loop.
      const all = framesRef.current;
      const hidden = hiddenFramesRef.current;
      const visible = hidden.size > 0 && hidden.size < all.length ? all.filter((frame) => !hidden.has(frame.id)) : all;
      const frames = visible.length > 0 ? visible : all;
      if (frames.length === 0) {
        return;
      }
      const passMs = frames.reduce((sum, f) => sum + clampHold(f.durationMs), 0) || 1;
      const sceneTotal = passMs * sceneLoops;
      if (lastTime === 0) {
        // First tick: show frame 0 immediately and start the clock.
        lastTime = timestamp;
        paintFrame(frames[0], 0);
        playTimerRef.current = window.requestAnimationFrame(step);
        return;
      }
      accumulator += timestamp - lastTime;
      lastTime = timestamp;
      // Advance as many frames as the elapsed time covers (catch up after a
      // background-throttle pause), clamping each duration like the old loop.
      let advanced = false;
      let guard = 0;
      let duration = clampHold(frames[cursor % frames.length].durationMs);
      while (accumulator >= duration && guard < frames.length + 1) {
        accumulator -= duration;
        const wrapped = sceneElapsed + duration >= sceneTotal;
        sceneElapsed = (sceneElapsed + duration) % sceneTotal;
        if (wrapped) startAudio();
        cursor += 1;
        advanced = true;
        guard += 1;
        duration = clampHold(frames[cursor % frames.length].durationMs);
      }
      // Keep the next few cold frames' rasters decoded ahead of the cursor.
      prefetchFrameBitmaps(frames, (cursor + 1) % frames.length, 4);
      if (advanced || sceneCamera !== "none") {
        // A camera move repaints every tick (it glides within a hold too).
        paintFrame(frames[cursor % frames.length], (sceneElapsed + Math.min(accumulator, duration)) / sceneTotal);
      }
      playTimerRef.current = window.requestAnimationFrame(step);
    };

    playTimerRef.current = window.requestAnimationFrame(step);
  }, [blitToDisplay, commitLayersToFrame]);

  const handleTogglePlay = useCallback(() => {
    if (playTimerRef.current || filmPlaybackRef.current) {
      stopPlayback();
    } else {
      startPlayback();
    }
  }, [startPlayback, stopPlayback]);

  // Point the live layer view at a frame and repaint.
  const activateFrame = useCallback(
    (index) => {
      // A second finger can tap the film strip MID-STROKE on touch devices -
      // terminate the stroke BEFORE the frame swap, while activeFrameIndexRef
      // still points at the pen-down frame, so the wire gate sends the end
      // marker (or correctly stays silent) and the buffer lands on the right
      // frame instead of splitting across two.
      abortActiveStroke();
      const clamped = Math.max(0, Math.min(index, framesRef.current.length - 1));
      activeFrameIndexRef.current = clamped;
      pruneOnionCache(); // keep only the NEW neighbors' proxies warm
      const frame = framesRef.current[clamped];
      if (!frame.layers) coldFramesRef.current?.hydrateFrame(frame); // canvases now, ops replay in the background
      layersRef.current = frame.layers;
      activeLayerIdRef.current = frame.activeLayerId;
      // The wet-mix mirror follows layersRef[0], which just changed identity -
      // and the LIVE frame may have taken remote edits/clears while we were
      // away. Re-mirror lazily on the next wet sample (O(1) here).
      mixMapRef.current?.markAllDirty();
      // History is per-frame editing context; clear so undo never crosses frames.
      historyRef.current = [];
      redoRef.current = [];
      updateHistoryCounts();
      renderDisplay();
      syncLayerState();
      setActiveFrameIndex(clamped);
      recordReplay(true);
      coldFramesRef.current?.scheduleFrameWindow();
      syncVideoTraceRef.current?.(); // the clip shows THIS cel's moment
    },
    [abortActiveStroke, pruneOnionCache, recordReplay, renderDisplay, syncLayerState, updateHistoryCounts],
  );

  // Tell the room which cel we're on (cold path: frame-select / scene-switch /
  // join). Guarded to animation rooms; server rate-limits + relays. Reads only
  // refs, so it's declared here (ahead of handleSelectFrame's deps).
  const announcePresence = useCallback(() => {
    if (!roomAnimationRef.current) return;
    const frameId = framesRef.current[activeFrameIndexRef.current]?.id;
    mpRef.current?.sendFramePresence?.(activeSceneIdRef.current, frameId);
  }, []);

  const handleSelectFrame = useCallback(
    (index) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current) {
        return; // navigation is frozen while the film renders
      }
      if (index === activeFrameIndexRef.current) {
        return;
      }
      if (playTimerRef.current) {
        stopPlayback();
      }
      activateFrame(index);
      announcePresence(); // tell the crew which cel we hopped to
      markChanged(`Frame ${index + 1}`);
    },
    [activateFrame, announcePresence, markChanged, stopPlayback],
  );

  // Page to another scene: ask the server for its frames+ops; the history
  // handler swaps the flipbook when it lands. Old canvases are dropped by
  // reconcileFrames, so memory stays at one scene's worth.
  const switchScene = useCallback(
    (sceneId) => {
      if (!sceneId) {
        return Promise.resolve(false);
      }
      if (sceneId === activeSceneIdRef.current) {
        return Promise.resolve(true);
      }
      abortActiveStroke();
      if (playTimerRef.current) {
        stopPlayback();
      }
      commitLayersToFrame();
      return new Promise((resolve) => {
        const waiters = sceneWaitersRef.current;
        const done = () => {
          window.clearTimeout(timer);
          resolve(true); // hydrated
        };
        const list = waiters.get(sceneId) || [];
        list.push(done);
        waiters.set(sceneId, list);
        mpRef.current?.sendSceneFetch?.(sceneId);
        // Never wedge an awaiting export if the socket drops mid-switch, but
        // report the timeout as FAILURE (and drop the stale waiter) so the
        // exporter aborts instead of silently encoding blank scenes.
        const timer = window.setTimeout(() => {
          const current = waiters.get(sceneId);
          if (current) {
            const index = current.indexOf(done);
            if (index >= 0) current.splice(index, 1);
            if (current.length === 0) waiters.delete(sceneId);
          }
          resolve(false);
        }, 30000);
      });
    },
    [abortActiveStroke, commitLayersToFrame, stopPlayback],
  );

  const handleSelectScene = useCallback(
    (sceneId) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current) {
        return; // navigation is frozen while the film renders
      }
      switchScene(sceneId);
      const index = scenesRef.current.findIndex((scene) => scene.id === sceneId);
      if (index >= 0) {
        setStatus(`Scene ${index + 1}`);
      }
    },
    [switchScene],
  );

  // A cold frame's raster, built on demand when the idle rasterizer hasn't got
  // there yet (whole-film playback + export both await this, a missing raster
  // must never become a silently blank exported/played cel). Retained frame
  // checkpoints restore inside rasterizeOps; a poisoned one refetches the
  // scene in full (handled by the caller's catch).
  const ensureFrameRasterBlob = useCallback(async (frame) => {
    if (!frame || frame.layers) return null;
    if (frame.raster && !coldRasterStale(frame)) return frame.raster;
    const ticket = rasterTicket(frame);
    const blob = await rasterizeOps(frame.ops || [], frame.layerMeta, frame.checkpoint || null);
    if (blob && framesRef.current.includes(frame) && !frame.layers && rasterTicketCurrent(frame, ticket)) {
      frame.raster = blob;
      frame.rasterCount = (frame.ops || []).length;
      frame.rasterSig = layerRenderSig(frame.layerMeta);
    }
    return blob;
  }, []);

  // ---- Whole-film playback (Phase 4) -----------------------------------------
  // A multi-scene film plays the SHARED film plan end to end: the async walker
  // pages each scene in the background (the history handler does NOT stop
  // playback, playback owns no rAF timer, and its scene fetches are its own),
  // snapshots the scene's cels as cheap raster blobs, and paints decoded
  // bitmaps from a byte-bounded LRU with the same camera math as the
  // exporters. Async scene hydration PAUSES the walker (last good frame stays
  // on screen), it can never skip cels or paint blank ones: a cel whose
  // raster can't be produced aborts playback loudly instead.
  // Cancellation: stopPlayback / unmount / animation-off flip token.cancelled;
  // every await checks it and the finally-block returns to the artist's scene.
  const startFilmPlayback = useCallback(async (planScenes) => {
    if (filmPlaybackRef.current || isExportingVideoRef.current || historyReplayActiveRef.current) return;
    commitLayersToFrame();
    setIsPlaying(true);
    const pendingFetches = new Set();
    const requestedScenes = new Set();
    const token = { cancelled: false, requestedScenes, cancelWaiters: () => {
      for (const cancel of [...pendingFetches]) cancel();
    } };
    const cache = createBitmapCache(48, 96 * 1024 * 1024); // decoded 1600x1000 bitmaps, ~6.4MB each
    filmPlaybackRef.current = { token, cache };
    const context = docContextRef.current;
    const originalSceneId = activeSceneIdRef.current;
    // Eyeball-hidden cels sit out (local preview mute), unless that's everything.
    const hidden = hiddenFramesRef.current;
    let plan = buildFilmPlan(planScenes).filter((shot) => !hidden.has(shot.frameId));
    if (!plan.length) plan = buildFilmPlan(planScenes);
    if (!plan.length || !context) {
      filmPlaybackRef.current = null;
      cache.clear();
      setIsPlaying(false);
      return;
    }
    // sceneId -> Promise<Map(frameId -> blob|null)>, memoized so the walker
    // and the prefetcher share one fetch+snapshot per scene. Scenes behind the
    // playhead are dropped so a long film doesn't pile up blobs.
    const sceneSnapshots = new Map();
    let blobSeed = 0;
    const blobIds = new WeakMap();
    const bitmapFor = (sceneId, frameId, blob) => {
      let id = blobIds.get(blob);
      if (!id) {
        blobSeed += 1;
        id = blobSeed;
        blobIds.set(blob, id);
      }
      return cache.load(`${sceneId}:${frameId}:${id}`, blob);
    };
    const fetchScene = (sceneId) => new Promise((resolve) => {
      if (token.cancelled) { resolve(false); return; }
      const waiters = sceneWaitersRef.current;
      let timer;
      const finish = (ok) => {
        window.clearTimeout(timer);
        pendingFetches.delete(cancel);
        requestedScenes.delete(sceneId);
        const current = waiters.get(sceneId);
        if (current) {
          const at = current.indexOf(done);
          if (at >= 0) current.splice(at, 1);
          if (!current.length) waiters.delete(sceneId);
        }
        resolve(ok);
      };
      const done = () => finish(true);
      const cancel = () => finish(false);
      pendingFetches.add(cancel);
      requestedScenes.add(sceneId);
      const list = waiters.get(sceneId) || [];
      list.push(done);
      waiters.set(sceneId, list);
      timer = window.setTimeout(cancel, 30000);
      mpRef.current?.sendSceneFetch?.(sceneId, plan.find((shot) => shot.sceneId === sceneId)?.frameId || null);
    });
    // Snapshot every planned cel of the loaded scene: hydrated cels encode
    // from their live stack, cold cels reuse/build their raster (checkpoint
    // included). Two workers, serialized inside rasterizeOps, bounded.
    const snapshotScene = (sceneId) => {
      if (!sceneSnapshots.has(sceneId)) {
        sceneSnapshots.set(sceneId, (async () => {
          const map = new Map();
          const frameIds = [...new Set(plan.filter((shot) => shot.sceneId === sceneId).map((shot) => shot.frameId))];
          const worker = async () => {
            for (;;) {
              if (token.cancelled) return;
              const frameId = frameIds.shift();
              if (frameId === undefined) return;
              const frame = framesRef.current.find((item) => item.id === frameId);
              if (!frame || activeSceneIdRef.current !== sceneId) {
                map.set(frameId, null);
                continue;
              }
              try {
                if (frame.layers) {
                  map.set(frameId, await encodeRaster((ctx, w, h) => compositeLayers(ctx, frame.layers, { width: w, height: h })));
                } else {
                  map.set(frameId, await ensureFrameRasterBlob(frame));
                }
              } catch {
                map.set(frameId, null);
              }
            }
          };
          await Promise.all([worker(), worker()]);
          return map;
        })());
      }
      return sceneSnapshots.get(sceneId);
    };
    // Reserve the fetch promise immediately, not only after its history
    // arrives. Otherwise every cel in a scene requests the next scene again.
    const sceneLoads = new Map();
    const loadScene = (sceneId) => {
      if (!sceneLoads.has(sceneId)) {
        sceneLoads.set(sceneId, (async () => {
          if (sceneId !== activeSceneIdRef.current && !(await fetchScene(sceneId))) {
            throw new Error("scene unavailable during film playback");
          }
          if (token.cancelled) return null;
          return snapshotScene(sceneId);
        })());
      }
      return sceneLoads.get(sceneId);
    };
    const paint = (shot, bitmap, t) => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      if (shot.camera && shot.camera !== "none") {
        applyCameraTransform(context, shot.camera, shot.cameraT0 + (shot.cameraT1 - shot.cameraT0) * t, CANVAS_WIDTH, CANVAS_HEIGHT);
      }
      if (bitmap) context.drawImage(bitmap, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      context.setTransform(1, 0, 0, 1, 0, 0);
      blitToDisplay();
    };
    // One shot on screen for its authored hold (rAF-driven; a hidden tab just
    // pauses the film). Camera moves repaint every tick. false = cancelled.
    const playShot = (shot, bitmap) => new Promise((resolve) => {
      const duration = Math.max(40, shot.durationMs);
      const started = performance.now();
      const tick = (now) => {
        if (token.cancelled) {
          resolve(false);
          return;
        }
        const t = (now - started) / duration;
        if (t >= 1) {
          resolve(true);
          return;
        }
        if (shot.camera && shot.camera !== "none") paint(shot, bitmap, t);
        window.requestAnimationFrame(tick);
      };
      paint(shot, bitmap, 0);
      window.requestAnimationFrame(tick);
    });
    // Soundtrack: restart per scene-pass at the exact film-time offset, so a
    // looped scene's picture and sound stay lined up (same rule the
    // single-scene player uses per wrap).
    const sceneFilmStartMs = (sceneId) => planScenes
      .slice(0, Math.max(0, planScenes.findIndex((s) => s.id === sceneId)))
      .reduce((sum, s) => sum + sceneRuntimeMs(s), 0);
    const scenePass = (sceneId) => Math.max(1, scenePassMs(planScenes.find((s) => s.id === sceneId)));
    let lastAudioKey = null;
    const syncAudio = (shot, filmCursorMs) => {
      const passIndex = Math.floor(Math.max(0, filmCursorMs - sceneFilmStartMs(shot.sceneId)) / scenePass(shot.sceneId));
      const key = `${shot.sceneId}:${passIndex}`;
      if (key === lastAudioKey) return;
      lastAudioKey = key;
      soundtrackRef.current.stop?.();
      soundtrackRef.current.stop = soundtrackRef.current.buffer ? playSoundtrack(soundtrackRef.current.buffer, filmCursorMs) : null;
    };
    try {
      let filmCursor = 0;
      for (let i = 0; i < plan.length; i += 1) {
        if (token.cancelled) break;
        const shot = plan[i];
        // Load this scene (awaiting in-flight prefetches), then drop scenes
        // the playhead has passed for good.
        const map = await loadScene(shot.sceneId);
        if (token.cancelled) break;
        // Bounded prefetch: kick the NEXT scene's fetch+snapshot while this
        // one plays (memoized, never more than one extra scene in flight).
        const upcoming = plan.slice(i + 1).find((item) => item.sceneId !== shot.sceneId);
        if (upcoming && !sceneLoads.has(upcoming.sceneId)) {
          // The awaited load on entry reports a failure; don't leak an
          // unhandled rejection from speculative prefetch.
          void loadScene(upcoming.sceneId).catch(() => {});
        }
        if (i % 16 === 0) {
          const remaining = new Set(plan.slice(i).map((item) => item.sceneId));
          for (const key of [...sceneSnapshots.keys()]) {
            if (!remaining.has(key)) {
              sceneSnapshots.delete(key);
              sceneLoads.delete(key);
            }
          }
        }
        const blob = map.get(shot.frameId);
        const bitmap = blob ? await bitmapFor(shot.sceneId, shot.frameId, blob) : null;
        if (token.cancelled) break;
        if (!bitmap) {
          // A planned cel we cannot show: NEVER skip or blank it silently.
          throw new Error("cel raster unavailable during film playback");
        }
        syncAudio(shot, filmCursor);
        filmCursor += Math.max(40, shot.durationMs);
        if (!(await playShot(shot, bitmap))) break;
      }
    } catch {
      if (!token.cancelled) {
        setStatus("Couldn't keep playing the film, stopped at the last good frame.");
        showToast("Couldn't play the whole film on this device.");
      }
    } finally {
      filmPlaybackRef.current = null;
      cache.clear();
      setIsPlaying(false);
      soundtrackRef.current.stop?.();
      soundtrackRef.current.stop = null;
      token.cancelWaiters();
      if (!token.unmounted && originalSceneId && activeSceneIdRef.current !== originalSceneId) {
        void switchScene(originalSceneId); // land back where the artist was working
      } else {
        renderDisplay(); // restore the editable composite over the last frame
      }
    }
  }, [blitToDisplay, commitLayersToFrame, ensureFrameRasterBlob, renderDisplay, showToast, switchScene]);
  startFilmPlaybackRef.current = startFilmPlayback;

  // Frame structure edits: in an animation room these are SHARED mutations.
  // The request goes to the server, which validates caps/locks and echoes it.
  const handleAddFrame = useCallback(() => {
    if (isExportingVideoRef.current || historyReplayActiveRef.current) {
      return;
    }
    if (roomAnimationRef.current) {
      commitLayersToFrame();
      // The anchor frame could have raced a delete server-side, the sceneId
      // makes the server fall back to OUR scene, never scenes[0].
      mpRef.current?.sendFrameAdd?.(framesRef.current[activeFrameIndexRef.current]?.id, null, activeSceneIdRef.current);
      return; // applied on the server echo
    }
    if (framesRef.current.length >= MAX_FRAMES) {
      setStatus(`Loops are capped at ${MAX_FRAMES} frames`);
      return;
    }
    commitLayersToFrame();
    const blank = createFrame({ layers: createDefaultLayers(CANVAS_WIDTH, CANVAS_HEIGHT) });
    const insertAt = activeFrameIndexRef.current + 1;
    framesRef.current.splice(insertAt, 0, blank);
    activateFrame(insertAt);
    syncFrameState();
    markChanged("Frame added");
  }, [activateFrame, commitLayersToFrame, syncFrameState, markChanged]);

  // The reel is at this scene's cel cap. Say so out loud, and give the way
  // forward that actually exists for this person: a host can open a new scene,
  // while a guest in the shared public room (where scene_add is refused) is
  // pointed at making their own animation room. Before this, the + simply went
  // dead with no message, a child read that as a broken app.
  const handleFrameCap = useCallback(() => {
    const cap = animMaxFrames;
    if (isRoomHost) {
      showToast(`This scene is full (${cap} cels), tap 🎬 + for a new scene`, 5200);
      return;
    }
    showToast(`This scene is full (${cap} cels). Start your own animation room for a longer film.`, 6000);
  }, [animMaxFrames, isRoomHost, showToast]);

  const handleDuplicateFrame = useCallback(
    (index) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current) {
        return;
      }
      const source = framesRef.current[index];
      if (!source) {
        return;
      }
      if (roomAnimationRef.current) {
        commitLayersToFrame();
        mpRef.current?.sendFrameAdd?.(source.id, source.id, activeSceneIdRef.current);
        return; // applied on the server echo (pixel-cloned there)
      }
      if (framesRef.current.length >= MAX_FRAMES) {
        setStatus(`Loops are capped at ${MAX_FRAMES} frames`);
        return;
      }
      commitLayersToFrame();
      const copy = cloneFrame(source);
      framesRef.current.splice(index + 1, 0, copy);
      activateFrame(index + 1);
      syncFrameState();
      markChanged("Frame duplicated");
    },
    [activateFrame, commitLayersToFrame, syncFrameState, markChanged],
  );

  const handleDeleteFrame = useCallback(
    (index) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current || framesRef.current.length <= 1) {
        return;
      }
      if (roomAnimationRef.current) {
        mpRef.current?.sendFrameDel?.(framesRef.current[index]?.id);
        return; // applied on the server echo
      }
      framesRef.current.splice(index, 1);
      const nextIndex = Math.max(0, index - 1);
      activateFrame(nextIndex);
      syncFrameState();
      markChanged("Frame deleted");
    },
    [activateFrame, syncFrameState, markChanged],
  );

  const handleMoveFrame = useCallback(
    (index, direction) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current) {
        return;
      }
      const target = index + direction;
      if (target < 0 || target >= framesRef.current.length) {
        return;
      }
      if (roomAnimationRef.current) {
        mpRef.current?.sendFrameMove?.(framesRef.current[index]?.id, target);
        return; // applied on the server echo
      }
      commitLayersToFrame();
      const list = framesRef.current;
      const [moved] = list.splice(index, 1);
      list.splice(target, 0, moved);
      activateFrame(target);
      syncFrameState();
      markChanged("Frame reordered");
    },
    [activateFrame, commitLayersToFrame, syncFrameState, markChanged],
  );

  // Per-frame debounce timers: editing two frames' timings back-to-back must
  // send BOTH updates (a single shared timer would drop the first one).
  const frameDurationSendRef = useRef(new Map());
  const handleFrameDurationChange = useCallback(
    (index, durationMs) => {
      const frame = framesRef.current[index];
      if (!frame) {
        return;
      }
      // FLIPBOOK rooms clamp holds to the server-negotiated 1–3s band; every
      // other room keeps the local 40ms–10s ladder (utils/frameTiming).
      frame.durationMs = clampHoldWithTiming(durationMs, frameTimingRef.current);
      setFrames(framesRef.current.map((item) => ({ id: item.id, durationMs: item.durationMs })));
      dirtyRef.current = true;
      syncVideoTraceRef.current?.(); // holds move every later cel's moment in the clip
      // Shared timing: debounce the relay so slider drags send one message.
      if (roomAnimationRef.current) {
        const timers = frameDurationSendRef.current;
        window.clearTimeout(timers.get(frame.id));
        timers.set(
          frame.id,
          window.setTimeout(() => {
            timers.delete(frame.id);
            mpRef.current?.sendFrameDuration?.(frame.id, frame.durationMs);
          }, 250),
        );
      }
    },
    [],
  );

  // Scene timing (host-only, relayed): loop count + camera move.
  const handleSceneSet = useCallback((sceneId, patch) => {
    if (!roomAnimationRef.current || !sceneId) return;
    mpRef.current?.sendSceneSet?.(sceneId, patch);
  }, []);

  const handleToggleOnion = useCallback(() => {
    setOnionSkin((value) => {
      const next = !value;
      onionSkinRef.current = next;
      renderDisplay();
      return next;
    });
  }, [renderDisplay]);

  // Film-strip eyeball: hide/show a frame LOCALLY (playback + onion skip it).
  const handleToggleFrameHidden = useCallback(
    (frameId) => {
      const next = new Set(hiddenFramesRef.current);
      if (next.has(frameId)) {
        next.delete(frameId);
      } else {
        next.add(frameId);
      }
      hiddenFramesRef.current = next;
      setHiddenFrameIds(next);
      // A neighbor may have joined/left the onion sandwich.
      invalidateCompositeCache();
      renderDisplay();
    },
    [invalidateCompositeCache, renderDisplay],
  );

  // Film-strip scrub: paint transient frame previews driven entirely by refs -
  // one rAF in flight, zero React state per pointer-move (the same cost profile
  // playback already proved at 25fps). pointer-up lands on handleScrubEnd.
  const handleScrub = useCallback(
    (index) => {
      if (isExportingVideoRef.current || historyReplayActiveRef.current) {
        return; // the film renderer owns the display while encoding
      }
      const scrub = scrubStateRef.current;
      if (!scrub.active) {
        // A second finger can start scrubbing mid-stroke, terminate the
        // stroke first (same reasoning as activateFrame).
        abortActiveStroke();
        if (playTimerRef.current) {
          stopPlayback();
        }
        commitLayersToFrame();
        scrub.active = true;
      }
      scrub.index = index;
      if (scrub.raf) {
        return; // coalesce: latest index wins on the next frame
      }
      scrub.raf = window.requestAnimationFrame(() => {
        scrub.raf = 0;
        if (!scrub.active) {
          return;
        }
        const frame = framesRef.current[scrub.index];
        const context = docContextRef.current;
        if (!frame || !context) {
          return;
        }
        context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        paintFrameSync(context, frame, CANVAS_WIDTH, CANVAS_HEIGHT);
        blitToDisplay();
      });
    },
    [abortActiveStroke, blitToDisplay, commitLayersToFrame, stopPlayback],
  );

  const handleScrubEnd = useCallback(
    (index) => {
      const scrub = scrubStateRef.current;
      scrub.active = false;
      if (scrub.raf) {
        window.cancelAnimationFrame(scrub.raf);
        scrub.raf = 0;
      }
      if (index !== activeFrameIndexRef.current) {
        handleSelectFrame(index); // activates + restores the editable composite
      } else {
        renderDisplay(); // back to the editable view (onion, sheet, overlays)
      }
    },
    [handleSelectFrame, renderDisplay],
  );

  // ---- GIF export: composite each frame (paper + layers) downscaled to
  // ImageData, then encode off the main thread in a Web Worker so the tab never
  // freezes during quantization + LZW (W7). Falls back to a synchronous encode
  // if a Worker can't be created. ----

  // Lazily create the GIF worker. Returns null if Workers are unsupported or
  // construction throws (we then fall back to the synchronous encoder).
  const getGifWorker = useCallback(() => {
    if (gifWorkerRef.current !== null) {
      return gifWorkerRef.current || null;
    }
    try {
      gifWorkerRef.current = new Worker(new URL("./utils/gif.worker.js", import.meta.url), {
        type: "module",
      });
    } catch {
      gifWorkerRef.current = false; // sentinel: tried, unavailable
    }
    return gifWorkerRef.current || null;
  }, []);

  const exportGif = useCallback(async () => {
    if (isExportingGif) {
      return;
    }
    if (!(await gateExport())) {
      return;
    }
    if (playTimerRef.current) {
      stopPlayback();
    }
    commitLayersToFrame();
    setIsExportingGif(true);
    setStatus("Encoding GIF…");

    try {
      // Composite each frame (paper + visible layers) to ImageData at GIF size
      // on the main thread; the heavy encode happens off-thread.
      const imageFrames = [];
      for (const frame of framesRef.current) {
        const canvas = document.createElement("canvas");
        canvas.width = GIF_EXPORT_WIDTH;
        canvas.height = GIF_EXPORT_HEIGHT;
        const context = canvas.getContext("2d");
        // Paper background so GIFs (which can't show partial alpha) look right.
        await renderPaper(context, {
          width: GIF_EXPORT_WIDTH,
          height: GIF_EXPORT_HEIGHT,
          textureId: selectedTexture,
        });
        await paintFrameInto(context, frame, GIF_EXPORT_WIDTH, GIF_EXPORT_HEIGHT);
        const imageData = context.getImageData(0, 0, GIF_EXPORT_WIDTH, GIF_EXPORT_HEIGHT);
        imageFrames.push({ data: imageData, delayMs: frame.durationMs });
      }

      const frameCount = framesRef.current.length;
      const worker = getGifWorker();

      let bytes;
      if (worker) {
        const jobId = (gifJobSeedRef.current += 1);
        bytes = await new Promise((resolve, reject) => {
          const handleMessage = (event) => {
            const message = event.data || {};
            if (message.id !== jobId) {
              return;
            }
            worker.removeEventListener("message", handleMessage);
            worker.removeEventListener("error", handleError);
            if (message.ok) {
              resolve(message.bytes);
            } else {
              reject(new Error(message.error || "GIF worker failed"));
            }
          };
          const handleError = (error) => {
            worker.removeEventListener("message", handleMessage);
            worker.removeEventListener("error", handleError);
            reject(error);
          };
          worker.addEventListener("message", handleMessage);
          worker.addEventListener("error", handleError);

          // Transfer each frame's pixel buffer to avoid a copy.
          const payloadFrames = imageFrames.map((frame) => ({
            buffer: frame.data.data.buffer,
            width: frame.data.width,
            height: frame.data.height,
            delayMs: frame.delayMs,
          }));
          worker.postMessage(
            { id: jobId, width: GIF_EXPORT_WIDTH, height: GIF_EXPORT_HEIGHT, frames: payloadFrames },
            payloadFrames.map((frame) => frame.buffer),
          );
        });
      } else {
        // Fallback: encode synchronously on the main thread.
        bytes = encodeGif(
          imageFrames.map((frame) => ({ source: frame.data, delayMs: frame.delayMs })),
          { width: GIF_EXPORT_WIDTH, height: GIF_EXPORT_HEIGHT },
        );
      }

      const blob = new Blob([bytes], { type: "image/gif" });
      downloadBlob(blob, `drawesome-loop-${Date.now()}.gif`);
      setStatus(`GIF exported (${frameCount} frames)`);
    } catch {
      setStatus("GIF export failed");
    } finally {
      setIsExportingGif(false);
    }
  }, [commitLayersToFrame, gateExport, getGifWorker, isExportingGif, renderPaper, selectedTexture, stopPlayback]);

  // Real video export: MP4 where the browser can (H.264 plays everywhere:
  // iMessage, Discord, camera roll), WebM otherwise. Free for everyone.
  // Frames are composited on demand at 1600x1000 (8:5) into the encoder's
  // reusable canvas, so long flipbooks never pile up snapshots in memory.
  const exportVideo = useCallback(async () => {
    if (isExportingVideo) {
      return;
    }
    if (!(await gateExport())) {
      return;
    }
    if (playTimerRef.current || filmPlaybackRef.current) {
      stopPlayback();
    }
    commitLayersToFrame();
    // Multi-scene films stitch EVERY scene into one video: the draw callback
    // pages scenes in via switchScene (memory stays at a scene's worth) and
    // frames resolve by id after each hydration. Single-scene exports snapshot
    // the frame list so remote edits mid-export can't shrink or reorder it.
    // The real-time MediaRecorder fallback can't pause for scene hydration -
    // so a multi-scene film on a browser WITHOUT WebCodecs is REFUSED up
    // front, before a single byte is encoded: no quietly-truncated
    // current-scene-only file with a whole-film label (Phase 4 contract).
    const wantsWholeFilm = roomAnimationRef.current && scenesRef.current.length > 1;
    if (wantsWholeFilm && typeof window.VideoEncoder !== "function") {
      setStatus("Whole-film video needs a newer browser (WebCodecs), export one scene at a time here.");
      showToast("This browser can't encode the whole film. Export each scene, or try a newer browser.", 6000);
      return;
    }
    const multiScene = wantsWholeFilm;
    const originalSceneId = activeSceneIdRef.current;
    let plan;
    if (multiScene) {
      // Every scene, expanded through its loops, with camera progress per shot.
      plan = buildFilmPlan(scenesRef.current);
    } else {
      // This scene only: snapshot the frame list (remote edits mid-export can't
      // shrink or reorder it), still honoring its loops + camera.
      const sceneMeta = scenesRef.current.find((s) => s.id === activeSceneIdRef.current);
      const snapshot = framesRef.current.slice();
      const byId = new Map(snapshot.map((frame) => [frame.id, frame]));
      plan = buildFilmPlan([{
        id: activeSceneIdRef.current,
        loops: sceneMeta?.loops,
        camera: sceneMeta?.camera,
        frames: snapshot.map((frame) => ({ id: frame.id, durationMs: frame.durationMs })),
      }]).map((shot) => ({ ...shot, frame: byId.get(shot.frameId) }));
    }
    if (plan.length === 0) {
      return;
    }
    setIsExportingVideo(true);
    isExportingVideoRef.current = true;
    setStatus("Encoding video…");
    try {
      const width = 1600;
      const height = 1000;
      // The soundtrack slice this export covers: the whole film, or from this
      // scene's start for a single-scene export.
      const filmStartMs = multiScene
        ? 0
        : scenesRef.current
            .slice(0, Math.max(0, scenesRef.current.findIndex((s) => s.id === activeSceneIdRef.current)))
            .reduce((sum, s) => sum + sceneRuntimeMs(s), 0);
      const exportMs = plan.reduce((sum, shot) => sum + shot.durationMs, 0);
      const audio = soundtrackRef.current.buffer ? await renderSoundtrackSlice(soundtrackRef.current.buffer, filmStartMs, exportMs) : null;
      const { blob, ext } = await encodeAnimationVideo({
        width,
        height,
        count: plan.length,
        allowMediaRecorder: !multiScene,
        audio,
        durationMsAt: (i) => plan[i]?.durationMs || DEFAULT_FRAME_DURATION,
        draw: async (context, i) => {
          const item = plan[i];
          if (!item) {
            return;
          }
          if (multiScene && item.sceneId !== activeSceneIdRef.current) {
            const hydrated = await switchScene(item.sceneId);
            if (!hydrated || activeSceneIdRef.current !== item.sceneId) {
              // A failed/hijacked hydration must ABORT the export, never
              // report "Film exported 🎬" with silently blank scenes.
              throw new Error("scene hydration failed");
            }
          }
          const frame = item.frame || framesRef.current.find((f) => f.id === item.frameId);
          if (multiScene && !frame) {
            throw new Error("frame missing after scene switch");
          }
          // A cold cel whose raster the idle queue hasn't built yet must be
          // rendered NOW (checkpoint restore included), never encoded blank.
          if (frame && !frame.layers && (!frame.raster || coldRasterStale(frame))) {
            await ensureFrameRasterBlob(frame);
          }
          await renderPaper(context, { width, height, textureId: selectedTexture });
          if (frame) {
            if (item.camera && item.camera !== "none") {
              // Camera move: composite the whole picture, then re-project the
              // window the camera shows at this shot's midpoint.
              const shotCanvas = exportShotCanvasRef.current || (exportShotCanvasRef.current = document.createElement("canvas"));
              shotCanvas.width = width;
              shotCanvas.height = height;
              const shotCtx = shotCanvas.getContext("2d");
              await renderPaper(shotCtx, { width, height, textureId: selectedTexture });
              await paintFrameInto(shotCtx, frame, width, height);
              drawThroughCamera(context, shotCanvas, item.camera, (item.cameraT0 + item.cameraT1) / 2, width, height);
            } else {
              await paintFrameInto(context, frame, width, height);
            }
          }
        },
        onProgress: (pct) => setStatus(`Encoding film… ${Math.round(pct * 100)}%`),
      });
      downloadBlob(blob, `drawesome-${Date.now()}.${ext}`);
      if (import.meta.env.DEV) {
        window.__drawesomeLastExport = { blob, ext, shots: plan.length, ms: exportMs }; // verify harness only
      }
      setStatus(audio ? `Film exported with sound (.${ext}) 🎬🎵` : `Film exported (.${ext}) 🎬`);
    } catch {
      setStatus("Video export failed on this browser, try Export GIF");
    } finally {
      setIsExportingVideo(false);
      isExportingVideoRef.current = false;
      if (multiScene && originalSceneId && originalSceneId !== activeSceneIdRef.current) {
        switchScene(originalSceneId); // land back where the artist was working
      }
    }
  }, [commitLayersToFrame, ensureFrameRasterBlob, gateExport, isExportingVideo, renderPaper, selectedTexture, showToast, stopPlayback, switchScene]);

  const exportStorybook = useCallback(async () => {
    if (!storybook || isExportingVideo) return;
    if (!(await gateExport())) return;
    const preview = window.open("", "_blank", "noopener");
    if (!preview) {
      showToast("Allow pop-ups to open the printable storybook.");
      return;
    }
    preview.document.title = storybook.title || "Our Story";
    preview.document.body.textContent = "Building your storybook…";
    setIsExportingVideo(true);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/film`, { cache: "no-store", headers: filmAuthHeaders(tokenRef.current) });
      if (!response.ok) throw new Error("book fetch failed");
      const film = await response.json();
      const firstFrameId = film.scenes?.[0]?.frames?.[0]?.id;
      const opsByFrame = new Map();
      for (const op of film.ops || []) {
        const frameId = op.frameId || firstFrameId;
        const list = opsByFrame.get(frameId) || [];
        list.push(op);
        opsByFrame.set(frameId, list);
      }
      // Every frame's shared layer stack rides the film data, so a page renders
      // the layers in order at their opacity (hidden layers stay hidden).
      const layersByFrame = new Map();
      for (const scene of film.scenes || []) {
        for (const frame of scene.frames || []) {
          if (frame?.id) layersByFrame.set(frame.id, frame.layers || null);
        }
      }
      const layerScratch = [];
      const world = document.createElement("canvas");
      world.width = CANVAS_WIDTH;
      world.height = CANVAS_HEIGHT;
      const pages = [];
      for (const page of storybook.pages) {
        const scene = (film.scenes || []).find((item) => item.id === page.sceneId);
        const frameId = scene?.frames?.[0]?.id;
        await replayFrameComposite(
          world,
          frameId ? layersByFrame.get(frameId) : null,
          frameId ? (opsByFrame.get(frameId) || []) : [],
          CANVAS_WIDTH,
          CANVAS_HEIGHT,
          layerScratch,
        );
        const output = document.createElement("canvas");
        output.width = 1200;
        output.height = 750;
        const context = output.getContext("2d");
        await renderPaper(context, { width: output.width, height: output.height, textureId: selectedTexture });
        context.drawImage(world, 0, 0, output.width, output.height);
        pages.push({ image: output.toDataURL("image/jpeg", 0.88), caption: page.caption || "", title: page.title || "" });
      }
      world.width = 1;
      world.height = 1;
      const doc = preview.document;
      doc.body.textContent = "";
      const style = doc.createElement("style");
      style.textContent = "body{font-family:system-ui;margin:24px;color:#30140a}h1{text-align:center}.page{break-after:page;margin:0 auto 28px;max-width:900px}.page img{width:100%;border-radius:16px}.page h2,.page p{text-align:center}@media print{button{display:none}.page{break-after:page}}";
      doc.head.appendChild(style);
      const heading = doc.createElement("h1");
      heading.textContent = storybook.title || "Our Story";
      doc.body.appendChild(heading);
      pages.forEach((page, index) => {
        const section = doc.createElement("section");
        section.className = "page";
        const title = doc.createElement("h2");
        title.textContent = `Page ${index + 1}: ${page.title}`;
        const image = doc.createElement("img");
        image.src = page.image;
        image.alt = title.textContent;
        const caption = doc.createElement("p");
        caption.textContent = page.caption;
        section.append(title, image, caption);
        doc.body.appendChild(section);
      });
      const print = doc.createElement("button");
      print.textContent = "Print or save as PDF";
      print.onclick = () => preview.print();
      doc.body.appendChild(print);
      setStatus("Storybook ready to print");
    } catch {
      preview.document.body.textContent = "Couldn't build this storybook. Close this tab and try again.";
      setStatus("Storybook export failed");
    } finally {
      setIsExportingVideo(false);
    }
  }, [gateExport, isExportingVideo, renderPaper, roomId, selectedTexture, showToast, storybook]);

  // Export the WHOLE production, every part, in order, as one movie. Fully
  // offline: each segment's ops come from /api/rooms/:code/film and replay
  // through the shared op interpreter into ONE reusable world canvas, so a
  // 2-minute film renders memory-flat and never touches the artist's view
  // (you can keep painting while it renders, edits after the fetch just
  // aren't in this cut).
  const exportProduction = useCallback(async () => {
    const activeProduction = productionRef.current;
    if (!activeProduction || isExportingVideo) {
      return;
    }
    if (!(await gateExport())) {
      return;
    }
    if (typeof window.VideoEncoder !== "function") {
      setStatus("Full-film export needs a newer browser (Chrome, Edge, or Safari 16.4+)");
      return;
    }
    setIsExportingVideo(true);
    setStatus("🎬 Gathering the parts…");
    try {
      const width = 1600;
      const height = 1000;
      // 1) Fetch every segment's frame plan + complete visible op log.
      const plan = [];
      let productionSound = null; // the first part with music scores the film
      for (const segment of activeProduction.segments) {
        const response = await fetch(`/api/rooms/${encodeURIComponent(segment.code)}/film`, { cache: "no-store", headers: filmAuthHeaders(tokenRef.current) });
        if (!response.ok) {
          throw new Error("segment fetch failed");
        }
        const film = await response.json();
        if (!productionSound && film.soundtrack?.id) productionSound = film.soundtrack;
        // Warm the module-level stamp cache from this segment's pixel-bearing
        // ops BEFORE any frame renders. Export replays frames in index order,
        // not draw order, so a "reuse" op (stampDataUrl compressed out) can
        // otherwise render before the tip-pixel op and drop the stroke.
        await Promise.all(
          (film.ops || [])
            .filter((op) => op.settings?.dab?.stampDataUrl)
            .map((op) => preloadBrushStamp(op.settings.dab)),
        );
        const firstFrameId = film.scenes?.[0]?.frames?.[0]?.id;
        const opsByFrame = new Map();
        for (const op of film.ops || []) {
          const frameId = op.frameId || firstFrameId;
          const list = opsByFrame.get(frameId) || [];
          list.push(op);
          opsByFrame.set(frameId, list);
        }
        const layersByFrame = new Map();
        for (const scene of film.scenes || []) {
          for (const frame of scene.frames || []) {
            if (frame?.id) layersByFrame.set(frame.id, frame.layers || null);
          }
        }
        for (const shot of buildFilmPlan(film.scenes || [])) {
          plan.push({
            ...shot,
            ops: opsByFrame.get(shot.frameId) || [],
            layers: layersByFrame.get(shot.frameId) || null,
          });
        }
      }
      if (plan.length === 0) {
        setStatus("Nothing to render yet, draw some frames first!");
        return;
      }
      // 2) Offline-replay each frame into a reusable world canvas and encode.
      const world = document.createElement("canvas");
      world.width = CANVAS_WIDTH;
      world.height = CANVAS_HEIGHT;
      const layerScratch = []; // per-layer canvases, reused across shots
      let lastReplayedFrameId = null;
      let productionAudio = null;
      if (productionSound) {
        try {
          const bytes = await (await fetch(`/api/audio/${encodeURIComponent(productionSound.id)}`, { cache: "no-store", headers: filmAuthHeaders(tokenRef.current) })).arrayBuffer();
          const decoded = await decodeSoundtrack(bytes);
          productionAudio = await renderSoundtrackSlice(decoded, 0, plan.reduce((sum, shot) => sum + shot.durationMs, 0));
        } catch {
          productionAudio = null; // silent film beats a failed export
        }
      }
      const { blob, ext } = await encodeAnimationVideo({
        audio: productionAudio,
        width,
        height,
        count: plan.length,
        durationMsAt: (i) => plan[i]?.durationMs || DEFAULT_FRAME_DURATION,
        draw: async (context, i) => {
          const shot = plan[i];
          // Loops replay the same frame many times: skip the offline replay
          // when the world canvas already holds this frame.
          if (lastReplayedFrameId !== shot?.frameId) {
            await replayFrameComposite(world, shot?.layers || null, shot?.ops || [], CANVAS_WIDTH, CANVAS_HEIGHT, layerScratch);
            lastReplayedFrameId = shot?.frameId;
          }
          await renderPaper(context, { width, height, textureId: selectedTexture });
          if (shot?.camera && shot.camera !== "none") {
            drawThroughCamera(context, world, shot.camera, (shot.cameraT0 + shot.cameraT1) / 2, width, height);
          } else {
            context.drawImage(world, 0, 0, width, height);
          }
        },
        onProgress: (pct) => setStatus(`🎬 Rendering "${activeProduction.title}"… ${Math.round(pct * 100)}%`),
      });
      const slug = (activeProduction.title || "film").replace(/[^\w-]+/g, "-").toLowerCase();
      downloadBlob(blob, `${slug}-${Date.now()}.${ext}`);
      setStatus(`🎬 "${activeProduction.title}" exported (.${ext}), premiere time! 🍿`);
    } catch {
      setStatus("Film export hit a snag, try again in a moment");
    } finally {
      setIsExportingVideo(false);
    }
  }, [gateExport, isExportingVideo, renderPaper, selectedTexture]);

  // ---- Replay & Timelapse ----

  // Open the replay player: snapshot the latest frame now (so the player shows
  // current work) then load the recorder's series into state.
  const openReplay = useCallback(async () => {
    const recorder = replayRecorderRef.current;
    if (recorder) {
      await recorder.captureManual();
    }
    setReplaySnapshots(recorder ? recorder.getSnapshots().slice() : []);
    setShowReplay(true);
  }, []);

  // Encode the captured snapshots into a GIF timelapse using the SAME
  // worker-based GIF encoder as the loop export. Returns the GIF bytes (or null).
  const encodeTimelapseBytes = useCallback(async () => {
    const recorder = replayRecorderRef.current;
    const snaps = recorder ? recorder.getSnapshots() : [];
    if (snaps.length === 0) {
      return null;
    }
    // Decode each snapshot Blob to ImageData at snapshot size on the main thread;
    // the heavy quantize + LZW happens off-thread (worker) like the loop export.
    const imageFrames = [];
    for (const snap of snaps) {
      const image = await createImageFromBlob(snap.blob).catch(() => null);
      if (!image) {
        continue;
      }
      const canvas = document.createElement("canvas");
      canvas.width = SNAPSHOT_WIDTH;
      canvas.height = SNAPSHOT_HEIGHT;
      const context = canvas.getContext("2d");
      // 8:5 box: a series saved at the old 4:3 size is un-stretched here.
      drawDocImage(context, image, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
      const imageData = context.getImageData(0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
      // ~10 fps timelapse; the last frame lingers a moment.
      imageFrames.push({ data: imageData, delayMs: 110 });
    }
    if (imageFrames.length > 0) {
      imageFrames[imageFrames.length - 1].delayMs = 900;
    }
    if (imageFrames.length === 0) {
      return null;
    }

    const worker = getGifWorker();
    if (worker) {
      const jobId = (gifJobSeedRef.current += 1);
      return new Promise((resolve, reject) => {
        const handleMessage = (event) => {
          const message = event.data || {};
          if (message.id !== jobId) {
            return;
          }
          worker.removeEventListener("message", handleMessage);
          worker.removeEventListener("error", handleError);
          if (message.ok) {
            resolve(message.bytes);
          } else {
            reject(new Error(message.error || "GIF worker failed"));
          }
        };
        const handleError = (error) => {
          worker.removeEventListener("message", handleMessage);
          worker.removeEventListener("error", handleError);
          reject(error);
        };
        worker.addEventListener("message", handleMessage);
        worker.addEventListener("error", handleError);
        const payloadFrames = imageFrames.map((frame) => ({
          buffer: frame.data.data.buffer,
          width: frame.data.width,
          height: frame.data.height,
          delayMs: frame.delayMs,
        }));
        worker.postMessage(
          { id: jobId, width: SNAPSHOT_WIDTH, height: SNAPSHOT_HEIGHT, frames: payloadFrames },
          payloadFrames.map((frame) => frame.buffer),
        );
      });
    }
    // Fallback: synchronous encode on the main thread.
    return encodeGif(
      imageFrames.map((frame) => ({ source: frame.data, delayMs: frame.delayMs })),
      { width: SNAPSHOT_WIDTH, height: SNAPSHOT_HEIGHT },
    );
  }, [getGifWorker]);

  const exportTimelapse = useCallback(async () => {
    if (isExportingTimelapse) {
      return;
    }
    if (!(await gateExport())) {
      return;
    }
    setIsExportingTimelapse(true);
    setStatus("Encoding timelapse…");
    try {
      const bytes = await encodeTimelapseBytes();
      if (!bytes) {
        setStatus("No snapshots to export yet");
        return;
      }
      const blob = new Blob([bytes], { type: "image/gif" });
      downloadBlob(blob, `drawesome-timelapse-${Date.now()}.gif`);
      setStatus("Timelapse exported");
    } catch {
      setStatus("Timelapse export failed");
    } finally {
      setIsExportingTimelapse(false);
    }
  }, [encodeTimelapseBytes, gateExport, isExportingTimelapse]);

  // Share the timelapse straight to the OS share sheet (socials, iMessage,
  // etc.), the shareable "watch it draw" artifact is the growth loop.
  //
  // The artifact is NEVER a GIF: Instagram/Android share targets flatten an
  // animated GIF to its first frame, and a process timelapse's first frame is
  // near-blank paper (the receiver saw a white picture). We prepare an MP4
  // (H.264) when the browser encodes it, else an explicit finished-frame PNG;
  // "Save GIF" stays as a separate, explicit download. Encoding is async, so
  // the tap's user activation can be gone by share time, in that case the
  // prepared file is parked in `preparedShare` and the replay player shows a
  // separate "tap to share" button (a fresh gesture) to complete it.
  const shareTimelapse = useCallback(
    async ({ themed = false } = {}) => {
      if (isExportingTimelapse) return;
      if (!(await gateExport())) return;
      const recorder = replayRecorderRef.current;
      const snaps = recorder ? recorder.getSnapshots() : [];
      if (snaps.length === 0) {
        setStatus("Draw a bit first, no timelapse yet!");
        return;
      }
      shareAbortRef.current?.abort();
      const controller = new AbortController();
      shareAbortRef.current = controller;
      setPreparedShare(null);
      setIsExportingTimelapse(true);
      setStatus("Preparing your video…");
      try {
        // The Inktober border only ever lands on the export pixels, the
        // stored art and the room's mural are untouched.
        const useTheme = themed && seasonalEvent;
        const asset = await buildReplayShareAsset({
          snapshots: snaps,
          width: SNAPSHOT_WIDTH,
          height: SNAPSHOT_HEIGHT,
          signal: controller.signal,
          themed: useTheme,
          prompt: useTheme ? roomPrompt : null,
          eventLabel: useTheme ? "Inktober 2026" : null,
        });
        if (!asset) {
          setStatus("Draw a bit first, no timelapse yet!");
          return;
        }
        const fileName = asset.kind === "mp4" ? "drawesome-timelapse.mp4" : "drawesome-drawing.png";
        const file = new File([asset.blob], fileName, { type: asset.mime });
        const promptBit = seasonalEvent && roomPrompt ? ` (Inktober prompt: “${roomPrompt}”)` : "";
        const shareData = {
          files: [file],
          title: "Watch my drawing come together! 🎨",
          text: `I made this on Drawesome${promptBit}, watch it draw itself!`,
          url: initialLocal ? `${window.location.origin}/draw` : `${window.location.origin}/join/${roomId}`,
        };
        const outcome = await shareFile(file, shareData);
        if (outcome === "shared") {
          setStatus("Shared your timelapse! 🎉");
        } else if (outcome === "needs-gesture") {
          // The encode consumed the tap's user activation, park the prepared
          // file; the replay player's "tap to share" button finishes it.
          setPreparedShare({ blob: asset.blob, file, shareData, kind: asset.kind });
          setStatus(asset.kind === "mp4" ? "Your video is ready, tap to share it!" : "Your drawing is ready, tap to share it!");
        } else if (outcome === "aborted") {
          setStatus("Share dismissed, nothing left your device");
        } else {
          // Desktop / unsupported: download the artifact so it can be shared.
          downloadBlob(asset.blob, fileName);
          setStatus(asset.kind === "mp4" ? "Saved your timelapse video, share it anywhere!" : "Saved your finished drawing, share it anywhere!");
        }
      } catch (err) {
        // AbortError = a newer prepare (or closing the player) cancelled this one.
        if (err?.name !== "AbortError") setStatus("Couldn't make the timelapse, try again");
      } finally {
        setIsExportingTimelapse(false);
      }
    },
    [gateExport, isExportingTimelapse, roomId, roomPrompt, seasonalEvent, initialLocal],
  );

  // Complete a prepared share from a FRESH tap (the replay player's ready
  // button). Re-runs the account gate: signing out (or an expired session)
  // after preparing must NOT let the artifact leave the device.
  const sharePreparedTimelapse = useCallback(async () => {
    const prepared = preparedShare;
    if (!prepared) {
      return;
    }
    if (!(await gateExport())) {
      setPreparedShare(null); // logged out / expired: the prepared share is invalidated
      return;
    }
    const outcome = await shareFile(prepared.file, prepared.shareData);
    if (outcome === "shared") {
      setPreparedShare(null);
      setStatus("Shared your timelapse! 🎉");
    } else if (outcome === "aborted") {
      setStatus("Share dismissed, it's still ready when you are");
    } else if (outcome === "unsupported") {
      setPreparedShare(null);
      downloadBlob(prepared.blob, prepared.file.name);
      setStatus("Saved it, share it anywhere!");
    } else if (outcome !== "needs-gesture") {
      setStatus("Couldn't share that, try again");
    }
  }, [gateExport, preparedShare]);

  // ---- Paint Space locker ----

  // Apply an updater to the locker, persist it (IndexedDB, else localStorage),
  // and only commit to React state if the write SUCCEEDS. On failure we surface
  // an honest status and leave the previous state intact (no silent drop).
  const persistPaintSpace = useCallback(async (updater) => {
    const next = updater(paintSpaceAssetsRef.current);
    try {
      await savePaintSpace(next);
    } catch {
      setStatus("Couldn't save to Paint Space, storage full");
      return false;
    }
    paintSpaceAssetsRef.current = next;
    setPaintSpaceAssets(next);
    // Best-effort cloud push (debounced; no-op when signed out / local-only).
    if (!initialLocal) schedulePush();
    return true;
  }, [initialLocal]);

  const saveStickerToSpace = useCallback(async () => {
    commitLayersToFrame();
    const stickerCanvas = await composeCanvas({ transparent: true });
    const thumbCanvas = await composeCanvas({ width: SPACE_THUMB_WIDTH, height: SPACE_THUMB_HEIGHT, transparent: true });
    const asset = createAsset({
      kind: "sticker",
      title: `Sticker ${todayName()}`,
      payload: { image: await canvasToDataUrl(stickerCanvas) },
      thumbnail: await canvasToDataUrl(thumbCanvas),
    });
    if (await persistPaintSpace((current) => addAsset(current, asset))) {
      setStatus("Saved sticker to Paint Space");
    }
  }, [commitLayersToFrame, composeCanvas, persistPaintSpace]);

  const saveTemplateToSpace = useCallback(async () => {
    commitLayersToFrame();
    const fullCanvas = await composeCanvas();
    const thumbCanvas = await composeCanvas({ width: SPACE_THUMB_WIDTH, height: SPACE_THUMB_HEIGHT });
    const asset = createAsset({
      kind: "template",
      title: `Template ${todayName()}`,
      payload: { image: await canvasToDataUrl(fullCanvas), textureId: selectedTexture },
      thumbnail: await canvasToDataUrl(thumbCanvas),
    });
    if (await persistPaintSpace((current) => addAsset(current, asset))) {
      setStatus("Saved template to Paint Space");
    }
  }, [commitLayersToFrame, composeCanvas, persistPaintSpace, selectedTexture]);

  const savePaletteToSpace = useCallback(async () => {
    // Recent colors first, then current selection, de-duped.
    const colors = [];
    for (const color of [selectedColor, ...recentColors]) {
      if (color && !colors.includes(color)) {
        colors.push(color);
      }
    }
    if (colors.length === 0) {
      setStatus("Pick a color first");
      return;
    }
    const asset = createAsset({
      kind: "palette",
      title: `Palette ${todayName()}`,
      payload: { colors: colors.slice(0, MAX_PALETTE_COLORS) },
    });
    if (await persistPaintSpace((current) => addAsset(current, asset))) {
      setStatus("Saved palette to Paint Space");
    }
  }, [persistPaintSpace, recentColors, selectedColor]);

  const saveLoopToSpace = useCallback(async () => {
    commitLayersToFrame();
    const loopFrames = [];
    for (const frame of framesRef.current) {
      // 200x125 keeps the canvas's 8:5 ratio (200x150 squashed the art).
      const canvas = document.createElement("canvas");
      canvas.width = SPACE_THUMB_WIDTH;
      canvas.height = SPACE_THUMB_HEIGHT;
      await paintFrameInto(canvas.getContext("2d"), frame, SPACE_THUMB_WIDTH, SPACE_THUMB_HEIGHT);
      loopFrames.push({ image: canvas.toDataURL("image/png"), durationMs: frame.durationMs });
    }
    const asset = createAsset({
      kind: "loop",
      title: `Loop ${todayName()}`,
      payload: { frames: loopFrames },
      thumbnail: loopFrames[0]?.image || "",
    });
    if (await persistPaintSpace((current) => addAsset(current, asset))) {
      setStatus(`Saved ${loopFrames.length}-frame loop to Paint Space`);
    }
  }, [commitLayersToFrame, persistPaintSpace]);

  // Save the timelapse GIF as a `loop`-kind Paint Space asset (timelapse asset).
  // Mirrors timelapse_assets: frame_count, format gif, safety_status pending.
  const saveTimelapseToSpace = useCallback(async () => {
    const recorder = replayRecorderRef.current;
    const snaps = recorder ? recorder.getSnapshots() : [];
    if (snaps.length === 0) {
      setStatus("No snapshots to save yet");
      return;
    }
    setIsExportingTimelapse(true);
    setStatus("Saving timelapse…");
    try {
      const bytes = await encodeTimelapseBytes();
      if (!bytes) {
        setStatus("No snapshots to save yet");
        return;
      }
      const blob = new Blob([bytes], { type: "image/gif" });
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => resolve("");
        reader.readAsDataURL(blob);
      });
      // Thumbnail = the most recent snapshot.
      const thumb = await createImageFromBlob(snaps[snaps.length - 1].blob).catch(() => null);
      let thumbUrl = "";
      if (thumb) {
        const tCanvas = document.createElement("canvas");
        tCanvas.width = SPACE_THUMB_WIDTH;
        tCanvas.height = SPACE_THUMB_HEIGHT;
        drawDocImage(tCanvas.getContext("2d"), thumb, SPACE_THUMB_WIDTH, SPACE_THUMB_HEIGHT);
        thumbUrl = tCanvas.toDataURL("image/png");
      }
      const asset = createAsset({
        kind: "loop",
        title: `Timelapse ${todayName()}`,
        payload: {
          gif: dataUrl,
          isTimelapse: true,
          format: "gif",
          frame_count: snaps.length,
          safety_status: "pending",
        },
        thumbnail: thumbUrl,
      });
      if (await persistPaintSpace((current) => addAsset(current, asset))) {
        setStatus(`Saved timelapse (${snaps.length} frames) to Paint Space`);
      }
    } catch {
      setStatus("Couldn't save timelapse");
    } finally {
      setIsExportingTimelapse(false);
    }
  }, [encodeTimelapseBytes, persistPaintSpace]);

  // Remix from a replay snapshot: restore that downscaled frame as a fresh
  // single-layer artwork (reuses the gallery/template restore path).
  const remixFromSnapshot = useCallback(
    async (snapshot) => {
      if (!snapshot?.blob) {
        return;
      }
      if (paintGate("remix")) return;
      if (roomRefusesPaint()) return; // locked room / finished story page (see restoreDraft)
      if (inkOnlyRef.current) {
        setStatus("Remix is paused in the Ink & Pencil room, keep drawing in ink ✒️");
        return;
      }
      if (roomAnimationRef.current) {
        setStatus("Remix in a drawing room, this room is a shared animation");
        return;
      }
      pushHistory("full");
      const layer = createLayer({ name: "Remix", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
      const image = await createImageFromBlob(snapshot.blob).catch(() => null);
      if (image) {
        // Snapshot is downscaled; draw it scaled up to the full art canvas.
        layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      }
      const frame = adoptRoomFrameId(createFrame({ layers: [layer] }));
      framesRef.current = [frame];
      activeFrameIndexRef.current = 0;
      layersRef.current = frame.layers;
      activeLayerIdRef.current = frame.activeLayerId;
      renderDisplay();
      syncLayerState();
      syncFrameState();
      setShowReplay(false);
      markChanged("Remixed from replay");
    },
    [adoptRoomFrameId, markChanged, paintGate, roomRefusesPaint, pushHistory, renderDisplay, syncFrameState, syncLayerState],
  );

  // ---- AI Assist handlers (local helpers; consent-gated) ----

  const handleAiConsent = useCallback(async ({ profileKind, guardianApproved }) => {
    const saved = await saveAiConsent({ profileKind, guardianApproved });
    setAiConsent(saved);
    setStatus("AI Assist turned on");
  }, []);

  const handleAiRevoke = useCallback(async () => {
    const revoked = await revokeAiConsent();
    setAiConsent(revoked);
    setStatus("AI Assist turned off");
  }, []);

  // Apply an AI palette generation to the studio swatches.
  const handleApplyAiPalette = useCallback((generation) => {
    const colors = generation?.output?.colors || [];
    if (colors.length === 0) {
      return;
    }
    setRecentColors(colors.slice(0, MAX_PALETTE_COLORS));
    setSelectedColor(colors[colors.length - 1]); // a saturated mid-tone, not the light anchor
    setStatus(`Applied AI palette (${generation.input?.rule || "harmony"})`);
  }, []);

  // Apply an AI brush-recipe generation to the current brush settings.
  const handleApplyAiBrushRecipe = useCallback(
    (generation) => {
      const recipe = generation?.output?.brush_recipe;
      if (!recipe) {
        return;
      }
      if (inkOnlyRef.current) {
        setStatus("Brush recipes stay on the shelf in the Ink & Pencil room ✒️");
        return;
      }
      const settings = recipeToBrushSettings(recipe, { color: selectedColor });
      const brush = brushCatalog.find((item) => item.id === settings.brush);
      if (brush?.tier === "studio" && !studioUnlocked) {
        setShowStore(true);
        setStatus("That recipe uses a studio brush, unlock with the Creator Brushes pack");
        return;
      }
      setActiveBrushRecipe(null);
      setSelectedBrush(settings.brush);
      setSelectedTool("brush");
      setBrushSize(settings.size);
      setBrushOpacity(settings.opacity);
      setBrushVariation(settings.variation);
      setStatus("Applied AI brush recipe");
    },
    [selectedColor, studioUnlocked],
  );

  const handleUseAiPrompt = useCallback((generation) => {
    const prompt = generation?.output?.prompt;
    if (prompt) {
      setStatus(`Prompt: ${prompt}`);
    }
  }, []);

  // ---- Brush Studio handlers ----

  // Apply a brush recipe (from the studio or a saved card) to the current brush.
  const handleApplyBrushRecipe = useCallback(
    async (recipe) => {
      if (!recipe) {
        return;
      }
      if (inkOnlyRef.current) {
        setStatus("Brush recipes stay on the shelf in the Ink & Pencil room ✒️");
        return;
      }
      const settings = recipeToBrushSettings(recipe, { color: selectedColor });
      const brush = brushCatalog.find((item) => item.id === settings.brush);
      if (brush?.tier === "studio" && !studioUnlocked) {
        setShowStore(true);
        setStatus("That brush uses a studio base, unlock with the Creator Brushes pack");
        return;
      }
      if (settings.dab?.shape === "stamp") {
        setStatus("Loading brush tip...");
        const ready = await preloadBrushStamp(settings.dab);
        if (!ready) {
          setStatus("Couldn't load that brush tip");
          return;
        }
        setActiveBrushRecipe(recipe);
      } else {
        setActiveBrushRecipe(null);
      }
      setSelectedBrush(settings.brush);
      setSelectedTool("brush");
      setBrushSize(settings.size);
      setBrushOpacity(settings.opacity);
      setBrushVariation(settings.variation);
      setStatus("Brush applied");
    },
    [selectedColor, studioUnlocked],
  );

  // Save a brush recipe to the Paint Space locker as a kind: "brush" asset.
  const handleSaveBrushRecipe = useCallback(
    async (recipe, { name, tags }) => {
      const fields = buildBrushAssetFields(recipe, { tags });
      const asset = createAsset({
        kind: "brush",
        title: name || "My Brush",
        payload: fields.payload,
        brush_recipe: fields.brush_recipe,
        visibility: fields.visibility,
        moderation_status: fields.moderation_status,
      });
      if (await persistPaintSpace((current) => addAsset(current, asset))) {
        setStatus("Saved brush to Paint Space");
      }
    },
    [persistPaintSpace],
  );

  const handleSaveImportedBrushes = useCallback(
    async (tips, { fileName } = {}) => {
      const baseName = (fileName || "ABR Brushes").replace(/\.[^.]+$/i, "");
      const assets = tips.map((tip, index) => {
        const recipe = {
          baseBrush: "stamp",
          size: 36,
          opacity: 0.9,
          variation: 0.12,
          glow: false,
          textured: true,
          tipDataUrl: tip.tipDataUrl,
          tipId: "",
        };
        const fields = buildBrushAssetFields(recipe, { tags: ["ABR", tip.source || "Photoshop"] });
        return createAsset({
          kind: "brush",
          title: tips.length === 1 ? baseName : `${baseName} ${index + 1}`,
          payload: fields.payload,
          brush_recipe: fields.brush_recipe,
          visibility: fields.visibility,
          moderation_status: fields.moderation_status,
        });
      });
      if (assets.length === 0) {
        return 0;
      }
      if (await persistPaintSpace((current) => [...assets, ...current])) {
        setStatus(`Imported ${assets.length} ABR brush tip${assets.length === 1 ? "" : "s"} to Paint Space`);
        return assets.length;
      }
      return 0;
    },
    [persistPaintSpace],
  );

  // Publish a community brush pack from selected locker assets. Submit-for-review
  // sets the pack status pending + adds an asset_moderation_queue entry (mirrors
  // the schema). Admin approval is a SEPARATE later agent, so the pack will not
  // appear in browse until approved. Local/mock only.
  const handlePublishPack = useCallback((request) => {
    const { pack, queued } = publishPack(request);
    setShowPublishPack(false);
    if (queued) {
      setStatus(`"${pack.title}" submitted for review (pending moderation)`);
    } else {
      setStatus(`"${pack.title}" saved as a private pack`);
    }
  }, []);

  const handleRenameAsset = useCallback(
    async (asset) => {
      const title = window.prompt("Rename asset:", asset.title);
      if (title && title.trim()) {
        await persistPaintSpace((current) =>
          renamePaintSpaceAsset(current, asset.id, title.trim()),
        );
      }
    },
    [persistPaintSpace],
  );

  const handleDeleteAsset = useCallback(
    async (asset) => {
      if (await persistPaintSpace((current) => removeAsset(current, asset.id))) {
        setStatus("Asset deleted");
      }
    },
    [persistPaintSpace],
  );

  // Apply a saved asset back onto the canvas / studio state.
  const handleUseAsset = useCallback(
    async (asset) => {
      // Ink-only rooms: stickers/templates/loops paste pixels and brush
      // recipes carry non-native dabs, all of them would diverge from the
      // room's ink/pencil op truth. Palettes (color only) stay available.
      if (inkOnlyRef.current && asset.kind !== "palette") {
        setStatus("Paint Space stamps and recipes stay on the shelf in the Ink & Pencil room ✒️");
        setShowPaintSpace(false);
        return;
      }
      if (asset.kind === "sticker") {
        // Stamp the sticker onto the active layer, centered at full size.
        const active = getActiveLayer();
        if (!active || active.locked) {
          setStatus(active ? "Layer is locked" : "No active layer");
          return;
        }
        const image = await createImage(asset.payload?.image).catch(() => null);
        if (image) {
          pushHistory();
          active.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
          invalidateMixPrefetch(active); // direct, unmarked layer write
          renderDisplay();
          syncLayerState();
          markChanged("Sticker stamped");
        }
        setShowPaintSpace(false);
        return;
      }

      if (asset.kind === "template") {
        if (roomAnimationRef.current) {
          setStatus("Templates can't replace a shared animation, use them in a drawing room");
          setShowPaintSpace(false);
          return;
        }
        pushHistory();
        setSelectedTexture(asset.payload?.textureId || "linen");
        const layer = createLayer({ name: "Template", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
        const image = await createImage(asset.payload?.image).catch(() => null);
        if (image) {
          layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        }
        // Reset to a single frame holding just the template artwork.
        const frame = adoptRoomFrameId(createFrame({ layers: [layer] }));
        framesRef.current = [frame];
        activeFrameIndexRef.current = 0;
        layersRef.current = frame.layers;
        activeLayerIdRef.current = frame.activeLayerId;
        renderDisplay();
        syncLayerState();
        syncFrameState();
        markChanged("Template loaded");
        setShowPaintSpace(false);
        return;
      }

      if (asset.kind === "palette") {
        const colors = asset.payload?.colors || [];
        if (colors.length > 0) {
          setRecentColors(colors);
          setSelectedColor(colors[0]);
          setStatus("Palette loaded");
        }
        setShowPaintSpace(false);
        return;
      }

      if (asset.kind === "brush") {
        const recipe = asset.brush_recipe || asset.payload?.brush_recipe;
        handleApplyBrushRecipe(recipe);
        setShowPaintSpace(false);
        return;
      }

      if (asset.kind === "loop") {
        // Timelapse loops store a baked GIF (payload.gif), not editable frames,
        // so they can't be loaded back into the frame editor.
        if (asset.payload?.isTimelapse) {
          setStatus("Timelapse clips are for viewing/sharing, not editing");
          setShowPaintSpace(false);
          return;
        }
        // Shared frames are server state now: locally swapping in a saved loop
        // would fork this client from the room. Loop editing returns once
        // "load a loop INTO the shared timeline" exists as a relayed action.
        if (roomAnimationRef.current) {
          setStatus("Saved loops can't be loaded into a shared animation room (yet!)");
          setShowPaintSpace(false);
          return;
        }
        if (framesRef.current.length <= 1 && (asset.payload?.frames || []).length > 1) {
          setStatus("Multi-frame loops need an animation room, try the 🎬 Animation Studio!");
          setShowPaintSpace(false);
          return;
        }
        const savedFrames = asset.payload?.frames || [];
        if (savedFrames.length === 0) {
          return;
        }
        pushHistory();
        const rebuilt = [];
        for (const item of savedFrames) {
          const layer = createLayer({ name: "Frame", width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
          const image = await createImage(item.image).catch(() => null);
          if (image) {
            layer.canvas.getContext("2d").drawImage(image, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
          }
          rebuilt.push(createFrame({ layers: [layer], durationMs: item.durationMs || DEFAULT_FRAME_DURATION }));
        }
        framesRef.current = rebuilt;
        activeFrameIndexRef.current = 0;
        layersRef.current = rebuilt[0].layers;
        activeLayerIdRef.current = rebuilt[0].activeLayerId;
        renderDisplay();
        syncLayerState();
        syncFrameState();
        markChanged(`Loaded ${rebuilt.length}-frame loop`);
        setShowPaintSpace(false);
      }
    },
    [adoptRoomFrameId, getActiveLayer, handleApplyBrushRecipe, invalidateMixPrefetch, markChanged, pushHistory, renderDisplay, syncFrameState, syncLayerState],
  );

  // ---- Initialization ----

  // ---- Realtime multiplayer wiring ----------------------------------------

  // The shared friends canvas is created lazily on first remote op so a purely
  // solo session never allocates it.
  // Friends' strokes land on the SAME shared canvas everyone paints on (the base
  // layer), so strokes stack in arrival order and anyone can paint over anyone.
  // Load (or clear) the room's coloring sheet image and re-render.
  const loadSheetImage = useCallback(
    (id) => {
      const version = ++sheetLoadVersion.current;
      if (!id) {
        sheetImageRef.current = null;
        sheetRectRef.current = null;
        renderDisplay();
        return;
      }
      const applySrc = (src) => {
        const img = new Image();
        img.crossOrigin = "anonymous"; // keep the export canvas untainted
        img.onload = () => {
          if (version !== sheetLoadVersion.current) return;
          img.dataset.sheetId = id;
          const scale = Math.min(CANVAS_WIDTH / img.width, CANVAS_HEIGHT / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          sheetRectRef.current = { x: (CANVAS_WIDTH - w) / 2, y: (CANVAS_HEIGHT - h) / 2, w, h };
          sheetImageRef.current = img;
          renderDisplay();
        };
        img.src = src;
      };
      // Advent pages ("advent:7"): served by the server once released and published.
      const adventDay = adventSheetDay(id);
      if (adventDay) {
        applySrc(adventSheetUrl(adventDay));
        return;
      }
      // Library sheets (id is "lib:<filename>") are served as a static PNG.
      if (id.startsWith("lib:")) {
        applySrc(sheetFullUrl(id.slice(4)));
        return;
      }
      // Flag rooms (/planet): "flag:US" is the pinned line-art of that flag,
      // shipped with the build. Color goes UNDER the lines like any sheet.
      if (/^flag:[A-Z]{2}$/.test(id)) {
        applySrc(`/flags-lineart/${id.slice(5)}.png`);
        return;
      }
      if (id.startsWith("remix:")) {
        const postId = id.slice(6);
        if (/^wp_[a-z0-9]{1,40}$/i.test(postId)) {
          setSheetMode("under");
          applySrc(`/api/wall/${encodeURIComponent(postId)}/frame/0`);
        }
        return;
      }
      // Custom admin uploads AND user trace photos come back as a data URL.
      const roomQuery = id.startsWith("ai_") ? "?room=" + encodeURIComponent(roomId) : "";
      fetch(`/api/sheets/${id}${roomQuery}`, { cache: "no-store", headers: filmAuthHeaders(tokenRef.current) })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.image) applySrc(data.image);
        })
        .catch(() => {});
    },
    [renderDisplay, roomId],
  );

  // Trace-a-photo: read a chosen photo, downscale it, run a best-effort NSFW
  // pre-check, then hand it to the server (which host-gates + validates it) as
  // the room's traced underlay. Defaults the overlay to "under" (trace on top).
  // ---- Soundtrack + rotoscope clip -------------------------------------------
  // Apply server soundtrack meta: fetch + decode the bytes once per client.
  const applySoundtrack = useCallback((meta) => {
    const state = soundtrackRef.current;
    state.meta = meta;
    state.buffer = null;
    setSoundtrack(meta);
    setSoundtrackBusy(false);
    if (!meta?.id) return;
    fetch(`/api/audio/${encodeURIComponent(meta.id)}`, { cache: "no-store", headers: filmAuthHeaders(tokenRef.current) })
      .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error("audio fetch failed"))))
      .then((bytes) => decodeSoundtrack(bytes))
      .then((buffer) => {
        if (soundtrackRef.current.meta?.id === meta.id) soundtrackRef.current.buffer = buffer;
      })
      .catch(() => {
        if (soundtrackRef.current.meta?.id === meta.id) showToast("Couldn't load the soundtrack on this device");
      });
  }, [showToast]);

  // Pick an audio file → decode locally (proves it plays + reads its length)
  // → send to the room. `null` removes the current soundtrack.
  const handleSoundtrackFile = useCallback(async (file) => {
    if (!roomAnimationRef.current) return;
    if (!file) {
      mpRef.current?.sendSoundtrack?.(null);
      return;
    }
    if (file.size > SOUNDTRACK_MAX_BYTES) {
      showToast("That audio file is too big (8MB max), try a shorter clip or an MP3");
      return;
    }
    setSoundtrackBusy(true);
    try {
      const decoded = await decodeSoundtrack(await file.arrayBuffer());
      const dataUrl = await fileToDataUrl(file);
      mpRef.current?.sendSoundtrack?.(dataUrl, file.name, Math.round(decoded.duration * 1000));
      showToast("🎵 Adding your soundtrack…");
    } catch {
      setSoundtrackBusy(false);
      showToast("That file isn't audio we can play here, try an MP3, M4A or WAV");
    }
  }, [showToast]);

  // Film time of the active cel: previous scenes' runtime + earlier cels' holds.
  const activeCelFilmMs = useCallback(() => {
    const sceneIndex = scenesRef.current.findIndex((s) => s.id === activeSceneIdRef.current);
    const before = scenesRef.current.slice(0, Math.max(0, sceneIndex)).reduce((sum, s) => sum + sceneRuntimeMs(s), 0);
    let within = 0;
    for (let i = 0; i < activeFrameIndexRef.current && i < framesRef.current.length; i += 1) {
      within += clampHold(framesRef.current[i].durationMs);
    }
    return before + within;
  }, []);

  // Seek the clip to the active cel's moment and repaint once it's decoded.
  const syncVideoTrace = useCallback(() => {
    const trace = videoTraceRef.current;
    if (!trace || !trace.visible) return;
    seekVideoTrace(trace, trace.offsetMs + activeCelFilmMs()).then((ok) => {
      if (ok && videoTraceRef.current === trace) renderDisplay();
    });
  }, [activeCelFilmMs, renderDisplay]);
  useEffect(() => {
    syncVideoTraceRef.current = syncVideoTrace;
  }, [syncVideoTrace]);

  const removeVideoTrace = useCallback(() => {
    disposeVideoTrace(videoTraceRef.current);
    videoTraceRef.current = null;
    setVideoTrace(null);
    renderDisplay();
  }, [renderDisplay]);
  useEffect(() => () => disposeVideoTrace(videoTraceRef.current), []);

  const handleVideoTraceFile = useCallback(async (file) => {
    if (!file) return;
    if (file.size > VIDEO_TRACE_MAX_BYTES) {
      showToast("That clip is too big (200MB max), trim it first");
      return;
    }
    try {
      const trace = await createVideoTrace(file);
      disposeVideoTrace(videoTraceRef.current);
      videoTraceRef.current = trace;
      setVideoTrace({ name: trace.name, durationMs: trace.durationMs, opacity: trace.opacity, offsetMs: trace.offsetMs, visible: trace.visible });
      showToast("🎥 Clip loaded, only you can see it. Draw over each cel!");
      syncVideoTrace();
    } catch (error) {
      showToast(error?.message || "Couldn't load that clip");
    }
  }, [showToast, syncVideoTrace]);

  const updateVideoTrace = useCallback((patch) => {
    const trace = videoTraceRef.current;
    if (!trace) return;
    Object.assign(trace, patch);
    setVideoTrace({ name: trace.name, durationMs: trace.durationMs, opacity: trace.opacity, offsetMs: trace.offsetMs, visible: trace.visible });
    if ("offsetMs" in patch || "visible" in patch) {
      if (trace.visible) syncVideoTrace();
      else renderDisplay();
    } else {
      renderDisplay();
    }
  }, [renderDisplay, syncVideoTrace]);

  // Add blank cels after the last one until the clip is covered at the active
  // cel's hold (capped by the room's per-scene frame cap).
  const matchFramesToClip = useCallback(() => {
    const trace = videoTraceRef.current;
    if (!trace || !roomAnimationRef.current) return;
    const hold = clampHold(framesRef.current[activeFrameIndexRef.current]?.durationMs || DEFAULT_FRAME_DURATION);
    const needed = framesToCoverClip(trace, hold) - framesRef.current.length;
    const room = animMaxFrames - framesRef.current.length;
    const count = Math.min(needed, room);
    if (count <= 0) {
      showToast(needed <= 0 ? "Your cels already cover the clip" : `This scene is full (${animMaxFrames} cels), start a new scene for the rest`);
      return;
    }
    const lastId = framesRef.current[framesRef.current.length - 1]?.id;
    for (let i = 0; i < count; i += 1) {
      window.setTimeout(() => mpRef.current?.sendFrameAdd?.(lastId, null, activeSceneIdRef.current), i * 80);
    }
    showToast(`Adding ${count} cels to cover the clip…`);
  }, [animMaxFrames, showToast]);

  const handleTracePhotoFile = useCallback(
    async (file) => {
      if (!file || !file.type.startsWith("image/")) return;
      if (paintGate("trace-a-photo")) { setTraceBusy(false); return; }
      if (roomRefusesPaint()) { setTraceBusy(false); return; } // the room refuses a guest's photo while locked
      setTraceBusy(true);
      try {
        // Downscale to a sane max so the WS payload + everyone's decode stay light.
        const bmp = await createImageBitmap(file).catch(() => null);
        if (!bmp) { showToast("Couldn't read that photo, try another."); return; }
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
        const w = Math.max(1, Math.round(bmp.width * scale));
        const h = Math.max(1, Math.round(bmp.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
        bmp.close?.();
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        // Best-effort content check before it ever leaves this device. The
        // server host-gate is the real control; this catches obvious mistakes.
        const score = await classifyImageNsfw(dataUrl);
        if (score != null && score >= 0.5) {
          showToast("🚫 That photo can't be used here. Try a different one.");
          return;
        }
        setSheetMode("under"); // a photo is a tracing underlay, not line-art on top
        mpRef.current?.sendTracePhoto?.(dataUrl);
        showToast("📷 Photo added, trace away! Everyone can draw over it.");
      } catch {
        showToast("Couldn't add that photo, try again.");
      } finally {
        setTraceBusy(false);
      }
    },
    [paintGate, roomRefusesPaint, showToast],
  );

  // Remote ops land on the frame AND LAYER they were drawn on (op.frameId +
  // op.layerId; an untagged op = the first frame's bottom layer, where every
  // legacy stroke has always gone). In animation rooms every frame is shared
  // state, and now so is every layer: two people can ink different cels, or
  // different layers of the same cel, simultaneously.
  const frameLayerTarget = useCallback((frame, layerId) => {
    const layers = frame?.layers;
    if (!layers || !layers.length) {
      return null;
    }
    if (layerId == null) {
      return layers[0];
    }
    return layers.find((layer) => layer.id === layerId) || layers[0];
  }, []);

  // Land a remote in-progress stroke on ITS frame's layer ONCE at its
  // stroke opacity (#62) and forget it, including its last-point entry, which
  // previously leaked one point per stroke forever.
  const commitRemoteStroke = useCallback(
    (strokeId, entry) => {
      if (entry.buf) {
        // Strict resolve: if the stroke's frame raced a delete, drop the
        // buffer rather than smearing it onto whichever frame is first now.
        const frame = entry.frameId
          ? framesRef.current.find((item) => item.id === entry.frameId) || null
          : framesRef.current[0] || null;
        const layer = frameLayerTarget(frame, entry.layerId);
        const ctx = layer ? layer.canvas.getContext("2d") : null;
        if (ctx && entry.buf.has()) {
          // Stage-2/3: flush the dab renderer + run the commit passes (wet
          // edge / impasto / paper grain), then the single opacity-stamped
          // commit (legacy strokes: no-op).
          prepareStrokeCommit(entry.buf, entry.renderer, entry.fx);
          entry.buf.commit(ctx, entry.opacity);
          // The wet-mix mirror only tracks the bottom layer of the frame on screen.
          if (frame && isActiveFrame(frame)) {
            markMixDirty(layer, entry.buf.bounds());
          }
          touchFrame(entry.frameId); // that cel's proxy/thumb are stale
        }
        entry.buf.dispose();
      }
      remoteStrokesRef.current.delete(strokeId);
      remoteStrokeLastRef.current.delete(strokeId);
    },
    [frameLayerTarget, isActiveFrame, markMixDirty, touchFrame],
  );

  // Idle sweep: while any remote stroke is open, check every 2s and commit
  // strokes that stopped receiving points (their end-op was lost, a dropped
  // socket or a legacy client). Clears itself once the map empties.
  const ensureRemoteSweep = useCallback(() => {
    if (remoteSweepRef.current) {
      return;
    }
    remoteSweepRef.current = window.setInterval(() => {
      const strokes = remoteStrokesRef.current;
      const now = Date.now();
      let committed = false;
      for (const [strokeId, entry] of strokes) {
        if (now - entry.lastTouch > REMOTE_STROKE_IDLE_MS) {
          commitRemoteStroke(strokeId, entry);
          committed = true;
        }
      }
      if (strokes.size === 0) {
        window.clearInterval(remoteSweepRef.current);
        remoteSweepRef.current = 0;
      }
      if (committed) {
        nsfwWatcherRef.current?.markDirty();
        scheduleRemoteRender();
      }
    }, 2000);
  }, [commitRemoteStroke, scheduleRemoteRender]);

  // Commit every open remote stroke (history replay leaves legacy strokes -
  // ops with no end marker, open; deleting entries mid-iteration is safe).
  const commitAllRemoteStrokes = useCallback(() => {
    for (const [strokeId, entry] of remoteStrokesRef.current) {
      commitRemoteStroke(strokeId, entry);
    }
  }, [commitRemoteStroke]);

  // Apply one remote op onto the shared mural. `draw` ops carry incremental points
  // keyed by strokeId (we connect consecutive points per stroke); `shape` / `text`
  // / `image` are one-shot. Non-eraser draw ops build in a per-stroke buffer and
  // land on the base layer at their end-op (uniform stroke opacity, #62).
  const applyRemoteOp = useCallback(
    (op) => {
      if (!op) {
        return;
      }
      // Route the op to ITS frame (op.frameId; untagged = first frame). Ops
      // for a frame that no longer exists (raced a delete) are dropped -
      // resolveOpFrame only falls back for untagged legacy ops.
      const frame = op.frameId
        ? framesRef.current.find((item) => item.id === op.frameId) || null
        : framesRef.current[0] || null;
      // The op's LAYER: the one it names, else the bottom layer (legacy ops).
      const targetLayer = frameLayerTarget(frame, op.layerId);
      if (!frame || !targetLayer) {
        return;
      }
      const ctx = targetLayer.canvas.getContext("2d");
      if (op.kind === "draw") {
        const strokes = remoteStrokesRef.current;
        let entry = strokes.get(op.strokeId);
        const settings = op.settings || entry?.settings || {};
        const opSymmetry = normalizeSymmetry(settings.symmetry || "none");
        if (!op.symmetryExpanded && opSymmetry.copies > 1) {
          const paths = transformPointsBySymmetry(op.points || [], opSymmetry, CANVAS_WIDTH, CANVAS_HEIGHT);
          paths.forEach((points, copyIndex) => {
            applyRemoteOpRef.current?.({
              ...op,
              strokeId: `${op.strokeId}:sym${copyIndex}`,
              points,
              settings: { ...settings, symmetry: normalizeSymmetry("none") },
              symmetryExpanded: true,
            });
          });
          return;
        }
        if (!op.settings && !entry) {
          const queued = remoteStampQueueRef.current.get(op.strokeId);
          if (queued) {
            queued.ops.push(op);
          }
          return;
        }
        const pendingDab = settings.v >= 3 ? getStrokeDab(settings) : null;
        if (pendingDab?.shape === "stamp" && !isBrushStampReady(pendingDab)) {
          let queued = remoteStampQueueRef.current.get(op.strokeId);
          if (!queued) {
            queued = { ops: [], loading: false };
            remoteStampQueueRef.current.set(op.strokeId, queued);
          }
          queued.ops.push(op);
          if (!queued.loading) {
            queued.loading = true;
            preloadBrushStamp(pendingDab).then((ok) => {
              const readyQueue = remoteStampQueueRef.current.get(op.strokeId);
              remoteStampQueueRef.current.delete(op.strokeId);
              if (!ok || !readyQueue) {
                return;
              }
              for (const queuedOp of readyQueue.ops) {
                applyRemoteOpRef.current?.(queuedOp);
              }
              scheduleRemoteRender();
            });
          }
          return;
        }
        const lastMap = remoteStrokeLastRef.current;
        let last = lastMap.get(op.strokeId);
        if (settings.brush === "eraser") {
          // Erasing must keep cutting the real layer live (a buffered
          // destination-out can't preview holes through committed art).
          // Seeded ops roll the shared per-point dice (eraserRand) so the
          // live cut matches the painter, history replay and cold-frame
          // rasters; seedless legacy ops keep Math.random (documented).
          for (const point of op.points || []) {
            drawBrushSegment(ctx, last || point, point, settings, eraserRand(settings, point));
            last = point;
          }
          invalidateMixPrefetch(targetLayer); // direct, unmarked write to that layer
          touchFrame(frame.id); // pixels landed directly, proxy/thumb are stale
          if (op.end) {
            lastMap.delete(op.strokeId);
          } else {
            lastMap.set(op.strokeId, last);
          }
          return;
        }
        if (settings.brush === "smudge" || settings.brush === "goo") {
          // Ignore smudge/goo in public rooms (the server drops these too -
          // this is belt-and-braces against a hacked/stale client). The
          // finger-paint room is the exception: smearing is the whole toy.
          if (roomAudienceRef.current === "kid_safe" && !roomFingerPaintRef.current) {
            return;
          }
          // Legacy smudge ops (no `v`) edit LAYER 0 directly, no stroke
          // buffer; everyone replays them against layer 0 in server op
          // order, so history replay is deterministic and live overlap
          // divergence self-heals on the next history frame. v3 ops (Stage
          // 4) fall through to the buffered path below like every brush:
          // makeStrokeEntryCore builds their drag / blend renderer over this
          // frame's layer 0 (smudgeSource) and the buffer commits there -
          // the same normalizer decides in every consumer.
          if (settings.brush === "smudge" && !normalizeSmudgeSettings(settings).v3) {
            const strokes = remoteStrokesRef.current;
            let entry = strokes.get(op.strokeId);
            if (!entry) {
              entry = {
                buf: null, // nothing to buffer / commit, end just cleans up
                opacity: 1,
                lastTouch: 0,
                renderer: null,
                fx: null,
                frameId: frame.id,
                layerId: targetLayer.id,
                smudge: makeSmudgeRenderer(settings, ctx.canvas),
              };
              strokes.set(op.strokeId, entry);
              ensureRemoteSweep();
            }
            entry.lastTouch = Date.now();
            for (const point of op.points || []) {
              entry.smudge.addPoints(ctx, [point]); // one at a time, batching-proof
            }
            invalidateMixPrefetch(targetLayer); // direct, unmarked write to that layer
            touchFrame(frame.id); // smudge drags layer 0 directly, proxy/thumb stale
            if (op.end) {
              commitRemoteStroke(op.strokeId, entry); // buf is null: pure cleanup
            }
            return;
          }
        }
        if (!entry) {
          let buffered = 0;
          for (const open of strokes.values()) {
            if (open.buf) {
              buffered += 1;
            }
          }
          // The shared entry core (buffer / dab renderer / commit passes / pad
          // / opacity / commit composite), the same builder the local stroke
          // and opReplay start from, so nothing is decided differently here.
          // Past the cap (buffered: false) the stroke is flagged (buf: null)
          // onto the legacy direct per-segment path, its end-op then has
          // nothing to commit. Null = a v3 op whose inline dab can't render.
          const core = makeStrokeEntryCore(settings, sampleMix, { buffered: buffered < REMOTE_BUFFER_CAP, smudgeSource: ctx.canvas });
          if (!core) {
            return;
          }
          entry = {
            ...core,
            settings,
            lastTouch: 0,
            frameId: frame.id, // the stroke's home frame, commit + overlays use it
            layerId: targetLayer.id, // and its home layer, so the commit lands there
          };
          strokes.set(op.strokeId, entry);
          ensureRemoteSweep();
        }
        entry.lastTouch = Date.now();
        const seeded = settings.seed != null; // legacy ops carry no seed
        if (entry.buf) {
          for (const point of op.points || []) {
            if (entry.buf.ensure(point.x, point.y, entry.pad).overflow) {
              // Outgrew the 2048² cap: bank the buffer into the layer and
              // restart it here (rare, visually-minor opacity seam). Commit
              // passes run per chunk; final = false keeps the dab walk
              // state alive across the restart (no end()) and restarts the
              // renderer's ink bbox with the buffer.
              prepareStrokeCommit(entry.buf, entry.renderer, entry.fx, false);
              entry.buf.commit(ctx, entry.opacity);
              if (isActiveFrame(frame)) {
                markMixDirty(targetLayer, entry.buf.bounds());
              }
              touchFrame(frame.id); // chunk banked into the layer early
              entry.buf.reset();
              entry.buf.ensure(point.x, point.y, entry.pad);
            }
            if (entry.renderer) {
              // One point at a time so batch boundaries can never matter.
              entry.renderer.addPoints(entry.buf.getCtx(), [point], entry.buf.base());
            } else {
              drawBrushSegment(entry.buf.getCtx(), last || point, point, entry.drawSettings, seeded ? pointRand(settings.seed, point.x, point.y) : Math.random);
            }
            last = point;
          }
        } else if (!entry.skip) {
          for (const point of op.points || []) {
            drawBrushSegment(ctx, last || point, point, settings, seeded ? pointRand(settings.seed, point.x, point.y) : Math.random);
            last = point;
          }
          invalidateMixPrefetch(targetLayer); // direct, unmarked write to that layer
          touchFrame(frame.id); // over-cap legacy path draws the layer directly
        }
        if (op.end) {
          commitRemoteStroke(op.strokeId, entry);
        } else {
          lastMap.set(op.strokeId, last);
        }
      } else if (op.kind === "shape") {
        drawShapeSymmetric(ctx, op.tool, op.start, op.end, op.opts || {}, CANVAS_WIDTH, CANVAS_HEIGHT);
        invalidateMixPrefetch(targetLayer); // direct, unmarked write to that layer
        touchFrame(frame.id);
      } else if (op.kind === "fill") {
        // A friend's fill: flood THIS screen's raster of that layer from the
        // same point with the same numbers (utils/fill.js). Open remote strokes
        // are still in their buffers, exactly as in every other replay of the
        // room, so they land on top of the fill here too. A fill this version
        // cannot read is skipped, like an unknown kind.
        // The flood never leaves the op's box (applyFillOp clips to it).
        const fill = normalizeFillOp(op);
        if (!fill) return undefined;
        const box = applyFillOp(targetLayer.canvas, op, 1, 1, { keepMask: true });
        // Remembered so this painter's next fill can be a recolour of it, but
        // only when this screen filled exactly what the friend's did.
        lastFillRef.current = box && box.n === fill.n && box.x0 === fill.box[0] && box.y0 === fill.box[1] && box.w === fill.box[2] && box.h === fill.box[3]
          ? { canvas: targetLayer.canvas, box: fill.box, n: fill.n, result: box }
          : null;
        if (box) {
          if (isActiveFrame(frame)) {
            markMixDirty(targetLayer, box); // a marked write, like the painter's own
          }
          touchFrame(frame.id);
        }
      } else if (op.kind === "text") {
        drawText(ctx, op.point, op.text, op.opts || {});
        invalidateMixPrefetch(targetLayer); // direct, unmarked write to that layer
        touchFrame(frame.id);
      } else if (op.kind === "image" && op.dataUrl) {
        // Only an inline raster is ever loaded, see utils/safeImage.js.
        const image = remoteOpImage(op.dataUrl);
        if (!image) return undefined;
        const epoch = historyReplayEpochRef.current;
        // Track the decode: a scene hydration (and the film exporter waiting
        // on it) isn't complete until embedded images have actually landed.
        const settled = new Promise((resolve) => {
          image.onload = () => {
            if (epoch !== historyReplayEpochRef.current || !framesRef.current.includes(frame)) {
              resolve();
              return;
            }
            ctx.drawImage(image, op.x, op.y, op.w, op.h);
            touchFrame(frame.id);
            if (isActiveFrame(frame)) {
              markMixDirty(targetLayer, { x0: op.x, y0: op.y, w: op.w, h: op.h });
              renderDisplay();
            }
            resolve();
          };
          image.onerror = () => resolve();
        });
        pendingAssetLoadsRef.current.push(settled);
        image.src = op.dataUrl;
        return settled;
      }
    },
    [commitRemoteStroke, ensureRemoteSweep, frameLayerTarget, invalidateMixPrefetch, isActiveFrame, markMixDirty, renderDisplay, sampleMix, scheduleRemoteRender, touchFrame],
  );

  useEffect(() => {
    applyRemoteOpRef.current = applyRemoteOp;
  }, [applyRemoteOp]);

  // Apply a catch-up history frame in bounded slices, yielding to the event
  // loop and repainting between slices so a huge mural no longer freezes the
  // main thread for tens of seconds (the old synchronous forEach did exactly
  // that, the canvas stayed blank until the last op landed). Returns a promise
  // that settles once every op is applied; `liveLocalStrokeId` is skipped the
  // same way the old loop did (our own in-flight stroke's echo is re-delivered
  // from the local buffer, not replayed).
  const replayHistoryChunked = useCallback(
    (ops, liveLocalStrokeId, epoch) => {
      const isCurrent = () => historyReplayEpochRef.current === epoch;
      // A run of recolours (chained fills, utils/fill.js) is filled once, in
      // its last colour: a joiner pays for one flood, not one per colour tried.
      const plan = fillReplayPlan(ops, (op) => {
        const frame = op.frameId ? framesRef.current.find((item) => item.id === op.frameId) || null : framesRef.current[0] || null;
        const layer = frameLayerTarget(frame, op.layerId);
        return frame && layer ? `${frame.id}|${layer.id}` : null;
      });
      return replayInSlices(ops, async (op) => {
        // Decode a stamp before applying later operations, just like images.
        const dab = op?.kind === "draw" && op.settings?.v >= 3 ? getStrokeDab(op.settings) : null;
        if (dab?.shape === "stamp" && !isBrushStampReady(dab)) await preloadBrushStamp(dab);
        if (!isCurrent()) return;
        if (plan.skip.has(op)) {
          // Painted by the first fill of its run (the substitute below).
        } else if (!(op?.kind === "draw" && liveLocalStrokeId && op.strokeId === liveLocalStrokeId)) {
          await applyRemoteOp(plan.substitute.get(op) || op);
        }
        if (isCurrent() && typeof op?.opId === "number" && op.opId > lastOpIdRef.current) {
          lastOpIdRef.current = op.opId;
        }
      }, { isCurrent, onSlice: renderDisplay });
    },
    [applyRemoteOp, frameLayerTarget, renderDisplay],
  );

  // Buffers are transient: drop the idle sweep and every open stroke buffer
  // (local + remote) when the studio unmounts (room hop / route change).
  useEffect(
    () => () => {
      historyReplayEpochRef.current += 1;
      historyReplayActiveRef.current = false;
      deferredMpMessagesRef.current = [];
      pendingSnapshotRef.current = null;
      window.clearTimeout(resyncBackoffRef.current.timer);
      if (filmPlaybackRef.current) {
        filmPlaybackRef.current.token.cancelled = true; // the walker's finally cleans up
        filmPlaybackRef.current.token.unmounted = true;
        filmPlaybackRef.current.token.cancelWaiters?.();
        filmPlaybackRef.current = null;
      }
      if (remoteSweepRef.current) {
        window.clearInterval(remoteSweepRef.current);
        remoteSweepRef.current = 0;
      }
      for (const entry of remoteStrokesRef.current.values()) {
        entry.buf?.dispose();
      }
      remoteStrokesRef.current.clear();
      remoteStampQueueRef.current.clear();
      localStrokeRef.current?.buf?.dispose();
      for (const copy of localStrokeRef.current?.copies || []) copy.buf?.dispose();
      localStrokeRef.current = null;
      releaseBrushSprites(); // sprite atlases / tint ring: rebuilt lazily by the next studio
    },
    [],
  );

  // The room refused one of this painter's fills (fill_denied: the frame
  // holds as many fill boxes as every join can afford, utils/fill.js). Take
  // exactly that fill back off this screen, so it keeps showing what everyone
  // else sees. The reply names the fill (`ref`); an older server's reply does
  // not, and then it is the latest fill sent. Fills sent after it on the same
  // layer (accepted ones) are put back on top, as the room has them.
  const takeBackRefusedFill = useCallback(
    (data) => {
      lastFillRef.current = null; // the next fill is no recolour of anything here
      const full = data.reason === "fill_full";
      // Hidden fills count against the budget too (the room says when some do).
      const hiddenNote = data.hidden === true ? " Hidden fills count too: a host can remove them." : "";
      const list = sentFillsRef.current;
      const index = typeof data.ref === "number" ? list.findIndex((sent) => sent.ref === data.ref) : list.length - 1;
      const refused = index >= 0 ? list[index] : null;
      if (index >= 0) list.splice(index, 1);
      const stayedHere = () => showToast((full
        ? "🪣 That fill stayed on your screen only: this picture is full of fills."
        : "🪣 That fill stayed on your screen only: this picture already has lots of big fills.") + hiddenNote);
      const history = historyRef.current;
      const at = refused?.entry && Date.now() - refused.at < 20000 ? history.indexOf(refused.entry) : -1;
      if (at < 0) {
        stayedHere();
        return;
      }
      // Every undo step above it must be a later fill of ours on the same
      // layer (still the active one), or this screen cannot rebuild them.
      const later = history.slice(at + 1).map((entry) => list.find((sent) => sent.entry === entry) || null);
      const sameLayer = (sent) => sent && sent.layerId === refused.layerId;
      if (later.some((sent) => !sameLayer(sent)) || (later.length && activeLayerIdRef.current !== refused.layerId)) {
        stayedHere();
        return;
      }
      history.length = at; // the refused step and the ones above it
      // One step fewer now: the newest step a push pushed off the bottom fits back.
      const dropped = [refused, ...later].map((sent) => sent.pushed?.dropped).filter(Boolean).pop();
      if (dropped) history.unshift(dropped);
      applySnapshot(refused.entry); // also re-applies friends' ops since (see replaySharedOpsSince)
      if (!later.length) {
        redoRef.current = refused.pushed?.redo || [];
      } else {
        const layer = layersRef.current.find((item) => item.id === refused.layerId);
        for (const sent of later) {
          historyRef.current.push(Object.assign(snapshotActiveLayer(layersRef.current, activeLayerIdRef.current), { sharedMark: sharedOpLogRef.current.mark() }));
          sent.entry = historyRef.current[historyRef.current.length - 1];
          sent.pushed = null;
          const box = layer ? applyFillOp(layer.canvas, sent.op) : false;
          if (box) markMixDirty(layer, box);
        }
        bumpFrameStamp(framesRef.current[activeFrameIndexRef.current]?.id);
        invalidateCompositeCache();
        renderDisplay();
      }
      updateHistoryCounts();
      refreshActiveThumbnail();
      showToast((full
        ? "🪣 This picture is full of fills, so that one didn't stick. Use the brush, or clear the page to fill again."
        : "🪣 This picture already has lots of big fills, so that one didn't stick. Small fills still work, or use the brush.") + hiddenNote);
    },
    [applySnapshot, bumpFrameStamp, invalidateCompositeCache, markMixDirty, refreshActiveThumbnail, renderDisplay, showToast, updateHistoryCounts],
  );

  // Friends' fills, gathered while they arrive back to back (pendingFillRef).
  // A fill marked `chain` on the same frame and layer with the same box and
  // pixel count as the one waiting covers exactly its pixels (the room checked
  // the claim), and a fill SETS every pixel it covers, so the run floods once:
  // the first fill, in the last one's colour and opacity (forced, as in
  // fillReplayPlan, whose replays give the same pixels as the whole run).
  const flushRemoteFills = useCallback(() => {
    const pending = pendingFillRef.current;
    if (!pending) return;
    pendingFillRef.current = null;
    window.clearTimeout(pending.timer);
    pending.msgs.forEach((msg, index) => {
      handleMpMessageRef.current?.({
        ...msg,
        fillFlush: true,
        fillApply: index === 0 && pending.msgs.length > 1 ? pending.apply : undefined,
        fillSkip: index > 0,
      });
    });
  }, []);
  flushRemoteFillsRef.current = flushRemoteFills;

  const queueRemoteFill = useCallback((data) => {
    const op = data.op;
    const pending = pendingFillRef.current;
    const last = pending?.last;
    const firstFrameId = framesRef.current[0]?.id;
    if (
      last
      && op.chain === 1
      && (op.frameId || firstFrameId) === (last.frameId || firstFrameId)
      && (op.layerId || null) === (last.layerId || null)
      && Array.isArray(op.box) && Array.isArray(last.box)
      && op.n === last.n
      && op.box.every((value, index) => value === last.box[index])
    ) {
      pending.msgs.push(data);
      pending.last = op;
      pending.apply = { ...pending.msgs[0].op, color: op.color, opacity: op.opacity, force: true };
      return;
    }
    if (pending) flushRemoteFills();
    pendingFillRef.current = { msgs: [data], last: op, apply: op, timer: window.setTimeout(flushRemoteFills, 0) };
  }, [flushRemoteFills]);

  const handleMpMessage = useCallback(
    (data) => {
      const film = filmPlaybackRef.current;
      if (film && (
        (data.type === "resync" && data.reason !== "rate_limited")
        || data.type === "clear" || data.type.startsWith("layer_")
        || data.type === "scene_del" || data.type === "frame_del"
        || (data.type === "history" && !film.token.requestedScenes?.has(data.sceneId))
      )) {
        // Moderation/rebuilds cannot leave hidden ink playing from snapshots.
        // Histories explicitly fetched by the walker are the only exception.
        stopPlayback();
      }
      // A friend's fill waits a moment (pendingFillRef); anything else that
      // arrives puts it on the canvas first, so it keeps its place in the room's order.
      const freshFill = data.type === "op" && data.op?.kind === "fill" && !data.fillFlush;
      if (pendingFillRef.current && !freshFill) flushRemoteFillsRef.current?.();
      // While a catch-up history frame is still applying in slices, defer the
      // canvas-mutating types so they land after it (stream order). They drain
      // when the replay settles, see replayHistoryChunked's completion.
      if (historyReplayActiveRef.current && DEFERRED_MP_TYPES.has(data.type)) {
        deferredMpMessagesRef.current.push(data);
        return;
      }
      // Paint bots and the Messy Bots round keep their own state (useRoomBots).
      if (roomBotsRef.current?.onMessage(data)) return;
      switch (data.type) {
        case "connected": {
          // We're IN. A sign-in gate raised by an earlier (guest) attempt is
          // stale now, it used to stay up over a room we'd already joined.
          setSigninGate(null);
          // A fresh connection supersedes work from the previous socket
          // (including an unanswered name change: its reply died with it).
          pendingRenameRef.current = null;
          historyReplayEpochRef.current += 1;
          historyReplayActiveRef.current = false;
          deferredMpMessagesRef.current = [];
          pendingSnapshotRef.current = null;
          checkpointNackSentRef.current = false; // a new connection may offer checkpoints again
          baselineRefusalsRef.current = 0;
          window.clearTimeout(resyncBackoffRef.current.timer);
          resyncBackoffRef.current = { timer: 0, target: null, attempts: 0 };
          // Per-frame hold bounds (FLIPBOOK: 1000..3000/default 1000; absent
          // everywhere else, normalizeFrameTiming rejects malformed shapes).
          frameTimingRef.current = normalizeFrameTiming(data.frameTiming);
          setRoomFrameTiming(frameTimingRef.current);
          myUserIdRef.current = data.userId;
          if (sheetLoadVersion.current > 0) {
            // A moderator may have removed a sheet while we were offline.
            // The server will send its current sheet after the join history.
            setSheetId(null);
            loadSheetImage(null);
          }
          if (colorEntryRef.current === "joining") {
            const friendsRoom = data.audience === "friends" && !data.hasSheet && !data.locked
              && !data.sketchbook && !data.inkOnly && !data.storybook && !data.phone;
            // The public room this person just made for an advent page. Without accounts that
            // room has no owner (no host), and setting a sheet there is open to every member.
            const adventPublic = requestedAdvent.current && data.audience === "kid_safe" && !data.hasSheet && !data.locked
              && (data.isHost || !isCloudConfigured);
            colorEntryRef.current = friendsRoom || adventPublic ? "choose" : "";
          }
          // Join curtain: the room answered. Only the history frame that
          // follows actually puts art on the canvas, so this is not "done" yet.
          setJoinStep((step) => Math.max(step, 2));
          // Re-apply a saved name/color so the artist keeps their identity
          // across reconnects (and eventually, sign-in).
          const saved = profileRef.current;
          if (!data.friendNickname && saved?.name && saved.name !== data.userName) {
            mpRef.current?.sendRename?.(saved.name, saved.color);
          }
          // Does this room have the film strip? (FLIPBOOK, or a private room
          // whose host enabled it.) Frames arrive in the history frame next.
          roomAnimationRef.current = !!data.animation;
          setRoomAnimation(!!data.animation);
          if (Number.isFinite(data.animMaxFrames)) setAnimMaxFrames(data.animMaxFrames);
          if (data.soundtrack !== undefined) applySoundtrack(data.soundtrack || null);
          productionRef.current = data.production || null;
          setProduction(data.production || null);
          // Learn our ownership/host standing for this room from the server.
          isRoomHostRef.current = !!data.isHost;
          setIsRoomHost(!!data.isHost);
          setIsRoomOwner(!!data.isOwner);
          setRoomLocked(!!data.locked);
          setRoomTitle(data.roomTitle || null);
          // Artist studios: paint permission is server-authoritative. True in
          // every other audience (the ref's default), false for an artist
          // room's watchers until the owner approves (role_changed).
          canPaintRef.current = data.canPaint !== false;
          paintRequestCountRef.current = 0;
          // Today's drawing prompt for this room (public prompt rooms / the
          // last theme-vote winner).
          setRoomPrompt(data.prompt || null);
          setRoomCalendarEvent(data.calendarEvent || null);
          setCanPlanHere(data.canPlan === true);
          // Wet-canvas state + any theme vote already running ride the
          // handshake, so late joiners (and reconnects) sync both.
          roomWetRef.current = !!data.wetCanvas;
          setRoomWet(!!data.wetCanvas);
          roomBrushModeRef.current = data.brushMode === "fun" ? "fun" : "realistic";
          setRoomBrushMode(roomBrushModeRef.current);
          roomSymmetryRef.current = normalizeSymmetry(data.symmetry || "none");
          setRoomSymmetry(roomSymmetryRef.current);
          setRoomOrchestra(!!data.orchestra);
          setRoomQuest(data.quests || null);
          setStorybook(data.storybook || null);
          setRemixSource(data.remixSource || null);
          setRoomVote(data.vote ? { options: data.vote.options || [], endsAt: data.vote.endsAt || 0, counts: data.vote.counts || [0, 0, 0], myChoice: null } : null);
          // Remember this room (with its friendly title) so it shows up under
          // "Your rooms" in the switcher for quick hopping back, plus the
          // mention-watch capability (our name here + the server-issued key)
          // so the notify socket can subscribe to @mentions later.
          recordRecentRoom(
            roomId,
            data.roomTitle || null,
            Date.now(),
            data.mentionKey ? { name: data.userName, key: data.mentionKey } : undefined,
            { private: data.audience ? data.audience === "friends" : undefined },
          );
          // Mute is re-applied by the server on (re)connect for signed-in users,
          // so trust the handshake rather than optimistically clearing it.
          setMutedSelf(!!data.muted);
          roomAudienceRef.current = data.audience || null;
          setRoomAudience(data.audience || null);
          // Sketchbook page rooms (saved or unsaved). An UNSAVED page room is
          // kid_safe (not artist_public), so the audience alone can't tell it
          // apart from an ordinary public mural: these flags say "page room"
          // and "the device's own unsaved book".
          setMpSketchbookPage(!!data.sketchbook);
          setMpSketchbookUnsaved(!!data.sketchbookUnsaved);
          roomFingerPaintRef.current = !!data.fingerPaint;
          setRoomFingerPaint(!!data.fingerPaint);
          // Ink-only (Ink & Pencil / INKTOBER): the handshake tells us the
          // room is ink/pencil/eraser-only and carries the seasonal event
          // state. Snap the local tool/brush inside the room's rules so a
          // restored draft or a pre-join marker can't paint divergent art
          // (the server refuses non-ink ops, they'd be local-only).
          const roomIsInkOnly = !!data.inkOnly;
          applyInkOnlyTools(roomIsInkOnly);
          if (data.event !== undefined) {
            setSeasonalEvent(data.event || null);
          }
          // Draw & Guess room? Reset any stale round from a previous room; the
          // live game_state (if a round is running) arrives right after.
          roomGameRef.current = !!data.game;
          setRoomGame(!!data.game);
          gameRef.current = null;
          setGame(null);
          setMyWord(null);
          setRoomWipe(data.wipe || null);
          setWipePanelOpen(false);
          setWipeReq(null); // a live one is re-sent right after the join
          // Draw Phone room? Reset any stale telephone state from a prior room;
          // the live phone_state / phone_task (if any) arrive right after.
          roomPhoneRef.current = !!data.phone;
          setRoomPhone(!!data.phone);
          phoneRef.current = null;
          setPhone(null);
          phoneTaskRef.current = null;
          setPhoneTask(null);
          setPhoneSubmitted(false);
          setPhoneGuess("");
          setPhoneReveal(null);
          if (data.fingerPaint) {
            // Toddler room: land on a big wet paint brush, fingers-first.
            setSelectedTool("brush");
            setSelectedBrush((prev) => (FINGER_PAINT_BRUSHES.has(prev) ? prev : "paint"));
            setBrushSize((prev) => Math.max(prev, 56));
          } else if (data.audience === "kid_safe") {
            // Public rooms are brush-only (fill/shape/text hidden), snap back
            // if one of the hidden tools was selected before the audience arrived.
            setSelectedTool((prev) => (prev === "brush" ? prev : "brush"));
            // Private-only brushes (smudge) fall back too (a restored draft
            // could carry one into a public room before the audience arrived).
            setSelectedBrush((prev) => (brushCatalog.find((b) => b.id === prev)?.privateOnly ? "marker" : prev));
          }
          // Offer to be a watcher in EVERY room (the server elects who scans).
          // Private rooms elect watchers too now, a flag there goes to the
          // room's host instead of nobody (the audit's biggest gap).
          if (isWatcherCapable()) {
            mpRef.current?.sendWatcherAck?.(true);
          }
          break;
        }
        case "seasonal_prompt": {
          // Inktober prompt rotation pushed to already-connected artists: the
          // shared room's prompt (and its event state) updates live. Calendar
          // rooms send calendarEvent (never `event`) when the day's event changes.
          setRoomPrompt(data.prompt || null);
          if (data.calendarEvent !== undefined) setRoomCalendarEvent(data.calendarEvent || null);
          if (data.event !== undefined) {
            setSeasonalEvent(data.event || null);
            // Inktober-opted-in artist studios enforce ink/pencil only while
            // the event is ACTIVE, the phase rides this push (warm-up <->
            // October rollover), so the rail + guard follow it live.
            if (roomAudienceRef.current === "artist_public") {
              applyInkOnlyTools(Boolean(data.event && data.event.phase === "active"));
            }
          }
          break;
        }
        case "room_profile": {
          // An explicit publish converted this room to an artist studio
          // mid-session (friends -> artist_public). Paint access already
          // flipped per-member via role_changed; adopt the audience, the
          // public profile (mp hook holds it for display) and the Inktober
          // rules the profile's server-derived event carries.
          if (data.audience) {
            roomAudienceRef.current = data.audience;
            setRoomAudience(data.audience);
          }
          if (data.audience === "artist_public") {
            const profileEvent = data.roomProfile?.event || null;
            applyInkOnlyTools(Boolean(profileEvent && profileEvent.phase === "active"));
            setSeasonalEvent(profileEvent);
          }
          break;
        }
        case "paint_requests": {
          // Owner-only queue. Toast on NEW requests so a busy artist notices;
          // the Studio panel itself renders from the mp hook's state.
          const nextRequests = Array.isArray(data.requests) ? data.requests : [];
          const had = paintRequestCountRef.current;
          paintRequestCountRef.current = nextRequests.length;
          if (nextRequests.length > had) {
            const newest = nextRequests[nextRequests.length - 1];
            showToast(`🖌 ${newest?.name || "Someone"} asked to paint, open Studio to approve`);
          }
          break;
        }
        case "paint_requested": {
          // The server's answer to OUR request (or an owner's live decision).
          if (data.status === "approved") {
            showToast("🖌 The artist approved you, paint away!");
          } else if (data.status === "revoked") {
            showToast("The artist turned off your brush, you can keep watching");
          }
          break;
        }
        case "room_state":
          setRoomLocked(!!data.locked);
          setStatus(data.locked ? "🔒 A host locked the canvas" : "🔓 Canvas unlocked");
          break;
        case "room_renamed":
          setRoomTitle(data.title || null);
          break;
        case "role_changed": {
          isRoomHostRef.current = !!data.isHost;
          setIsRoomHost(!!data.isHost);
          // Promoted to co-host (or demoted) mid-session: "Plan an event" follows.
          if (data.canPlan !== undefined) setCanPlanHere(data.canPlan === true);
          if (data.isHost) setStatus("⭐ You're a co-host now");
          // Artist studios: the server flipped our paint access (approve /
          // revoke, co-hosting never grants paint). A live revoke aborts the
          // in-flight stroke so not one more point leaves this client; the
          // painted-so-far part stays, exactly like a peer saw it.
          if (data.canPaint !== undefined) {
            const nextCanPaint = data.canPaint !== false;
            const hadPaint = canPaintRef.current;
            canPaintRef.current = nextCanPaint;
            if (hadPaint && !nextCanPaint) {
              abortActiveStroke();
              setStatus("👀 Your brush is off, you can keep watching");
            } else if (!hadPaint && nextCanPaint) {
              setStatus("🖌 You can paint now!");
            }
          }
          break;
        }
        case "muted":
          setMutedSelf(!!data.muted);
          setStatus(data.muted ? "🔇 A host muted you in chat" : "🔈 You can chat again");
          break;
        case "kicked":
          // Tear the socket down for good so the auto-reconnect can't slip us
          // back into the room a second later.
          mpRef.current?.disconnect?.();
          setKicked(true);
          break;
        case "blocked":
          // Blocked from EVERY room by a moderator (the console's global block),
          // not just this one. Same teardown as a kick, without it the client
          // reconnects in a loop and the room curtain sits on "Knocking on the
          // room door…" forever, which reads as a broken app to a kid.
          mpRef.current?.disconnect?.();
          setBlockedByMod(true);
          break;
        case "signin_required":
          // Invite-only rooms are account-only (the door is the only enforceable
          // point, the studio mints a private room client-side). Tear the socket
          // down like a kick so we don't hammer the server, then explain WHY and
          // give the kid a way forward: sign up, or go draw in a public room.
          mpRef.current?.disconnect?.();
          setSigninGate({ reason: data.reason || null, audience: data.audience || null, tokenRejected: !!data.tokenRejected });
          break;
        case "history": {
          // The server's history (even when empty) is the authoritative shared
          // state, local drafts never auto-restore over it. `frames` rides
          // along: the whole flipbook rebuilds, so leaving and coming back
          // shows everything friends did in the meantime (Google-Docs model).
          const incomingOps = Array.isArray(data.ops) ? data.ops : [];
          const epoch = ++historyReplayEpochRef.current;
          historyReplayActiveRef.current = true;
          // This repaints every layer from the server's own list, so every
          // mark into the undo log points at pixels that no longer exist.
          // (Live ops arriving mid-replay are deferred and logged when they
          // are re-dispatched afterwards.)
          sharedOpLogRef.current.reset();
          if (playTimerRef.current) stopPlayback();
          // Scene bookkeeping: a history frame may be one SCENE's slice of the
          // film (join, page, resync). Track which scene we now hold.
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          if (data.sceneId) {
            activeSceneIdRef.current = data.sceneId;
            setActiveSceneId(data.sceneId);
            // This scene's refetch (if any) just answered, reset its backoff.
            if (resyncBackoffRef.current.target === data.sceneId) {
              window.clearTimeout(resyncBackoffRef.current.timer);
              resyncBackoffRef.current = { timer: 0, target: null, attempts: 0 };
            }
          }
          if (data.frames) {
            reconcileFrames(data.frames);
          }
          // Trusted checkpoint baseline. Phase 3: ordinary single-frame rooms.
          // Phase 4: animation rooms too, `checkpoint.frames` may cover a
          // SUBSET of history.frames; those frames' ops here are tails above
          // each frame's throughOpId, the rest stay full. EVERY asset is
          // decoded/hashed/validated BEFORE one layer pixel is touched, so the
          // wholesale clear below waits for a verified baseline; a bad
          // checkpoint takes the nack path and the scene loads in full instead.
          const checkpointOffered = !!data.checkpoint;
          const checkpoint = !checkpointNackSentRef.current && checkpointOffered && checkpointClientSupport()
            ? data.checkpoint
            : null;
          if (!checkpoint && checkpointOffered) {
            // The checkpoint is being IGNORED (post-nack connection, or this
            // bundle can't verify). That is only safe when the paired ops are
            // still a FULL baseline for every checkpointed frame; a bare tail
            // over a cleared canvas is truncated ink, refuse it and ask for
            // the scene again (the nacked connection gets full history).
            const tailOnly = checkpointTailOnlyFrame(data.checkpoint, incomingOps, data.frames?.[0]?.id || null);
            if (tailOnly) {
              historyReplayActiveRef.current = false;
              baselineRefusalsRef.current += 1;
              if (baselineRefusalsRef.current <= 3) {
                setStatus("Fast-load data arrived incomplete, fetching the full scene…");
                if (roomAnimationRef.current) {
                  mpRef.current?.sendSceneFetch?.(data.sceneId || activeSceneIdRef.current);
                } else {
                  mpRef.current?.sendCheckpointNack?.();
                }
              } else {
                setStatus("Couldn't load the full drawing. Reload the room to try again.");
                showToast("Couldn't load the full drawing. Reload to try again.");
              }
              break;
            }
          }
          // Rebuild EVERY frame from a clean slate (join, moderation rebuilds,
          // undo-clear restores). Open live buffers are stale, the replay
          // re-delivers their points. In the checkpoint path this clear runs
          // AFTER the baseline verifies, inside the async block below.
          if (!checkpoint) {
            framesRef.current.forEach((frame) =>
              frame.layers?.forEach((layer) => layer.canvas.getContext("2d").clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)),
            );
          }
          // The shared wet-mix map restarts from its BIRTH state with the
          // replay (zeroed mirror, fully dirty, no prefetch ledger, see
          // freshMixState): the old session's sampled cells must not survive a
          // wholesale rebuild, and no blanket re-read is needed at the end
          // because the ops re-dirty the map in op order as they replay.
          // (The checkpoint path restores the frame's verified continuation
          // state over this, before the first tail op samples.)
          if (mixMapRef.current) {
            try { mixMapRef.current.restoreState(freshMixState()); } catch { /* a fresh map self-heals dirty */ }
          }
          if (roomAnimationRef.current) {
            // Each frame keeps its own op list (the shared truth) so a cold
            // frame can re-hydrate or re-raster without asking the server.
            // The replay below only paints the hydrated window.
            const byFrameId = new Map(framesRef.current.map((frame) => [frame.id, frame]));
            for (const frame of framesRef.current) {
              frame.ops = [];
              frame.raster = null;
              frame.rasterCount = -1;
              frame.rasterGen = (frame.rasterGen || 0) + 1; // in-flight raster builds die here
              frame.checkpoint = null; // re-attached below only for verified frames
            }
            for (const op of incomingOps) {
              const target = op.frameId ? byFrameId.get(op.frameId) : framesRef.current[0];
              if (target) target.ops.push(op);
            }
          }
          dropRemoteStrokes();
          remoteStrokeLastRef.current.clear();
          // Only a BUFFERED local stroke is skipped below; an in-flight eraser
          // has no buffer, so the replayed copy is its only restoration.
          const liveLocalStrokeId = localStrokeRef.current ? strokeNetRef.current?.id : null;
          // A preceding `snapshot` frame baked a PNG of the mural, draw it onto
          // layer 0 first, then replay only the tail ops (the server already
          // filtered the history to what came after the snapshot's opId).
          const pendingSnapshot = pendingSnapshotRef.current;
          pendingSnapshotRef.current = null;
          // Apply the catch-up in bounded slices (progressive + non-blocking -
          // the old synchronous forEach froze the thread and left the canvas
          // blank until the very last op). The completion runs the once-per-
          // frame finalization below, THEN drains any live messages that were
          // deferred while the replay was in flight.
          void (async () => {
            // A checkpoint that fails verification must NOT release the join
            // curtain or paint the bare tail over an empty canvas: disable
            // checkpoints for this connection, ask for the full baseline, and
            // stay in the loading state.
            const declineCheckpoint = () => {
              checkpointNackSentRef.current = true;
              historyReplayActiveRef.current = false; // let the full baseline history straight in
              // Live messages deferred during the decode are ALREADY inside
              // the baseline the server builds in answer to the nack (its
              // catch-up gates ops behind the new baseline), draining them
              // after that baseline's replay would paint every one twice.
              deferredMpMessagesRef.current = [];
              mpRef.current?.sendCheckpointNack?.();
              setStatus("Fast-load data didn't check out, loading the full drawing instead…");
            };
            let decoded = null;
            if (checkpoint) {
              try {
                decoded = await decodeCheckpoint(checkpoint, {
                  rendererVersion: checkpointClientSupport(),
                  expectedFrames: Array.isArray(data.frames) ? data.frames : [],
                  tailOps: incomingOps,
                  isCancelled: () => historyReplayEpochRef.current !== epoch,
                });
              } catch (error) {
                if (historyReplayEpochRef.current !== epoch || isCanceled(error?.reason)) return; // superseded, the newer baseline owns the canvas
                declineCheckpoint();
                return;
              }
              if (historyReplayEpochRef.current !== epoch) {
                releaseCheckpoint(decoded);
                return;
              }
              // Verified: NOW pixels may change. Per decoded frame, in order:
              // retain the wire descriptor on COLD frames (their hydrate /
              // raster / export restores the baseline + tail on demand), and
              // INSTALL into hydrated frames. The ACTIVE checkpointed frame
              // also restores its mix-map continuation state into the shared
              // map BEFORE the first tail op samples it.
              const activeFrame = framesRef.current[activeFrameIndexRef.current];
              let activeMixState = null;
              try {
                // Validate EVERY install target BEFORE the wholesale clear: an
                // install that throws mid-way (layer identity drift, a dead
                // 2d context) must never leave a half-cleared flipbook that
                // the tail then paints over. Validate-then-commit.
                const installs = decoded.frames.map((decodedFrame) => {
                  const targetFrame = framesRef.current.find((frame) => frame.id === decodedFrame.frameId);
                  if (targetFrame?.layers) {
                    if (targetFrame.layers.length !== decodedFrame.layers.length
                      || targetFrame.layers.some((layer, i) => layer?.id !== decodedFrame.layers[i]?.id || !layer.canvas)) {
                      throw new CheckpointError("layers", "live layer stack does not match the decoded frame");
                    }
                    return { decodedFrame, targetFrame };
                  }
                  return { decodedFrame, targetFrame: null }; // cold frame: descriptor retained, no pixels here
                });
                framesRef.current.forEach((frame) =>
                  frame.layers?.forEach((layer) => layer.canvas.getContext("2d").clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)),
                );
                for (const { decodedFrame, targetFrame } of installs) {
                  const descriptor = (checkpoint.frames || []).find((entry) => entry?.frameId === decodedFrame.frameId) || null;
                  if (targetFrame) {
                    installCheckpointLayers(decodedFrame, targetFrame.layers);
                    if (targetFrame === activeFrame) activeMixState = decodedFrame.mixState;
                  }
                  if (roomAnimationRef.current) {
                    const holder = targetFrame || framesRef.current.find((frame) => frame.id === decodedFrame.frameId);
                    if (holder && descriptor) holder.checkpoint = descriptor; // cold frames re-verify at hydrate/raster
                  }
                  if (decodedFrame.throughOpId > lastOpIdRef.current) {
                    lastOpIdRef.current = decodedFrame.throughOpId;
                  }
                }
                if (activeMixState) ensureMixMap().restoreState(activeMixState);
              } catch {
                // Clear+install is a transaction: ANY throw here means the
                // canvas state is undefined, take the full-baseline path
                // instead of letting a bare tail paint over a partial wipe.
                releaseCheckpoint(decoded);
                if (historyReplayEpochRef.current !== epoch) return;
                declineCheckpoint();
                return;
              }
              releaseCheckpoint(decoded); // bitmaps already landed/closed; no-op for those
            }
            if (!checkpoint && pendingSnapshot) {
              const snapFrame = framesRef.current[0];
              const snapLayer = snapFrame?.layers?.[0];
              if (snapFrame && snapLayer) {
                const snapCtx = snapLayer.canvas.getContext("2d");
                await new Promise((resolve) => {
                  const img = new Image();
                  img.onload = () => {
                    if (historyReplayEpochRef.current === epoch) {
                      try { snapCtx.drawImage(img, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT); } catch { /* ignore */ }
                    }
                    resolve();
                  };
                  img.onerror = () => resolve();
                  img.src = pendingSnapshot.dataUrl;
                });
                if (historyReplayEpochRef.current !== epoch) return;
                // The baked PNG landed WITHOUT dirtying the wet-mix map in op
                // order, the one path that still needs a full re-mirror.
                mixMapRef.current?.markAllDirty();
                touchFrame(snapFrame.id);
              }
            }
            if (!(await replayHistoryChunked(incomingOps, liveLocalStrokeId, epoch))) return;
            // Replayed strokes with no end marker (legacy clients, strokes cut
            // off by the snapshot) stay open above, commit them all now.
            commitAllRemoteStrokes();
            // Every cel was rebuilt wholesale: stale-mark all proxies + thumbs.
            framesRef.current.forEach((frame) => touchFrame(frame.id));
            nsfwWatcherRef.current?.markDirty();
            // The wet-mix ledger was rebuilt IN OP ORDER by the replay itself
            // (it restarted from its birth state above; a checkpointed active
            // frame continued from its verified prefix state). A blanket
            // markAllDirty here would re-read every cell from the final pixels
            // and destroy the deliberately-stale sampled cells the replay just
            // reproduced, future wet dabs would diverge from every peer that
            // stayed in the room, and from a checkpoint joiner. So: no blanket
            // re-mirror on EITHER path (the snapshot PNG above is the only
            // exception, it lands pixels no op accounts for).
            renderDisplay();
            // Join curtain: everyone's art is now ON the canvas. This is the real
            // "the experience has loaded" moment, so the bar finishes here.
            setJoinStep((step) => Math.max(step, 3));
            if (data.restored) {
              setClearBanner(null);
              setStatus("Canvas brought back 🎉");
            }
            // Now that a scene is hydrated (join or scene-switch), let the crew
            // know which cel we're parked on so their pips include us.
            announcePresence();
            // Wake anything awaiting this scene's hydration (export stitching) -
            // but only after embedded image ops finish decoding, or the exporter
            // would encode frames whose pictures haven't landed yet.
            if (data.sceneId) {
              const waiters = sceneWaitersRef.current.get(data.sceneId);
              if (waiters) {
                sceneWaitersRef.current.delete(data.sceneId);
                const pendingLoads = pendingAssetLoadsRef.current.splice(0);
                Promise.allSettled(pendingLoads).then(() => {
                  if (historyReplayEpochRef.current !== epoch) return;
                  renderDisplay();
                  waiters.forEach((resolve) => resolve());
                });
              }
            }
            // Drain deferred canvas messages (op / clear / sheet / resync) so
            // they apply AFTER the replayed history, in stream order.
            pendingAssetLoadsRef.current = [];
            historyReplayActiveRef.current = false;
            coldFramesRef.current?.scheduleFrameWindow(); // rasters for the cold frames, on idle
            syncVideoTraceRef.current?.();
            const deferred = deferredMpMessagesRef.current;
            deferredMpMessagesRef.current = [];
            for (const d of deferred) {
              handleMpMessageRef.current?.(d);
            }
          })().catch(() => {
            if (historyReplayEpochRef.current !== epoch) return;
            historyReplayActiveRef.current = false;
            deferredMpMessagesRef.current = [];
            setStatus("Couldn't finish loading the drawing. Reload the room to try again.");
            showToast("Couldn't finish loading the drawing. Reload to try again.");
          });
          break;
        }
        case "resync": {
          // Shared history changed in a way that can't be patched incrementally
          // (moderation hide/restore, undo-clear), refetch OUR scene. If a
          // scene SWITCH is already in flight, refetch its target instead:
          // re-requesting the old scene would answer LAST and revert the hop.
          if (roomAnimationRef.current) {
            const pending = [...sceneWaitersRef.current.keys()];
            const target = pending.length ? pending[pending.length - 1] : activeSceneIdRef.current;
            if (target) {
              if (data.reason === "rate_limited") {
                // The server shed the fetch: retry with BOUNDED backoff, not on
                // the next RTT (phase 2's immediate refetch was a self-made
                // retry storm). The timer is cleaned up on unmount/reconnect,
                // and attempts reset when the scene's history actually lands.
                const backoff = resyncBackoffRef.current;
                window.clearTimeout(backoff.timer);
                if (backoff.target !== target) {
                  backoff.target = target;
                  backoff.attempts = 0;
                }
                const serverHint = Number.isFinite(data.retryAfterMs) ? Math.max(0, Math.min(30000, data.retryAfterMs)) : null;
                if (backoff.attempts >= 6) {
                  backoff.target = null;
                  backoff.attempts = 0;
                  setStatus("The room is busy, tap the scene again in a moment.");
                } else {
                  backoff.attempts += 1;
                  const delay = serverHint ?? Math.min(400 * 2 ** (backoff.attempts - 1), 6000);
                  backoff.timer = window.setTimeout(() => {
                    if (resyncBackoffRef.current.target) {
                      mpRef.current?.sendSceneFetch?.(resyncBackoffRef.current.target);
                    }
                  }, delay);
                }
              } else {
                mpRef.current?.sendSceneFetch?.(target);
              }
            }
          }
          if (data.restored) {
            setClearBanner(null);
            setStatus("Canvas brought back 🎉");
          }
          break;
        }
        case "scene_add": {
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          if (data.byUserId === myUserIdRef.current && data.scene?.id) {
            switchScene(data.scene.id); // the host lands in their new scene
          }
          break;
        }
        case "scene_set": {
          // Loops / camera changed on a scene (host action, echoed to all).
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          break;
        }
        case "scene_del": {
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          if (data.sceneId === activeSceneIdRef.current) {
            // Our scene was deleted under us, hop to the first surviving one.
            const fallback = (data.scenes || [])[0];
            if (fallback) {
              activeSceneIdRef.current = null; // force the switch
              switchScene(fallback.id);
            }
          }
          break;
        }
        case "production_state": {
          const previous = productionRef.current;
          productionRef.current = data.production || null;
          setProduction(data.production || null);
          // A new part opening is a MOMENT, announce it to the whole crew.
          if (data.production && previous && data.production.segments.length > previous.segments.length) {
            const newest = data.production.segments[data.production.segments.length - 1];
            showToast(`🎬 ${newest.title} is open, places, everyone!`);
          } else if (data.production && !previous) {
            showToast(`🎬 "${data.production.title}" is now in production!`);
            // Only the host who started it gets the storyboard flung open -
            // everyone else keeps painting and can open it from the strip.
            if (isRoomHostRef.current) setShowStoryboard(true);
          }
          break;
        }
        case "snapshot": {
          // A baked mural PNG sent right before a tail history frame. Hold it;
          // the history handler draws it onto layer 0 before replaying the ops
          // that came after it (the server filters those for us).
          if (typeof data.opId === "number" && typeof data.dataUrl === "string" && data.dataUrl.startsWith("data:image/")) {
            pendingSnapshotRef.current = { opId: data.opId, dataUrl: data.dataUrl };
          }
          break;
        }
        case "thumb_request": {
          // The server asked us (a rotating member, every ~15s while the room
          // draws) for a small JPEG of the shared mural, layer 0, what every
          // member sees, for the admin room list. Off the hot path; skipped
          // while our own mural is still replaying (it would be half-empty).
          const thumbLayer = framesRef.current[0]?.layers?.[0];
          if (!thumbLayer || historyReplayActiveRef.current) break;
          const thumbSource = thumbLayer.canvas;
          window.setTimeout(() => {
            try {
              const tw = 320;
              const th = Math.max(1, Math.round((tw * CANVAS_HEIGHT) / CANVAS_WIDTH));
              const tc = document.createElement("canvas");
              tc.width = tw;
              tc.height = th;
              const tctx = tc.getContext("2d");
              tctx.fillStyle = "#ffffff";
              tctx.fillRect(0, 0, tw, th);
              tctx.drawImage(thumbSource, 0, 0, tw, th);
              const dataUrl = tc.toDataURL("image/jpeg", 0.72);
              if (dataUrl.length <= 200 * 1024) mpRef.current?.sendThumb?.(dataUrl);
            } catch {
              // Tainted canvas or memory pressure, the next sweep asks again.
            }
          }, 50);
          break;
        }
        case "snapshot_request": {
          // The server elected us to bake the current mural into a catch-up
          // snapshot (the room just got big). Render layer 0, the canonical
          // replay target, to a full-res PNG and upload it, off the hot path.
          const snapFrame = framesRef.current[0];
          const snapLayer = snapFrame?.layers?.[0];
          if (!snapFrame || !snapLayer) break;
          // Defensive: if our own mural is still replaying, layer 0 is
          // incomplete, a snapshot now would bake a half-empty canvas. The
          // server normally elects an established member, so this is rare; it
          // re-requests after the cooldown.
          if (historyReplayActiveRef.current) break;
          const snapCanvas = snapLayer.canvas;
          const snapOpId = lastOpIdRef.current;
          window.setTimeout(() => {
            try {
              let dataUrl = snapCanvas.toDataURL("image/png");
              // A dense mural's full-res PNG can exceed the WS payload cap -
              // fall back to a high-quality JPEG (snapshots are a visual
              // starting point, not byte-parity-gated).
              if (dataUrl.length > 12 * 1024 * 1024) {
                dataUrl = snapCanvas.toDataURL("image/jpeg", 0.9);
              }
              if (dataUrl.length > 14 * 1024 * 1024) return; // still too big, skip
              mpRef.current?.sendSnapshot?.(snapOpId, dataUrl);
            } catch {
              // Tainted canvas (cross-origin sheet) or memory pressure, skip;
              // the next joiner just replays full history.
            }
          }, 100);
          break;
        }
        case "op": {
          if (freshFill) {
            queueRemoteFill(data);
            break;
          }
          if (roomOrchestra && data.op?.kind === "draw" && data.op.points?.length) {
            const point = data.op.points[data.op.points.length - 1];
            orchestraRef.current?.playStroke({
              x: point.x / CANVAS_WIDTH,
              y: point.y / CANVAS_HEIGHT,
              velocity: 0.45,
              pressure: point.pressure,
              brushId: data.op.settings?.brush || "marker",
              sourceId: data.op.userId || "remote",
            });
          }
          coldFramesRef.current?.noteFrameOp(data.op); // its frame's own op list (cold frames re-raster)
          // …and the undo log, so our own undo can put this friend's stroke
          // back after it restores our layer (see replaySharedOpsSince).
          sharedOpLogRef.current.note(data.op);
          // A recolour run arrives as one flush: the first fill floods in the
          // run's last colour (fillApply), the rest only get noted (fillSkip).
          if (!data.fillSkip) applyRemoteOp(data.fillApply || data.op);
          if (typeof data.op?.opId === "number" && data.op.opId > lastOpIdRef.current) {
            lastOpIdRef.current = data.op.opId;
          }
          nsfwWatcherRef.current?.markDirty();
          // Repainting only matters if the op's frame is on screen.
          // Mid-local-stroke, reuse the cheap stroke compositor; otherwise a
          // rAF-coalesced full recomposite.
          const opFrameIdIn = data.op?.frameId || framesRef.current[0]?.id;
          if (opFrameIdIn === framesRef.current[activeFrameIndexRef.current]?.id) {
            if (activePointerRef.current != null) {
              scheduleStrokeFrame();
            } else {
              scheduleRemoteRender();
            }
          }
          break;
        }
        case "symmetry_state":
          roomSymmetryRef.current = normalizeSymmetry(data.symmetry || "none");
          setRoomSymmetry(roomSymmetryRef.current);
          showToast(`🌀 Symmetry: ${roomSymmetryRef.current.mode}`);
          break;
        case "quest_state":
          setRoomQuest(data.quest || null);
          if (data.justCompleted) {
            earnQuestDropsRef.current?.(data.quest?.setId, data.justCompleted);
            showToast("🧭 Quest complete! Everyone earned 3 play Drops.");
          }
          break;
        case "storybook_state":
          setStorybook(data.storybook || null);
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          break;
        case "storybook_rejected":
          // 'paused': the writer's chat is paused (a cool-off), which says nothing about this caption.
          showToast(data.reason === "paused" ? CHAT_REFUSED_COPY.cooling_off
            : data.reason === "retry" ? "Couldn't check that caption, try again in a moment."
              : "That caption needs a kinder rewrite.");
          break;
        case "clear": {
          // A room clear wipes the shared frame it names. Without a frameId it
          // is a FULL wipe: every frame in an animation room (admin clears the
          // whole movie), just the first frame elsewhere (frames 2+ shouldn't
          // exist there, but never nuke a local flipbook by accident).
          const clearedFrames = data.frameId
            ? framesRef.current.filter((frame) => frame.id === data.frameId)
            : roomAnimationRef.current
              ? [...framesRef.current]
              : framesRef.current.slice(0, 1);
          // A FULL wipe (no frameId), a friend's or moderator's clear, the
          // 3-day refresh, the daily wipe, a game round, is a new drawing:
          // the timelapse starts over with it.
          if (!data.frameId) {
            resetReplay();
          }
          if (!clearedFrames.length) {
            break;
          }
          const clearedIds = new Set(clearedFrames.map((frame) => frame.id));
          clearedFrames.forEach((frame) => {
            frame.layers?.forEach((layer) => layer.canvas.getContext("2d").clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT));
            if (roomAnimationRef.current) {
              frame.ops = [];
              frame.raster = null;
              frame.rasterCount = -1;
              frame.rasterGen = (frame.rasterGen || 0) + 1; // in-flight raster builds die here
              frame.checkpoint = null; // a wiped cel has no trusted baseline anymore
            }
          });
          // In-progress remote strokes on cleared frames are wiped with them;
          // strokes on surviving frames keep buffering. A live LOCAL stroke
          // keeps drawing, only its pre-clear part drops.
          for (const [sid, entry] of [...remoteStrokesRef.current]) {
            if (clearedIds.has(entry.frameId || framesRef.current[0]?.id)) {
              entry.buf?.dispose();
              remoteStrokesRef.current.delete(sid);
              remoteStrokeLastRef.current.delete(sid);
            }
          }
          clearedFrames.forEach((frame) => touchFrame(frame.id));
          if (clearedFrames.some((frame) => isActiveFrame(frame))) {
            mixMapRef.current?.clear(); // layer 0 is blank, empty the wet-mix mirror
            // The in-progress local stroke loses what it painted so far: drop
            // the buffer(s) (a symmetry stroke keeps one per copy, `buf` is
            // on the copies, not the shared entry) and the renderer's ink
            // bbox with them, so the commit passes at pen-up cover only what
            // gets painted from here on.
            const local = localStrokeRef.current;
            if (local) {
              for (const entry of local.copies || [local]) {
                entry.buf.reset();
                entry.renderer?.resetInk();
              }
            }
            renderDisplay();
            refreshActiveThumbnail();
          }
          // A Draw & Guess round clears the canvas every turn, that's expected,
          // so skip the "Someone cleared" banner (the HUD already narrates it).
          if (data.wipeRefresh) {
            // Not blame-worthy and not a surprise, say what happened, which
            // also covers FINGERS, where there's no chat to read it in.
            showToast("🧽 Fresh canvas! This room starts over every 3 days.");
          } else if (data.modReset) {
            // A moderator reset the room (chat too), nothing to bring back.
            setClearBanner(null);
            showToast("🧽 A moderator gave this room a fresh start.");
          } else if (data.final) {
            // A countdown/vote wipe: the countdown WAS the undo window, so no
            // "Bring it back" (one kid could overturn the room's vote).
            setClearBanner(null);
            showToast(
              data.wipeMode === "vote" ? "🧽 The room voted, fresh canvas!"
                : data.userId === myUserIdRef.current ? "🧽 Fresh canvas!"
                  : `🧽 ${data.name || "Someone"} wiped the canvas, fresh start!`,
            );
          } else if (!data.gameRound) {
            showClearBanner(data.name || "Someone");
          }
          break;
        }
        // Private-room host toggled Draw & Guess on/off.
        case "room_game": {
          roomGameRef.current = !!data.enabled;
          setRoomGame(!!data.enabled);
          if (!data.enabled) { gameRef.current = null; setGame(null); setMyWord(null); }
          break;
        }
        case "room_phone": {
          roomPhoneRef.current = !!data.enabled;
          setRoomPhone(!!data.enabled);
          if (!data.enabled) {
            phoneRef.current = null; setPhone(null);
            phoneTaskRef.current = null; setPhoneTask(null);
            setPhoneSubmitted(false); setPhoneGuess(""); setPhoneReveal(null);
          }
          break;
        }
        // ---- Shared animation frames (server-ordered; echoed to sender too) --
        case "soundtrack": {
          applySoundtrack(data.soundtrack || null);
          if (data.byUserId && data.byUserId !== myUserIdRef.current) {
            showToast(data.soundtrack ? `🎵 ${data.soundtrack.name} is the film's soundtrack` : "🎵 Soundtrack removed");
          }
          break;
        }
        case "soundtrack_rejected":
          setSoundtrackBusy(false);
          showToast(data.reason === "too_big" ? "That audio file is too big (8MB max)" : "That file isn't audio we can play");
          break;
        case "room_animation": {
          roomAnimationRef.current = !!data.enabled;
          setRoomAnimation(!!data.enabled);
          // A mode change may re-negotiate the hold bounds (entering FLIPBOOK
          // clamps cels to 1–3s; leaving restores the local ladder).
          if (data.frameTiming !== undefined) {
            frameTimingRef.current = normalizeFrameTiming(data.frameTiming);
            setRoomFrameTiming(frameTimingRef.current);
          }
          if (data.enabled && Array.isArray(data.scenes) && data.scenes.length) {
            // The strip unlocks with its scene list (+ timing) in hand; land on
            // the first scene so the pager and scene controls have a target.
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
            if (!activeSceneIdRef.current || !data.scenes.some((s) => s.id === activeSceneIdRef.current)) {
              activeSceneIdRef.current = data.scenes[0].id;
              setActiveSceneId(data.scenes[0].id);
            }
          }
          if (!data.enabled) {
            // The strip is about to unmount: stop anything it was driving, or
            // a live scrub leaves renderDisplay suppressed forever and a rAF
            // playback loop keeps running with no pause control.
            const scrub = scrubStateRef.current;
            const wasScrubbing = scrub.active;
            scrub.active = false;
            if (scrub.raf) {
              window.cancelAnimationFrame(scrub.raf);
              scrub.raf = 0;
            }
            if (playTimerRef.current || filmPlaybackRef.current) {
              stopPlayback();
            }
            if (activeFrameIndexRef.current !== 0) {
              activateFrame(0); // land back on the visible frame
            } else if (wasScrubbing) {
              renderDisplay(); // the doc canvas still holds the scrub preview
            }
          }
          showToast(data.enabled ? "🎬 Animation ON, film strip unlocked!" : "🎬 Animation off");
          break;
        }
        case "frame_add": {
          if (!data.frame?.id) break;
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          // A frame added to a scene we're NOT viewing only updates the pager
          // meta, its canvas hydrates when we page there.
          if (data.sceneId && roomAnimationRef.current && data.sceneId !== activeSceneIdRef.current) {
            break;
          }
          commitLayersToFrame();
          const afterIndex = data.afterFrameId ? framesRef.current.findIndex((f) => f.id === data.afterFrameId) : framesRef.current.length - 1;
          // New frames arrive COLD (no canvases); the actor lands on it below and
          // activateFrame hydrates it (instant, nothing to replay yet). The
          // frame's shared LAYER list rides along: without it the cold cel would
          // build a default stack with LOCAL ids, and every op drawn on it would
          // name a layer the room has never heard of (dropped server-side).
          const frame = createColdFrame(data.frame.id, data.frame.durationMs || DEFAULT_FRAME_DURATION, data.frame.layers);
          if (data.duplicateOf) {
            // The server copied the ops under fresh ids; mirror the copy so the
            // duplicate can re-hydrate / re-raster on its own. A hydrated
            // source also seeds the pixels directly (deterministic engine).
            commitAllRemoteStrokes();
            const source = framesRef.current.find((f) => f.id === data.duplicateOf);
            if (source) {
              frame.ops = (source.ops || []).slice();
              frame.raster = source.raster;
              frame.rasterCount = source.raster ? frame.ops.length : -1;
              frame.rasterSig = source.rasterSig; // the copied raster wears the source's stack sig
              if (source.layers) {
                allocateFrameLayers(frame);
                // Clone each layer's pixels into the matching layer (the server
                // copied the layer list), not the flattened composite.
                frame.layers.forEach((layer, index) => {
                  const from = source.layers[index];
                  if (from) {
                    layer.canvas.getContext("2d").drawImage(from.canvas, 0, 0);
                  }
                });
              }
            }
          }
          const insertIndex = afterIndex >= 0 ? afterIndex + 1 : framesRef.current.length;
          framesRef.current.splice(insertIndex, 0, frame);
          if (data.byUserId === myUserIdRef.current) {
            activateFrame(framesRef.current.indexOf(frame)); // the actor lands on their new frame
            announcePresence(); // ...and tells the crew they're on the new cel
          } else if (insertIndex <= activeFrameIndexRef.current) {
            // Someone inserted before our spot, keep pointing at OUR frame or
            // every subsequent local op mistags onto a neighbor.
            activeFrameIndexRef.current += 1;
          }
          // activateFrame doesn't mirror the frame LIST into React, always sync.
          syncFrameState();
          break;
        }
        case "frame_del": {
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          if (data.sceneId && roomAnimationRef.current && data.sceneId !== activeSceneIdRef.current) {
            break; // another scene's frame, meta update only
          }
          const delIndex = framesRef.current.findIndex((f) => f.id === data.frameId);
          if (delIndex < 0 || framesRef.current.length <= 1) break;
          const wasActive = delIndex === activeFrameIndexRef.current;
          if (wasActive) {
            // Terminate any in-flight stroke while the index still points at
            // the dying frame, the end marker goes out tagged with its id
            // (harmlessly rejected server-side) instead of a neighbor's.
            abortActiveStroke();
          }
          framesRef.current.splice(delIndex, 1);
          onionCacheRef.current.delete(data.frameId);
          if (wasActive) {
            activateFrame(Math.max(0, delIndex - 1));
            announcePresence(); // our cel changed under us, re-announce
          } else if (activeFrameIndexRef.current > delIndex) {
            activeFrameIndexRef.current -= 1;
          }
          // activateFrame doesn't mirror the frame LIST into React, always sync.
          syncFrameState();
          break;
        }
        case "frame_move": {
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          if (data.sceneId && roomAnimationRef.current && data.sceneId !== activeSceneIdRef.current) {
            break; // another scene's ordering, meta update only
          }
          const fromIndex = framesRef.current.findIndex((f) => f.id === data.frameId);
          if (fromIndex < 0) break;
          commitLayersToFrame();
          const activeId = framesRef.current[activeFrameIndexRef.current]?.id;
          const [moved] = framesRef.current.splice(fromIndex, 1);
          framesRef.current.splice(Math.max(0, Math.min(framesRef.current.length, data.toIndex)), 0, moved);
          const keptIndex = framesRef.current.findIndex((f) => f.id === activeId);
          if (keptIndex >= 0) activeFrameIndexRef.current = keptIndex;
          syncFrameState();
          break;
        }
        case "frame_duration": {
          if (data.scenes) {
            scenesRef.current = data.scenes;
            setScenes(data.scenes);
          }
          const durFrame = framesRef.current.find((f) => f.id === data.frameId);
          if (!durFrame) break; // another scene's frame, meta update only
          durFrame.durationMs = data.durationMs;
          setFrames(framesRef.current.map((item) => ({ id: item.id, durationMs: item.durationMs })));
          break;
        }
        case "layer_denied":
          setStatus(data.reason || "Can't change layers here");
          showToast(data.reason || "Can't change layers here");
          break;
        // ---- Shared layer structure -------------------------------------------
        // Every layer mutation is the SERVER's call: it mints the ids, applies the
        // change and echoes the canonical list for that frame to everyone
        // (including the sender). We adopt it exactly, pixels survive by id, a
        // local layer the server re-keyed keeps its canvas, a new id starts blank
        // (its ops replay in), a deleted id's ops the server purged are dropped.
        case "layer_add":
        case "layer_del":
        case "layer_move":
        case "layer_patch":
        case "layer_dup":
        case "layer_merge":
        case "layer_flatten": {
          const frame = data.frameId
            ? framesRef.current.find((item) => item.id === data.frameId) || null
            : framesRef.current[0] || null;
          if (!frame || !Array.isArray(data.layers)) break;
          const sourceCanvas =
            data.type === "layer_dup"
              ? frame.layers?.find((layer) => layer.id === data.sourceLayerId)?.canvas || null
              : null;
          if (Array.isArray(data.removedOpIds) && data.removedOpIds.length) {
            const gone = new Set(data.removedOpIds);
            frame.ops = (frame.ops || []).filter((op) => !gone.has(op.opId));
            frame.rasterGen = (frame.rasterGen || 0) + 1; // a raster built from the old list is stale
          }
          if (data.type === "layer_del") {
            // Open remote strokes on the dead layer have nowhere to land, drop
            // their buffers rather than let them commit onto the bottom layer.
            for (const [strokeId, entry] of remoteStrokesRef.current) {
              if (entry.layerId === data.layerId) {
                entry.buf?.dispose();
                remoteStrokesRef.current.delete(strokeId);
              }
            }
          }
          reconcileFrameLayers(frame, data.layers, true);
          if (sourceCanvas) {
            // The duplicate's pixels: the ops the server copied are for whoever
            // joins next; live clients clone the canvas (deterministic engine).
            const copy = frame.layers?.find((layer) => layer.id === data.layerId);
            if (copy) {
              const copyCtx = copy.canvas.getContext("2d");
              copyCtx.save();
              copyCtx.setTransform(1, 0, 0, 1, 0, 0);
              copyCtx.clearRect(0, 0, copy.canvas.width, copy.canvas.height);
              copyCtx.drawImage(sourceCanvas, 0, 0);
              copyCtx.restore();
            }
          }
          if ((data.type === "layer_add" || data.type === "layer_dup") && data.byUserId === myUserIdRef.current && data.layerId) {
            // The actor lands on the layer they just made (like a new frame).
            activeLayerIdRef.current = data.layerId;
            frame.activeLayerId = data.layerId;
            syncLayerState();
          }
          if (isActiveFrame(frame)) {
            renderDisplay();
            refreshActiveThumbnail();
          }
          break;
        }
        case "frame_full":
          setStatus("🎞️ This frame is full, start the next one!");
          break;
        case "fill_denied":
          takeBackRefusedFill(data);
          break;
        case "frame_denied":
          setStatus(data.reason || "Can't add more frames here");
          break;
        case "ai_coloring_removed":
          // A private preview can be open before anyone installs the page.
          setRemovedAiSheets(current => current.has(data.sheetId) ? current : new Set([...current, data.sheetId]));
          break;
        case "buddy_state":
          paintBuddyRef.current?.onMessage(data);
          break;
        case "sheet":
          setSheetId(data.sheetId || null);
          loadSheetImage(data.sheetId || null);
          // A newly-set underlay (esp. a user trace photo) becomes part of the
          // composited canvas, nudge the ambient NSFW watcher to sample it.
          nsfwWatcherRef.current?.markDirty();
          break;
        case "trace_rejected":
          // Server refused the uploaded photo (not a valid image, or too big).
          setTraceBusy(false);
          showToast("Couldn't add that photo, try a different one.");
          break;
        case "cursor":
          if (hiddenPaintersRef.current.has(data.userId)) break; // locally hidden painter
          remoteCursorsRef.current.set(data.userId, {
            x: data.x,
            y: data.y,
            name: data.name,
            color: data.color,
            drawing: data.drawing,
            ts: Date.now(),
          });
          userPosRef.current.set(data.userId, { x: data.x, y: data.y, name: data.name, ts: Date.now() });
          break;
        case "cursor_leave":
        case "userLeft":
          if (data.userId) {
            remoteCursorsRef.current.delete(data.userId);
            userPosRef.current.delete(data.userId); // bound growth: drop their saved position too
            if (crewPresenceRef.current.delete(data.userId)) {
              publishCrewPresence(); // their cel-pip vanishes with them
            }
          }
          break;
        case "frame_presence":
          // A teammate moved to a cel (cold path). Overwrites their single
          // entry (Map keyed by userId → self-heals on hop); pips re-derive.
          if (data.userId) {
            crewPresenceRef.current.set(data.userId, {
              sceneId: data.sceneId || null,
              frameId: data.frameId || null,
              name: data.name,
              color: data.color,
              ts: Date.now(),
            });
            publishCrewPresence();
          }
          break;
        case "presence_snapshot":
          // Join catch-up: where everyone already is. Seed all at once.
          for (const p of data.entries || []) {
            crewPresenceRef.current.set(p.userId, {
              sceneId: p.sceneId || null,
              frameId: p.frameId || null,
              name: p.name,
              color: p.color,
              ts: Date.now(),
            });
          }
          publishCrewPresence();
          break;
        case "beacon": {
          // "Come look at my frame!", a friendly, tappable summon (never a
          // forced view-yank). Lands the tapper on the exact Part+scene+frame.
          if (hiddenPaintersRef.current.has(data.fromUserId)) break; // locally hidden painter
          const target = { roomCode: data.roomCode, sceneId: data.sceneId, frameId: data.frameId };
          showBeacon(data.name || "A friend", data.color, target);
          break;
        }
        case "cheer": {
          // Confetti pops on a cel, echoed to the cheerer too. Auto-removed.
          if (!data.frameId || !data.emoji) break;
          const cid = `ch${Date.now()}_${(cheerIdRef.current += 1)}`;
          setCheers((list) => [...list.slice(-11), { id: cid, frameId: data.frameId, emoji: data.emoji }]);
          window.setTimeout(() => setCheers((list) => list.filter((c) => c.id !== cid)), 1600);
          break;
        }
        // ---- Draw & Guess ------------------------------------------------
        case "game_state": {
          // The public round snapshot (never carries the word). null = stopped.
          gameRef.current = data.game || null;
          setGame(data.game || null);
          if (!data.game || data.game.drawerId !== myUserIdRef.current) {
            setMyWord(null); // I'm not the drawer (or the game ended)
          }
          break;
        }
        case "game_role": {
          // Delivered to ME only: the secret word if I'm this round's drawer.
          setMyWord(data.role === "drawer" ? data.word || null : null);
          break;
        }
        case "game_correct": {
          // Someone (maybe me) guessed it, celebratory pop + a confetti burst.
          const mine = data.userId === myUserIdRef.current;
          setGamePop({ kind: "correct", name: mine ? "You" : data.name, points: data.points, mine });
          window.clearTimeout(gamePopTimer.current);
          gamePopTimer.current = window.setTimeout(() => setGamePop(null), 2600);
          break;
        }
        case "game_end": {
          // Round over, reveal the word for the intermission, drop my drawer word.
          setMyWord(null);
          setGamePop({ kind: "reveal", word: data.word });
          window.clearTimeout(gamePopTimer.current);
          gamePopTimer.current = window.setTimeout(() => setGamePop(null), 4200);
          signalNaturalAdBreak("game_round_end");
          break;
        }
        case "game_spoiler":
          showToast("🤫 No spoilers, you already know the word!");
          break;
        case "game_podium": {
          // Match over, celebrate the top three, then get out of the way
          // before the next match's first round begins.
          setGamePodium({ standings: data.standings || [], rounds: data.rounds || 0 });
          window.clearTimeout(gamePodiumTimer.current);
          gamePodiumTimer.current = window.setTimeout(() => setGamePodium(null), 9500);
          break;
        }
        // ---- Draw Phone (telephone) ----------------------------------------
        case "phone_state": {
          // Public game snapshot (phase/round/roster/timer), no page contents.
          phoneRef.current = data.phone || null;
          setPhone(data.phone || null);
          if (!data.phone) {
            phoneTaskRef.current = null; setPhoneTask(null);
            setPhoneReveal(null); setPhoneSubmitted(false);
          } else if (data.phone.phase !== "reveal") {
            // Any non-reveal phase means the reveal is over, clear it so a
            // spectator (who never gets a phone_task) isn't stuck behind the
            // previous game's full-screen reveal for the whole next game.
            setPhoneReveal(null);
            if (data.phone.phase === "waiting") { phoneTaskRef.current = null; setPhoneTask(null); }
          }
          break;
        }
        case "phone_task": {
          // Delivered to ME only: my private job this round (draw the prompt, or
          // describe the drawing). A fresh round → clear my last submission/guess.
          const task = { phase: data.phase, round: data.round, totalRounds: data.totalRounds, deadline: data.deadline, prompt: data.prompt || null, image: data.image || null };
          phoneTaskRef.current = task;
          setPhoneTask(task);
          setPhoneSubmitted(false);
          setPhoneGuess("");
          setPhoneReveal(null);
          break;
        }
        case "phone_reveal": {
          setPhoneReveal(Array.isArray(data.books) ? data.books : []);
          phoneTaskRef.current = null;
          setPhoneTask(null);
          setPhoneSubmitted(false);
          break;
        }
        case "phone_rejected": {
          // 'paused': the player's chat is paused (a cool-off), which says nothing about this guess.
          showToast(data.reason === "paused" ? CHAT_REFUSED_COPY.cooling_off
            : data.reason === "text" ? "Let's keep it kind, try another word."
              : data.reason === "retry" ? "Couldn't check that guess, try again in a moment."
                : "Couldn't use that drawing, try again.");
          setPhoneSubmitted(false);
          break;
        }
        case "reaction": {
          // Ephemeral floating emoji from someone (or our own echo). Placed at the
          // world point, mapped to screen once; it floats up + fades via CSS.
          if (hiddenPaintersRef.current.has(data.userId)) break; // locally hidden painter
          const p = worldToScreen(viewRef.current, (data.x || 0) * CANVAS_WIDTH, (data.y || 0) * CANVAS_HEIGHT);
          const rid = `rx${Date.now()}_${(reactionIdRef.current += 1)}`;
          setReactions((list) => [
            ...list.slice(-29),
            { id: rid, emoji: data.emoji, name: data.name, leftPx: p.x, topPx: p.y },
          ]);
          window.setTimeout(() => setReactions((list) => list.filter((r) => r.id !== rid)), 1500);
          break;
        }
        case "hype": {
          // Big animated celebration over the canvas (curated kinds; the server
          // rate-limits + allowlists). Hard cap of 3 on screen, extras drop so
          // a hype pile-on can never bury the art or the frame rate.
          if (hiddenPaintersRef.current.has(data.userId)) break; // locally hidden painter
          const meta = HYPES.find((h) => h.kind === data.kind);
          if (!meta) break;
          const hid = `hy${Date.now()}_${(hypeIdRef.current += 1)}`;
          setHypes((list) => {
            if (list.length >= 3) return list; // dropped, no timer, no re-render later
            window.setTimeout(() => {
              setHypes((cur) => (cur.some((h) => h.id === hid) ? cur.filter((h) => h.id !== hid) : cur));
            }, 2400);
            return [...list, { id: hid, kind: data.kind, emoji: meta.emoji, name: data.name }];
          });
          break;
        }
        case "wet_state":
          // The room's wet toggle flipped. Strokes already in flight keep the
          // wetness captured in their op settings (replay determinism).
          roomWetRef.current = !!data.wet;
          setRoomWet(!!data.wet);
          showToast(data.wet ? "💧 Wet canvas ON, paints mix and smear!" : "☀️ Canvas dried, paints stay put.");
          break;
        case "brush_mode_state":
          // The room's palette flipped. Palette-only in ops, no op carries the
          // mode, so nothing repaints. BUT fun mode is single-layer by contract
          // (goo/smudge read layer 0), so the server collapses the stack and
          // sends the new layer lists along: adopt them.
          roomBrushModeRef.current = data.brushMode === "fun" ? "fun" : "realistic";
          setRoomBrushMode(roomBrushModeRef.current);
          if (roomBrushModeRef.current === "fun") {
            setSelectedBrush((prev) => (FUN_BRUSHES.has(prev) ? prev : "paint"));
          }
          if (Array.isArray(data.frames) && data.frames.length) reconcileFrames(data.frames);
          showToast(roomBrushModeRef.current === "fun" ? "🖐️ Fun paint mode, bold, wet brushes!" : "🎨 Realistic brushes, the full set.");
          break;
        case "vote_open":
          setRoomVote({ options: data.options || [], endsAt: data.endsAt || 0, counts: [0, 0, 0], myChoice: null });
          // The vote card lives in the chat panel, announce it so people with
          // the panel closed know a 45s vote just started (a floating card also
          // renders for them; see the cc-vote-floating block).
          showToast("🗳️ Theme vote started, pick the next theme!");
          break;
        case "vote_tally":
          setRoomVote((vote) => (vote ? { ...vote, counts: data.counts || vote.counts } : vote));
          break;
        case "vote_result":
          setRoomVote(null);
          if (data.prompt) {
            setRoomPrompt(data.prompt);
            setPromptDismissed(false); // a fresh theme un-hides the chip
            showToast(`🎨 New theme: ${data.prompt}`);
          }
          break;
        case "vote_denied":
          showToast(data.reason ? `🗳️ ${data.reason}` : "🗳️ Can't start a vote right now.");
          break;
        case "watcher_role":
          // The server elected (or stood down) this client as an NSFW watcher.
          nsfwWatcherRef.current?.setActive(!!data.active);
          break;
        case "mention_key":
          // A rename minted a fresh mention-watch capability for our new name -
          // store it so cross-room @mention pings keep following us.
          if (data.room && data.name && data.key) {
            recordRecentRoom(data.room, null, Date.now(), { name: data.name, key: data.key });
          }
          // The server only sends this for an accepted name.
          if (pendingRenameRef.current && typeof data.name === "string") {
            if (data.name === pendingRenameRef.current.proposed) pendingRenameRef.current = null;
            else pendingRenameRef.current.previous = { ...(pendingRenameRef.current.previous || {}), name: data.name };
          }
          break;
        case "rename_rejected": {
          // The server refused the new name (unkind, sounds like a grown-up, a
          // paint bot's, or already used here) and kept the old one, which the
          // hook has put back on our badge. Say why, and stop saving the refused
          // name so it is not re-sent on every join.
          const pending = pendingRenameRef.current;
          pendingRenameRef.current = null;
          if (pending && profileRef.current?.name === pending.proposed) {
            const color = profileRef.current.color;
            profileRef.current = pending.previous?.name ? { ...pending.previous, color: color || pending.previous.color } : null;
            try {
              if (profileRef.current) window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profileRef.current));
              else window.localStorage.removeItem(PROFILE_STORAGE_KEY);
            } catch {
              // Non-fatal: the in-memory profile is already restored.
            }
          }
          const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 120) : "";
          const kept = typeof data.name === "string" && data.name ? data.name : "your old name";
          setNameDraft(typeof data.name === "string" ? data.name : "");
          showToast(reason ? `🏷️ Name not changed: ${reason}. You're still ${kept}.` : `🏷️ Name not changed. You're still ${kept}.`, 5200);
          setStatus("Name not changed");
          break;
        }
        case "mod_alert":
          // Host-only, the server only sends these to a room's hosts.
          setModAlerts((list) => [{ ...data, id: `ma_${Date.now()}_${list.length}`, ts: Date.now() }, ...list].slice(0, 50));
          // Chat checks (chat spec 5.7): a chat alert says so. A line that was
          // delivered and flagged, or a sender paused, shows the server's
          // child-safe sentence (a label, never the words or the category).
          if (data.kind === "chat") {
            const said = typeof data.reason === "string" ? data.reason.trim().slice(0, 120) : "";
            showToast(!said || said.startsWith("Chat message stopped") ? CHAT_MOD_ALERT_TOAST : `🛡️ ${said}`);
          } else showToast(data.hidden ? "🛡️ Auto-hid a flagged drawing, see Host controls" : "🛡️ A drawing was flagged, see Host controls");
          break;
        case "chat_blocked":
          // Honest feedback per cause, a rate-limited kid shouldn't be told
          // the safety filter caught them.
          if (data.reason === "slow_down") showToast("Whoa, slow down a little, try again in a moment! 🐢");
          else if (data.reason === "doodle") showToast("That doodle couldn't be sent, try drawing it again!");
          // Chat checks (chat spec 4.2): contact details, the gate restarting,
          // and the sender's own limits and pauses each say what happened.
          else if (CHAT_BLOCKED_REASONS.includes(data.reason)) showToast(CHAT_REFUSED_COPY[data.reason]);
          else showToast("That message was blocked by the room's safety filter.");
          break;
        case "inbox_hint": {
          // Something new in this account's inbox (chat spec D23): the frame carries nothing; the count is
          // fetched again and a short note shows at most once a minute.
          refreshInboxCount();
          const at = Date.now();
          if (at - inboxToastAtRef.current > 60_000) {
            inboxToastAtRef.current = at;
            showToast("📬 Something new in your Inbox");
          }
          break;
        }
        case "wipe_state":
          setRoomWipe(data.wipe || null);
          break;
        case "wipe_denied":
          showToast(
            data.reason === "already_voted" ? "You already voted to keep this one! 🗳️"
              : data.reason === "already_extended" ? "This canvas is already booked for a while, enjoy it! 🎉"
                : data.reason === "muted" ? "You're muted by a host right now."
                  : "Give it a moment and try again.",
          );
          break;
        // Member wipes: the live countdown/vote (null = over) and why it ended.
        case "wipe_req": {
          setWipeReq(data.req ? { ...data.req, receivedAt: Date.now() } : null);
          const ended = data.ended;
          if (ended) {
            const mine = ended.byId === myUserIdRef.current;
            if (isCanceled(ended.outcome)) {
              showToast(mine ? "Wipe canceled, the canvas is safe 🎨" : `${ended.byName || "Someone"} called off the wipe 🎨`);
            } else if (ended.outcome === "failed") {
              showToast(`The room voted to keep the canvas 🎨 (${ended.yes} of ${ended.needed} yes votes needed)`, 5000);
            } else if (ended.outcome === "left") {
              showToast(`Wipe called off, ${ended.byName || "the asker"} left the room`);
            }
            // "wiped" is announced by the clear itself; "cleared"/"blocked"
            // by whatever beat the countdown to it.
          }
          break;
        }
        case "wipe_req_denied":
          showToast(
            {
              busy: "A wipe is already counting down! ⏳",
              cooldown: "The room just voted to keep it, try again in a little bit 🎨",
              slow_down: "Give it a moment and try again.",
              muted: "You're muted by a host right now.",
              host_only: "Only this room's host can wipe the canvas.",
              locked: "A host locked this room.",
              game: "Wait until the game round is over! ⏱️",
              animation: "In a flipbook, clear one frame at a time.",
              already_voted: "You already voted! 🗳️",
              too_late: "Too late to cancel, here comes a fresh canvas! 🧽",
              no_request: "That vote already ended.",
            }[data.reason] || "Give it a moment and try again.",
          );
          break;
        case "fork_denied":
          showToast(
            data.reason === "empty" ? "Draw something first, then you can take it private! ✏️"
              : data.reason === "too_big" ? "This canvas is too big to copy, pin it to the Wall instead. 🧲"
                : data.reason === "locked" ? "A host locked this room."
                  : data.reason === "muted" ? "You're muted by a host right now."
                    : data.reason === "not_forkable" ? "This room doesn't refresh, so there's nothing to rescue."
                      : data.reason === "board_limit" ? `Your ${data.limit ? `${data.limit} ` : ""}${data.plan === "jam_pass" ? "Jam Pass" : "free"} boards are full. Delete one in My studio to make a private copy.`
                        : "Couldn't make your copy, try again in a bit.",
          );
          break;
        case "fork_ready":
          // Our private copy is ready, hand over the room, don't teleport the
          // user mid-stroke.
          setWipePanelOpen(false);
          showToast(`Your private copy is ready, room ${data.code} 🔒`);
          window.setTimeout(() => { window.location.href = `/join/${data.code}`; }, 900);
          break;
        case "chat_doodle_removed":
          // Admin takedown: the hook already stripped chat state; drop the
          // cached image too so nothing can re-render it.
          evictPageImage(data.doodle);
          break;
        case "room_full":
          // The server closes the socket right after this, stop the auto-
          // reconnect loop and show a way forward instead of "Connecting…".
          mpRef.current?.disconnect?.();
          setRoomFull(true);
          break;
        case "room_blocked":
          mpRef.current?.disconnect?.();
          setRoomBlocked(true);
          setRoomBlockedInfo(data.reason === "board_limit" ? { ...data, fromLink: true } : null);
          setStatus("This room isn't available.");
          break;
        case "room_closed":
          // A moderator deleted this room (or it auto-closed). Stop reconnecting
          // and send the painter back to the main hall.
          mpRef.current?.disconnect?.();
          showToast("This room was closed. Taking you to the main room…");
          window.setTimeout(() => {
            window.location.href = "/studio";
          }, 1600);
          break;
        default:
          break;
      }
    },
    [abortActiveStroke, activateFrame, announcePresence, applyInkOnlyTools, applyRemoteOp, applySoundtrack, commitAllRemoteStrokes, commitLayersToFrame, dropRemoteStrokes, ensureMixMap, isActiveFrame, loadSheetImage, publishCrewPresence, reconcileFrameLayers, reconcileFrames, refreshActiveThumbnail, renderDisplay, replayHistoryChunked, resetReplay, roomId, roomOrchestra, scheduleRemoteRender, scheduleStrokeFrame, showBeacon, showClearBanner, showToast, stopPlayback, switchScene, syncFrameState, syncLayerState, takeBackRefusedFill, queueRemoteFill, touchFrame],
  );

  // Deferred messages drain by re-entering handleMpMessage, so it needs a
  // stable self-reference (the same pattern applyRemoteOpRef uses above).
  useEffect(() => {
    handleMpMessageRef.current = handleMpMessage;
  }, [handleMpMessage]);

  const mp = useMultiplayer(roomId, handleMpMessage, session?.access_token, authSettled && !initialLocal);
  const roomBots = useRoomBots({ send: mp.sendBots, connected: mp.connected, isHost: isRoomHost, audience: roomAudience, apiRef: roomBotsApiRef });
  roomBotsRef.current = roomBots;
  // A solo practice room (Play Messy Bots without an account): this device
  // only, so the invite buttons are not offered there.
  const soloRoom = Boolean(roomBots.state?.solo);
  // The round's HUD sits where the private-room notice does; the notice
  // steps aside while a round is on.
  const roomBotsHudUp = roomBots.messy?.phase === "countdown" || roomBots.messy?.phase === "playing" || roomBots.messy?.phase === "sweeping";
  // The room's prompt chip is showing. The private-room notice then takes the row under
  // it, so a planned event's theme (or a vote winner) is not hidden under the notice.
  const promptChipUp = Boolean(roomPrompt) && !promptDismissed && !(roomGame && game) && !(roomPhone && phone);

  // Join curtain: the socket is up. The handshake and the history frame that
  // hydrate the canvas still have to land (steps 2 and 3, in handleMpMessage).
  useEffect(() => {
    if (mp.connected) setJoinStep((step) => Math.max(step, 1));
  }, [mp.connected]);

  // Layer structure mutations ride the server while the socket is up.
  useEffect(() => {
    mpConnectedRef.current = mp.connected;
  }, [mp.connected]);

  // Artist studios: keep the hot-path paint-permission ref in lockstep with
  // the handshake/role_changed state the mp hook tracks. A flip to false
  // mid-stroke ends the stroke here too (the role_changed handler shows the
  // status copy; this covers the initial handshake + any future path that
  // changes canPaint without one).
  useEffect(() => {
    const was = canPaintRef.current;
    canPaintRef.current = mp.canPaint;
    if (was && !mp.canPaint) abortActiveStroke();
  }, [mp.canPaint, abortActiveStroke]);

  // ---- Artist-studio owner REST (docs/ARTIST-ROOMS-CONTRACT.md) -----------
  // Relative API (same origin in prod; the dev harness proxies /api). The
  // bearer token comes from the live session, never stored; server error
  // messages surface verbatim (moderation wording, ownership, rate limits).
  const artistApiFetch = useCallback(async (path, { token, method = "GET", body } = {}) => {
    if (initialLocal) throw new Error("Local drawings are not shared rooms.");
    const res = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    let json = null;
    try { json = await res.json(); } catch { /* not json */ }
    if (!res.ok) {
      const message = json?.message
        || (json?.error === "signin_required" ? "Sign in as this studio's owner first." : null)
        || (json?.error === "not_owner" ? "Only this studio's owner can change that." : null)
        || (json?.error === "moderation_hidden" ? "Moderators have hidden this studio from the gallery." : null)
        || json?.error
        || `Request failed (${res.status})`;
      throw new Error(message);
    }
    return json;
  }, [initialLocal]);

  const artistLoadPublishInfo = useCallback(
    ({ roomCode, token }) => artistApiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/artist`, { token }),
    [artistApiFetch],
  );
  const artistPublish = useCallback(
    ({ roomCode, token, description, tags, inktober }) =>
      artistApiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/publish`, { token, method: "POST", body: { description, tags, inktober } }),
    [artistApiFetch],
  );
  const artistUnpublish = useCallback(
    ({ roomCode, token }) =>
      artistApiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/unpublish`, { token, method: "POST", body: {} }),
    [artistApiFetch],
  );
  // Revoke an approved painter by their opaque account id, works whether
  // they're in the room right now or offline (the owner-only REST ACL).
  const artistRevokePainter = useCallback(
    async (profileId) => {
      const token = session?.access_token;
      if (!token) throw new Error("Sign in as this studio's owner to manage painters.");
      await artistApiFetch(`/api/rooms/${encodeURIComponent(roomId)}/painters/revoke`, { token, method: "POST", body: { profileId } });
    },
    [artistApiFetch, session?.access_token, roomId],
  );

  // A room that refused us has its own full-screen explanation, never leave a
  // loading bar painting hopefully on top of it.
  useEffect(() => {
    if (kicked || blockedByMod || signinGate || roomFull || roomBlocked) setJoinCurtain(false);
  }, [kicked, blockedByMod, signinGate, roomFull, roomBlocked]);

  // Chat with locally-hidden painters filtered out (see toggleHiddenPainter).
  const visibleChat = useMemo(
    () => (hiddenPainters.size ? mp.chat.filter((m) => !m.user || !hiddenPainters.has(m.user.id)) : mp.chat),
    [mp.chat, hiddenPainters],
  );

  // Watch our OTHER recent rooms for @mentions of us and collect them in the
  // profile-menu inbox (the current room's chat is already live here, so it's
  // excluded). Each watch presents the room's stored mention-key capability -
  // rooms visited before keys existed (or where the handshake didn't issue one)
  // simply aren't watchable until the next visit.
  const selfName = mp.self?.name || null;
  const watchList = useMemo(
    () =>
      getRecentRooms()
        .filter((r) => r.code && r.code !== roomId && r.watchName && r.mentionKey)
        .map((r) => ({ code: r.code, name: r.watchName, key: r.mentionKey })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selfName re-reads storage after joins/renames land new keys
    [roomId, selfName],
  );
  useMentionWatcher(initialLocal ? [] : watchList, (mention) => {
    setNotifications(addNotification(mention));
  });
  const unreadNotifs = notifications.filter((n) => !n.read).length;
  // The account inbox (chat spec 2.6): asked once per session here, never on a timer (the room socket's
  // inbox_hint says when something arrived). Off without accounts, signed out, or on a local drawing.
  const inboxCount = useInboxCount(initialLocal ? null : session, { poll: false });
  const inboxOn = inboxCount.state === "on" && Boolean(session?.access_token);
  const inboxLink = inboxOn ? (
    <a className="avatar-notifs-inbox" href="/inbox" target="_blank" rel="noopener">
      See your Inbox{inboxCount.count > 0 ? ` (${inboxCount.count > 99 ? "99+" : inboxCount.count} new)` : ""}
    </a>
  ) : null;

  // On mobile the notifications inbox lives in the tools drawer's "You" panel, so
  // clear the unread badge whenever that drawer opens (desktop clears on menu open).
  useEffect(() => {
    if (toolsOpen) {
      setNotifications((prev) => (prev.some((n) => !n.read) ? markAllRead() : prev));
    }
  }, [toolsOpen]);

  // Sign out from the profile menu without leaving the studio.
  const handleSignOut = useCallback(async () => {
    await signOut();
    setSession(null);
    setShowAvatarMenu(false);
    showToast("Signed out.");
  }, [showToast]);

  // Shared notifications inbox, used in both the desktop profile menu and the
  // mobile "You" section (the desktop bar is hidden on tablets/phones).
  const notificationsPanel = (
    <div className="avatar-notifs">
      <div className="avatar-notifs-head">
        <span>🔔 Notifications</span>
        {notifications.length ? (
          <button
            type="button"
            className="avatar-notifs-clear"
            onClick={() => setNotifications(clearNotifications())}
          >
            Clear
          </button>
        ) : null}
      </div>
      {notifications.length === 0 ? (
        <p className="avatar-notifs-empty">
          No updates yet. When someone @mentions you in another room you&apos;re in, it shows up here.
          {inboxLink ? <> {inboxLink}</> : null}
        </p>
      ) : (
        <ul className="avatar-notifs-list">
          {notifications.slice(0, 12).map((n) => (
            <li key={n.id}>
              <button
                type="button"
                className="avatar-notif"
                onClick={() => {
                  window.location.href = `/join/${n.room}`;
                }}
                title={`Go to ${n.roomTitle || `Room ${n.room}`}`}
              >
                <span className="avatar-notif-main">
                  <strong>{n.from}</strong> · {n.roomTitle || `Room ${n.room}`}
                </span>
                <span className="avatar-notif-text">{n.text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {inboxLink && notifications.length ? <p className="avatar-notifs-foot">{inboxLink}</p> : null}
    </div>
  );

  // Draw Phone suppresses op relay while a game runs (drawing is private); this
  // gate wraps the raw sender so every draw call site respects it. The server
  // also drops these ops, this just saves the wire.
  const relayOp = useCallback((op) => {
    const ph = phoneRef.current;
    if (ph && (ph.phase === "starting" || ph.phase === "drawing" || ph.phase === "guessing")) return;
    // Every op records the LAYER it was drawn on. That single field is what lets
    // a reload, a rejoin and a collaborator rebuild the same stack: the layer
    // structure is shared room state and the pixels are rebuilt from the ops
    // tagged with each layer's id. Untagged callers (plugins, legacy paths) get
    // the active layer, exactly like the studio's own strokes.
    if (op && !op.layerId && activeLayerIdRef.current) {
      op.layerId = activeLayerIdRef.current;
    }
    coldFramesRef.current?.noteFrameOp(op); // the frame's own op list (re-hydration source)
    mp.sendOp(op);
    // mp.sendOp is a stable useCallback; the plugin over-broadly wants `mp`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mp.sendOp]);

  // The imperative draw handlers (defined earlier) reach the senders via a ref.
  useEffect(() => {
    mpRef.current = {
      sendOp: relayOp,
      sendCheckpointNack: mp.sendCheckpointNack,
      sendSnapshot: mp.sendSnapshot,
      sendThumb: mp.sendThumb,
      sendCursor: mp.sendCursor,
      sendClear: mp.sendClear,
      sendRestore: mp.sendRestore,
      sendRename: mp.sendRename,
      sendSheet: mp.sendSheet,
      sendTracePhoto: mp.sendTracePhoto,
      disconnect: mp.disconnect,
      sendWatcherAck: mp.sendWatcherAck,
      sendFlag: mp.sendFlag,
      sendModHide: mp.sendModHide,
      sendModRestore: mp.sendModRestore,
      sendModRemove: mp.sendModRemove,
      sendSetWet: mp.sendSetWet,
      sendSetBrushMode: mp.sendSetBrushMode,
      sendVoteStart: mp.sendVoteStart,
      sendVote: mp.sendVote,
      sendReaction: mp.sendReaction,
      sendSetSymmetry: mp.sendSetSymmetry,
      sendQuestNominate: mp.sendQuestNominate,
      sendQuestReset: mp.sendQuestReset,
      sendStorybookCaption: mp.sendStorybookCaption,
      sendStorybookLock: mp.sendStorybookLock,
      sendStorybookMove: mp.sendStorybookMove,
      sendSetAnimation: mp.sendSetAnimation,
      sendFrameAdd: mp.sendFrameAdd,
      sendFrameDel: mp.sendFrameDel,
      sendFrameMove: mp.sendFrameMove,
      sendFrameDuration: mp.sendFrameDuration,
      // Shared layer structure (the server owns the stack; these only ask).
      sendLayerAdd: mp.sendLayerAdd,
      sendLayerDel: mp.sendLayerDel,
      sendLayerMove: mp.sendLayerMove,
      sendLayerPatch: mp.sendLayerPatch,
      sendLayerDup: mp.sendLayerDup,
      sendLayerMerge: mp.sendLayerMerge,
      sendLayerFlatten: mp.sendLayerFlatten,
      sendSceneFetch: mp.sendSceneFetch,
      sendSceneAdd: mp.sendSceneAdd,
      sendSceneDel: mp.sendSceneDel,
      sendSceneSet: mp.sendSceneSet,
      sendSoundtrack: mp.sendSoundtrack,
      sendProductionCreate: mp.sendProductionCreate,
      sendProductionAddSegment: mp.sendProductionAddSegment,
      sendProductionRename: mp.sendProductionRename,
      sendFramePresence: mp.sendFramePresence,
      sendBeacon: mp.sendBeacon,
      sendCheer: mp.sendCheer,
      sendGameSkip: mp.sendGameSkip,
      sendSetGame: mp.sendSetGame,
      sendWipeKeep: mp.sendWipeKeep,
      sendForkPrivate: mp.sendForkPrivate,
      sendWipeRequest: mp.sendWipeRequest,
      sendWipeVote: mp.sendWipeVote,
      sendWipeCancel: mp.sendWipeCancel,
      sendSetPhone: mp.sendSetPhone,
      sendPhoneStart: mp.sendPhoneStart,
      sendPhoneSubmit: mp.sendPhoneSubmit,
      sendPhoneSkip: mp.sendPhoneSkip,
    };
  }, [relayOp, mp.sendCheckpointNack, mp.sendSnapshot, mp.sendThumb, mp.sendCursor, mp.sendClear, mp.sendRestore, mp.sendRename, mp.sendSheet, mp.sendTracePhoto, mp.disconnect, mp.sendWatcherAck, mp.sendFlag, mp.sendModHide, mp.sendModRestore, mp.sendModRemove, mp.sendSetWet, mp.sendSetBrushMode, mp.sendVoteStart, mp.sendVote, mp.sendReaction, mp.sendSetSymmetry, mp.sendQuestNominate, mp.sendQuestReset, mp.sendStorybookCaption, mp.sendStorybookLock, mp.sendStorybookMove, mp.sendSetAnimation, mp.sendFrameAdd, mp.sendFrameDel, mp.sendFrameMove, mp.sendFrameDuration, mp.sendLayerAdd, mp.sendLayerDel, mp.sendLayerMove, mp.sendLayerPatch, mp.sendLayerDup, mp.sendLayerMerge, mp.sendLayerFlatten, mp.sendSceneFetch, mp.sendSceneAdd, mp.sendSceneDel, mp.sendSceneSet, mp.sendSoundtrack, mp.sendProductionCreate, mp.sendProductionAddSegment, mp.sendProductionRename, mp.sendFramePresence, mp.sendBeacon, mp.sendCheer, mp.sendGameSkip, mp.sendSetGame, mp.sendSetPhone, mp.sendPhoneStart, mp.sendPhoneSubmit, mp.sendPhoneSkip, mp.sendWipeKeep, mp.sendForkPrivate, mp.sendWipeRequest, mp.sendWipeVote, mp.sendWipeCancel]);


  // Draw Phone: submit my drawn page. Grab the current canvas as a downscaled
  // JPEG (private, never relayed as ops) and send it as this round's page.
  const submitPhoneDrawing = useCallback(async () => {
    const task = phoneTaskRef.current;
    if (!task || task.phase !== "drawing" || phoneSubmitted) return;
    setPhoneSubmitted(true); // optimistic; a phone_rejected flips it back
    try {
      const canvas = await composeCanvas({ width: 800, height: 500 });
      const image = canvas.toDataURL("image/jpeg", 0.82);
      mpRef.current?.sendPhoneSubmit?.({ round: task.round, image });
      showToast("Sent! Waiting for the others… ✏️");
    } catch {
      setPhoneSubmitted(false);
      showToast("Couldn't send your drawing, try again");
    }
  }, [composeCanvas, phoneSubmitted, showToast]);

  // Draw Phone: submit my text guess for the drawing I was handed.
  const submitPhoneGuess = useCallback(() => {
    const task = phoneTaskRef.current;
    if (!task || task.phase !== "guessing" || phoneSubmitted) return;
    setPhoneSubmitted(true);
    mpRef.current?.sendPhoneSubmit?.({ round: task.round, text: phoneGuess.trim() || "(no guess)" });
  }, [phoneGuess, phoneSubmitted]);

  // Countdown label for the public canvas refresh. Ticks once a minute (only
  // while a room is actually on the cycle), this is a "2d 4h" label, not a
  // stopwatch, so per-second work would be pure waste on the drawing path.
  useEffect(() => {
    if (!roomWipe || !roomWipe.wipeAt) return undefined;
    const t = window.setInterval(() => setWipeTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, [roomWipe]);
  const wipeMsLeft = roomWipe && roomWipe.wipeAt ? Math.max(0, roomWipe.wipeAt - Date.now()) : 0;
  const wipeUrgent = Boolean(roomWipe && roomWipe.wipeAt) && wipeMsLeft < 6 * 3600_000;
  const wipeCountdown = (() => {
    if (!roomWipe || !roomWipe.wipeAt) return "";
    const mins = Math.floor(wipeMsLeft / 60_000);
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  })();

  // Drop an ephemeral emoji reaction at the center of the current view. The
  // server echoes it to everyone (including us) so it renders exactly once.
  // Plain function (only used from an onClick) so it never churns hook deps.
  const dropReaction = (emoji) => {
    const vs = getViewportSize();
    const c = screenToWorld(viewRef.current, vs.w / 2, vs.h / 2);
    mpRef.current?.sendReaction?.(emoji, c.x / CANVAS_WIDTH, c.y / CANVAS_HEIGHT);
    setReactionPickerOpen(false);
  };

  // Live countdown for the open theme vote. Ticks twice a second while a vote
  // card is showing; the server's vote_result is what actually closes it.
  useEffect(() => {
    if (!roomVote?.endsAt) {
      return undefined;
    }
    const tick = () => setVoteSecondsLeft(Math.max(0, Math.ceil((roomVote.endsAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [roomVote?.endsAt]);

  // Create the in-browser NSFW watcher once. It is completely inert until the
  // server elects this client (watcher_role) and never touches the drawing path:
  // it samples the composited canvas on idle, off the main thread, in a Worker.
  useEffect(() => {
    const watcher = createNsfwWatcher({
      getCanvas: () => docContextRef.current?.canvas || null,
      isDrawing: () => activePointerRef.current != null,
      getLastOpId: () => lastOpIdRef.current,
      onFlag: (flag) => mpRef.current?.sendFlag?.(flag),
    });
    nsfwWatcherRef.current = watcher;
    return () => {
      watcher.destroy();
      nsfwWatcherRef.current = null;
    };
  }, []);

  // Re-render when the over/under mode flips, and keep the ref in sync.
  useEffect(() => {
    sheetModeRef.current = sheetMode;
    renderDisplay();
  }, [sheetMode, renderDisplay]);

  // Load available coloring sheets for the picker.
  const loadSheets = useCallback(async () => {
    try {
      const res = await fetch("/api/sheets", { cache: "no-store" });
      const data = await res.json();
      setSheets(Array.isArray(data.sheets) ? data.sheets : []);
    } catch {
      // offline, leave list as-is
    }
  }, []);

  useEffect(() => {
    loadSheets();
  }, [loadSheets]);

  const applySheet = useCallback((id) => {
    if (initialLocal) {
      setSheetId(id || null);
      loadSheetImage(id || null);
    } else mpRef.current?.sendSheet?.(id || null); // shared room mutation
    if (!id) {
      // Always remove the sheet from YOUR OWN view immediately, even if the
      // server (host-gated in owned rooms) doesn't clear it for everyone, so a
      // joiner can never get stuck staring at a coloring sheet they can't dismiss.
      setSheetId(null);
      loadSheetImage(null);
      showToast("Coloring sheet removed");
    }
  }, [loadSheetImage, showToast, initialLocal]);

  // Homepage poster link (/draw?sheet=<id>): open that library sheet on the private canvas.
  // An advent day (/draw?advent=7) arrives as "advent:7" and is used as is.
  const openedInitialSheet = useRef(false);
  useEffect(() => {
    const advent = ADVENT_SHEET_RE.test(initialSheet);
    if (!initialLocal || openedInitialSheet.current || (!advent && !/^[a-z0-9-]{1,120}$/.test(initialSheet))) return;
    openedInitialSheet.current = true;
    const id = advent ? initialSheet : `lib:${initialSheet}`;
    setSheetId(id);
    loadSheetImage(id);
  }, [initialLocal, initialSheet, loadSheetImage]);

  // Apply a library sheet or a private generated page from the modal. Picking a sheet starts a fresh page,
  // so if there's existing art (or a sheet) we confirm, then wipe + set.
  const applyColoringSheet = useCallback(
    (sheet, generated = false) => {
      if (!sheet?.id) return;
      if (generated && (initialLocal || roomAnimationRef.current || !mpConnectedRef.current)) return;
      const nextSheetId = generated ? sheet.id : `lib:${sheet.id}`;
      // Artist-studio watchers: a sheet wipe/set is a shared mutation.
      if (paintGate("coloring sheets")) return;
      const hasContent = Boolean(sheetId) || historyCount > 0;
      if (initialLocal) {
        if (hasContent && !window.confirm("Start a fresh page with this coloring sheet? It clears your local canvas.")) return;
        if (hasContent) clearCanvas();
        setSheetId(nextSheetId);
        loadSheetImage(nextSheetId);
        setShowSheetModal(false);
        return;
      }
      // Over existing art a fresh sheet is a WIPE, so it takes Clear's road:
      // the server counts down (or asks the room) and sets the sheet as the
      // canvas clears. Flipbooks keep the old confirm-and-clear.
      if (hasContent && !roomAnimationRef.current) {
        if (!mpConnectedRef.current) {
          showToast("Reconnecting to the room, try again in a moment.");
          return;
        }
        mpRef.current?.sendWipeRequest?.(nextSheetId);
        setShowSheetModal(false);
        if (layoutTierRef.current !== "desktop") setToolsOpen(false); // don't hide the countdown
        return;
      }
      if (hasContent && !window.confirm("Start a fresh page with this coloring sheet? It clears the canvas for everyone in the room.")) {
        return;
      }
      if (hasContent) mpRef.current?.sendClear?.();
      mpRef.current?.sendSheet?.(nextSheetId);
      setShowSheetModal(false);
      showToast(`Coloring sheet: ${sheet.title}`);
    },
    [sheetId, historyCount, paintGate, showToast, initialLocal, clearCanvas, loadSheetImage],
  );

  // Load any saved profile (name/color) once.
  useEffect(() => {
    try {
      profileRef.current = JSON.parse(window.localStorage.getItem(PROFILE_STORAGE_KEY) || "null");
    } catch {
      profileRef.current = null;
    }
  }, []);

  // Ensure an anonymous per-device user key exists. This is the signed-out
  // gallery key and the source for the one-time sign-in migration below; the
  // session effect picks the active key (device vs. account) and loads.
  useEffect(() => {
    deviceKeyRef.current = getDeviceKey();
  }, []);

  // Flip the active gallery key on sign-in/out and load that user's art.
  // Signed in → the account key `pb_<profileId>` (server forces this from the
  // token anyway); signed out → the anonymous device key. The token is mirrored
  // into tokenRef so the gallery fetches authenticate without stale closures.
  //
  // One-time per-device migration: the first time a signed-out user with
  // device-key art signs in, their device saves would vanish from view (the key
  // flips to an empty `pb_<id>`). So we copy the device gallery into the account
  // (best-effort, capped, never throws) and set a localStorage guard so it runs
  // at most once per device.
  useEffect(() => {
    const profileId = session?.user?.id || null;
    const token = session?.access_token || null;
    tokenRef.current = token;
    const deviceKey = deviceKeyRef.current;
    const accountKey = profileId ? `pb_${profileId}` : null;
    userKeyRef.current = accountKey || deviceKey;

    let cancelled = false;
    (async () => {
      if (!initialLocal && accountKey && deviceKey && token) {
        await migrateDeviceArtToAccount(deviceKey, token);
      }
      if (!cancelled) {
        await loadMyDrawings();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session, loadMyDrawings, initialLocal]);

  // Save the profile and push it to the room.
  const saveProfile = useCallback(
    (name, color) => {
      const clean = (name || "").trim().slice(0, 20) || mp.self?.name || "Artist";
      const nextColor = color || mp.self?.color;
      // Remember the profile from before this change (or before an earlier change
      // the server has not answered yet) so a refusal can put it back.
      pendingRenameRef.current = {
        previous: pendingRenameRef.current ? pendingRenameRef.current.previous : profileRef.current,
        proposed: clean,
      };
      mp.sendRename(clean, nextColor);
      profileRef.current = { name: clean, color: nextColor };
      try {
        window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profileRef.current));
      } catch {
        // Non-fatal.
      }
      setShowAvatarMenu(false);
      setStatus("Profile updated");
    },
    [mp],
  );

  // Pump remote cursors into React state, dropping any gone quiet (>4s).
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      const v = viewRef.current;
      const live = [];
      remoteCursorsRef.current.forEach((cursor, userId) => {
        if (now - cursor.ts > 4000) {
          remoteCursorsRef.current.delete(userId);
        } else {
          // normalized 0..1 -> world -> screen (rotation-aware).
          const p = worldToScreen(v, cursor.x * CANVAS_WIDTH, cursor.y * CANVAS_HEIGHT);
          live.push({
            userId,
            name: cursor.name,
            color: cursor.color,
            drawing: cursor.drawing,
            focused: userId === focusedUserIdRef.current,
            leftPx: p.x,
            topPx: p.y,
          });
        }
      });
      // Change-signature bailout: an identical cursor set (including the idle
      // empty one) means no re-render, without it this interval re-renders
      // the whole component ~8x/sec forever.
      const sig = live
        .map((c) => `${c.userId}:${c.leftPx}:${c.topPx}:${c.drawing ? 1 : 0}:${c.focused ? 1 : 0}`)
        .join("|");
      if (sig === cursorSigRef.current) {
        return;
      }
      cursorSigRef.current = sig;
      setRemoteCursors(live);
    }, 120);
    return () => window.clearInterval(timer);
  }, []);

  // Keep crew presence honest against the roster: presence is a COLD signal
  // (sent once per cel change, not refreshed), so a TTL would wrongly drop a
  // teammate who's sitting still. Instead, whenever the room roster changes,
  // drop presence for anyone no longer present, robust even if a leave
  // message was missed.
  useEffect(() => {
    if (crewPresenceRef.current.size === 0) {
      return;
    }
    const liveIds = new Set(mp.users.map((u) => u.id));
    let changed = false;
    for (const userId of crewPresenceRef.current.keys()) {
      if (!liveIds.has(userId)) {
        crewPresenceRef.current.delete(userId);
        changed = true;
      }
    }
    if (changed) {
      publishCrewPresence();
    }
  }, [mp.users, publishCrewPresence]);

  // Derive cel pips (frameId -> people on it, CURRENT scene only) + a count of
  // crew off in other scenes for the pager. Recomputes only when presence or
  // the active scene changes, never on the draw path.
  const celPresence = useMemo(() => {
    const map = {};
    for (const p of crewPresence) {
      const sameScene = !p.sceneId || !activeSceneId || p.sceneId === activeSceneId;
      if (sameScene && p.frameId) {
        (map[p.frameId] = map[p.frameId] || []).push({ name: p.name, color: p.color });
      }
    }
    return map;
  }, [crewPresence, activeSceneId]);
  const otherSceneCrew = useMemo(
    () => crewPresence.filter((p) => p.sceneId && activeSceneId && p.sceneId !== activeSceneId).length,
    [crewPresence, activeSceneId],
  );

  // Accept a "come look!" beacon: land on the exact Part + scene + frame.
  const acceptBeacon = useCallback(
    async (target) => {
      setBeacon(null);
      if (!target) {
        return;
      }
      if (target.roomCode && target.roomCode !== roomId) {
        window.location.href = `/join/${target.roomCode}`; // another Part, hop rooms
        return;
      }
      if (target.sceneId && target.sceneId !== activeSceneIdRef.current) {
        await switchScene(target.sceneId);
      }
      const index = framesRef.current.findIndex((f) => f.id === target.frameId);
      if (index >= 0) {
        handleSelectFrame(index);
      }
    },
    [roomId, switchScene, handleSelectFrame],
  );

  // Clear any pending "focused friend" highlight timer on unmount.
  useEffect(() => () => {
    if (focusTimerRef.current) {
      window.clearTimeout(focusTimerRef.current);
    }
    window.clearTimeout(beaconTimerRef.current);
  }, []);

  // Non-passive wheel listener (so it can preventDefault page scroll/zoom).
  // "Hands on the trackpad" navigation: two-finger scroll PANS, a trackpad
  // pinch (which browsers deliver as ctrlKey+wheel) or ⌘/Ctrl+scroll ZOOMS
  // smoothly at the cursor, and a classic mouse-wheel notch keeps the familiar
  // 12% zoom step. On a Mac, Wacom Cintiq touch is translated by the driver
  // into these same trackpad gestures, the browser never sees real touches -
  // so this is exactly what makes pan/zoom-by-hand work on a Cintiq + Mac.
  useEffect(() => {
    const el = overlayCanvasRef.current;
    if (!el) {
      return undefined;
    }
    const onWheel = (event) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      if (event.ctrlKey || event.metaKey) {
        // Pinch / modifier zoom: exponential so the zoom tracks finger travel
        // (many tiny deltas), capped per event so a modifier+mouse-notch (one
        // big delta) steps instead of leaping.
        const factor = Math.min(1.3, Math.max(1 / 1.3, Math.exp(-dy * 0.01)));
        zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
        return;
      }
      // A classic mouse notch is a big, whole-number, vertical-only delta -
      // keep its zoom-per-click. Everything else (trackpad two-finger scroll,
      // Cintiq touch ring: small and/or two-axis deltas) pans the view, the
      // pro-drawing-app convention.
      if (dx === 0 && Math.abs(dy) >= 100 && Number.isInteger(event.deltaY)) {
        zoomAt(dy < 0 ? 1.12 : 1 / 1.12, event.clientX - rect.left, event.clientY - rect.top);
        return;
      }
      panBy(-dx, -dy);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the studio: flush a learned pen-pressure band that's still waiting
  // on its debounce so the next session starts calibrated.
  useEffect(
    () => () => {
      if (penCalSaveRef.current) {
        window.clearTimeout(penCalSaveRef.current);
        penCalSaveRef.current = 0;
      }
      savePenCalibration(penCalRef.current);
    },
    [],
  );

  // Spacebar toggles the pan/hand tool, unless you're typing (e.g. chat).
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.code !== "Space" && event.key !== " ") {
        return;
      }
      const target = event.target;
      const tag = (target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      if (event.repeat) {
        return;
      }
      setHandTool((on) => {
        handToolRef.current = !on;
        return !on;
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Painting keyboard shortcuts (when not typing): [ / ] resize the brush,
  // Backspace = eraser, B = brush, Tab = open the brush menu. (Spacebar = pan is
  // handled above; Cmd/Ctrl Z/Y/S below.) Uses functional updates + refs so the
  // listener can be installed once. Tab only acts when focus isn't on a control,
  // so keyboard focus-navigation through the tool rail still works.
  useEffect(() => {
    // Alt / Option on its own while a pen path is open: it breaks handles and
    // switches points, so Firefox's menu bar and Windows' menu focus must not
    // take it (they would steal the next key).
    const onAlt = (event) => {
      if (event.key === "Alt" && penRef.current.nodes.length) {
        event.preventDefault();
      }
    };
    const onKeyDown = (event) => {
      if (event.key === "Alt") {
        onAlt(event);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return; // leave modifier combos to the undo/redo/save handler
      }
      const target = event.target;
      const tag = (target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }
      // The pen path keys act only with focus on the page or the canvas:
      // Enter on a focused button presses that button and nothing else.
      const penKeys = penRef.current.nodes.length > 0 && !isInteractiveElement(target);
      switch (event.key) {
        case "[":
          event.preventDefault();
          setBrushSize((s) => Math.max(2, Math.min(s - 1, Math.round(s * 0.85))));
          break;
        case "]":
          event.preventDefault();
          setBrushSize((s) => Math.min(120, Math.max(s + 1, Math.round(s * 1.18))));
          break;
        case "Backspace":
          if (penRef.current.nodes.length) {
            if (penKeys) {
              event.preventDefault();
              penActionsRef.current.deleteChosen(); // the chosen point, else the last one
            }
            break;
          }
          event.preventDefault();
          if (roomFingerPaintRef.current) break; // toddler room: no eraser
          handToolRef.current = false;
          setHandTool(false);
          setSelectedTool("brush");
          setSelectedBrush("eraser");
          break;
        case "b":
        case "B":
          event.preventDefault();
          handToolRef.current = false;
          setHandTool(false);
          setSelectedTool("brush");
          setSelectedBrush((prev) => {
            if (prev !== "eraser") return prev;
            const last = lastPaintBrushRef.current || "marker";
            // Ink-only rooms: the remembered brush could predate the join
            // (e.g. marker), snap back inside the room's rules instead.
            return inkOnlyRef.current ? inkSafeBrush(last) : last;
          });
          break;
        case "Tab":
          if (tag !== "button" && tag !== "a") {
            event.preventDefault();
            setToolsOpen(true);
            window.setTimeout(
              () => brushSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
              80,
            );
          }
          break;
        case "t":
        case "T":
          // Toggle the tool rail / sheet, the "give me the whole canvas" key
          // (Cintiq ExpressKeys map nicely to it).
          event.preventDefault();
          setToolsOpen((open) => !open);
          break;
        case "Escape":
          setQuickMenu(null); // the brush / color popover off the bottom bar
          if (penKeys && !penActionsRef.current.deselect()) {
            penActionsRef.current.cancel(); // nothing chosen: throw the path away
          }
          break;
        case "Delete":
          if (penKeys) {
            event.preventDefault();
            penActionsRef.current.deleteChosen();
          }
          break;
        case "Enter":
          if (penKeys) {
            event.preventDefault();
            penActionsRef.current.commit();
          }
          break;
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown":
          // Nudge the chosen point 1 screen px (Shift: 10) the arrow's way.
          if (penKeys && penRef.current.selected != null) {
            event.preventDefault();
            const step = event.shiftKey ? 10 : 1;
            const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
            const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
            penActionsRef.current.nudge(dx, dy);
          }
          break;
        case "p":
        case "P":
          if (roomFingerPaintRef.current) break; // toddler room: fingers only
          event.preventDefault();
          penActionsRef.current.toggle();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onAlt);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onAlt);
    };
  }, []);

  // Pen paths are brush strokes. Choosing any other tool puts the pen away and
  // drops an unfinished path, so Enter can never ink it as something else and
  // no orphaned guide is left on screen. While a path is inking, pen mode goes
  // off once the line is down (if the tool is still not the brush then).
  useEffect(() => {
    if (selectedTool !== "brush" && penModeRef.current) {
      const deferred = penActionsRef.current.afterInk?.(() => {
        if ((settingsRef.current?.tool || "brush") !== "brush") {
          penModeRef.current = false;
          setPenMode(false);
        }
      });
      if (deferred) {
        return;
      }
      penModeRef.current = false;
      setPenMode(false);
      penActionsRef.current.cancel?.();
    }
  }, [selectedTool]);

  // A size, colour or fill change during a shape drag shows in the preview at
  // once instead of at the next pointer move. (No-op when nothing is dragged.)
  useEffect(() => {
    paintShapePreview();
  }, [brushSize, selectedColor, brushOpacity, fillShape, paintShapePreview]);

  // Guide canvas: the pen path guide and the symmetry axes, drawn in screen
  // space through the current view so they stay glued to the page (and crisp)
  // at any pan, zoom or rotation. Repaints only when the path or the view
  // changed; the loop runs only while a guide is showing.
  const symmetryMode = roomSymmetry.mode;
  const symmetryCopies = roomSymmetry.copies;
  useEffect(() => {
    const canvas = penCanvasRef.current;
    const showAxes = symmetryCopies > 1;
    if ((!penMode && !showAxes) || !canvas) {
      return undefined;
    }
    const ctx = canvas.getContext("2d");
    const overlay = overlayCanvasRef.current;
    let frame = 0;
    let lastView = "";
    // The chip as last written: its element, rounded position, and the view
    // and layout it was placed for (a change of either places it afresh).
    let chipEl = null;
    let trayEl = null;
    let chipKey = "";
    let chipView = "";
    let chipLayout = "";
    let chipType = "";
    // Where Done last stood (the chip's right edge and middle: Done is its
    // last button, a fixed inset from that edge, centred on the chip's
    // height, which differs by 2 px between the chip's states) and since
    // when.
    let doneSpot = "";
    let doneSince = 0;
    const settle = penSettleRef.current;
    const paint = () => {
      frame = window.requestAnimationFrame(paint);
      const pen = penRef.current;
      const v = viewRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const viewSig = `${v.tx}|${v.ty}|${v.scale}|${v.rot || 0}|${w}|${h}|${dpr}`;
      if (penMode && (penObstaclesRef.current.boxW !== w || penObstaclesRef.current.boxH !== h)) {
        penMeasureRef.current?.(); // the canvas changed size: the chrome moved
      }
      if (penMode) {
        penActionsRef.current.checkReEdit?.(); // can a reopened line still come back?
      }
      if (!pen.dirty && viewSig === lastView) {
        return;
      }
      pen.dirty = false;
      lastView = viewSig;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const toScreen = (x, y) => worldToScreen(v, x, y);
      if (showAxes) {
        drawSymmetryGuide(ctx, { mode: symmetryMode, copies: symmetryCopies }, CANVAS_WIDTH, CANVAS_HEIGHT, toScreen);
      }
      if (!penMode) {
        return;
      }
      const touchUi = layoutTierRef.current !== "desktop";
      let hoverPoint = null;
      let rubber = null;
      let label = null;
      if (pen.hoverClient && !pen.drag && !pen.inking) {
        // What is under the hovering pointer, re-run on every paint, so an
        // edit or a wheel zoom under a still cursor never leaves a stale
        // highlight. The cursor follows data-pen-hover.
        const box = canvas.getBoundingClientRect();
        hoverPoint = { x: pen.hoverClient.x - box.left, y: pen.hoverClient.y - box.top };
        const hit = pen.nodes.length
          ? hitTest(pen, hoverPoint, toScreen, { pointerType: pen.hoverClient.pointerType, selected: pen.selected })
          : { type: "none" };
        pen.hover = hit;
        setPenHoverAttr(overlay, penHoverName(hit));
        if (hit.type === "none" && pen.nodes.length && !pen.closed && pen.selected == null) {
          const under = screenToWorld(v, hoverPoint.x, hoverPoint.y);
          rubber = pen.hoverClient.shift ? constrainAngle(pen.nodes[pen.nodes.length - 1], under) : under;
        }
        if (!touchUi) {
          label = hit.type === "line" ? "Add a point" : hit.type === "point" && hit.close ? "Close shape" : null;
        }
      } else if (!pen.drag) {
        pen.hover = { type: "none" };
      }
      drawPenGuide(ctx, pen, toScreen, {
        touchUi,
        hover: pen.drag || pen.inking ? null : pen.hover,
        hoverPoint,
        label,
        rubber,
      });
      // The tips pill sits over the canvas and lets taps through, so a point
      // can land under it: while a point or the rubber band's end lies under
      // it, it fades right down (data-under) so the point shows through.
      const tips = canvas.parentElement?.querySelector(".pen-hint");
      if (tips) {
        const box = canvas.getBoundingClientRect();
        const r = tips.getBoundingClientRect();
        const pad = 6;
        const under = (p) => p.x >= r.left - box.left - pad && p.x <= r.right - box.left + pad && p.y >= r.top - box.top - pad && p.y <= r.bottom - box.top + pad;
        const hidden = pen.nodes.some((n) => under(toScreen(n.x, n.y))) || (rubber && under(toScreen(rubber.x, rubber.y)));
        if (hidden) {
          tips.dataset.under = "";
        } else {
          delete tips.dataset.under;
        }
      }
      // The chip: beside the path, clear of every point, of the focus point
      // and of where the next point is likely to go, and of the studio
      // chrome; it stays put after an edit while that spot is still allowed.
      // On the phone tier it has one fixed place in the bottom chrome row
      // (measured.dock), left only while a point lies under it: then along
      // the row, never over a point; a chosen-point chip with no room there
      // splits (✕ and Done in the row, the point tray over the quick bar's
      // left end, clear of Chat and Undo).
      const el = penChipRef.current;
      const tray = penTrayRef.current;
      if (el !== chipEl) {
        chipEl = el;
        chipKey = "";
        doneSpot = "";
      }
      // The point tray comes and goes with a chosen point: write the
      // placement again (a new tray starts hidden), but Done has not moved
      // for that, so it keeps its spot and its quick taps (N4).
      if (tray !== trayEl) {
        trayEl = tray;
        chipKey = "";
      }
      const measured = penObstaclesRef.current;
      if (!el || !pen.nodes.length || !measured.chip) {
        return;
      }
      const fresh = viewSig !== chipView || measured.layout !== chipLayout;
      chipView = viewSig;
      chipLayout = measured.layout;
      chipType = pen.drag?.pointerType || pen.lastDown?.pointerType || pen.hoverClient?.pointerType || chipType || (touchUi ? "touch" : "mouse");
      // Below the path: 14 + 36 px on the touch tiers (clear of the finger),
      // 14 + 18 px with a mouse, so a lone first point (whose 30 px focus
      // circle a 14 px gap would touch) still gets the chip beside it rather
      // than docked at the bottom, where a sticky dock would then stay.
      const at = placeChip({
        bounds: screenBounds(pen, toScreen),
        chip: measured.chip,
        box: { w, h },
        gap: 14,
        below: touchUi ? 36 : 18,
        keep: keepClearZones(pen, toScreen, { pointerType: chipType, selected: pen.selected }),
        obstacles: measured.obstacles,
        previous: fresh ? null : pen.chipAt,
        dock: measured.dock,
      });
      const x = Math.round(at.x);
      const y = Math.round(at.y);
      const parted = Boolean(at.tray && tray && measured.split);
      const size = parted ? measured.split.main : measured.chip;
      const trayAt = parted ? `${Math.round(at.tray.x)},${Math.round(at.tray.y)}` : "";
      // Done in the spot it has held for a whole settle already (the phone
      // dock keeps it there while the chip grows, shrinks or enables it):
      // it keeps taking taps while the rest of the chip settles.
      const now = performance.now();
      const spot = el.querySelector(".pen-chip-done") ? `${x + size.w},${Math.round(y + size.h / 2)}` : "";
      if (spot !== doneSpot) {
        doneSpot = spot;
        doneSince = now;
      }
      const doneStays = Boolean(spot) && now - doneSince >= PEN_CHIP_SETTLE_MS;
      const key = `${x},${y}|${trayAt}`;
      if (key === chipKey) {
        pen.chipAt = { ...at, movedAt: pen.chipAt?.movedAt || 0 };
        if (doneStays) {
          el.classList.remove("done-settling"); // its content changed in place (A11 settled it)
        }
        return;
      }
      chipKey = key;
      el.style.transform = `translate(${x}px, ${y}px)`;
      el.dataset.where = at.where;
      if (parted) {
        el.dataset.split = "";
        tray.style.transform = `translate(${Math.round(at.tray.x)}px, ${Math.round(at.tray.y)}px)`;
        tray.dataset.where = "bar";
      } else {
        delete el.dataset.split;
        if (tray) {
          tray.dataset.where = "";
        }
      }
      pen.chipAt = { ...at, movedAt: now };
      // Settling: for 300 ms after it arrives or moves, taps fall through it
      // to the canvas (a tap aimed at the canvas must not press a button that
      // has just slid under the finger), Done too unless it kept its spot.
      settlePenChip(el, settle, { doneStays });
    };
    penRef.current.dirty = true;
    frame = window.requestAnimationFrame(paint);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settle.timer);
      window.clearTimeout(settle.doneTimer);
      chipEl?.classList.remove("is-settling", "done-settling");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      setPenHoverAttr(overlay, null);
    };
  }, [penMode, symmetryMode, symmetryCopies]);

  // The canvas history moved (a stroke, an undo, a layer action ...): the
  // Undo / Redo buttons' pen state and a reopened line's Put back follow.
  useEffect(() => {
    penActionsRef.current.touched?.();
  }, [historyCount, redoCount]);

  // A11: measure the chip and the chrome it keeps clear of (the elements
  // marked data-pen-avoid, the chat pill, the room notes at the top of the
  // canvas and a room's floating theme vote card) in pen canvas px, whenever
  // the chip's content or the layout changes, a room note or a vote comes or
  // goes, any of them changes size (a note opened to show all its words), or
  // a pen press starts; then let the guide loop place it. The notes are also
  // found by their class, which a note component that does not pass
  // data-pen-avoid through still renders. The vote card (z-index 40) used to
  // sit over a tablet's chip, and a press on Done cast a vote (pen focus fix
  // round 1, FV2-2); on phones the dock keeps clear of it anyway (the card
  // is lifted above the row).
  useLayoutEffect(() => {
    if (!penMode) {
      penMeasureRef.current = null;
      return undefined;
    }
    let resized = null;
    const measure = () => {
      const canvas = penCanvasRef.current;
      if (!canvas) {
        return;
      }
      const box = canvas.getBoundingClientRect();
      const chip = penChipRef.current;
      const obstacles = [];
      for (const el of document.querySelectorAll("[data-pen-avoid], .cc-pill, .room-prompt-chip, .cc-vote-floating")) {
        resized?.observe(el);
        if (!el.getClientRects().length) {
          continue; // not rendered (display: none on this tier)
        }
        const r = el.getBoundingClientRect();
        if (r.width && r.height) {
          obstacles.push({ l: r.left - box.left, t: r.top - box.top, r: r.right - box.left, b: r.bottom - box.top });
        }
      }
      // The chip's size in both its forms (whole; split: only ✕ and Done)
      // and the point tray's, rounded up (offsetWidth rounds a 144.4 px chip
      // down to 144, and a chip placed by it ran 0.4 px past the 8 px
      // margin). data-measure shows each form for one read, and the chip is
      // back as it was before anything paints.
      const sizeOf = (el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
      };
      const tray = penTrayRef.current;
      let chipSize = null;
      let split = null;
      if (chip) {
        chip.dataset.measure = "full";
        chipSize = sizeOf(chip);
        if (tray) {
          chip.dataset.measure = "split";
          const main = sizeOf(chip);
          tray.dataset.measure = "";
          split = { main, tray: sizeOf(tray) };
          delete tray.dataset.measure;
        }
        delete chip.dataset.measure;
      }
      // The phone tier: the chip's one fixed place, in the bottom chrome
      // row (penEdit phoneDock), from the row's own chrome only (the 😀
      // button and the zoom pill, which the CSS hides while the chip is
      // docked: .canvas-paper[data-pen-dock]), never from the tips, so it
      // does not move as they come and go, and never from the reactions
      // menu that opens above the 😀 button (left open, it moved the dock
      // 50 px up into the canvas for every path: FV2-3). While points in the row
      // leave the chosen-point chip no room there, its point buttons go to
      // the tray over the quick bar's left end (pen focus fix round 1),
      // clear of the bar buttons marked data-pen-keep (Chat, Undo).
      let dock = null;
      if (chip && layoutTier === "phone") {
        resized?.observe(chip); // its size sets where its right edge goes
        const rel = (el) => {
          const r = el.getBoundingClientRect();
          return { l: r.left - box.left, t: r.top - box.top, r: r.right - box.left, b: r.bottom - box.top };
        };
        const row = [];
        for (const el of canvas.parentElement?.querySelectorAll(".reaction-toggle, .zoom-controls") || []) {
          if (el.getClientRects().length) {
            row.push(rel(el));
          }
        }
        const quickBar = document.querySelector(".mobile-quickbar");
        const bar = quickBar && quickBar.getClientRects().length ? rel(quickBar) : null;
        const keep = bar ? [...quickBar.querySelectorAll("[data-pen-keep]")].filter((el) => el.getClientRects().length).map(rel) : [];
        dock = phoneDock({ box: { w: canvas.clientWidth, h: canvas.clientHeight }, chip: chipSize, row, bar, split, keep });
      }
      // The tips on the phone tier: a room's ambient chat lines start above
      // them while they show (.studio-shell[data-pen-tips] and this height
      // from the bottom of the screen, pen-path.css). They were drawn over
      // the tips (z-index 26 over 20), most of all on a landscape phone,
      // where the tips sit in the bottom row (FV2-5).
      // A room's vote card stays above them too (PFV1-2). With no tips there
      // is no height: a stale one (another stage, another orientation) would
      // hold the card too high.
      const shell = canvas.closest(".studio-shell");
      const tips = canvas.parentElement?.querySelector(".pen-hint");
      if (shell && tips && layoutTier === "phone") {
        shell.style.setProperty("--pen-tips-top", `${Math.max(0, Math.round(window.innerHeight - tips.getBoundingClientRect().top))}px`);
      } else if (shell) {
        shell.style.removeProperty("--pen-tips-top");
      }
      // The chip changed its buttons or its size in place (a point chosen,
      // Done enabled, Inking…): settle it now, in this commit, before the
      // tap that caused it delivers its click. The guide loop only settles
      // it a frame later and only when it moves, which is too late for a
      // touch tap: its click hit-tests after pointerup, so it pressed
      // whatever button the grown chip had put under the finger.
      const chipSig = chip
        ? `${chipSize.w}x${chipSize.h}|${chip.textContent}|${chip.querySelectorAll("button:disabled").length}`
        : "";
      const before = penObstaclesRef.current;
      if (chip && chipSig !== before.chipSig) {
        settlePenChip(chip, penSettleRef.current);
      }
      penObstaclesRef.current = {
        chip: chipSize,
        split,
        chipSig,
        obstacles,
        dock,
        layout: `${layoutTier}|${toolsOpen}|${showChat}|${window.innerWidth}x${window.innerHeight}`,
        boxW: canvas.clientWidth,
        boxH: canvas.clientHeight,
      };
      penRef.current.dirty = true;
    };
    penMeasureRef.current = measure;
    resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => measure()) : null;
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      resized?.disconnect();
    };
  }, [penMode, penUi, layoutTier, toolsOpen, showChat, inputPrefs.penTips, penHintFading, promptDismissed, privateNoticeDismissed, roomVote?.options]);

  useEffect(() => {
    // The overlay only ever shows the shape / line being dragged, and sizes its
    // own backing store when one is drawn (paintShapePreview).
    const overlay = overlayCanvasRef.current;
    overlayContextRef.current = overlay.getContext("2d", { alpha: true });

    // Murals and animation share the same persisted world coordinates.
    const doc = createLayerCanvas(CANVAS_WIDTH, CANVAS_HEIGHT);
    docCanvasRef.current = doc;
    docContextRef.current = doc.getContext("2d", { alpha: true });

    // The visible display canvas backing store is sized to CSS box * DPR (W6);
    // resizeDisplayCanvas creates its context and performs the first blit.
    resizeDisplayCanvas();

    const firstFrame = createFrame({ layers: createDefaultLayers(CANVAS_WIDTH, CANVAS_HEIGHT) });
    framesRef.current = [firstFrame];
    activeFrameIndexRef.current = 0;
    layersRef.current = firstFrame.layers;
    activeLayerIdRef.current = firstFrame.activeLayerId;
    renderDisplay();
    syncLayerState();
    syncFrameState();

    historyRef.current = [];
    redoRef.current = [];
    updateHistoryCounts();

    // An event CTA can arrive with a prompt (/studio?prompt=…). Surface it so the
    // artist sees what they came to draw.
    if (initialPrompt) {
      setStatus(`Prompt: ${initialPrompt}`);
    }

    // Snapshot-based replay recorder. It paints downscaled composited snapshots
    // (via paintReplayComposite) on a debounced cadence while dirty + on events.
    // Keyed by ROOM: the timelapse is this room's story only. StudioApp is
    // remounted per room code by the Router, so roomId is stable for the life
    // of this recorder and the previous room's series was flushed on unmount.
    const recorder = createReplayRecorder({ paintComposite: paintReplayComposite, id: roomId });
    recorder.setOnChange((count, reason) => {
      setReplayCount(count);
      // Persist after every capture, not just after every edit: the timed
      // keyframe lands ~4s after the edit that armed a 5s flush, so a flush
      // armed by an earlier (empty) event used to write 0 snapshots and the
      // keyframe itself never reached disk until the next edit. A 'load'
      // just read the series from disk, nothing new to write.
      if (reason !== "load") {
        scheduleReplayFlush();
      }
    });
    replayRecorderRef.current = recorder;
    purgeLegacyReplaySnapshots();
    loadReplaySnapshots(roomId).then((snaps) => {
      // Only adopt the persisted series if it is still OUR recorder and it
      // hasn't started capturing this session (a fast first stroke must not
      // be clobbered by the async load).
      const current = replayRecorderRef.current;
      if (snaps.length > 0 && current === recorder && current.getCount() === 0) {
        current.setSnapshots(snaps);
      }
    });

    // AI Assist consent (local; mirrors ai_consent). Gate stays closed until set.
    loadAiConsent().then((consent) => setAiConsent(consent));

    // Economy loads async from IndexedDB. A legacy `studio-pass` boolean (the old
    // Demo Drops toggle) is migrated forward into a mock entitlement: owning the
    // Creator Brushes pack grants the "studio" tier, so studio brushes/paper keep
    // unlocking. The legacy localStorage key is then cleared.
    loadEconomy().then((loaded) => {
      const legacyStudio = readJson(STORAGE_KEYS.studio, false);
      const { state: migrated, changed } = migrateLegacyStudioPass(loaded, Boolean(legacyStudio));
      setEconomy(migrated);
      if (changed) {
        saveEconomy(migrated).catch(() => {});
      }
      if (legacyStudio) {
        try {
          window.localStorage.removeItem(STORAGE_KEYS.studio);
        } catch {
          // Non-fatal.
        }
      }
    });

    // Gallery hydration is owned by the auth-aware subscription below.
    loadPaintSpace().then((assets) => {
      paintSpaceAssetsRef.current = assets;
      setPaintSpaceAssets(assets);
    });

    // NOTE: drafts are never auto-restored. Multiplayer rooms are server-
    // authoritative, every join receives a 'history' frame (even when empty)
    // that rebuilds the shared mural, and a stale local draft painted over it
    // reappeared as ghost drawings. The manual "Restore last draft" button
    // (restoreDraft) is still available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Cloud sync lifecycle (optional; anonymous gallery always works) ----
  useEffect(() => {
    let active = true;
    let refreshVersion = 0;
    let authVersion = 0;
    const refreshFromLocal = async () => {
      const version = ++refreshVersion;
      const epoch = galleryEpochRef.current;
      const items = await readGallery();
      if (!active || version !== refreshVersion || epoch !== galleryEpochRef.current) return;
      const visible = getVisibleGallery(items, gallerySessionRef.current);
      galleryRef.current = visible;
      setGallery(visible);
    };
    const unsubscribeGallery = onGalleryChange(() => { void refreshFromLocal(); });
    const handleSession = (nextSession) => {
      if (!active) return;
      authVersion += 1;
      galleryEpochRef.current += 1;
      tokenRef.epoch = (tokenRef.epoch || 0) + 1;
      setMyDrawings([]);
      userKeyRef.current = nextSession?.user?.id ? `pb_${nextSession.user.id}` : deviceKeyRef.current;
      gallerySessionRef.current = nextSession?.user?.id || null;
      // Revoke action refs in the auth callback, before React's next render.
      tokenRef.current = nextSession?.access_token || null;
      const visible = getVisibleGallery(galleryRef.current, gallerySessionRef.current);
      galleryRef.current = visible;
      setGallery(visible);
      setSession(nextSession || null);
      setAuthSettled(true);
      if (nextSession && !initialLocal) void startSync(nextSession);
      else stopSync();
      void refreshFromLocal();
    };
    const initialAuthVersion = authVersion;
    getSession().then((nextSession) => {
      if (active && initialAuthVersion === authVersion) handleSession(nextSession);
    });
    // Never hold the room hostage to a slow/failed SDK load: after 5s connect
    // as whoever we are (a private room will ask to sign in, and that gate now
    // clears itself once the signed-in reconnect lands).
    const settleTimer = window.setTimeout(() => active && setAuthSettled(true), 5000);
    const unsub = onAuthStateChange((session) => {
      if (active) {
        handleSession(session);
      }
    });
    return () => {
      active = false;
      window.clearTimeout(settleTimer);
      unsub();
      unsubscribeGallery();
      galleryEpochRef.current += 1;
      tokenRef.epoch = (tokenRef.epoch || 0) + 1;
      stopSync();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the display canvas backing store matched to its CSS size and the
  // current device pixel ratio so it stays crisp through window resizes, layout
  // changes, and DPR changes (e.g. dragging the tab between monitors): W6.
  useEffect(() => {
    let mediaQuery = null;
    let resizeRaf = 0;
    const scheduleResize = () => {
      if (resizeRaf) {
        return;
      }
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        resizeDisplayCanvas();
      });
    };
    const handleDprChange = () => {
      resizeDisplayCanvas();
      // matchMedia('resolution') must be re-armed after each change.
      attachDprListener();
    };
    function attachDprListener() {
      if (typeof window.matchMedia !== "function") {
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      mediaQuery = window.matchMedia(`(resolution: ${dpr}dppx)`);
      if (mediaQuery.addEventListener) {
        mediaQuery.addEventListener("change", handleDprChange, { once: true });
      } else if (mediaQuery.addListener) {
        mediaQuery.addListener(handleDprChange);
      }
    }

    const handleResize = () => resizeDisplayCanvas();
    window.addEventListener("resize", handleResize);
    attachDprListener();
    resizeDisplayCanvas();

    // The film strip is inserted after the websocket handshake, shrinking the
    // canvas without a window resize. Observe the canvas box so pointer math and
    // the backing store stay aligned with in-flow UI changes.
    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleResize) : null;
    if (resizeObserver) {
      const display = displayCanvasRef.current;
      if (display) {
        resizeObserver.observe(display);
        if (display.parentElement) {
          resizeObserver.observe(display.parentElement);
        }
      }
    }

    return () => {
      if (resizeRaf) {
        window.cancelAnimationFrame(resizeRaf);
      }
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleResize);
      if (mediaQuery) {
        if (mediaQuery.removeEventListener) {
          mediaQuery.removeEventListener("change", handleDprChange);
        } else if (mediaQuery.removeListener) {
          mediaQuery.removeListener(handleDprChange);
        }
      }
    };
  }, [resizeDisplayCanvas]);

  useEffect(() => {
    let frame = window.requestAnimationFrame(() => {
      frame = 0;
      resizeDisplayCanvas();
    });
    const settleTimer = window.setTimeout(() => {
      resizeDisplayCanvas();
    }, 150);
    return () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      window.clearTimeout(settleTimer);
    };
  }, [resizeDisplayCanvas, roomAnimation]);

  useEffect(() => {
    autosaveTimerRef.current = window.setInterval(() => {
      // Never snapshot mid-stroke or mid-pinch, saveDraft serializes every
      // layer and would stall the pointer stream. dirtyRef stays true, so the
      // next tick retries once the hands are off the canvas.
      if (activePointerRef.current != null || gestureRef.current != null) {
        return;
      }
      if (dirtyRef.current) {
        saveDraft();
      }
    }, 2400);

    return () => {
      window.clearInterval(autosaveTimerRef.current);
    };
  }, [saveDraft]);

  // Stop any running loop preview and tear down the GIF worker on unmount.
  useEffect(() => {
    return () => {
      if (playTimerRef.current) {
        window.cancelAnimationFrame(playTimerRef.current);
        playTimerRef.current = null;
      }
      if (rafPendingRef.current) {
        window.cancelAnimationFrame(rafPendingRef.current);
        rafPendingRef.current = 0;
      }
      if (opacityRafRef.current) {
        window.cancelAnimationFrame(opacityRafRef.current);
        opacityRafRef.current = 0;
      }
      if (viewRafRef.current) {
        window.cancelAnimationFrame(viewRafRef.current);
        viewRafRef.current = 0;
      }
      if (remoteRenderRafRef.current) {
        window.cancelAnimationFrame(remoteRenderRafRef.current);
        remoteRenderRafRef.current = 0;
      }
      if (gifWorkerRef.current) {
        gifWorkerRef.current.terminate();
        gifWorkerRef.current = null;
      }
      if (replayFlushTimerRef.current) {
        window.clearTimeout(replayFlushTimerRef.current);
        replayFlushTimerRef.current = 0;
      }
      if (replayRecorderRef.current) {
        // Persist the final series before tearing the recorder down.
        replayRecorderRef.current.flush();
        replayRecorderRef.current.destroy();
        replayRecorderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      const command = event.metaKey || event.ctrlKey;

      if (!command) {
        return;
      }

      const key = event.key.toLowerCase();
      // Undo / Redo in a text field (chat, a name, a prompt) are the field's
      // own: they never undo the canvas or bring a pen path back.
      if ((key === "z" || key === "y") && isTextEntry(event.target)) {
        return;
      }
      // Undo / Redo go through the pen path first: with a path open they step
      // through its own changes (and leave a focused control alone).
      if ((key === "z" || key === "y") && penRef.current.nodes.length && isInteractiveElement(event.target)) {
        return;
      }
      if (key === "z" && event.shiftKey) {
        event.preventDefault();
        penActionsRef.current.redo();
      } else if (key === "z") {
        event.preventDefault();
        penActionsRef.current.undo();
      } else if (key === "y") {
        event.preventDefault();
        penActionsRef.current.redo();
      } else if (key === "s") {
        event.preventDefault();
        saveToGallery();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [saveToGallery]);

  // Economy action handlers. Each applies a pure helper to the current economy
  // state, persists to IndexedDB, and surfaces an honest status. All flows are
  // mock: no real payment or network.
  const persistEconomy = useCallback((next) => {
    economyRef.current = next;
    setEconomy(next);
    saveEconomy(next).catch(() => setStatus("Couldn't save wallet"));
  }, []);

  // Earn-by-painting (play-money): a completed stroke earns a Drop, throttled so
  // the reward stays gentle and the ledger small. Exposed via a ref so the deep
  // endStroke handler can call it without a forward dependency.
  const earnPaintDrops = useCallback(() => {
    const current = economyRef.current;
    if (!current) return;
    const now = Date.now();
    if (now - lastPaintEarnRef.current < 4000) return;
    lastPaintEarnRef.current = now;
    persistEconomy(earnDropsForPainting(current, 1));
  }, [persistEconomy]);
  earnPaintDropsRef.current = earnPaintDrops;

  const earnQuestDrops = useCallback((setId, missionId) => {
    const current = economyRef.current;
    if (!current || !setId || !missionId) return;
    const next = earnDropsForQuest(current, setId, missionId, 3);
    if (next !== current) persistEconomy(next);
  }, [persistEconomy]);
  earnQuestDropsRef.current = earnQuestDrops;

  // Drawing streak: the day's FIRST finished stroke ticks it (device-local).
  // Session-guarded so the localStorage read happens once per day, not per
  // stroke, nothing rides the drawing hot path. Celebrate day 2+ only.
  const bumpStreak = useCallback(() => {
    if (streakDoneRef.current === localDayString()) return;
    streakDoneRef.current = localDayString();
    const count = bumpDrawingStreak();
    if (count && count >= 2) showToast(`🔥 Day ${count} of your drawing streak!`);
  }, [showToast]);
  bumpStreakRef.current = bumpStreak;

  // Keep the economy ref authoritative even for the async initial load.
  useEffect(() => {
    economyRef.current = economy;
  }, [economy]);

  const handleBuyDrops = useCallback(
    (product) => {
      if (!economy) {
        return;
      }
      persistEconomy(creditDrops(economy, product));
      setStatus(`Added ${product.drop_amount} Drops (mock)`);
    },
    [economy, persistEconomy],
  );

  const handleBuyItem = useCallback(
    (item) => {
      if (!economy) {
        return;
      }
      const result = spendDrops(economy, item);
      if (!result.ok) {
        setStatus(result.reason === "owned" ? "Already owned" : "Not enough Drops");
        return;
      }
      persistEconomy(result.state);
      setStatus(`Bought ${item.title}`);
    },
    [economy, persistEconomy],
  );

  const handleSendTip = useCallback(
    (amount, meta = {}) => {
      if (!economy) {
        return;
      }
      const result = sendTip(economy, { amount, ...meta });
      if (!result.ok) {
        setStatus("Not enough Drops to tip");
        return;
      }
      persistEconomy(result.state);
      setStatus(`Tipped ${amount} Drops`);
    },
    [economy, persistEconomy],
  );

  const showShapeFillOption = selectedTool === "rect" || selectedTool === "ellipse";

  // Remember the last real brush so flipping back from the eraser restores it.
  if (selectedBrush && selectedBrush !== "eraser") {
    lastPaintBrushRef.current = selectedBrush;
  }

  const activatePaint = () => {
    handToolRef.current = false;
    setHandTool(false);
    setSelectedTool("brush");
    if (selectedBrush === "eraser") {
      const last = lastPaintBrushRef.current || "marker";
      setSelectedBrush(inkOnlyRef.current ? inkSafeBrush(last) : last);
    }
  };

  const activateEraser = () => {
    if (roomFingerPaintRef.current) {
      return; // toddler room: chunky wet brushes only, no eraser
    }
    handToolRef.current = false;
    setHandTool(false);
    setSelectedTool("brush");
    setSelectedBrush("eraser");
  };

  const penToolOn = penMode && !handTool && selectedTool === "brush";
  const penHintStage = inputPrefs.penTips; // 0 three steps, 1 one editing line, 2 none
  // The phone tier docks the pen chip in the bottom chrome row from the first
  // point until the path ends (inked, thrown away or pen mode off).
  const penDocked = penMode && layoutTier === "phone" && penUi.count > 0;
  // The pen tips are up on the phone tier (a room's ambient chat lines start
  // above them meanwhile: pen-path.css).
  const penTipsUp = penMode && layoutTier === "phone" && penHintStage < 2 && (penHintStage === 0 || penUi.count >= 2) && !penHintFading;
  // The tips' place on the phone tier: pen mode on and this device still
  // shows tips (three steps, or the one editing line that comes at the
  // second point), up yet or not. A room's vote card stays above it from
  // pen-on (pen-path.css), so it neither covers the tips (a tap on their
  // close button cast a vote: PFV1-2) nor moves as they come.
  const penTipsPlace = penMode && layoutTier === "phone" && penHintStage < 2;
  const isPaintActive = !handTool && selectedTool === "brush" && selectedBrush !== "eraser";
  const isEraserActive = !handTool && selectedTool === "brush" && selectedBrush === "eraser";
  // What the paint bots hook may do to the studio, refreshed every render so
  // it always acts on the current tool, size and view.
  roomBotsApiRef.current = {
    showToast,
    activateEraser,
    activatePaint,
    eraserActive: isEraserActive,
    brushSize,
    setBrushSize,
    abortActiveStroke,
    fitViewToRect,
    // The Tools sheet covers the canvas on the phone and tablet tiers; the
    // desktop rail is docked beside it and stays as the painter left it.
    closeTools: () => {
      if (layoutTierRef.current !== "desktop") setToolsOpen(false);
    },
    clearUndo: () => {
      historyRef.current = [];
      redoRef.current = [];
      updateHistoryCounts();
    },
    economyRef,
    persistEconomy,
    focusUser,
    hasCursor: (id) => userPosRef.current.has(id),
    // True while a history frame is still being replayed onto the canvas.
    replayActive: () => historyReplayActiveRef.current,
  };
  // Smudge blends the paint already on the canvas, it carries no pigment, so it
  // shows a Strength control instead of a color + opacity + variation. The
  // eraser likewise ignores color (it cuts to transparent).
  const isSmudgeActive = selectedTool === "brush" && selectedBrush === "smudge";
  const isGooActive = selectedTool === "brush" && selectedBrush === "goo";
  const noColorBrush = selectedTool === "brush" && (selectedBrush === "smudge" || selectedBrush === "eraser");

  // Tapping Paint flips to the brush; tapping it again (already painting) opens
  // the tools drawer and scrolls to the brush/color section.
  const onPaintButton = () => {
    const wasPainting = isPaintActive;
    activatePaint();
    if (wasPainting) {
      setToolsOpen(true);
      window.setTimeout(() => brushSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    }
  };

  // ---- Quick stroke controls (bottom bar / desktop zoom cluster) -----------
  // The Size pill and Color dot open their popovers here. The brush list is
  // gated exactly like the tool rail's (finger-paint rooms, private-only
  // smudge, Studio-tier brushes), so the two pickers never disagree.
  const closeQuickMenu = () => setQuickMenu(null);
  const toggleBrushMenu = () => setQuickMenu((open) => (open === "brush" ? null : "brush"));
  const toggleColorMenu = () => setQuickMenu((open) => (open === "color" ? null : "color"));
  const brushMenuItems = useMemo(() => {
    const list = visibleBrushList(roomFingerPaint, roomBrushMode).filter((brush) => !inkOnly || INK_ONLY_BRUSHES.has(brush.id));
    return list.map((brush) => ({
      id: brush.id,
      name: brush.name,
      locked: brush.tier === "studio" && !studioUnlocked,
      gated: Boolean(brush.privateOnly) && roomAudience === "kid_safe" && !roomFingerPaint,
    }));
  }, [roomAudience, roomFingerPaint, roomBrushMode, studioUnlocked, inkOnly]);
  const quickPopover =
    quickMenu === "brush" ? (
      <div className="qs-pop">
        <BrushQuickMenu
          items={brushMenuItems}
          selectedBrush={selectedBrush}
          selectedTool={selectedTool}
          color={selectedColor}
          size={brushSize}
          onSize={setBrushSize}
          onChoose={(item) => {
            if (item.gated) {
              showToast("Smudge works in private rooms, start one from Rooms!");
              return;
            }
            chooseBrush(item.id);
            closeQuickMenu();
          }}
          onClose={closeQuickMenu}
          penPath={
            roomFingerPaint
              ? null
              : {
                  on: penToolOn,
                  taper: penTaper,
                  // Pen path: turn pen mode on (or, already on under another
                  // tool or the hand, back to the brush); on the compact tiers
                  // the menu closes so the canvas is free for the first tap.
                  // Freehand: pen mode off, as P does (while a path inks, once
                  // the line is down).
                  onMode: (on) => {
                    const inking = penRef.current.inking;
                    if (on) {
                      if (inking) inking.afterInk = null;
                      if (!penModeRef.current) togglePenMode();
                      else if (!penToolOn) penModeOn();
                      if (layoutTier !== "desktop") closeQuickMenu();
                    } else if (penModeRef.current && !inking?.afterInk) {
                      togglePenMode();
                    }
                  },
                  onTaper: (checked) => {
                    penTaperRef.current = checked;
                    setPenTaper(checked);
                  },
                }
          }
        />
      </div>
    ) : quickMenu === "color" ? (
      <div className="qs-pop">
        <ColorWheelPicker
          color={selectedColor}
          opacity={brushOpacity}
          palette={activePalette.colors}
          recent={recentColors}
          onChange={setSelectedColor}
          onOpacityChange={setBrushOpacity}
          onCommit={(hex) => {
            // A picked color means you want to paint with it: remember it and
            // leave the pan / eraser / smudge behind.
            rememberColor(hex);
            handToolRef.current = false;
            setHandTool(false);
            if (noColorBrush) {
              activatePaint();
            }
          }}
          onClose={closeQuickMenu}
        />
      </div>
    ) : null;

  // Create a fresh private (invite-only) room with a random code and go there.
  // Signed in, ask first whether the boards are full: if so, show the board
  // limit card here instead of leaving for a room the server would refuse. If
  // the server can't be asked, go anyway and let its door decide.
  const createPrivateRoom = async () => {
    if (isCloudConfigured && session?.access_token) {
      try {
        const quota = await fetchBoardQuota(session.access_token);
        if (quota.enforced && quota.full) {
          setRoomBlockedInfo({ reason: "board_limit", owned: quota.owned, limit: quota.limit, plan: quota.plan, fromLink: false });
          return;
        }
      } catch { /* the server decides */ }
    }
    // The code is the room's only secret from non-members: mint it from the
    // crypto RNG (32 symbols divides 256 evenly, so the byte → symbol map is
    // unbiased), never Math.random.
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(6);
    window.crypto.getRandomValues(bytes);
    let code = "";
    for (const byte of bytes) {
      code += alphabet[byte % alphabet.length];
    }
    window.location.href = `/join/${code}`;
  };

  // With the account inbox on and a signed-in painter, "Invite friends" opens the friend picker first (it can
  // still copy the link); otherwise today's share sheet (chat spec 2.6).
  const inviteFriends = useCallback(() => {
    if (inboxOn && !initialLocal && !roomBotsRef.current?.state?.solo) {
      setShowInviteFriend(true);
      return;
    }
    shareRoomLink();
  }, [inboxOn, initialLocal, shareRoomLink]);

  const submitReport = async () => {
    if (initialLocal) {
      setShowReport(false);
      showToast("This private drawing is not a shared room.");
      return;
    }
    try {
      await fetch("/api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomId, reason: reportReason, reporterName: mp.self?.name || "anonymous" }),
      });
      showToast("Thanks, a moderator will take a look. 🙏");
    } catch {
      showToast("Couldn't send the report, please try again");
    }
    setShowReport(false);
    setReportReason("");
  };

  // Drag the chat window by its header (pointer-based, works with touch).
  const toggleOrchestra = async (enabled) => {
    const ok = await orchestraRef.current?.setEnabled(enabled);
    setOrchestraEnabled(Boolean(enabled && ok));
    if (enabled && !ok) showToast("Sound isn't available in this browser, but painting still works.");
  };

  const changeOrchestraMute = (muted) => {
    orchestraRef.current?.setMuted(muted);
    setOrchestraMuted(muted);
  };

  const changeOrchestraVolume = (volume) => {
    orchestraRef.current?.setVolume(volume);
    setOrchestraVolume(volume);
  };

  const inPrivateDrawingRoom = Boolean(session) && mp.connected && mp.canPaint
    && roomAudience === "friends" && joinStep >= 3 && !initialLocal;
  const postcardAvailable = inPrivateDrawingRoom && mp.familyRoom;
  const aiPageModes = inPrivateDrawingRoom && isRoomOwner && !roomAnimation
    && !inkOnly && !roomPhone && !roomGame && !storybook?.enabled && !mpSketchbookPage;
  // Jam Pass pages, page credits, or credit pages the owner already holds: any opens the book,
  // a requested outline and Keep this version. The generator tab follows the server's answer.
  const canUseAiPages = aiPageModes && (mp.aiColoringPaid || mp.coloringCredits || mp.aiPages);
  const paintBuddy = usePaintBuddy({
    roomId,
    token: session?.access_token || "",
    // The paying owner in their own private room. inPrivateDrawingRoom (two lines up) already means:
    // signed in, connected, can paint, a "friends" room, joined, not a local drawing.
    wanted: inPrivateDrawingRoom && mp.aiColoringPaid && isRoomOwner,
    connected: mp.connected,
    apiRef: paintBuddyApiRef,
  });
  paintBuddyRef.current = paintBuddy;
  paintBuddyApiRef.current = {
    showToast,
    closeTools: () => { if (layoutTierRef.current !== "desktop") setToolsOpen(false); },
    viewCenter: () => { const { w, h } = getViewportSize(); return screenToWorld(viewRef.current, w / 2, h / 2); },
    // Reuse "find this painter": seed the bot's position with the middle of its drawing, then pan there.
    showAt: (bot, area) => {
      userPosRef.current.set(bot.id, { x: (area.x + area.w / 2) / CANVAS_WIDTH, y: (area.y + area.h / 2) / CANVAS_HEIGHT, name: bot.name, ts: Date.now() });
      focusUserRef.current(bot.id);
    },
  };
  useEffect(() => {
    if (joinStep < 3 || colorEntryRef.current !== "choose") return;
    colorEntryRef.current = "";
    const id = requestedOutline.current;
    requestedOutline.current = null;
    const adventDay = requestedAdvent.current;
    requestedAdvent.current = null;
    if (id || initialMakePage || adventDay) window.history.replaceState({}, "", window.location.href);
    if (adventDay && !historyCount) {
      setAwaitingBookSheet(adventSheetId(adventDay));
      mpRef.current?.sendSheet(adventSheetId(adventDay));
    } else if (id && canUseAiPages && !historyCount) {
      setAwaitingBookSheet(id);
      mpRef.current?.sendSheet(id);
    } else {
      setShowSheetModal(true);
    }
  }, [joinStep, canUseAiPages, historyCount, initialMakePage]);
  // "Draw on this page" (my sketchbook, docs/specs/sketchbook.md 13.1): once the room is
  // joined, this account owns it and nothing is drawn yet, bring in the page picture
  // (fetched with the owner's sign-in) and clear the history state so a reload never
  // stamps twice. Ownership can arrive after join step 3; without it in 10 s, give up.
  const sketchbookPageRef = useRef(initialSketchbookPage || null);
  const sketchbookJoinAt = useRef(0);
  useEffect(() => {
    const pageId = sketchbookPageRef.current;
    if (!pageId || joinStep < 3) return undefined;
    if (!sketchbookJoinAt.current) sketchbookJoinAt.current = Date.now();
    const giveUp = () => {
      sketchbookPageRef.current = null;
      window.history.replaceState({}, "", window.location.href);
    };
    if (!isRoomOwner || !session?.access_token) {
      const left = 10_000 - (Date.now() - sketchbookJoinAt.current);
      if (left <= 0) { giveUp(); return undefined; }
      const timer = window.setTimeout(() => { if (sketchbookPageRef.current) giveUp(); }, left);
      return () => window.clearTimeout(timer);
    }
    sketchbookPageRef.current = null;
    window.history.replaceState({}, "", window.location.href);
    if (historyCount) return undefined;
    (async () => {
      let placed = false;
      try {
        const res = await fetch(`/api/sketchbook/me/pages/${encodeURIComponent(pageId)}/image?v=full`, {
          headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store",
        });
        if (res.ok) {
          const blob = await res.blob();
          placed = await importImage(new File([blob], "sketchbook-page.webp", { type: blob.type || "image/webp" }), { fit: "page" });
        }
      } catch { placed = false; }
      if (!placed) showToast("Couldn’t bring in your page");
    })();
    return undefined;
  }, [joinStep, isRoomOwner, session, historyCount, importImage, showToast]);
  useEffect(() => {
    if (!awaitingBookSheet) return;
    if (sheetId === awaitingBookSheet) { setAwaitingBookSheet(""); return; }
    const timer = window.setTimeout(() => {
      setAwaitingBookSheet("");
      setShowSheetModal(true);
      showToast(awaitingBookSheet.startsWith("advent:") ? "This page couldn’t be opened. Choose a page to try again." : "This outline couldn’t be opened. Choose a page to try again.");
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [awaitingBookSheet, sheetId, showToast]);
  const captureColoringVersion = async id => {
    const image = sheetImageRef.current;
    if (!image || image.dataset.sheetId !== id) throw new Error("Wait for the outline to load, then try again.");
    const version = sheetLoadVersion.current;
    const canvas = await composeCanvas({ width: 1600, height: 1000 });
    let png = await canvasToDataUrl(canvas);
    // Dense paint or paper textures may exceed the upload limit at 1600 px.
    if (png.length > 4 * Math.ceil((4 * 1024 * 1024) / 3) + 22) {
      const smaller = document.createElement("canvas");
      smaller.width = 1200; smaller.height = 750;
      smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
      png = await canvasToDataUrl(smaller);
    }
    if (!png || version !== sheetLoadVersion.current) throw new Error("The canvas changed. Try keeping the current version.");
    return png;
  };
  useEffect(() => {
    if (sheetId?.startsWith("ai_") && (!session || !mp.connected)) {
      setSheetId(null);
      loadSheetImage(null);
    }
  }, [sheetId, session, mp.connected, loadSheetImage]);
  useEffect(() => {
    if (!postcardAvailable) setShowPostcard(false);
  }, [postcardAvailable]);
  const openPostcard = async () => {
    if (!postcardAvailable || !(await gateExport())) return;
    setShowPostcard(true);
  };

  const adSupportedRoom = mp.connected && mp.adSupported && Boolean(roomAudience) && !roomFingerPaint;
  const showRoomBanner = adSupportedRoom && !mpSketchbookPage && !sketchbookPage;

  return (
    <main
      className={`studio-shell${toolsOpen ? " rail-open" : ""}${layoutTier === "desktop" && !toolsOpen ? " rail-collapsed" : ""}`}
      data-local={initialLocal ? "true" : undefined}
      data-layout={layoutTier}
      data-hand={inputPrefs.hand}
      data-pen-dock={penDocked ? "row" : undefined}
      data-pen-on={penMode && layoutTier === "phone" ? "" : undefined}
      data-pen-tips={penTipsUp ? "" : undefined}
      data-pen-tips-place={penTipsPlace ? "" : undefined}
      translate="no"
    >
      <NaturalBreakAds enabled={adSupportedRoom} />
      <section className="studio-workspace" aria-label="Drawesome drawing studio">
        <button
          type="button"
          className="desktop-studio-toggle"
          onClick={() => setDesktopHeaderOpen((open) => !open)}
          aria-expanded={desktopHeaderOpen}
          aria-controls="desktop-studio-menu"
          title="Open studio actions"
        >
          <BrandMark showName={false} />
          <span>Studio</span>
          <span className="desktop-studio-toggle-icon" aria-hidden="true">&#8942;</span>
        </button>
        <div
          id="desktop-studio-menu"
          className={`topbar${desktopHeaderOpen ? " is-open" : ""}`}
          aria-hidden={!desktopHeaderOpen}
        >
          <div className="topbar-brand">
            <p className="eyebrow">{initialLocal ? "Private drawing / on this device" : "Open studio / live"}</p>
            <h1><BrandMark /></h1>
          </div>
          <div className="topbar-actions">
            {/* Undo is not here: it is the floating ↶ over the canvas
                top-right (.undo-fab), within reach of the drawing hand. */}
            <button type="button" onClick={penAwareRedo} disabled={redoCount === 0 && !penUi.canRedo && !penUi.reEdit}>
              Redo
            </button>
            <button type="button" onClick={openStepBackPreview} disabled={isPreparingStepBack}>
              {isPreparingStepBack ? "Framing..." : "Step back"}
            </button>
            <button type="button" onClick={requestClear}>
              Clear
            </button>
            {!inkOnly ? (
              <button type="button" onClick={() => imageInputRef.current?.click()} title="Add a GIF or image">
                🖼 GIF
              </button>
            ) : null}
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*,image/gif"
              style={{ display: "none" }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                importImage(file);
                event.target.value = "";
              }}
            />
            <button type="button" className="primary-action" onClick={initialLocal ? saveToGallery : saveToServer} disabled={savingArt}>
              {savingArt ? "Saving…" : "💾 Save"}
            </button>
            <button
              type="button"
              onClick={() => {
                loadMyDrawings();
                setShowMyArt(true);
              }}
            >
              🖼️ Gallery
            </button>
            <button type="button" onClick={openWallPost} title="Pin your art on the community Fridge Wall">
              🧲 Wall
            </button>
            <button type="button" onClick={shareRoomLink} title="Share a link to this room">
              📤 Share
            </button>
            <button type="button" onClick={openReplay} title="Watch it draw + share a timelapse GIF">
              🎬 Timelapse
            </button>
            {postcardAvailable && <button type="button" onClick={openPostcard}>Art postcard</button>}
            <button type="button" onClick={exportPng}>
              Export
            </button>
            <button type="button" className="topbar-transparent-export" onClick={exportTransparentPng}>
              Export PNG (transparent)
            </button>
            <button
              type="button"
              className="topbar-close"
              onClick={() => setDesktopHeaderOpen(false)}
              aria-label="Close studio actions"
              title="Close"
            >
              &times;
            </button>
          </div>
        </div>

        {/* Always visible on mobile (the desktop room bar is hidden there): one
            tap to leave to the front page or open the room switcher. */}
        <div className="studio-rooms-fab" data-pen-avoid="">
          <button
            type="button"
            onClick={() => { window.location.href = "/"; }}
            title="Leave this room, back to the front page"
            aria-label="Home"
          >
            🏠
          </button>
          <button type="button" className="room-switch-summary" onClick={() => setShowLobby(true)} title="Switch or browse rooms">
            <span>🚪 Rooms</span>
            {showRoomBanner && <small>Ad-supported</small>}
          </button>
          {soloRoom ? null : (
            <button type="button" className="fab-invite" onClick={inviteFriends} aria-label="Invite friends" title="Share a link to this room">
              Invite
            </button>
          )}
          <button
            type="button"
            className="fab-step-back"
            onClick={openStepBackPreview}
            disabled={isPreparingStepBack}
            title="Step back and view the whole artwork"
            aria-label="Step back and view the whole artwork"
          >
            <span aria-hidden="true">&#9635;</span>
          </button>
          <button
            type="button"
            className="fab-bell"
            title="Notifications"
            onClick={() => {
              setToolsOpen(true);
              if (unreadNotifs > 0) setNotifications(markAllRead());
              window.setTimeout(() => mobileProfileRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 90);
            }}
          >
            🔔
            {unreadNotifs > 0 ? (
              <span className="avatar-badge" aria-label={`${unreadNotifs} new`}>
                {unreadNotifs > 9 ? "9+" : unreadNotifs}
              </span>
            ) : null}
          </button>
        </div>

        {/* Desktop, rail collapsed: an edge tab brings the tools back. */}
        {layoutTier === "desktop" && !toolsOpen ? (
          <button
            type="button"
            className="rail-reopen"
            onClick={() => setToolsOpen(true)}
            title="Show the tools (T)"
            aria-label="Show tools"
          >
            <span aria-hidden="true">🎨</span>
            <span className="rail-reopen-label">Tools</span>
          </button>
        ) : null}

        <div className="mp-bar">
          <button
            type="button"
            className="mp-home"
            onClick={() => { window.location.href = "/"; }}
            title="Leave this room, back to the front page"
          >
            🏠 Home
          </button>
          <span className={mp.connected ? "mp-dot mp-dot-on" : "mp-dot"} aria-hidden="true" />
          <button
            type="button"
            className="mp-room mp-room-switch room-switch-summary"
            onClick={() => setShowLobby(true)}
            title="Switch rooms, hop between your rooms, browse, or start a new one"
          >
            <span>{initialLocal ? "Just you" : roomTitle || `Room ${roomId}`} <span aria-hidden="true">⌄</span></span>
            {showRoomBanner && <small>Ad-supported</small>}
          </button>
          <span className="mp-count">{initialLocal ? "Not shared" : mp.connected ? `${mp.users.length} painting together` : "Connecting…"}</span>
          <div className="mp-avatars">
            {mp.users.slice(0, 8).map((u) => (
              <span
                key={u.id}
                className="mp-avatar"
                style={{ background: u.color }}
                title={u.name + (mp.self && u.id === mp.self.id ? " (you)" : "")}
              >
                {u.name.slice(0, 1)}
              </span>
            ))}
          </div>
          {soloRoom ? null : (
            <button type="button" className="mp-invite" onClick={inviteFriends}>
              Invite friends
            </button>
          )}

          {roomAudience && roomAudience !== "kid_safe" && isRoomHost && !storybook && !sketchbookPage ? (
            <button
              type="button"
              className={`mp-wet-toggle mp-anim-toggle${roomAnimation ? " is-on" : ""}`}
              onClick={() => mpRef.current?.sendSetAnimation?.(!roomAnimation)}
              aria-pressed={roomAnimation}
              title={
                roomAnimation
                  ? "Animation is ON, the film strip is unlocked for this room. Tap to turn off."
                  : "Animation, unlock the shared film strip for this room"
              }
            >
              <span aria-hidden="true">🎬</span>{" "}
              <span className="mp-anim-label">Animation</span>
            </button>
          ) : null}

          {roomAudience && roomAudience !== "kid_safe" && isRoomHost ? (
            <button
              type="button"
              className={`mp-wet-toggle mp-phone-toggle${roomPhone ? " is-on" : ""}`}
              onClick={() => mpRef.current?.sendSetPhone?.(!roomPhone)}
              aria-pressed={roomPhone}
              title={
                roomPhone
                  ? "Draw Phone is ON, the telephone game for this room. Tap to turn off."
                  : "Draw Phone, play telephone: draw a prompt, pass it on, watch it drift"
              }
            >
              📞
            </button>
          ) : null}

          <button
            type="button"
            className={`mp-wet-toggle${roomBrushMode === "fun" ? " is-on" : ""}`}
            onClick={() => mpRef.current?.sendSetBrushMode?.(roomBrushMode === "fun" ? "realistic" : "fun")}
            disabled={roomAudience === "kid_safe" && !isRoomHost}
            aria-pressed={roomBrushMode === "fun"}
            title={
              roomAudience === "kid_safe" && !isRoomHost
                ? "Brush mode, only a host can switch this in public rooms"
                : roomBrushMode === "fun"
                  ? "Fun paint mode is ON, bold, wet brushes. Tap for the realistic set."
                  : "Realistic brushes, tap for fun, wet paint mode"
            }
          >
            🖐️
          </button>

          <button
            type="button"
            className={`mp-wet-toggle${roomWet ? " is-on" : ""}`}
            onClick={() => mpRef.current?.sendSetWet?.(!roomWet)}
            disabled={roomAudience === "kid_safe" && !isRoomHost || roomBrushMode === "fun"}
            aria-pressed={roomWet}
            title={
              roomBrushMode === "fun"
                ? "Fun paint mode is always wet"
                : roomAudience === "kid_safe" && !isRoomHost
                  ? "Wet canvas, only a host can switch this in public rooms"
                  : roomWet
                    ? "Wet canvas is ON, paints mix and smear. Tap to dry."
                    : "Wet canvas, make paints mix and smear into each other"
            }
          >
            💧
          </button>

          {isRoomHost ? (
            <button type="button" className="mp-host-btn" onClick={() => setShowHostPanel(true)}>
              ⭐ Host{roomLocked ? " · 🔒" : ""}
            </button>
          ) : roomLocked ? (
            <span className="mp-lock-chip" title="A host locked the canvas">🔒 Locked</span>
          ) : null}

          {/* Artist studios: the owner's door to approvals + publishing -
              badged while watchers are asking to paint. */}
          {roomAudience === "artist_public" && isRoomOwner ? (
            <button
              type="button"
              className="mp-host-btn"
              onClick={() => setShowArtistStudio(true)}
              title="Studio: paint requests, approved painters & gallery publishing"
            >
              🖌 Studio{mp.paintRequests.length ? ` · ${mp.paintRequests.length}` : ""}
            </button>
          ) : null}

          <div className="mp-you">
            <button
              type="button"
              className="avatar-btn"
              onClick={() => {
                setNameDraft(mp.self?.name || "");
                const willOpen = !showAvatarMenu;
                setShowAvatarMenu(willOpen);
                if (willOpen && unreadNotifs > 0) setNotifications(markAllRead());
              }}
              aria-haspopup="menu"
              aria-expanded={showAvatarMenu}
              title="Your profile & notifications"
            >
              <span className="avatar-dot" style={{ background: mp.self?.color || "#9aa6b2" }}>
                {(mp.self?.name || "?").slice(0, 1).toUpperCase()}
              </span>
              <span className="avatar-name">{mp.self?.name || "You"}</span>
              {unreadNotifs > 0 ? (
                <span className="avatar-badge" aria-label={`${unreadNotifs} new notifications`}>
                  {unreadNotifs > 9 ? "9+" : unreadNotifs}
                </span>
              ) : null}
            </button>

            {showAvatarMenu ? (
              <div className="avatar-menu" role="menu">
                <p className="avatar-menu-title">You</p>

                {notificationsPanel}

                <label className="avatar-field">
                  <span>Display name</span>
                  <input
                    type="text"
                    value={nameDraft}
                    maxLength={20}
                    placeholder="Your name"
                    onChange={(event) => setNameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        saveProfile(nameDraft, mp.self?.color);
                      }
                    }}
                  />
                </label>
                <span className="avatar-field-label">Color</span>
                <div className="avatar-colors">
                  {AVATAR_COLORS.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      className={`avatar-color ${mp.self?.color === swatch ? "is-active" : ""}`}
                      style={{ background: swatch }}
                      onClick={() => saveProfile(nameDraft, swatch)}
                      aria-label={`Use ${swatch}`}
                    />
                  ))}
                </div>
                <div className="avatar-actions">
                  <button type="button" onClick={() => setShowAvatarMenu(false)}>
                    Cancel
                  </button>
                  <button type="button" className="primary-action" onClick={() => saveProfile(nameDraft, mp.self?.color)}>
                    Save
                  </button>
                </div>
                <div className="avatar-signin">
                  {session ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAvatarMenu(false);
                          setShowAccount(true);
                        }}
                      >
                        ✅ Signed in · Account
                      </button>
                      <button type="button" className="avatar-signout" onClick={handleSignOut}>
                        🚪 Sign out
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="primary-action"
                      onClick={() => {
                        setShowAvatarMenu(false);
                        setShowAccount(true);
                      }}
                    >
                      🔑 Sign in to save your gallery
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {initialLocal ? <EventDrawingBanner event={drawingEvent || initialCalendarEvent} prompt={initialPrompt} onShare={openWallPost} /> : null}

        {/* Inktober sketchbook page rooms: the pinned prompt banner lives
            IN-FLOW between the room bar and the canvas stage, so it is
            visible on desktop AND mobile without ever overlaying (blocking)
            the canvas. Renders nothing for ordinary rooms. An UNSAVED guest
            page room is kid_safe (not artist_public), so the mount ALSO keys
            on the handshake's sketchbook flag (mpSketchbookPage). */}
        {roomAudience === "artist_public" || mpSketchbookPage ? (
          <SketchbookRoomBanner
            roomCode={roomId}
            session={session}
            onNavigate={navigateToPath}
            onPageChange={handleSketchbookPageChange}
            onSaved={handleGuestSketchbookSaved}
          />
        ) : roomId === "INKTOBER" ? (
          <section className="skb-banner-wrap" aria-label="Start an Inktober sketchbook">
            <div className="skb-banner">
              <strong>Make this prompt your own.</strong>
              <button type="button" className="skb-banner-primary" onClick={() => handleStartOwnGuestPage(null)}>
                Draw this prompt in your own sketchbook →
              </button>
              <span>No account needed. Your pages save to this device, and a free account can keep them forever.</span>
            </div>
          </section>
        ) : null}

        {/* An UNSAVED sketchbook page room is kid_safe with device-only
            drawing: a watcher's pointer ops are dropped server-side and the
            paintGate blocks local strokes, so say so honestly and offer the
            one-tap start-your-own door instead of a silently dead canvas. */}
        {mpSketchbookUnsaved && !mp.canPaint ? (
          <section className="skb-banner-wrap" aria-label="Watch-only sketchbook page">
            <div className="skb-banner skb-watch-note">
              <span>👀 Only the artist on this page can draw here. You can watch, chat and react.</span>
              <button
                type="button"
                className="skb-banner-primary"
                onClick={() => handleStartOwnGuestPage(sketchbookPageMeta?.day ?? null)}
              >
                Start your own page for this prompt →
              </button>
            </div>
          </section>
        ) : null}

        {showRoomBanner && <RoomSponsorSlot />}
        <div className="canvas-stage">
          {/* data-pen-dock: on the phone tier the pen chip sits in the bottom
              chrome row while a path is open, and the zoom pill and the
              reactions button there step aside until the path ends
              (pen-path.css). */}
          <div className="canvas-paper" data-pen-dock={penDocked ? "row" : undefined}>
            <canvas ref={displayCanvasRef} className="drawing-canvas display-canvas" aria-label="Drawing canvas" />
            <canvas
              ref={overlayCanvasRef}
              className={`drawing-canvas overlay-canvas${handTool ? " is-pan" : ""}${
                !handTool && !penToolOn && selectedTool !== "fill" && selectedTool !== "text" ? " ring-active" : ""
              }${penToolOn ? " is-pen" : ""}`}
              aria-hidden="true"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onPointerLeave={handleCanvasPointerLeave}
              onLostPointerCapture={handleCanvasLostPointerCapture}
              onContextMenu={handleCanvasContextMenu}
            />
            <canvas ref={penCanvasRef} className="pen-path-canvas" aria-hidden="true" />
            {/* Pen path: Done / Cancel beside the path (placed by the guide
                loop; on the phone tier docked in the bottom chrome row), and
                the tips at the bottom until they are learnt. Both stay while
                the hand tool is on, so Done is there after a pan. */}
            {penMode ? (
              <PenPathChip
                chipRef={penChipRef}
                trayRef={penTrayRef}
                ui={penUi}
                mac={isMac}
                onDone={() => penActionsRef.current.commit()}
                onCancel={() => penActionsRef.current.cancel()}
                onPutBack={() => penActionsRef.current.putBack()}
                onKind={(kind) => penActionsRef.current.setKind(kind)}
                onDelete={() => penActionsRef.current.deleteChosen()}
              />
            ) : null}
            {penMode && penHintStage < 2 && (penHintStage === 0 || penUi.count >= 2) ? (
              <PenPathHint
                stage={penHintStage}
                steps={{ placed: penUi.count > 0 || penHintFading, curved: penUi.curved, inked: penHintFading }}
                touchUi={layoutTier !== "desktop"}
                gone={penHintFading}
                onHide={() => {
                  window.clearTimeout(penHintTimerRef.current);
                  setPenHintFading(false);
                  updateInputPrefs({ penTips: penHintStage === 0 ? 1 : 2 });
                }}
              />
            ) : null}
            {/* Brush-size preview ring, sized to brushSize x zoom, tinted with the
                color, following the pointer (and flashed when size/brush changes). */}
            <div ref={brushCursorRef} className="brush-cursor" aria-hidden="true">
              <canvas ref={brushTipCanvasRef} className="brush-cursor-tip" width={1} height={1} />
            </div>
            <div className="remote-cursor-layer" aria-hidden="true">
              {remoteCursors.map((cursor) => (
                <div
                  key={cursor.userId}
                  className={`remote-cursor${cursor.drawing ? " is-drawing" : ""}${cursor.focused ? " is-focused" : ""}`}
                  style={{ transform: `translate(${cursor.leftPx}px, ${cursor.topPx}px)` }}
                >
                  <span className="remote-cursor-dot" style={{ background: cursor.color }} />
                  <span className="remote-cursor-name" style={{ background: cursor.color }}>
                    {cursor.name}
                  </span>
                </div>
              ))}
            </div>

            {/* Ephemeral floating emoji reactions (never touch the canvas). */}
            <div className="reaction-layer" aria-hidden="true">
              {reactions.map((r) => (
                <span
                  key={r.id}
                  className="reaction-float"
                  style={{ transform: `translate(${r.leftPx}px, ${r.topPx}px)` }}
                >
                  {r.emoji}
                </span>
              ))}
            </div>

            {/* Big "hype" celebration bursts from the chat tray (Twitch-alert
                energy, curated + capped). Pure transform/opacity animation. */}
            {hypes.length > 0 ? (
              <div className="hype-layer" aria-hidden="true">
                {hypes.map((h, i) => (
                  <div key={h.id} className={`hype-burst hype-${h.kind}`} style={{ "--lane": i }}>
                    <span className="hype-emoji">{h.emoji}</span>
                    <span className="hype-bits">
                      <i /><i /><i /><i /><i /><i />
                    </span>
                    {h.name ? <span className="hype-name">{h.name}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}

            {/* "Come look at my frame!" beacon, a friendly tap-to-jump card. */}
            {beacon ? (
              <div className="beacon-card" role="alert">
                <span className="beacon-dot" style={{ background: beacon.color || "#2d6cdf" }} aria-hidden="true" />
                <span className="beacon-text">
                  🔎 <strong>{beacon.name}</strong> wants you on their frame!
                </span>
                <button type="button" className="primary-action beacon-go" onClick={() => acceptBeacon(beacon.target)}>
                  Take me!
                </button>
                <button type="button" className="beacon-dismiss" onClick={() => setBeacon(null)} aria-label="Dismiss">
                  ✕
                </button>
              </div>
            ) : null}

            {/* Reaction picker, cheer on your friends. In paint rooms the
                canvas reaches the viewport bottom, so the fixed mobile
                quickbar (z 70) covered this button; qb-clear lifts it above
                the bar. Animation rooms keep bottom:12, the film strip
                already holds the canvas clear of the bar. */}
            <div className={`reaction-picker${roomAnimation ? "" : " qb-clear"}`} data-pen-avoid="">
              <button
                type="button"
                className="reaction-toggle"
                onClick={() => setReactionPickerOpen((o) => !o)}
                aria-label="Send a reaction"
                title="Send a reaction"
              >
                😀
              </button>
              {reactionPickerOpen ? (
                <div className="reaction-menu" role="menu">
                  {["👍", "🔥", "❤️", "😂", "🎨", "⭐", "👏", "🌈"].map((e) => (
                    <button key={e} type="button" onClick={() => dropReaction(e)} aria-label={`React ${e}`}>
                      {e}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {layoutTier === "desktop" && quickMenu ? (
              <div className="qs-backdrop" onPointerDown={closeQuickMenu} aria-hidden="true" />
            ) : null}
            {/* Tablet carries zoom in the bottom quick bar (like the desktop
                cluster) instead of a floating pill in the top corner. */}
            {layoutTier === "tablet" ? null : (
            <div
              className={`zoom-controls${layoutTier === "desktop" && quickMenu ? " has-pop" : ""}`}
              role="group"
              aria-label="Zoom, pan and quick tools"
              data-pen-avoid=""
            >
              <button type="button" onClick={() => zoomByButton(1 / 1.25)} aria-label="Zoom out">
                −
              </button>
              <button type="button" className="zoom-pct" onClick={fitView} title="Fit whole canvas">
                {zoomPct}%
              </button>
              <button type="button" onClick={() => zoomByButton(1.25)} aria-label="Zoom in">
                +
              </button>
              {/* Quick paint / eraser beside the hand, so hopping out of a pan
                  never means a trip to the tool rail. (Desktop only, the
                  compact tiers already have these on the quick bar.) */}
              <span className="zoom-sep" aria-hidden="true" />
              <button
                type="button"
                className={isPaintActive ? "zoom-tool is-active" : "zoom-tool"}
                onClick={activatePaint}
                aria-pressed={isPaintActive}
                title="Paint (B)"
                aria-label="Paint"
              >
                ✏️
              </button>
              {roomFingerPaint ? null : (
                <button
                  type="button"
                  className={isEraserActive ? "zoom-tool is-active" : "zoom-tool"}
                  onClick={activateEraser}
                  aria-pressed={isEraserActive}
                  title="Eraser (Backspace, or the pen's eraser end)"
                  aria-label="Eraser"
                >
                  🧽
                </button>
              )}
              {roomFingerPaint ? null : (
                <button
                  type="button"
                  className={penToolOn ? "zoom-tool zoom-pen is-active" : "zoom-tool zoom-pen"}
                  onClick={togglePenMode}
                  aria-pressed={penToolOn}
                  title="Pen path (P)"
                  aria-label="Pen path"
                >
                  <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
                    <path d="M12 3 6.5 13.5 9 18h6l2.5-4.5L12 3Z" />
                    <path d="M12 3v8.5" />
                    <circle cx="12" cy="13" r="1.4" />
                    <path d="M8.5 21h7" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className={handTool ? "zoom-hand is-active" : "zoom-hand"}
                onClick={toggleHandTool}
                aria-pressed={handTool}
                title="Pan (Space, hold the pen's barrel button, or scroll, pinch zooms)"
              >
                ✋
              </button>
              {/* Quick stroke: drag the size pill to resize, tap it for the
                  brush menu; the color dot opens the studio's own picker.
                  (Desktop only, the compact tiers carry these on the quick
                  bar.) */}
              {layoutTier === "desktop" ? (
                <>
                  <span className="zoom-sep" aria-hidden="true" />
                  <SizePill
                    className="zoom-tool"
                    size={brushSize}
                    color={selectedColor}
                    noColor={noColorBrush}
                    active={quickMenu === "brush"}
                    onSizeChange={setBrushSize}
                    onTap={toggleBrushMenu}
                  />
                  <ColorDot
                    className="zoom-tool"
                    color={selectedColor}
                    opacity={brushOpacity}
                    noColor={noColorBrush}
                    active={quickMenu === "color"}
                    onTap={toggleColorMenu}
                  />
                  {quickPopover}
                </>
              ) : null}
            </div>
            )}

            {/* Undo, floating over the canvas top-right so it is one reach
                from the drawing hand instead of a trip to the tool rail. It
                takes back YOUR last stroke only, friends' art is replayed
                back over the restore (see replaySharedOpsSince). The compact
                tiers keep zoom in this corner, so they carry undo as its own
                button on the bottom quick bar instead. */}
            {layoutTier === "desktop" ? (
              <button
                type="button"
                className="undo-fab"
                data-pen-avoid=""
                onClick={penAwareUndo}
                disabled={historyCount === 0 && penUi.count === 0 && !penUi.memo}
                title={penUndoLabel ? `${penUndoLabel} (Ctrl+Z)` : "Undo my last stroke (Ctrl+Z), nobody else's"}
                aria-label={penUndoLabel || "Undo my last stroke"}
              >
                <span className="undo-fab-ico" aria-hidden="true">↶</span>
                <span className="undo-fab-label">Undo</span>
              </button>
            ) : null}

            {promptChipUp ? (
              <RoomNoteChip onDismiss={() => setPromptDismissed(true)} dismissLabel="Dismiss prompt">
                🎯 {roomPrompt}
              </RoomNoteChip>
            ) : null}

            {/* Artist studios: the watcher's banner (guests get the sign-in
                CTA preserving this room; signed-in watchers request access;
                approved painters get a small "you can paint" chip). The owner
                uses the Studio button in the topbar instead. */}
            {roomAudience === "artist_public" && !isRoomOwner ? (
              <ArtistAccessPanel
                roomCode={roomId}
                roomTitle={roomTitle}
                isOwner={false}
                canPaint={mp.canPaint}
                session={session}
                roomProfile={mp.roomProfile}
                paintStatus={mp.paintStatus}
                onRequestAccess={() => mp.sendPaintRequest()}
                onSignIn={() => {
                  window.location.href = `/signup?mode=login&return=${encodeURIComponent(roomReturnPath)}`;
                }}
              />
            ) : null}

            {/* Public canvas refresh: a live countdown so the reset is never a
                surprise, and two ways out, vote to keep it, or fork it into
                your own private room. */}
            {roomWipe && roomWipe.wipeAt ? (
              <>
                <button
                  type="button"
                  className={`wipe-chip${wipeUrgent ? " is-urgent" : ""}`}
                  onClick={() => setWipePanelOpen((v) => !v)}
                  aria-expanded={wipePanelOpen}
                  title="This public canvas refreshes on a 3-day cycle"
                >
                  🧽 Fresh canvas in <strong>{wipeCountdown}</strong>
                </button>
                {wipePanelOpen ? (
                  <div className="wipe-panel" role="dialog" aria-label="Canvas refresh">
                    <div className="wipe-panel-head">
                      <strong>🧽 Fresh canvas in {wipeCountdown}</strong>
                      <button type="button" onClick={() => setWipePanelOpen(false)} aria-label="Close">✕</button>
                    </div>
                    <p className="wipe-panel-why">
                      Public rooms start over every 3 days so there&rsquo;s always space to draw.
                      Pin anything you love to the <strong>Fridge Wall</strong> to keep it forever.
                    </p>
                    <button
                      type="button"
                      className="wipe-keep-btn"
                      onClick={() => mpRef.current?.sendWipeKeep?.()}
                    >
                      🗳️ Keep this canvas
                      <span className="wipe-keep-count">
                        {roomWipe.keepVotes}/{roomWipe.keepNeeded} votes
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wipe-fork-btn"
                      onClick={() => mpRef.current?.sendForkPrivate?.()}
                    >
                      🔒 Continue in a private room
                      <span className="wipe-fork-sub">Copies this art to a room that&rsquo;s just yours</span>
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}

            {(roomId === "KALEIDO" || (roomAudience && roomAudience !== "kid_safe" && isRoomHost)) ? (
              <div className="symmetry-panel" aria-label="Kaleido symmetry">
                <span aria-hidden="true">🌀</span>
                <select
                  value={roomSymmetry.mode}
                  disabled={roomAudience === "kid_safe"}
                  onChange={(event) => mpRef.current?.sendSetSymmetry?.(event.target.value)}
                  aria-label="Symmetry mode"
                  title={roomAudience === "kid_safe" ? "Kaleido Jam uses four-way symmetry" : "Choose symmetry mode"}
                >
                  <option value="none">Normal</option>
                  <option value="mirror">Mirror</option>
                  <option value="quad">Four-way</option>
                  <option value="radial">Eight-way</option>
                </select>
              </div>
            ) : null}

            {roomQuest ? (
              <QuestPanel
                quest={roomQuest}
                onNominate={(missionId) => mpRef.current?.sendQuestNominate?.(missionId)}
              />
            ) : null}

            {roomOrchestra ? (
              <PaintOrchestraPanel
                enabled={orchestraEnabled}
                muted={orchestraMuted}
                volume={orchestraVolume}
                supported={orchestraRef.current?.isSupported() !== false}
                onEnabledChange={toggleOrchestra}
                onMutedChange={changeOrchestraMute}
                onVolumeChange={changeOrchestraVolume}
              />
            ) : null}

            {roomAudience && roomAudience !== "kid_safe" && !privateNoticeDismissed && !roomBotsHudUp ? (
              <RoomNoteChip
                onDismiss={() => setPrivateNoticeDismissed(true)}
                stacked={promptChipUp}
                style={{ background: "#fff7ed", color: "#9a3412" }}
              >
                {soloRoom
                  ? "🔒 Practice room: only this device can come in. Sign in to play with friends."
                  // While chat is checked in every room (mp.chatNotice), only drawings differ from public rooms.
                  : mp.chatNotice
                    ? "🔓 Drawings in private rooms aren't auto-checked like public rooms. Only invite people you know."
                    : "🔓 Private room, not auto-moderated like public rooms. Only invite people you know."}
              </RoomNoteChip>
            ) : null}

            {clearBanner ? (
              <div className="clear-banner" role="status">
                <span>
                  🧹 {clearBanner.by === "You" ? "You" : clearBanner.by} cleared the canvas.
                </span>
                <button type="button" className="primary-action" onClick={restoreCanvas}>
                  Bring it back
                </button>
                <button type="button" className="clear-banner-dismiss" onClick={() => setClearBanner(null)} aria-label="Dismiss">
                  ✕
                </button>
              </div>
            ) : null}

            {/* A member wipe counting down, or the room voting on one. */}
            {wipeReq ? (
              <WipeCountdown
                req={wipeReq}
                myId={mp.self?.id}
                onCancel={(id) => mpRef.current?.sendWipeCancel?.(id)}
                onVote={(id, yes) => mpRef.current?.sendWipeVote?.(id, yes)}
              />
            ) : null}

            {/* Draw & Guess HUD, word/timer/scoreboard over the canvas. */}
            {roomGame && game ? (
              <GameHud
                game={game}
                myWord={myWord}
                myId={myUserIdRef.current}
                isHost={isRoomHost}
                pop={gamePop}
                onSkip={() => mpRef.current?.sendGameSkip?.()}
              />
            ) : null}
            {gamePodium ? (
              <div className="game-podium" role="status" aria-label="Match results">
                <div className="game-podium-card">
                  <span className="game-podium-title">🏆 Match over!</span>
                  <ol className="game-podium-list">
                    {gamePodium.standings.map((s, i) => (
                      <li key={`${s.name}-${i}`} className={`game-podium-place is-${i + 1}`}>
                        <span className="game-podium-medal" aria-hidden="true">{["🥇", "🥈", "🥉"][i]}</span>
                        <span className="game-podium-name">{s.name}</span>
                        <span className="game-podium-score">{s.score}</span>
                      </li>
                    ))}
                  </ol>
                  <span className="game-podium-next">New match starting…</span>
                </div>
              </div>
            ) : null}
            {roomPhone && (phone || phoneReveal) ? (
              <DrawPhonePanel
                phone={phone}
                task={phoneTask}
                submitted={phoneSubmitted}
                reveal={phoneReveal}
                isHost={isRoomHost}
                guess={phoneGuess}
                setGuess={setPhoneGuess}
                onSubmitDrawing={submitPhoneDrawing}
                onSubmitGuess={submitPhoneGuess}
                onStart={() => mpRef.current?.sendPhoneStart?.()}
                onSkip={() => mpRef.current?.sendPhoneSkip?.()}
              />
            ) : null}
            <RoomBotsLayer bots={roomBots} myId={mp.self?.id} isHost={isRoomHost} roomId={roomId} ready={joinStep >= 3} />

            {/* Joining a room used to be a white rectangle for as long as the
                socket, the handshake and everyone's art took to arrive. Last
                child of the paper so it covers the canvas and everything
                floating over it. */}
            {joinCurtain ? (
              <RoomLoadingCurtain
                step={joinStep}
                roomLabel={roomTitle || `Room ${roomId}`}
                onClose={() => setJoinCurtain(false)}
              />
            ) : null}
          </div>

          {storybook ? (
            <StorybookPanel
              storybook={storybook}
              scenes={scenes}
              activeSceneId={activeSceneId}
              isHost={isRoomHost}
              onSelectPage={handleSelectScene}
              onCaption={(sceneId, caption) => mpRef.current?.sendStorybookCaption?.(sceneId, caption)}
              onToggleLock={(sceneId, locked) => mpRef.current?.sendStorybookLock?.(sceneId, locked)}
              onMove={(sceneId, toIndex) => mpRef.current?.sendStorybookMove?.(sceneId, toIndex)}
              onExport={exportStorybook}
            />
          ) : null}

          {roomAnimation && !storybook ? (
            <FilmStrip
              frames={frames}
              activeFrameIndex={activeFrameIndex}
              thumbnails={frameThumbnails}
              isPlaying={isPlaying}
              onionSkin={onionSkin}
              isExporting={isExportingGif}
              isExportingVideo={isExportingVideo}
              hiddenFrameIds={hiddenFrameIds}
              maxFrames={roomAnimation ? animMaxFrames : MAX_FRAMES}
              frameTiming={roomFrameTiming}
              scenes={scenes}
              activeSceneId={activeSceneId}
              canManageScenes={isRoomHost}
              onSelectScene={handleSelectScene}
              onAddScene={() => mpRef.current?.sendSceneAdd?.()}
              onDeleteScene={(sceneId) => mpRef.current?.sendSceneDel?.(sceneId)}
              onSceneSet={handleSceneSet}
              onSelectFrame={handleSelectFrame}
              onAddFrame={handleAddFrame}
              onFrameCap={handleFrameCap}
              onDuplicateFrame={handleDuplicateFrame}
              onDeleteFrame={handleDeleteFrame}
              onMoveFrame={handleMoveFrame}
              onDurationChange={handleFrameDurationChange}
              onTogglePlay={handleTogglePlay}
              onToggleOnion={handleToggleOnion}
              onToggleFrameHidden={handleToggleFrameHidden}
              onScrub={handleScrub}
              onScrubEnd={handleScrubEnd}
              onExportGif={exportGif}
              onExportVideo={exportVideo}
              onSaveLoop={saveLoopToSpace}
              onOpenStoryboard={roomAudience !== "kid_safe" ? () => setShowStoryboard(true) : null}
              inProduction={!!production}
              celPresence={celPresence}
              otherSceneCrew={otherSceneCrew}
              onBeacon={() => mpRef.current?.sendBeacon?.(activeSceneIdRef.current, framesRef.current[activeFrameIndexRef.current]?.id)}
              cheers={cheers}
              onCheer={(emoji) => mpRef.current?.sendCheer?.(framesRef.current[activeFrameIndexRef.current]?.id, emoji)}
            />
          ) : null}
        </div>

        {showStoryboard ? (
          <Storyboard
            production={production}
            roomId={roomId}
            isRoomHost={isRoomHost}
            isExportingVideo={isExportingVideo}
            onClose={() => setShowStoryboard(false)}
            onCreate={() => mpRef.current?.sendProductionCreate?.()}
            onAddPart={() => mpRef.current?.sendProductionAddSegment?.()}
            onRename={(title) => mpRef.current?.sendProductionRename?.(title)}
            onJoinPart={(code) => {
              window.location.href = `/join/${code}`;
            }}
            onExportFilm={exportProduction}
          />
        ) : null}

        {showClearConfirm ? (
          <div className="confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="clear-confirm-title">
            <div className="confirm-card">
              <h2 id="clear-confirm-title">Clear the whole canvas? 😱</h2>
              <p>
                This wipes the shared mural for <strong>everyone</strong> in the room, your friends might be
                mad! You can bring it back with <strong>“Bring it back”</strong> right after, but only for a
                little while.
              </p>
              <div className="confirm-actions">
                <button type="button" onClick={() => setShowClearConfirm(false)}>
                  Never mind
                </button>
                <button
                  type="button"
                  className="confirm-danger"
                  onClick={() => {
                    setShowClearConfirm(false);
                    clearCanvas();
                  }}
                >
                  Yes, clear it
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {toast ? <div className="save-toast" role="status">{toast}</div> : null}

        {showMyArt ? (
          <div className="confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="myart-title">
            <div className="myart-card">
              <div className="myart-head">
                <h2 id="myart-title">
                  🖼️{" "}
                  {session && (session.user?.name || session.user?.email)
                    ? `${session.user.name || session.user.email.split("@")[0]}’s gallery`
                    : "My gallery"}
                </h2>
                <span className="myart-count">
                  {myDrawings.length}/{savesMax} saved
                </span>
                <button type="button" onClick={() => setShowMyArt(false)} aria-label="Close">
                  ✕
                </button>
              </div>

              {session ? (
                <p className="myart-synced">
                  ✅ Signed in, new art you save is kept in your account gallery, so you can sign in
                  on another device to find it.
                </p>
              ) : (
                <div className="gallery-gate">
                  <span className="gallery-gate-emoji" aria-hidden="true">🔒</span>
                  <div className="gallery-gate-body">
                    <strong>Sign up to save your gallery, or it could be lost!</strong>
                    <span>
                      Right now your art only lives on this device. Make a free account so the art you
                      save is kept in your own gallery.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="primary-action gallery-gate-btn"
                    onClick={() => {
                      setShowMyArt(false);
                      setShowAccount(true);
                    }}
                  >
                    Sign up to save →
                  </button>
                </div>
              )}

              {myDrawings.length === 0 ? (
                <p className="myart-empty">
                  No saved drawings yet. Tap <strong>💾 Save</strong> to keep one here, you can come back
                  and open it anytime{session ? ", on any device" : " on this device"}.
                </p>
              ) : (
                <div className="myart-grid">
                  {myDrawings.map((art) => (
                    <div key={art.id} className="myart-item">
                      <button type="button" className="myart-open" onClick={() => openDrawing(art.id, art.galleryKey)} title="Open to keep drawing">
                        {art.thumb ? <img src={art.thumb} alt={art.name} /> : <span className="myart-noimg">🎨</span>}
                        <span>{art.name}</span>
                      </button>
                      <button
                        type="button"
                        className="myart-delete"
                        onClick={() => deleteDrawing(art.id, art.galleryKey)}
                        aria-label={`Delete ${art.name}`}
                      >
                        🗑
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {gallery.length > 0 ? (
                <div className="myart-quicksaves">
                  <p className="myart-subhead">Quick saves on this device</p>
                  <div className="myart-quick-grid">
                    {gallery.map((item) => (
                      <button
                        type="button"
                        className="myart-quick-item"
                        key={item.id}
                        onClick={() => {
                          restoreGalleryItem(item);
                          setShowMyArt(false);
                        }}
                        title={`Open ${item.name}`}
                      >
                        <img src={item.preview} alt="" />
                        <span>{item.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="myart-foot">
                {!inkOnly ? (
                  <button
                    type="button"
                    onClick={() => {
                      restoreDraft();
                      setShowMyArt(false);
                    }}
                    title="Bring back your last unsaved drawing"
                  >
                    ↩︎ Restore last draft
                  </button>
                ) : null}
                <p className="myart-note">
                  {session
                    ? "New saves are kept in your account gallery."
                    : "Saved on this device only, sign up to keep your gallery safe."}
                </p>
              </div>
            </div>
          </div>
        ) : null}

        {/* The tour waits for the join curtain: a "welcome, pick a color" card
            over a room that is still loading is one modal too many. */}
        {showWelcome && !joinCurtain ? (
          <div className="modal-backdrop welcome-backdrop" role="presentation" onClick={dismissWelcome}>
            <section
              className="studio-modal welcome-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="welcome-title"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="welcome-art"><BrandMark showName={false} /></div>
              <h2 id="welcome-title">Welcome to Drawesome!</h2>
              <ol className="welcome-steps">
                <li>
                  <span>1</span> Pick a color
                </li>
                <li>
                  <span>2</span> Draw right on the canvas
                </li>
                <li>
                  <span>3</span> {initialLocal ? "Keep it private, or share a picture when ready" : "Invite friends to draw live"}
                </li>
              </ol>
              <button type="button" className="primary-action welcome-go" onClick={dismissWelcome}>
                Start drawing 🎨
              </button>
            </section>
          </div>
        ) : null}

        {showLobby ? (
          <RoomLobby
            token={session?.access_token}
            signedIn={Boolean(session)}
            currentRoom={roomId}
            onJoin={(code) => {
              window.location.href = `/join/${code}`;
            }}
            onHome={() => {
              window.location.href = "/";
            }}
            onToast={showToast}
            onClose={() => setShowLobby(false)}
            onBoardLimit={(info) => {
              setShowLobby(false);
              setRoomBlockedInfo({ reason: "board_limit", owned: info.owned, limit: info.limit, plan: info.plan, fromLink: false });
            }}
          />
        ) : null}

        {showReport ? (
          <div className="confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="report-title">
            <div className="confirm-card">
              <h2 id="report-title">⚠️ Report this room</h2>
              <p>
                Tell a moderator what&apos;s wrong in <strong>Room {roomId}</strong> (e.g. mean or inappropriate
                drawings). They&apos;ll review it.
              </p>
              <textarea
                className="report-textarea"
                value={reportReason}
                maxLength={300}
                rows={3}
                placeholder="What happened?"
                onChange={(event) => setReportReason(event.target.value)}
              />
              <div className="confirm-actions">
                <button type="button" onClick={() => setShowReport(false)}>
                  Cancel
                </button>
                <button type="button" className="confirm-danger" onClick={submitReport}>
                  Send report
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Canvas Chat: Twitch × iMessage overlay (finger-paint room: none -
            its audience can't read yet; sketchbook pages: none, chat is off
            for performance). Ambient bubbles float over the art;
            the open panel carries the room row, votes, and participants. */}
        {roomFingerPaint || sketchbookPage ? null : (
          <CanvasChat
            open={showChat}
            onOpenChange={setShowChat}
            messages={visibleChat}
            self={mp.self}
            disabled={mutedSelf}
            onSend={mp.sendChat}
            onReact={mp.sendChatReact}
            onHype={mp.sendHype}
            onNameTap={focusChatUser}
            notice={mp.chatNotice}
            pending={mp.chatPending}
            notes={mp.chatNotes}
            panelExtras={
              <>
                <div className="mp-chat-room">
                  <span className={mp.connected ? "mp-dot mp-dot-on" : "mp-dot"} aria-hidden="true" />
                  <button type="button" className="mp-chat-room-switch" onClick={() => setShowLobby(true)} title="Switch rooms">
                    {initialLocal ? "Just you" : roomTitle || `Room ${roomId}`} <span aria-hidden="true">⌄</span>
                  </button>
                  <span className="mp-chat-room-count">{initialLocal ? "Not shared" : mp.connected ? `${mp.users.length} painting` : "Connecting…"}</span>
                  {soloRoom ? null : (
                    <button type="button" className="mp-chat-invite" onClick={inviteFriends}>
                      Invite friends
                    </button>
                  )}
                  <button type="button" className="mp-chat-iconbtn" onClick={createPrivateRoom} title="Create a private room">
                    🔒
                  </button>
                  <button type="button" className="mp-chat-iconbtn" onClick={() => setShowReport(true)} title="Report something">
                    ⚠️
                  </button>
                  <button
                    type="button"
                    className={`mp-chat-iconbtn mp-wet-toggle${roomBrushMode === "fun" ? " is-on" : ""}`}
                    onClick={() => mpRef.current?.sendSetBrushMode?.(roomBrushMode === "fun" ? "realistic" : "fun")}
                    disabled={roomAudience === "kid_safe" && !isRoomHost}
                    aria-pressed={roomBrushMode === "fun"}
                    title={
                      roomAudience === "kid_safe" && !isRoomHost
                        ? "Brush mode, only a host can switch this in public rooms"
                        : roomBrushMode === "fun"
                          ? "Fun paint mode is ON, bold, wet brushes. Tap for the realistic set."
                          : "Realistic brushes, tap for fun, wet paint mode"
                    }
                  >
                    🖐️
                  </button>
                  <button
                    type="button"
                    className={`mp-chat-iconbtn mp-wet-toggle${roomWet ? " is-on" : ""}`}
                    onClick={() => mpRef.current?.sendSetWet?.(!roomWet)}
                    disabled={roomAudience === "kid_safe" && !isRoomHost || roomBrushMode === "fun"}
                    aria-pressed={roomWet}
                    title={
                      roomBrushMode === "fun"
                        ? "Fun paint mode is always wet"
                        : roomAudience === "kid_safe" && !isRoomHost
                          ? "Wet canvas, only a host can switch this in public rooms"
                          : roomWet
                            ? "Wet canvas is ON, paints mix and smear. Tap to dry."
                            : "Wet canvas, make paints mix and smear into each other"
                    }
                  >
                    💧
                  </button>
                  {roomAudience === "kid_safe" && !isRoomHost ? null : (
                    <button
                      type="button"
                      className="mp-chat-iconbtn"
                      onClick={() => mpRef.current?.sendVoteStart?.()}
                      disabled={Boolean(roomVote)}
                      title="Start a 45-second room vote on the next drawing theme"
                    >
                      🗳️
                    </button>
                  )}
                  {isRoomHost ? (
                    <button type="button" className="mp-chat-iconbtn" onClick={() => setShowHostPanel(true)} title="Host controls">
                      ⭐
                    </button>
                  ) : null}
                </div>
                {roomVote ? (
                  <div className="vote-card" role="group" aria-label="Theme vote">
                    <div className="vote-card-head">
                      <span>🗳️ Pick the next theme!</span>
                      <span className="vote-countdown" aria-live="polite">{voteSecondsLeft}s</span>
                    </div>
                    {roomVote.options.map((option, index) => (
                      <button
                        key={option}
                        type="button"
                        className={`vote-option${roomVote.myChoice === index ? " is-picked" : ""}`}
                        onClick={() => {
                          // Optimistic highlight; counts come back via vote_tally.
                          mpRef.current?.sendVote?.(index);
                          setRoomVote((vote) => (vote ? { ...vote, myChoice: index } : vote));
                        }}
                      >
                        <span className="vote-option-text">{option}</span>
                        <span className="vote-option-count">{roomVote.counts?.[index] || 0}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {mp.users.length > 0 ? (
                  <div className="mp-participants" aria-label="People in this room, tap to find them on the canvas">
                    {mp.users.map((u) => {
                      const isSelf = u.id === mp.self?.id;
                      const isHidden = hiddenPainters.has(u.id);
                      return (
                        <span key={u.id} className="mp-participant-row">
                          <button
                            type="button"
                            className={`mp-participant${isSelf ? " is-self" : ""}${isHidden ? " is-hidden" : ""}`}
                            onClick={() => focusUser(u.id)}
                            disabled={isSelf}
                            title={isSelf ? "That's you" : `Find ${u.name} on the canvas`}
                          >
                            <span className="mp-participant-dot" style={{ background: u.color }}>
                              {(u.name || "?").slice(0, 1).toUpperCase()}
                            </span>
                            <span className="mp-participant-name">{isSelf ? "You" : u.name}</span>
                          </button>
                          {!isSelf ? (
                            <button
                              type="button"
                              className={`mp-hide-toggle${isHidden ? " is-on" : ""}`}
                              onClick={() => toggleHiddenPainter(u.id)}
                              title={isHidden ? `Show ${u.name}'s messages again` : `Hide ${u.name}'s messages + cursor (just for you)`}
                              aria-pressed={isHidden}
                              aria-label={isHidden ? `Show ${u.name} again` : `Hide ${u.name} for me`}
                            >
                              {isHidden ? "🙈" : "👁"}
                            </button>
                          ) : null}
                        </span>
                      );
                    })}
                    <BotRosterRows bots={roomBots.list} onFind={roomBots.find} />
                  </div>
                ) : null}
              </>
            }
          />
        )}

        {/* A live theme vote must be visible even with the chat panel closed -
            the same card floats over the canvas until the vote resolves. */}
        {roomVote && !showChat && !roomFingerPaint && !sketchbookPage ? (
          <div className="vote-card cc-vote-floating" role="group" aria-label="Theme vote">
            <div className="vote-card-head">
              <span>🗳️ Pick the next theme!</span>
              <span className="vote-countdown" aria-live="polite">{voteSecondsLeft}s</span>
            </div>
            {roomVote.options.map((option, index) => (
              <button
                key={option}
                type="button"
                className={`vote-option${roomVote.myChoice === index ? " is-picked" : ""}`}
                onClick={() => {
                  mpRef.current?.sendVote?.(index);
                  setRoomVote((vote) => (vote ? { ...vote, myChoice: index } : vote));
                }}
              >
                <span className="vote-option-text">{option}</span>
                <span className="vote-option-count">{roomVote.counts?.[index] || 0}</span>
              </button>
            ))}
          </div>
        ) : null}
      </section>

      <aside
        className={toolsOpen ? "tool-rail is-open" : "tool-rail"}
        aria-label="Drawing tools"
        aria-hidden={layoutTier === "desktop" && !toolsOpen ? true : undefined}
      >
        {/* Desktop: the docked rail's own header with the collapse control.
            (The compact tiers show .drawer-handle instead: CSS swaps them.) */}
        <div className="rail-head">
          <span className="rail-head-title">Tools</span>
          <button
            type="button"
            className="rail-collapse"
            onClick={() => setToolsOpen(false)}
            title="Hide the tools for more canvas (T)"
            aria-label="Hide tools"
          >
            Hide <span aria-hidden="true">›</span>
          </button>
        </div>
        <div className="drawer-handle">
          <span className="drawer-grip" aria-hidden="true" />
          <button type="button" className="drawer-done" onClick={() => setToolsOpen(false)}>
            Done
          </button>
        </div>
        <div className="status-line">{status}</div>

        <section className="tool-section mobile-actions">
          <h2>Actions</h2>
          <div className="mobile-actions-grid">
            {/* Home / Rooms already sit in the desktop room bar, compact tiers only. */}
            <button type="button" className="compact-only-action" onClick={() => { window.location.href = "/"; }}>
              🏠 Home
            </button>
            <button type="button" className="compact-only-action" onClick={() => setShowLobby(true)}>
              🚪 Rooms
            </button>
            {/* Undo is not here: it has its own ↶ button on the quick bar. */}
            <button type="button" onClick={penAwareRedo} disabled={redoCount === 0 && !penUi.canRedo && !penUi.reEdit}>
              ↷ Redo
            </button>
            <button type="button" onClick={openStepBackPreview} disabled={isPreparingStepBack}>
              {isPreparingStepBack ? "Framing..." : "Preview"}
            </button>
            <button type="button" onClick={requestClear}>
              Clear
            </button>
            {!inkOnly ? (
              <button type="button" onClick={() => imageInputRef.current?.click()}>
                🖼 GIF
              </button>
            ) : null}
            <button type="button" className="primary-action" onClick={initialLocal ? saveToGallery : saveToServer} disabled={savingArt}>
              {savingArt ? "Saving…" : "💾 Save"}
            </button>
            <button
              type="button"
              onClick={() => {
                loadMyDrawings();
                setShowMyArt(true);
              }}
            >
              🖼️ Gallery
            </button>
            <button type="button" onClick={openWallPost} title="Pin your art on the community Fridge Wall">
              🧲 Wall
            </button>
            {paintBuddy.visible ? (
              <button
                type="button"
                className="buddy-action"
                onClick={paintBuddy.open}
                title={paintBuddy.drawing ? "Buddy is drawing. Open Buddy to watch." : "Ask Buddy to draw something"}
                aria-label={paintBuddy.drawing ? "Buddy is drawing. Open Buddy to watch." : "Ask Buddy"}
              >
                {paintBuddy.drawing ? "\u{1F58D} Drawing\u2026" : "\u{1F58D} Ask Buddy"}
              </button>
            ) : null}
            <button type="button" onClick={shareRoomLink} title="Share a link to this room">
              📤 Share
            </button>
            <button type="button" onClick={openReplay} title="Watch it draw + share a timelapse GIF">
              🎬 Timelapse
            </button>
            {postcardAvailable && <button type="button" onClick={openPostcard}>Art postcard</button>}
            {roomBots.available && !initialLocal ? <button type="button" onClick={roomBots.openPanel}>🤖 Paint bots</button> : null}
            <button type="button" onClick={exportPng}>
              Export
            </button>
          </div>
        </section>

        <section className="tool-section mobile-profile" ref={mobileProfileRef}>
          <h2>You</h2>
          {notificationsPanel}
          <label className="avatar-field">
            <span>Display name</span>
            <input
              type="text"
              value={nameDraft}
              maxLength={20}
              placeholder={mp.self?.name || "Your name"}
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </label>
          <div className="avatar-colors">
            {AVATAR_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={mp.self?.color === swatch ? "avatar-color is-active" : "avatar-color"}
                style={{ background: swatch }}
                onClick={() => saveProfile(nameDraft, swatch)}
                aria-label={`Use ${swatch}`}
              />
            ))}
          </div>
          <button type="button" className="primary-action" onClick={() => saveProfile(nameDraft, mp.self?.color)}>
            Save name
          </button>
          {session ? (
            <button type="button" className="avatar-signout mobile-signout" onClick={handleSignOut}>
              🚪 Sign out
            </button>
          ) : null}
        </section>

        {roomAudience === "kid_safe" || inkOnly ? null : (
          /* Public (kid_safe) rooms are brush-only, with a single forced chip the
             whole section is pointless, so it's hidden there entirely. Ink-only
             (INKTOBER) rooms are brush-only by room rule, same treatment. */
          <section className="tool-section">
            <h2>Tool</h2>
            <div className="brush-grid">
              {TOOLS.map((tool) => (
                <button
                  type="button"
                  key={tool.id}
                  className={`brush-chip ${selectedTool === tool.id ? "is-active" : ""}`}
                  onClick={() => {
                    setSelectedTool(tool.id);
                    handToolRef.current = false;
                    setHandTool(false);
                  }}
                  aria-pressed={selectedTool === tool.id}
                >
                  <span className="chip-ico" aria-hidden="true">{tool.icon}</span>
                  <span className="chip-name">{tool.name}</span>
                </button>
              ))}
            </div>
            {showShapeFillOption ? (
              <label className="color-picker">
                <span>Fill shape</span>
                <input type="checkbox" checked={fillShape} onChange={(event) => setFillShape(event.target.checked)} />
              </label>
            ) : null}
          </section>
        )}

        {roomBrushMode === "fun" ? null : (
          <LayerPanel
            layers={layers}
            activeLayerId={activeLayerId}
            onSelect={handleSelectLayer}
            onAdd={handleAddLayer}
            onDelete={handleDeleteLayer}
            onDuplicate={handleDuplicateLayer}
            onMergeDown={handleMergeDown}
            onMoveUp={handleMoveUp}
            onMoveDown={handleMoveDown}
            onToggleVisible={handleToggleVisible}
            onToggleLock={handleToggleLock}
            onRename={handleRenameLayer}
            onOpacityChange={handleOpacityChange}
            onOpacityDragStart={handleOpacityDragStart}
            onOpacityDragEnd={handleOpacityDragEnd}
          />
        )}

        <section className="tool-section paint-space-actions">
          <div className="section-title-row">
            <h2>Paint Space</h2>
            <button type="button" onClick={() => setShowPaintSpace(true)}>
              Open ({paintSpaceAssets.length})
            </button>
          </div>
          <div className="ps-save-grid">
            <button type="button" onClick={saveStickerToSpace}>
              Save sticker
            </button>
            <button type="button" onClick={saveTemplateToSpace}>
              Save template
            </button>
            <button type="button" onClick={savePaletteToSpace}>
              Save palette
            </button>
            <button type="button" onClick={saveLoopToSpace}>
              Save loop
            </button>
          </div>
        </section>

        <section className="tool-section studio-features">
          <h2>Studio</h2>
          <div className="ps-save-grid">
            <button type="button" onClick={openReplay} title="Replay your process and export a timelapse">
              Replay ({replayCount})
            </button>
            <button
              type="button"
              onClick={() => setShowAiAssist(true)}
              title="AI Assist (local, consent-gated)"
            >
              AI Assist{isAiConsented(aiConsent) ? " ·" : ""}
            </button>
            <button type="button" onClick={() => setShowBrushStudio(true)} title="Create a custom brush recipe">
              Brush Studio
            </button>
          </div>
        </section>

        <section className="tool-section rail-top rail-top-0">
          <div className="section-title-row">
            <h2>{sheetId?.startsWith("ai_") ? "AI coloring page" : "Coloring sheet"}</h2>
            {sheetId && !pinnedFlagSheet ? (
              <button type="button" onClick={() => applySheet(null)}>
                Remove
              </button>
            ) : null}
          </div>
          {pinnedFlagSheet ? (
            <p className="tool-hint">🌍 This is a flag room from the Painted Planet, the flag stays on the page for everyone. Color it in together!</p>
          ) : null}
          {!inkOnly && !pinnedFlagSheet ? (
            <button type="button" className="sheet-browse-btn" onClick={() => setShowSheetModal(true)}>
              🎨 {sheetId ? "Change coloring sheet" : "Browse 6,000+ coloring sheets"}
            </button>
          ) : null}
          {canUseAiPages && sheetId?.startsWith("ai_") && <KeepColoringVersion key={sheetId + session.access_token}
            sheetId={sheetId} room={roomId} token={session.access_token} capture={captureColoringVersion} />}
          {/* Trace-a-photo: private rooms (friends) or the host of an owned
              public room. The hostless public drawing rooms never see it, a
              photo shows on every screen instantly, so it needs an accountable
              uploader. */}
          {roomAudience !== "kid_safe" || isRoomHost ? (
            !inkOnly ? (
              <>
                <button
                  type="button"
                  className="sheet-browse-btn sheet-trace-btn"
                  onClick={() => tracePhotoInputRef.current?.click()}
                  disabled={traceBusy}
                >
                  {traceBusy ? "Checking photo…" : "📷 Trace a photo"}
                </button>
                <input
                  ref={tracePhotoInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) handleTracePhotoFile(file);
                    event.target.value = "";
                  }}
                />
              </>
            ) : null
          ) : null}
          {roomAnimation ? (
            <div className="film-media">
              {roomAudience !== "kid_safe" || isRoomHost ? (
                <>
                  <button
                    type="button"
                    className="sheet-browse-btn"
                    onClick={() => soundtrackInputRef.current?.click()}
                    disabled={soundtrackBusy}
                    title="Music or a voice-over for the whole film (MP3, M4A, WAV, OGG: 8MB max)"
                  >
                    {soundtrackBusy ? "Adding music…" : soundtrack ? `🎵 ${soundtrack.name}` : "🎵 Add a soundtrack"}
                  </button>
                  {soundtrack ? (
                    <button type="button" className="film-media-remove" onClick={() => handleSoundtrackFile(null)}>
                      Remove music
                    </button>
                  ) : null}
                  <input
                    ref={soundtrackInputRef}
                    type="file"
                    accept="audio/*"
                    style={{ display: "none" }}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) handleSoundtrackFile(file);
                      event.target.value = "";
                    }}
                  />
                </>
              ) : soundtrack ? (
                <p className="account-note">🎵 {soundtrack.name}</p>
              ) : null}
              <button
                type="button"
                className="sheet-browse-btn"
                onClick={() => videoTraceInputRef.current?.click()}
                title="Rotoscope: load a video clip and draw over it cel by cel. The clip stays on this device."
              >
                {videoTrace ? `🎥 ${videoTrace.name}` : "🎥 Trace a video (rotoscope)"}
              </button>
              <input
                ref={videoTraceInputRef}
                type="file"
                accept="video/*"
                style={{ display: "none" }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) handleVideoTraceFile(file);
                  event.target.value = "";
                }}
              />
              {videoTrace ? (
                <div className="video-trace-controls">
                  <label className="video-trace-row">
                    <span>Clip opacity</span>
                    <input
                      type="range"
                      min="0.1"
                      max="1"
                      step="0.05"
                      value={videoTrace.opacity}
                      onChange={(event) => updateVideoTrace({ opacity: Number(event.target.value) })}
                    />
                  </label>
                  <label className="video-trace-row">
                    <span>Clip starts at {(videoTrace.offsetMs / 1000).toFixed(1)}s</span>
                    <input
                      type="range"
                      min="0"
                      max={Math.max(0, videoTrace.durationMs - 100)}
                      step="100"
                      value={videoTrace.offsetMs}
                      onChange={(event) => updateVideoTrace({ offsetMs: Number(event.target.value) })}
                    />
                  </label>
                  <label className="color-picker sheet-toggle">
                    <span>Show clip under my drawing</span>
                    <input type="checkbox" checked={videoTrace.visible} onChange={(event) => updateVideoTrace({ visible: event.target.checked })} />
                  </label>
                  <div className="video-trace-actions">
                    <button type="button" onClick={matchFramesToClip} title="Add blank cels after the last one until the clip is covered at the current hold">
                      ➕ Cels to cover the clip
                    </button>
                    <button type="button" className="film-media-remove" onClick={removeVideoTrace}>
                      Remove clip
                    </button>
                  </div>
                  <p className="account-note">Only you can see the clip. It never uploads or exports, your drawings do.</p>
                </div>
              ) : null}
            </div>
          ) : null}
          {sheetId ? (
            <label className="color-picker sheet-toggle">
              <span>Lines on top (color under)</span>
              <input
                type="checkbox"
                checked={sheetMode === "over"}
                onChange={(event) => setSheetMode(event.target.checked ? "over" : "under")}
              />
            </label>
          ) : null}
        </section>

        <section className="tool-section rail-top rail-top-1" ref={brushSectionRef}>
          <h2>Brushes</h2>
          {inkOnly ? (
            <p className="tool-hint ink-only-note">✒️ Ink &amp; Pencil room, ink, pencil and the eraser only. Everything else stays on the shelf for Inktober.</p>
          ) : null}
          <div className="brush-grid">
            {visibleBrushList(roomFingerPaint, roomBrushMode).filter((brush) => !inkOnly || INK_ONLY_BRUSHES.has(brush.id)).map((brush) => {
              const locked = brush.tier === "studio" && !studioUnlocked;
              // Private-room-only brushes (smudge) render ghosted in public
              // rooms: not selectable, tap explains where they DO work, except
              // the finger-paint room, where smudge is a headline toy.
              const privateGated = Boolean(brush.privateOnly) && roomAudience === "kid_safe" && !roomFingerPaint;
              return (
                <button
                  type="button"
                  key={brush.id}
                  className={`brush-chip ${selectedTool === "brush" && selectedBrush === brush.id ? "is-active" : ""}${privateGated ? " is-private-gated" : ""}`}
                  onClick={() =>
                    privateGated
                      ? showToast("Smudge works in private rooms, start one from Rooms!")
                      : chooseBrush(brush.id)
                  }
                  aria-disabled={privateGated}
                  aria-pressed={selectedTool === "brush" && selectedBrush === brush.id}
                >
                  <BrushPreview brush={brush.id} color={selectedColor} />
                  <span className="chip-name">{brush.name}</span>
                  {locked ? <small>Studio</small> : null}
                  {privateGated ? <small className="chip-private-note">🔒 Private rooms</small> : null}
                </button>
              );
            })}
          </div>
        </section>

        {noColorBrush ? (
          <section className="tool-section rail-top rail-top-2 no-color-note">
            <h2>Color</h2>
            <p className="tool-hint">
              {isSmudgeActive
                ? "👉 Smudge works with the paint that's already on the canvas, no color needed. Pick Smudge or Blend and set how hard it pushes with Strength below."
                : "🧽 The eraser clears back to paper, no color needed."}
            </p>
          </section>
        ) : (
          <section className="tool-section rail-top rail-top-2">
            <h2>Color</h2>
            <div className={`palette-grid ${selectedTool === "brush" && selectedBrush === "crayon" ? "crayons-mode" : ""}`}>
              {activePalette.colors.map((color) => (
                <button
                  type="button"
                  key={color}
                  className={`color-swatch ${selectedColor === color ? "is-active" : ""}`}
                  style={{ backgroundColor: color }}
                  onClick={() => choosePaletteColor(color)}
                  aria-label={`Use ${color}`}
                  aria-pressed={selectedColor === color}
                />
              ))}
            </div>
            <label className="color-picker">
              <span>Custom</span>
              <input
                type="color"
                value={selectedColor}
                // Live-preview the color while dragging in the picker, but only
                // add ONE swatch to recents when the pick is committed (on blur) -
                // otherwise every intermediate shade spawned a duplicate swatch.
                onChange={(event) => setSelectedColor(event.target.value)}
                onBlur={(event) => {
                  rememberColor(event.target.value);
                  handToolRef.current = false;
                  setHandTool(false);
                }}
              />
            </label>
            {recentColors.length > 0 ? (
              <div className="palette-grid recent-colors" aria-label="Recent colors">
                {recentColors.map((color) => (
                  <button
                    type="button"
                    key={`recent-${color}`}
                    className={`color-swatch ${selectedColor === color ? "is-active" : ""}`}
                    style={{ backgroundColor: color }}
                    onClick={() => choosePaletteColor(color)}
                    aria-label={`Use recent ${color}`}
                    aria-pressed={selectedColor === color}
                  />
                ))}
              </div>
            ) : null}
          </section>
        )}

        <section className="tool-section">
          <h2>Paper</h2>
          <div className="texture-grid">
            {paperTextures.map((texture) => {
              const locked = texture.tier === "studio" && !studioUnlocked;
              return (
                <button
                  type="button"
                  key={texture.id}
                  className={`texture-chip ${selectedTexture === texture.id ? "is-active" : ""}`}
                  onClick={() => chooseTexture(texture.id)}
                  aria-pressed={selectedTexture === texture.id}
                >
                  <span className="chip-ico" aria-hidden="true">{texture.icon}</span>
                  <span className="chip-name">{texture.name}</span>
                  {locked ? <small>Studio</small> : null}
                </button>
              );
            })}
          </div>
        </section>

        <section className="tool-section sliders rail-top rail-top-3">
          <h2>Stroke</h2>
          <label>
            <span>Size</span>
            <input
              type="range"
              min="2"
              max="120"
              value={brushSize}
              aria-label="Brush size"
              aria-valuetext={`${brushSize} pixels`}
              onChange={(event) => setBrushSize(Number(event.target.value))}
            />
            <output>{brushSize}</output>
          </label>
          {isSmudgeActive ? (
            <div className="smudge-mode" role="group" aria-label="Smudge mode">
              <div className="seg-toggle">
                <button
                  type="button"
                  className={smudgeMode === "drag" ? "is-on" : ""}
                  aria-pressed={smudgeMode === "drag"}
                  onClick={() => setSmudgeMode("drag")}
                >
                  Smudge
                </button>
                <button
                  type="button"
                  className={smudgeMode === "blend" ? "is-on" : ""}
                  aria-pressed={smudgeMode === "blend"}
                  onClick={() => setSmudgeMode("blend")}
                >
                  Blend
                </button>
              </div>
              <p className="tool-hint">
                {smudgeMode === "drag"
                  ? "Smudge pulls paint along with your finger, colors travel and fade out."
                  : "Blend softens the paint where you rub, edges melt without moving."}
              </p>
            </div>
          ) : null}
          {isSmudgeActive ? (
            <label>
              <span>Strength</span>
              <input
                type="range"
                min="5"
                max="95"
                value={Math.round(smudgeStrength * 100)}
                aria-label="Smudge strength"
                aria-valuetext={`${Math.round(smudgeStrength * 100)} percent`}
                onChange={(event) => setSmudgeStrength(Number(event.target.value) / 100)}
              />
              <output>{Math.round(smudgeStrength * 100)}%</output>
            </label>
          ) : isGooActive ? (
            <label>
              <span>Gooeyness</span>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(gooiness * 100)}
                aria-label="Gooeyness"
                aria-valuetext={gooiness > 0.66 ? "Thick" : gooiness > 0.33 ? "Gooey" : "Runny"}
                onChange={(event) => setGooiness(Number(event.target.value) / 100)}
              />
              <output>{gooiness > 0.66 ? "Thick" : gooiness > 0.33 ? "Gooey" : "Runny"}</output>
            </label>
          ) : (
            <label>
              <span>Opacity</span>
              <input
                type="range"
                min="8"
                max="100"
                value={Math.round(brushOpacity * 100)}
                aria-label="Brush opacity"
                aria-valuetext={`${Math.round(brushOpacity * 100)} percent`}
                onChange={(event) => setBrushOpacity(Number(event.target.value) / 100)}
              />
              <output>{Math.round(brushOpacity * 100)}%</output>
            </label>
          )}
          {isSmudgeActive || isGooActive ? null : (
            <label>
              <span>Variation</span>
              <input
                type="range"
                min="0"
                max="40"
                value={Math.round(brushVariation * 100)}
                aria-label="Brush variation"
                aria-valuetext={`${Math.round(brushVariation * 100)} percent`}
                onChange={(event) => setBrushVariation(Number(event.target.value) / 100)}
              />
              <output>{Math.round(brushVariation * 100)}%</output>
            </label>
          )}
          {/* Pen pressure is a stylus setting: hidden until this device has shown
              a pen (always offered on desktop, where a Wacom may not have
              touched yet), and kept for anyone who already changed it. */}
          {isGooActive ||
          selectedTool === "text" ||
          !(inputPrefs.penSeen || layoutTier === "desktop" || inputPrefs.pressure !== "size") ? null : (
            <div className="pref-row pref-pressure" role="group" aria-label="Pen pressure">
              <span>Pressure</span>
              <div className="seg-toggle">
                {[
                  ["size", "Size"],
                  ["opacity", "Opacity"],
                  ["both", "Both"],
                  ["off", "Off"],
                ].map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={inputPrefs.pressure === mode ? "is-on" : ""}
                    aria-pressed={inputPrefs.pressure === mode}
                    onClick={() => updateInputPrefs({ pressure: mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="tool-hint">
                {inputPrefs.pressure === "opacity"
                  ? "Press harder for stronger paint; a light touch lays a faint line at full width."
                  : inputPrefs.pressure === "both"
                    ? "Press harder for a thicker AND stronger line; a light touch is thin and faint."
                    : inputPrefs.pressure === "off"
                      ? "Pressure is ignored: the same line however hard you press."
                      : "Press harder for a thicker line; a light touch is thin. (Apple Pencil, Wacom, Surface pen.)"}
              </p>
            </div>
          )}
          {selectedTool === "text" ? (
            <label>
              <span>Text size</span>
              <input
                type="range"
                min="12"
                max="240"
                value={textSize}
                aria-label="Text size"
                aria-valuetext={`${textSize} pixels`}
                onChange={(event) => setTextSize(Number(event.target.value))}
              />
              <output>{textSize}</output>
            </label>
          ) : null}
        </section>

        <section className="tool-section input-prefs">
          <h2>Hand &amp; pen</h2>
          <div className="pref-row pref-hand" role="group" aria-label="Left- or right-hand mode">
            <span>Left- or right-hand mode</span>
            <div className="seg-toggle">
              <button
                type="button"
                className={inputPrefs.hand === "left" ? "is-on" : ""}
                aria-pressed={inputPrefs.hand === "left"}
                onClick={() => updateInputPrefs({ hand: "left" })}
              >
                ◀ Left
              </button>
              <button
                type="button"
                className={inputPrefs.hand === "right" ? "is-on" : ""}
                aria-pressed={inputPrefs.hand === "right"}
                onClick={() => updateInputPrefs({ hand: "right" })}
              >
                Right ▶
              </button>
            </div>
            <p className="tool-hint">
              {inputPrefs.hand === "left"
                ? "Left-hand mode: the tools open on the left of the canvas."
                : "Right-hand mode: the tools open on the right of the canvas."}
            </p>
          </div>
          {inputPrefs.penSeen ? (
            <div className="pref-row pref-touch" role="group" aria-label="Finger touch">
              <span>Fingers</span>
              <div className="seg-toggle">
                <button
                  type="button"
                  className={inputPrefs.touch === "auto" ? "is-on" : ""}
                  aria-pressed={inputPrefs.touch === "auto"}
                  onClick={() => updateInputPrefs({ touch: "auto" })}
                >
                  Draw too
                </button>
                <button
                  type="button"
                  className={inputPrefs.touch === "pen" ? "is-on" : ""}
                  aria-pressed={inputPrefs.touch === "pen"}
                  onClick={() => updateInputPrefs({ touch: "pen" })}
                >
                  Pen only
                </button>
              </div>
              <p className="tool-hint">
                {inputPrefs.touch === "pen"
                  ? "Only the pen paints. Fingers pan and pinch-zoom, the surest palm rejection with an Apple Pencil or a Wacom."
                  : "Fingers draw too. While a pen is in use a resting hand is ignored automatically; pick Pen only if palms still leave marks."}
              </p>
            </div>
          ) : (
            <p className="tool-hint pen-hint">Got a stylus? Draw with it once and the pen settings show up here.</p>
          )}
        </section>

        <section className="tool-section economy-rail">
          <div className="section-title-row">
            <h2>Economy</h2>
            <span className="economy-balance-chip">{economy ? economy.wallet.drops_balance : 0} Drops</span>
          </div>
          <div className="economy-actions">
            <button type="button" onClick={() => setShowWallet(true)}>
              Wallet
            </button>
            <button type="button" onClick={() => setShowStore(true)}>
              Store
            </button>
            <button type="button" onClick={() => setShowCreator(true)}>
              Creator
            </button>
            <button type="button" onClick={() => setShowAccount(true)}>
              Account
            </button>
          </div>
          <div className="economy-tip-row">
            <span>Tip this artwork</span>
            <div className="economy-tip-presets">
              {TIP_PRESETS.map((amount) => (
                <button
                  type="button"
                  key={amount}
                  className="tip-chip"
                  onClick={() => handleSendTip(amount, { sourceType: "gallery_post", receiverName: "Featured artist" })}
                  title={`Tip ${amount} Drops`}
                >
                  {amount}
                </button>
              ))}
            </div>
          </div>
          {!studioUnlocked ? (
            <p className="economy-note economy-rail-note">
              Studio brushes &amp; paper unlock with the Creator Brushes pack in the Store.
            </p>
          ) : null}
        </section>
      </aside>

      {/* Mobile: an always-on bottom bar to flip paint/eraser/pan and open the
          tools/chat, so the canvas itself can fill the whole screen. */}
      {layoutTier !== "desktop" && quickMenu ? (
        <div className="qs-backdrop" onPointerDown={closeQuickMenu} aria-hidden="true" />
      ) : null}
      <div className="mobile-quickbar" role="toolbar" aria-label="Quick tools" data-pen-avoid="">
        {/* Tablet: zoom lives here, at the head of the bottom bar, the way the
            desktop cluster pairs zoom with the quick tools. */}
        {layoutTier === "tablet" ? (
          <>
            <button type="button" className="qb-btn qb-zoom" onClick={() => zoomByButton(1 / 1.25)} aria-label="Zoom out">
              −
            </button>
            <button type="button" className="qb-btn qb-zoom qb-zoom-pct" onClick={fitView} title="Fit whole canvas">
              {zoomPct}%
            </button>
            <button type="button" className="qb-btn qb-zoom" onClick={() => zoomByButton(1.25)} aria-label="Zoom in">
              +
            </button>
            <span className="qb-sep" aria-hidden="true" />
          </>
        ) : null}
        <button
          type="button"
          className={isPaintActive ? "qb-btn is-active" : "qb-btn"}
          onClick={onPaintButton}
          aria-pressed={isPaintActive}
          aria-label={penToolOn ? "Paint with the pen path" : undefined}
        >
          {penToolOn ? (
            <span className="qb-ico qb-ico-pen" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
                <path d="M12 3 6.5 13.5 9 18h6l2.5-4.5L12 3Z" />
                <path d="M12 3v8.5" />
                <circle cx="12" cy="13" r="1.4" />
                <path d="M8.5 21h7" />
              </svg>
            </span>
          ) : (
            <span className="qb-ico" aria-hidden="true">✏️</span>
          )}
          <span className="qb-label">{penToolOn ? "Pen" : "Paint"}</span>
        </button>
        {roomFingerPaint ? null : (
          <button
            type="button"
            className={isEraserActive ? "qb-btn is-active" : "qb-btn"}
            onClick={activateEraser}
            aria-pressed={isEraserActive}
          >
            <span className="qb-ico" aria-hidden="true">🧽</span>
            <span className="qb-label">Eraser</span>
          </button>
        )}
        {/* Quick stroke: drag the size pill to resize (right/up = bigger), tap
            it for the brush menu; the color dot opens the studio's own
            HSB picker. Both pop up from this bar. */}
        <SizePill
          className="qb-btn"
          size={brushSize}
          color={selectedColor}
          noColor={noColorBrush}
          active={quickMenu === "brush"}
          onSizeChange={setBrushSize}
          onTap={toggleBrushMenu}
        />
        <ColorDot
          className="qb-btn"
          color={selectedColor}
          opacity={brushOpacity}
          noColor={noColorBrush}
          active={quickMenu === "color"}
          onTap={toggleColorMenu}
        />
        <button
          type="button"
          className={handTool ? "qb-btn is-active" : "qb-btn"}
          onClick={toggleHandTool}
          aria-pressed={handTool}
        >
          <span className="qb-ico" aria-hidden="true">✋</span>
          <span className="qb-label">Pan</span>
        </button>
        <button
          type="button"
          className={toolsOpen ? "qb-btn is-active" : "qb-btn"}
          onClick={() => setToolsOpen((open) => !open)}
          aria-pressed={toolsOpen}
        >
          <span className="qb-ico" aria-hidden="true">🎨</span>
          <span className="qb-label">Tools</span>
        </button>
        {roomFingerPaint || sketchbookPage ? null : (
          <button
            type="button"
            className={showChat ? "qb-btn is-active" : "qb-btn"}
            onClick={() => setShowChat((open) => !open)}
            aria-pressed={showChat}
            data-pen-keep=""
          >
            <span className="qb-ico" aria-hidden="true">💬</span>
            <span className="qb-label">Chat</span>
          </button>
        )}
        {/* Undo on its own at the end of the bar, behind a hairline: it is an
            action, not a tool, and the far end is the easiest thumb reach.
            Takes back YOUR last stroke only, never a friend's. data-pen-keep
            (here and on Chat): the pen chip's point tray never covers it. */}
        <span className="qb-sep" aria-hidden="true" />
        <button
          type="button"
          data-pen-keep=""
          className="qb-btn qb-undo"
          onClick={penAwareUndo}
          disabled={historyCount === 0 && penUi.count === 0 && !penUi.memo}
          title={penUndoLabel || "Undo my last stroke, nobody else's"}
          aria-label={penUndoLabel || "Undo my last stroke"}
        >
          <span className="qb-ico" aria-hidden="true">↶</span>
          <span className="qb-label">Undo</span>
        </button>
        {layoutTier !== "desktop" ? quickPopover : null}
      </div>
      {toolsOpen ? <div className="tools-backdrop" onClick={() => setToolsOpen(false)} aria-hidden="true" /> : null}

      {stepBackPreview ? <StepBackPreview preview={stepBackPreview} onClose={closeStepBackPreview} /> : null}

      {showPaintSpace ? (
        <PaintSpacePanel
          assets={paintSpaceAssets}
          onClose={() => setShowPaintSpace(false)}
          onUse={handleUseAsset}
          onRename={handleRenameAsset}
          onDelete={handleDeleteAsset}
          onPublishPack={() => setShowPublishPack(true)}
        />
      ) : null}

      {showPublishPack ? (
        <PublishPackModal
          assets={paintSpaceAssets}
          onClose={() => setShowPublishPack(false)}
          onPublish={handlePublishPack}
        />
      ) : null}

      {showHostPanel && isRoomHost ? (
        <HostControlPanel
          roomId={roomId}
          roomTitle={roomTitle}
          locked={roomLocked}
          isOwner={isRoomOwner}
          users={mp.users}
          selfId={mp.self?.id}
          onLock={mp.sendLock}
          onUnlock={mp.sendUnlock}
          onRenameRoom={(name) => mp.sendRenameRoom(name)}
          onClear={() => {
            if (window.confirm("Clear the whole canvas for everyone in this room?")) mp.sendClear();
          }}
          onMute={(id, muted) => mp.sendMute(id, muted)}
          onKick={(id) => {
            if (window.confirm("Remove this painter from the room?")) mp.sendKick(id);
          }}
          onPromote={(id) => mp.sendPromote(id)}
          onDemote={(id) => mp.sendDemote(id)}
          alerts={modAlerts}
          onHide={(opIds) => mp.sendModHide(opIds)}
          onRestore={(opIds) => mp.sendModRestore(opIds)}
          onRemove={(opIds) => mp.sendModRemove(opIds)}
          onDismissAlert={(id) => setModAlerts((list) => list.filter((a) => a.id !== id))}
          onClose={() => setShowHostPanel(false)}
        />
      ) : null}

      {/* Artist studios: the owner's Studio panel, live paint requests,
          the approved-painter ACL (revoke works online + offline), and
          gallery publishing (ArtistRoomSettings wired to the real bearer
          API). Server-side every one of these is owner-only; this is just
          the door. */}
      {showArtistStudio && isRoomOwner && roomAudience === "artist_public" ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setShowArtistStudio(false)}>
          <section
            className="studio-modal aap-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="aap-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title-row">
              <h2 id="aap-title">🖌 {roomTitle ? `“${roomTitle}”` : "Artist studio"}, access &amp; publishing</h2>
              <button type="button" onClick={() => setShowArtistStudio(false)}>
                Close
              </button>
            </div>
            <ArtistAccessPanel
              roomCode={roomId}
              roomTitle={roomTitle}
              isOwner
              canPaint={mp.canPaint}
              session={session}
              roomProfile={mp.roomProfile}
              paintRequests={mp.paintRequests}
              loadPublishInfo={artistLoadPublishInfo}
              publish={artistPublish}
              unpublish={artistUnpublish}
              onApprove={(targetId) => mp.sendPaintApprove(targetId)}
              onDismiss={(targetId) => mp.sendPaintRevoke(targetId)}
              onRevokePainter={artistRevokePainter}
            />
          </section>
        </div>
      ) : null}

      {kicked ? (
        <div className="modal-backdrop" role="presentation">
          <section className="studio-modal" role="dialog" aria-modal="true">
            <h2>You were removed</h2>
            <p className="account-note">A host removed you from this room.</p>
            <div className="account-actions">
              <button type="button" className="primary-action" onClick={() => { window.location.href = "/"; }}>
                Back to home
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {blockedByMod ? (
        // Honest, non-shaming, and actionable: a kid who has been paused needs to
        // know it wasn't a crash, that it applies everywhere, and who to ask.
        <div className="modal-backdrop" role="presentation">
          <section className="studio-modal" role="dialog" aria-modal="true">
            <h2>Rooms are paused for this device</h2>
            <p className="account-note">
              A moderator paused this device, so it can&apos;t join any drawing room right now.
              If you think that&apos;s a mistake, ask a grown-up to get in touch with us.
            </p>
            <div className="account-actions">
              <button type="button" className="primary-action" onClick={() => { window.location.href = "/"; }}>
                Back to home
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {signinGate ? (
        // A private room needed a real account. Never a dead end: the three exits
        // are sign up, log in, or keep drawing in a public room, and under-13s
        // get the grown-up route rather than a wall, because a kid that young
        // can't create an account themselves.
        // Both sign-in exits carry `return` so the person lands back in THIS room
        // (they used to be dropped in a brand-new random room). A rejected token
        // (expired / revoked) gets "sign in again": we clear the stale local
        // session first, or /signup would claim "signed in" and bounce them here.
        <div className="modal-backdrop" role="presentation">
          <section className="studio-modal" role="dialog" aria-modal="true" aria-labelledby="signin-gate-title">
            {signinGate.tokenRejected ? (
              <>
                <h2 id="signin-gate-title">Let&rsquo;s sign you in again</h2>
                <p className="account-note">
                  Your sign-in didn&rsquo;t go through for this private room, it may have expired.
                  Sign in again and you&rsquo;ll come straight back here.
                </p>
                <div className="account-actions">
                  <button
                    type="button"
                    className="primary-action"
                    onClick={async () => {
                      await signOut();
                      window.location.href = `/signup?mode=login&return=${encodeURIComponent(roomReturnPath)}`;
                    }}
                  >
                    Sign in again
                  </button>
                  <button type="button" onClick={() => { window.location.href = "/join/MAIN"; }}>
                    Keep drawing in the open studio
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 id="signin-gate-title">Private rooms need a free account</h2>
                <p className="account-note">
                  Invite-only rooms are for a crew you know, so we ask for an account before you
                  go in, that way a room always has someone we can reach if something goes wrong.
                  You never need an account to draw in the public rooms.
                </p>
                <p className="account-note">
                  Under 13? Ask a grown-up to set up the room with you.
                </p>
                <div className="account-actions">
                  <button type="button" className="primary-action" onClick={() => { window.location.href = `/signup?return=${encodeURIComponent(roomReturnPath)}`; }}>
                    Sign up free
                  </button>
                  <button type="button" onClick={() => { window.location.href = `/signup?mode=login&return=${encodeURIComponent(roomReturnPath)}`; }}>
                    I already have an account
                  </button>
                  <button type="button" onClick={() => { window.location.href = "/join/MAIN"; }}>
                    Keep drawing in the open studio
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      ) : null}

      {roomBlockedInfo?.reason === "board_limit" ? (
        <BoardLimitCard
          info={roomBlockedInfo}
          code={roomId}
          fromLink={roomBlockedInfo.fromLink === true}
          onMyStudio={() => { window.location.href = "/me#studio-boards-title"; }}
          onPublicRoom={() => {
            setRoomBlockedInfo(null);
            setRoomFull(false);
            setRoomBlocked(false);
            setShowLobby(true);
          }}
          onDrawAlone={() => { window.location.href = "/draw"; }}
          onClose={roomFull || roomBlocked ? null : () => setRoomBlockedInfo(null)}
        />
      ) : roomFull || roomBlocked ? (
        <div className="modal-backdrop" role="presentation">
          <section className="studio-modal" role="dialog" aria-modal="true">
            <h2>{roomFull ? "This room is packed! 🎨" : "This room isn't available"}</h2>
            <p className="account-note">
              {roomFull
                ? "Too many artists are painting in here right now, grab a spot somewhere else."
                : "This room isn't available. Find another one or start your own."}
            </p>
            <div className="account-actions">
              <button
                type="button"
                className="primary-action"
                onClick={() => {
                  setRoomFull(false);
                  setRoomBlocked(false);
                  setShowLobby(true);
                }}
              >
                Find another room
              </button>
              <button type="button" onClick={createPrivateRoom}>
                Start my own room
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {showSheetModal ? (
        <ColoringSheetModal onClose={() => { setShowSheetModal(false); setStartWithGenerator(false); }} onApply={applyColoringSheet} initialMakePage={startWithGenerator}
          roomCode={roomId} ownerToken={canUseAiPages ? session.access_token : null} removedAiSheets={removedAiSheets} />
      ) : null}

      {showPostcard && postcardAvailable && <ArtPostcard getArt={getInviteArt} onClose={() => setShowPostcard(false)} />}
      {showShareInvite && !initialLocal ? (
        <ShareInviteSheet
          roomId={roomId}
          roomTitle={roomTitle}
          getArt={getInviteArt}
          onPostcard={postcardAvailable ? openPostcard : null}
          postcardOpen={showPostcard && postcardAvailable}
          onClose={() => setShowShareInvite(false)}
          showToast={showToast}
          inktoberPage={sketchbookPageMeta?.year
            ? { year: sketchbookPageMeta.year, day: sketchbookPageMeta.day, prompt: sketchbookPageMeta.prompt }
            : null}
          onSharePicture={isCloudConfigured ? () => { setShowShareInvite(false); openShareArt(); } : null}
          onPlanEvent={canPlanHere ? () => { setShowShareInvite(false); setShowPlanSheet(true); } : null}
        />
      ) : null}
      {showPlanSheet && canPlanHere && !initialLocal ? (
        <PlanEventSheet room={{ code: roomId, title: roomTitle }} token={session?.access_token || null} onClose={() => setShowPlanSheet(false)} />
      ) : null}
      {showShareArt ? <ShareArtSheet getImage={getShareArt} onClose={() => setShowShareArt(false)} /> : null}
      {showInviteFriend && inboxOn && !initialLocal ? (
        <InviteFriendSheet
          token={session.access_token}
          roomId={roomId}
          onCopyLink={() => { setShowInviteFriend(false); shareRoomLink(); }}
          onClose={() => setShowInviteFriend(false)}
        />
      ) : null}

      {wallPostDraft ? (
        <WallPostModal
          draft={wallPostDraft}
          defaultArtist={nameDraft || mp.self?.name || ""}
          room={initialLocal ? null : roomId}
          eventId={drawingEvent?.id || mp.roomProfile?.event?.id || seasonalEvent?.id || (seasonalEvent?.room === "INKTOBER" ? "inktober-2026" : "")}
          calendarEvent={initialLocal ? initialCalendarEvent : roomCalendarEvent}
          remixSource={drawingEvent?.sensitive ? null : remixSource}
          onClose={() => setWallPostDraft(null)}
          onPosted={({ id, event, calendarEvent }) => {
            setWallPostDraft(null);
            const destination = getCommunityEvent(event);
            const calendarHref = !destination && typeof calendarEvent?.href === "string" && calendarEvent.href.startsWith("/events/") ? calendarEvent.href : "";
            navigateToPath(destination
              ? `${destination.path}?post=${encodeURIComponent(id)}`
              : calendarHref ? `${calendarHref}?post=${encodeURIComponent(id)}` : `/wall/${encodeURIComponent(id)}`);
          }}
        />
      ) : null}

      {showWallet && economy ? (
        <WalletPanel
          economy={economy}
          onClose={() => setShowWallet(false)}
          onOpenStore={() => {
            setShowWallet(false);
            setShowStore(true);
          }}
        />
      ) : null}

      {showStore && economy ? (
        <StorePanel
          economy={economy}
          onClose={() => setShowStore(false)}
          onBuyDrops={handleBuyDrops}
          onBuyItem={handleBuyItem}
        />
      ) : null}

      {showCreator && economy ? (
        <CreatorDashboard
          economy={economy}
          paintSpaceAssets={paintSpaceAssets}
          onClose={() => setShowCreator(false)}
          onOpenWallet={() => {
            setShowCreator(false);
            setShowWallet(true);
          }}
        />
      ) : null}

      {showReplay ? (
        <ReplayPlayer
          snapshots={replaySnapshots}
          isExporting={isExportingTimelapse}
          inkOnly={inkOnly}
          seasonalPrompt={seasonalEvent ? roomPrompt : null}
          shareReadyKind={preparedShare?.kind || null}
          onSharePrepared={sharePreparedTimelapse}
          onClose={() => {
            shareAbortRef.current?.abort();
            setPreparedShare(null);
            setShowReplay(false);
          }}
          onRemixFromHere={remixFromSnapshot}
          onShareTimelapse={shareTimelapse}
          onExportTimelapse={exportTimelapse}
          onSaveTimelapse={saveTimelapseToSpace}
        />
      ) : null}

      {/* The account panel renders LAST so the export gate's sign-in UX is
          always reachable above whichever modal (replay player, paint space…)
          the export was attempted from, all modals share z-index 200, so DOM
          order decides stacking. */}
      {showAccount ? (
        <AccountPanel
          onClose={() => setShowAccount(false)}
          onDeleted={() => {
            // All local stores were wiped, reload so every in-memory locker
            // (draft, gallery, paint space, economy, AI) starts from empty.
            window.setTimeout(() => window.location.reload(), 2500);
          }}
        />
      ) : null}

      {showAiAssist ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setShowAiAssist(false)}>
          <section
            className="studio-modal ai-assist-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-assist-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title-row">
              <h2 id="ai-assist-title">AI Assist</h2>
              <button type="button" onClick={() => setShowAiAssist(false)}>
                Close
              </button>
            </div>
            <AiAssistPanel
              consent={aiConsent}
              onConsent={handleAiConsent}
              onRevoke={handleAiRevoke}
              onApplyPalette={handleApplyAiPalette}
              onApplyBrushRecipe={handleApplyAiBrushRecipe}
              onUsePrompt={handleUseAiPrompt}
            />
          </section>
        </div>
      ) : null}

      {paintBuddy.panelOpen ? <PaintBuddyPanel buddy={paintBuddy} /> : null}

      {showBrushStudio ? (
        <BrushStudio
          color={selectedColor}
          savedBrushes={savedBrushAssets}
          onClose={() => setShowBrushStudio(false)}
          onSaveRecipe={handleSaveBrushRecipe}
          onSaveImportedBrushes={handleSaveImportedBrushes}
          onApplyRecipe={handleApplyBrushRecipe}
        />
      ) : null}
    </main>
  );
}
