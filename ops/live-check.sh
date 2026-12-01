#!/bin/bash
# After-deploy smoke tests against the live site (or any base URL).
#
# usage: ops/live-check.sh [--url URL] [--out DIR] [CHECK ...]
#   checks:  health   curl only: / and /healthz answer 200, the page's script and style files load
#            errors   the main public pages load at phone width with no JavaScript errors
#            pages    the homepage poster (screenshot saved), a few pages, the service worker version
#            bots     paint bots in one fresh unlisted practice room (never a community room)
#   default: health errors pages.   all = health errors pages bots
#
# Everything except "bots" only reads. errors, pages and bots need node 22+ and the repo's
# node_modules (npm ci) with Playwright's browser (npx playwright install chromium).
# Settings: DRAWESOME_PUBLIC_URL (default https://drawesome.art). Runbook: docs/OPS.md.
set -uo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/common.sh
. "$OPS_DIR/lib/common.sh"

usage() { sed -n '2,/^# Settings/p' "$0" | sed 's/^# \{0,1\}//'; }

URL=$DRAWESOME_PUBLIC_URL
OUT=""
CHECKS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --url) [ $# -ge 2 ] || die "--url needs a value"; URL=${2%/}; shift 2 ;;
    --out) [ $# -ge 2 ] || die "--out needs a value"; OUT=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    all) CHECKS="$CHECKS health errors pages bots"; shift ;;
    health|errors|pages|bots) CHECKS="$CHECKS $1"; shift ;;
    *) die "unknown check or option: $1 (see --help)" ;;
  esac
done
[ -n "$CHECKS" ] || CHECKS="health errors pages"
case "$URL" in http://*|https://*) ;; *) die "--url must start with http:// or https://" ;; esac

FAILED=""
pass() { say "PASS $*"; }
fail() { say "FAIL $*"; FAILED="$FAILED $CURRENT"; }

check_health() {
  local tmp code html js css
  tmp=$(mktemp -d "$(ops_tmp_root)/drawesome-live.XXXXXX") || die "mktemp failed"
  ops_cleanup_add "$tmp"
  code=$(curl -sS -o "$tmp/index.html" -w '%{http_code}' --max-time 20 "$URL/") || code=000
  if [ "$code" = 200 ]; then pass "/ $code"; else fail "/ answered $code"; fi
  # A short bounded retry: right after a swap the tunnel can take a few seconds.
  local i
  for i in 1 2 3 4 5 6; do
    code=$(curl -sS -o "$tmp/healthz.json" -w '%{http_code}' --max-time 10 "$URL/healthz") || code=000
    [ "$code" = 200 ] && break
    [ "$i" = 6 ] || sleep 5
  done
  if [ "$code" = 200 ] && grep -q '"ok":true' "$tmp/healthz.json"; then
    pass "/healthz $code $(tr -d '\n' < "$tmp/healthz.json" | cut -c1-160)"
  else
    fail "/healthz answered $code"
  fi
  html=$(cat "$tmp/index.html" 2>/dev/null || true)
  js=$(printf '%s' "$html" | grep -o '/assets/[A-Za-z0-9._-]*\.js' | head -n 1 || true)
  css=$(printf '%s' "$html" | grep -o '/assets/[A-Za-z0-9._-]*\.css' | head -n 1 || true)
  if [ -n "$js" ]; then
    code=$(curl -sS -o /dev/null -w '%{http_code} %{content_type}' --max-time 20 "$URL$js") || code=000
    case "$code" in "200 "*javascript*) pass "$js $code" ;; *) fail "$js answered $code" ;; esac
  else
    fail "no /assets/*.js named in the homepage"
  fi
  if [ -n "$css" ]; then
    code=$(curl -sS -o /dev/null -w '%{http_code} %{content_type}' --max-time 20 "$URL$css") || code=000
    case "$code" in "200 "*css*) pass "$css $code" ;; *) fail "$css answered $code" ;; esac
  fi
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$URL/sw.js") || code=000
  if [ "$code" = 200 ]; then pass "/sw.js $code"; else fail "/sw.js answered $code"; fi
}

need_node() {
  command -v node >/dev/null || die "node is not installed (node 22+ is needed for $CURRENT)"
  [ -d "$OPS_DIR/../node_modules/playwright" ] || die "run npm ci in the repo first (Playwright is needed for $CURRENT)"
}

run_node_check() {
  need_node
  if node "$@"; then pass "$CURRENT"; else fail "$CURRENT"; fi
}

say "== live checks against $URL:$CHECKS"
for CURRENT in $CHECKS; do
  say "-- $CURRENT"
  case "$CURRENT" in
    health) check_health ;;
    errors) run_node_check "$OPS_DIR/checks/live-errors.mjs" "$URL" ;;
    pages)
      if [ -z "$OUT" ]; then
        OUT=$(mktemp -d "$(ops_tmp_root)/drawesome-live-pages.XXXXXX") || die "mktemp failed"
      fi
      run_node_check "$OPS_DIR/checks/live-pages.mjs" "$URL" "$OUT" ;;
    bots) run_node_check "$OPS_DIR/checks/live-bots.mjs" "$URL" ;;
  esac
done

if [ -n "$FAILED" ]; then
  say "== FAILED:$FAILED"
  exit 1
fi
say "== all live checks passed"
