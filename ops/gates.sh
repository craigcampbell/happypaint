#!/bin/bash
# Release gates: run named suites of checks against a checkout, the way production runs
# (strict chat filters on, no accounts, no paid keys). Steps keep going after a failure;
# the summary and one log per step land in a temp folder that is printed at the end.
#
# usage: ops/gates.sh --list
#        ops/gates.sh [--dir CHECKOUT] [--logs DIR] [--install] SUITE|STEP ...
#   suites: quick   check, lint, build, unit (a few minutes)
#           advent  quick + the advent, gift, holiday, snow, ads, poster and site checks (about 2 hours)
#           full    every step (several hours)
#   steps:  any step name from --list, e.g.  ops/gates.sh lint build advent-ui
#   --dir     the checkout to test (default: the one this script is in). It must not hold a .env.
#   --logs    where logs go (default: a new temp folder)
#   --install run npm ci in the checkout first
#
# Needs node 22+ (node --version), npm, and for the browser steps Google Chrome or Playwright's
# browser (npx playwright install chromium). Env passed through: BASE_REV (pen-verify --base),
# OLD_DIST (fill-share's old bundle), CHROME. Runbook: docs/OPS.md.
set -uo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/common.sh
. "$OPS_DIR/lib/common.sh"

usage() { sed -n '2,/Runbook: docs/p' "$0" | sed 's/^# \{0,1\}//'; }

SUITE_QUICK="check lint build unit"
SUITE_ADVENT="$SUITE_QUICK advent-int gift-int no-inktober advent-ui snow ads holiday-ui poster poster-holiday site-ui"
SUITE_FULL="$SUITE_QUICK golden-ops checkpoint-worker test-buddy test-family test-credits connect-int fill-int
  site-int events-int shapes-int room-bots messy-bots bot-text fidelity cold-raster creative-five chat-int
  brush-parity pen-units advent-int gift-int email-int sketchbook-int wipe-lists seo history-perf shutdown
  site-ui events-ui event-drawing messy-ui touch spectator catchup doc-aspect view-shapes rename fill-share
  buddy-ui chat-ui inbox-ui gift-ui email-ui sketchbook-ui no-inktober advent-ui snow ads holiday-ui
  poster poster-holiday pen-verify"

suite_steps() {
  case "$1" in
    quick) echo "$SUITE_QUICK" ;;
    advent) echo "$SUITE_ADVENT" ;;
    full) echo "$SUITE_FULL" ;;
    *) return 1 ;;
  esac
}
is_step() {
  local s
  for s in $SUITE_FULL install; do [ "$s" = "$1" ] && return 0; done
  return 1
}

# Run (or, with DRY=1, print) one command.
DRY=0
x() { if [ "$DRY" = 1 ]; then printf '%s\n' "$*"; else "$@"; fi; }

