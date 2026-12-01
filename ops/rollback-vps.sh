#!/bin/bash
# Roll the Drawesome app on the VPS back to an image that is already there.
#
# usage:
#   ops/rollback-vps.sh --list     the app images on the VPS, the running one, the release log
#   ops/rollback-vps.sh <tag>      e.g. ops/rollback-vps.sh pre-r4-20261130T053938Z   (or: rollback)
#
# It tags the running image as happypaint-app:pre-rollback-<stamp> (so you can roll forward
# again), takes a data snapshot, points :latest at <tag> and recreates the app container. Data
# folders are never touched: a code rollback never restores old data.
#
# Refused: any image built before 2026-11-29 00:00 UTC. Wetfix B2 went live 2026-11-29 08:27 UTC;
# older images do not have it (and paint mixing deploy A is older still). To undo those looks,
# ship a new commit instead (RUNNING.md, "Roll back the app").
# Settings: DRAWESOME_VPS (default deploy@2.24.121.228). Runbook: docs/OPS.md.
set -euo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/common.sh
. "$OPS_DIR/lib/common.sh"

FLOOR=2026-11-29T00:00:00Z

usage() { sed -n '2,/^# Settings/p' "$0" | sed 's/^# \{0,1\}//'; }

[ $# -eq 1 ] || { usage >&2; exit 2; }
case "$1" in
  -h|--help) usage; exit 0 ;;
  --list)
    vps_open
    vps bash -s -- "$DRAWESOME_DIR" <<'REMOTE_SCRIPT'
set -euo pipefail
cd "$1"
CID=$(docker compose ps -q app)
if [ -n "$CID" ]; then
  CUR=$(docker inspect "$CID" --format '{{.Image}}')
  echo "running: ${CUR#sha256:}"
fi
echo "app images on the VPS (newest first):"
docker image ls happypaint-app --format '  {{.Tag}}\t{{.ID}}\t{{.CreatedAt}}'
echo "release log (last 10):"
tail -n 10 releases/log 2>/dev/null | sed 's/^/  /' || echo "  (none yet)"
REMOTE_SCRIPT
    exit 0 ;;
  -*) die "unknown option $1 (see --help)" ;;
esac

TAG=$1
case "$TAG" in
  *[!A-Za-z0-9._-]*|latest) die "not a usable tag: $TAG" ;;
esac
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

vps_open
say "== roll back to happypaint-app:$TAG on $DRAWESOME_VPS"
rc=0
vps bash -s -- "$DRAWESOME_DIR" "$TAG" "$STAMP" "$FLOOR" <<'REMOTE_SCRIPT' || rc=$?
set -euo pipefail
D=$1; TAG=$2; STAMP=$3; FLOOR=$4
cd "$D"
if ! docker image inspect "happypaint-app:$TAG" >/dev/null 2>&1; then
  echo "no image happypaint-app:$TAG on the VPS (see ops/rollback-vps.sh --list)"; exit 3
fi
CREATED=$(docker image inspect -f '{{.Created}}' "happypaint-app:$TAG")
# Created may carry the build machine's UTC offset, so compare as epoch seconds (GNU date on the VPS).
CREATED_S=$(date -d "$CREATED" +%s) || { echo "cannot read the build time of happypaint-app:$TAG ($CREATED)"; exit 4; }
FLOOR_S=$(date -d "$FLOOR" +%s)
if [ "$CREATED_S" -lt "$FLOOR_S" ]; then
  echo "REFUSED: happypaint-app:$TAG was built $(date -u -d "@$CREATED_S" +%FT%TZ), before $FLOOR (before wetfix B2). Ship a new commit instead."
  exit 4
fi
TARGET=$(docker image inspect -f '{{.Id}}' "happypaint-app:$TAG")
CID=$(docker compose ps -q app)
[ -n "$CID" ] || { echo "no running app container; refusing"; exit 1; }
CUR=$(docker inspect "$CID" --format '{{.Image}}')
if [ "$CUR" = "$TARGET" ]; then echo "   happypaint-app:$TAG is already running; nothing to do"; exit 10; fi
docker image tag "$CUR" "happypaint-app:pre-rollback-$STAMP"
echo "   the image that was running is now happypaint-app:pre-rollback-$STAMP = ${CUR#sha256:}"
sudo -n /usr/local/bin/drawesome-snapshot
echo "   snapshot: $(ls -1t backups | head -n 1)"
docker image tag "happypaint-app:$TAG" happypaint-app:latest
docker compose up -d --no-deps --no-build --wait --wait-timeout 90 app 2>&1 | tail -n 3
mkdir -p releases
printf '%s rollback-to %s prev=%s\n' "$STAMP" "$TAG" "$CUR" >> releases/log
docker ps --filter name=drawesome-app --format '   {{.Names}} {{.Image}} {{.Status}}'
curl -fsS -o /dev/null -w '   VPS /healthz %{http_code}\n' http://127.0.0.1:8787/healthz
REMOTE_SCRIPT
case "$rc" in
  0) ;;
  10) exit 0 ;;
  *) die "the rollback stopped (exit $rc, see above)" ;;
esac

vps_close
say "== public checks"
"$OPS_DIR/live-check.sh" health || die "the public check failed after the rollback; look at the app logs (docs/OPS.md)"
say "== rolled back to $TAG. To go forward again: ops/rollback-vps.sh pre-rollback-$STAMP"
say "   The compose file was not changed; earlier copies are in $DRAWESOME_DIR/releases/ on the VPS."