UNIT_EXTRA="test/community-events.mjs scripts/device-ownership-client.test.mjs src/utils/penPath.test.mjs src/utils/sharedOpLog.test.mjs"
unit_files() {
  local f
  for f in test/*.test.mjs; do
    case "$f" in *checkpoint-worker*|*featured-rooms*|*admin-remembered-auth*|*featured-source-erasure*) ;; *) printf '%s\n' "$f" ;; esac
  done
}

run_named() {
  case "$1" in
    install) x npm ci ;;
    check) x node --check server.js ;;
    lint) x npm run lint ;;
    build) x npm run build ;;
    unit)
      if [ "$DRY" = 1 ]; then
        echo "node --experimental-vm-modules --test test/*.test.mjs (minus checkpoint-worker, featured-rooms, admin-remembered-auth, featured-source-erasure) $UNIT_EXTRA"
      else
        local files=() f
        while IFS= read -r f; do files+=("$f"); done < <(unit_files)
        # shellcheck disable=SC2086 # UNIT_EXTRA is a fixed list of plain paths
        node --experimental-vm-modules --test ${files[@]+"${files[@]}"} $UNIT_EXTRA
      fi ;;
    golden-ops) x node scripts/lab/make-golden-ops.mjs --check ;;
    checkpoint-worker) x node --test test/checkpoint-worker.test.mjs ;;
    test-buddy) x npm run test:buddy ;;
    test-family) x npm run test:family ;;
    test-credits) x npm run test:credits ;;
    connect-int) x node --test test/connect.integration.mjs ;;
    fill-int) x node --test test/fill-op.integration.mjs test/fill-deps.integration.mjs test/fill-round2.integration.mjs test/fill-round3.integration.mjs test/fill-round4.integration.mjs test/fill-load.integration.mjs ;;
    site-int) x node --test --test-concurrency=1 test/boards.integration.mjs test/recent-rooms.integration.mjs ;;
    events-int) x node --test --test-concurrency=1 test/events.integration.mjs test/planned-events.integration.mjs ;;
    shapes-int) x node --test test/shape-symmetry.integration.mjs test/guest-host-handover.integration.mjs ;;
    room-bots) x node --test test/room-bots.integration.mjs ;;
    messy-bots) x node --test test/messy-bots.integration.mjs ;;
    bot-text) x node --test test/bot-canvas-text.integration.mjs ;;
    fidelity) x node --test test/room-fidelity-phase1.integration.mjs ;;
    cold-raster) x node --test test/room-cold-raster.integration.mjs ;;
    creative-five) x node --test test/creative-five.integration.mjs ;;
    chat-int) x node --test --test-concurrency=1 test/chat-gate.integration.mjs test/chat-check.integration.mjs test/inbox.integration.mjs ;;
    brush-parity) x node --test test/brushmix-parity.integration.mjs test/news-data.test.mjs test/wet-wash.test.mjs ;;
    pen-units) x node --test src/utils/penPath.test.mjs src/utils/penEdit.test.mjs test/pen-path-parity.test.mjs test/input-prefs.test.mjs test/account-wipe-lists.test.mjs ;;
    advent-int) x node --test --test-concurrency=1 test/advent.integration.mjs ;;
    gift-int) x node --test --test-concurrency=1 test/gift.integration.mjs ;;
    email-int) x env EMAIL_TEST_PORT_BASE=9612 node --test test/email.integration.mjs ;;
    sketchbook-int) x node --test --test-concurrency=1 test/october-sketchbooks.integration.mjs test/my-sketchbook.integration.mjs ;;
    wipe-lists) x node scripts/wipe-lists-verify.mjs ;;
    seo) x env SEO_VERIFY_PORT=9451 node scripts/seo-verify.mjs ;;
    history-perf) x node scripts/history-perf-verify.mjs ;;
    shutdown) x node scripts/shutdown-verify.mjs ;;
    site-ui) x node scripts/site-ui-verify.mjs ;;
    events-ui) x node scripts/events-ui-verify.mjs ;;
    event-drawing) x node scripts/event-drawing-ui-verify.mjs ;;
    messy-ui) x node --test test/messy-bots-ui.integration.mjs ;;
    touch) x node scripts/touch-gestures-verify.mjs ;;
    spectator) x node scripts/spectator-crop-verify.mjs ;;
    catchup) x node scripts/catchup-repaint-verify.mjs ;;
    doc-aspect) x node scripts/doc-aspect-verify.mjs ;;
    view-shapes) x node scripts/view-and-shapes-verify.mjs ;;
    rename) x node scripts/rename-rejected-verify.mjs ;;
    fill-share) x node scripts/fill-share-verify.mjs ;;
    buddy-ui) x node scripts/buddy-ui-verify.mjs ;;
    chat-ui) x node scripts/chat-check-ui-verify.mjs ;;
    inbox-ui) x node scripts/inbox-ui-verify.mjs ;;
    gift-ui) x node scripts/gift-ui-verify.mjs ;;
    email-ui) x env EMAIL_UI_PORT_BASE=9622 node scripts/email-ui-verify.mjs ;;
    sketchbook-ui) x node scripts/my-sketchbook-ui-verify.mjs ;;
    no-inktober) x node scripts/no-inktober-verify.mjs ;;
    advent-ui) x node scripts/advent-ui-verify.mjs --out "$SHOTS/advent-ui" ;;
    snow) x node scripts/advent-snow-verify.mjs --out "$SHOTS/snow" ;;
    ads) x node scripts/advent-ads-verify.mjs ;;
    holiday-ui) x node scripts/holiday-ui-verify.mjs --out "$SHOTS/holiday" ;;
    poster) x env SHOTS="$SHOTS/poster" node scripts/poster-verify.mjs ;;
    poster-holiday) x env SHOTS="$SHOTS/poster-holiday" HOLIDAY=1 node scripts/poster-verify.mjs ;;
    pen-verify)
      if [ -n "${BASE_REV:-}" ]; then x node scripts/pen-path-verify.mjs "--base=$BASE_REV"
      else x node scripts/pen-path-verify.mjs; fi ;;
    *) echo "unknown step $1"; return 2 ;;
  esac
}

# ---- arguments ------------------------------------------------------------------------
DIR=""
LOGS=""
INSTALL=0
LIST=0
WANT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --list) LIST=1; shift ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; DIR=$2; shift 2 ;;
    --logs) [ $# -ge 2 ] || die "--logs needs a value"; LOGS=$2; shift 2 ;;
    --install) INSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) die "unknown option $1 (see --help)" ;;
    *)
      if steps=$(suite_steps "$1"); then WANT="$WANT $steps"
      else is_step "$1" || die "no suite or step called $1 (see --list)"; WANT="$WANT $1"; fi
      shift ;;
  esac
done

if [ "$LIST" = 1 ]; then
  # shellcheck disable=SC2016 # printed literally in the step list
  SHOTS='$LOGS/shots'
  DRY=1
  SEEN=""
  for s in quick advent full; do
    printf '%s:' "$s"; for st in $(suite_steps "$s"); do printf ' %s' "$st"; done; echo
  done
  echo
  echo "steps:"
  for st in install $SUITE_FULL; do
    case " $SEEN " in *" $st "*) continue ;; esac
    SEEN="$SEEN $st"
    printf '  %-17s %s\n' "$st" "$(run_named "$st")"
  done
  exit 0
fi
[ -n "$WANT" ] || { usage >&2; exit 2; }

# Order: install first, then the requested steps once each, in the order asked.
STEPS=""
[ "$INSTALL" = 0 ] || STEPS=" install"
for st in $WANT; do
  case "$STEPS " in *" $st "*) ;; *) STEPS="$STEPS $st" ;; esac
done

# ---- the checkout ---------------------------------------------------------------------
[ -n "$DIR" ] || DIR=$(cd "$OPS_DIR/.." && pwd)
DIR=$(cd "$DIR" 2>/dev/null && pwd) || die "no such folder: $DIR"
if [ ! -f "$DIR/package.json" ] || [ ! -f "$DIR/server.js" ]; then die "$DIR is not a Drawesome checkout"; fi
# server.js reads a .env in its folder; a real one would put production keys into the tests.
[ ! -e "$DIR/.env" ] || die "$DIR has a .env file. Run the gates in a checkout without one (git worktree add ...)."
if [ "$INSTALL" = 0 ] && [ ! -d "$DIR/node_modules" ]; then die "$DIR has no node_modules: add --install (npm ci)"; fi

command -v node >/dev/null || die "node is not installed"
command -v npm >/dev/null || die "npm is not installed"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] 2>/dev/null || die "node $(node --version) is too old: use node 22 or newer (e.g. nvm use 22)"

# ---- the environment production runs, minus every key ---------------------------------
# Set to empty (not unset): server.js fills only unset names from a .env, so empty always wins.
export PB_URL='' POCKETBASE_URL='' AI_COLORING_ENABLED='' OPENROUTER_API_KEY='' STRIPE_SECRET_KEY=''
export STRIPE_CHECKOUT_ENABLED='' ECONOMY_DROP_PURCHASES_ENABLED='' AI_BUDDY_ENABLED=''
export FRIEND_MESSAGES_ENABLED='' SOCIAL_HANDLES_ENABLED=''
export CHAT_GATE_ENABLED=true CHAT_CHECK_OPENROUTER_API_KEY='' CHAT_CHECK_ENABLED=''
export RESEND_API_KEY='' EMAIL_ENABLED='' GIFT_CODE_KEY='' GIFT_CODE_KEY_PREVIOUS=''
export SKETCHBOOK_CHECK_OPENROUTER_API_KEY='' STRIPE_WEBHOOK_SECRET='' MOD_ALERT_WEBHOOK_URL='' TUNNEL_TOKEN=''
# Chrome refuses long socket paths ("Socket path too long"), and macOS's TMPDIR is long.
GATE_TMP=$(mktemp -d /tmp/dwg.XXXXXX) || die "mktemp failed"
ops_cleanup_add "$GATE_TMP"
export TMPDIR=$GATE_TMP
# The browser steps default to /usr/bin/google-chrome; on a Mac point them at Chrome.app if it is there.
if [ ! -x /usr/bin/google-chrome ] && [ -z "${CHROME:-}" ]; then
  MAC_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  if [ -x "$MAC_CHROME" ]; then
    export CHROME="$MAC_CHROME"
    export CHROME_PATH="${CHROME_PATH:-$MAC_CHROME}" CHECKPOINT_CHROME_PATH="${CHECKPOINT_CHROME_PATH:-$MAC_CHROME}"
  else
    say "note: no Google Chrome found; steps that launch Chrome directly will fail (set CHROME=/path/to/chrome)"
  fi
fi

if [ -z "$LOGS" ]; then LOGS=$(mktemp -d "/tmp/drawesome-gates.XXXXXX") || die "mktemp failed"; fi
mkdir -p "$LOGS" || die "cannot make $LOGS"
LOGS=$(cd "$LOGS" && pwd)
SHOTS=$LOGS/shots
mkdir -p "$SHOTS"
: > "$LOGS/SUMMARY"

REV=$(git -C "$DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)
DIRTY=$(git -C "$DIR" status --porcelain --untracked-files=no 2>/dev/null | head -n 1)
say "== gates on $DIR at $REV${DIRTY:+ (with uncommitted changes)}, node $(node --version)"
say "   steps:$STEPS"
say "   logs: $LOGS"

FAILS=0
for st in $STEPS; do
  t0=$(date +%s)
  ( cd "$DIR" && run_named "$st" ) > "$LOGS/$st.log" 2>&1
  rc=$?
  secs=$(( $(date +%s) - t0 ))
  if [ "$rc" = 0 ]; then result=PASS; else result="FAIL(exit $rc)"; FAILS=$((FAILS + 1)); fi
  printf '%-17s %-13s %5ss  %s\n' "$st" "$result" "$secs" "$(date -u +%H:%M)Z" | tee -a "$LOGS/SUMMARY"
done

say "== $FAILS failed. Summary: $LOGS/SUMMARY (one log per step next to it)"
[ "$FAILS" = 0 ]
