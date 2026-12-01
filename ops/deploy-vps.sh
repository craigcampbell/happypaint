#!/bin/bash
# Deploy one commit to the Drawesome VPS.
#
# It builds the app image on THIS machine (always linux/amd64, so an Apple silicon Mac works too)
# from a git archive of the commit, ships it with docker save | ssh docker load, tags the running
# image as a rollback point on the VPS, takes a data snapshot, swaps the app container and checks
# health. The VPS never builds anything and its .env never leaves it: only its public VITE_* lines
# are read, as build values (they end up in the browser bundle anyway).
#
# usage:
#   ops/deploy-vps.sh <commit> <label>          e.g. ops/deploy-vps.sh main r5
#   ops/deploy-vps.sh --build-only <commit>     build and check the image only: no ssh, nothing shipped
#
# The rollback point is happypaint-app:pre-<label>-<UTC stamp>; undo with ops/rollback-vps.sh <that tag>.
# Settings: DRAWESOME_VPS (default deploy@2.24.121.228), DRAWESOME_PUBLIC_URL (default https://drawesome.art).
# Runbook: docs/OPS.md.
set -euo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/common.sh
. "$OPS_DIR/lib/common.sh"

usage() {
  sed -n '2,/^# Runbook/p' "$0" | sed 's/^# \{0,1\}//'
}

BUILD_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --build-only) BUILD_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    -*) die "unknown option $1 (see --help)" ;;
    *) break ;;
  esac
done
if [ $# -lt 1 ] || [ $# -gt 2 ]; then usage >&2; exit 2; fi
REV=$1
LABEL=${2:-}
if [ "$BUILD_ONLY" = 0 ] && [ -z "$LABEL" ]; then die "a release label is needed, e.g. r5"; fi
case "$LABEL" in
  *[!A-Za-z0-9._-]*) die "the label may only use letters, digits, dot, dash and underscore" ;;
esac
[ ${#LABEL} -le 40 ] || die "keep the label short (40 characters or fewer)"

REPO=$(git -C "$OPS_DIR/.." rev-parse --show-toplevel)
FULL=$(git -C "$REPO" rev-parse --verify --quiet "$REV^{commit}") || die "no such commit: $REV"
SHA=$(git -C "$REPO" rev-parse --short "$FULL")
IMAGE=happypaint-app:$SHA
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
D=$DRAWESOME_DIR

command -v docker >/dev/null || die "docker is not installed"
docker info >/dev/null 2>&1 || die "the Docker daemon is not running (start Docker Desktop)"
docker buildx version >/dev/null 2>&1 || die "docker buildx is missing (Docker Desktop includes it)"
if ! git -C "$REPO" merge-base --is-ancestor "$FULL" main 2>/dev/null; then
  say "note: $SHA is not on this checkout's main branch"
fi

# ---- build values -------------------------------------------------------------------
# Compose's default for the public PocketBase URL (docker-compose.yml, app.build.args). A plain
# buildx build does not read compose, so set it here; a VITE_PB_URL line on the VPS overrides it.
BUILD_ARGS=()
NAMES=""
VITE_LINES=""
if [ "$BUILD_ONLY" = 0 ]; then
  vps_open
  say "== connected to $DRAWESOME_VPS"
  # Only VITE_* lines (public, baked into the browser bundle). Nothing else is read from the .env.
  VITE_LINES=$(vps "grep -E '^VITE_[A-Z0-9_]+=' '$D/.env' || true")
fi
HAVE_PB_URL=0
while IFS= read -r line; do
  line=${line%$'\r'}
  [ -n "$line" ] || continue
  name=${line%%=*}
  case "$name" in VITE_*) ;; *) continue ;; esac
  case "$name" in *[!A-Z0-9_]*) continue ;; esac
  value=$(strip_quotes "${line#*=}")
  BUILD_ARGS+=(--build-arg "$name=$value")
  NAMES="$NAMES $name"
  [ "$name" != VITE_PB_URL ] || HAVE_PB_URL=1
done <<EOF
$VITE_LINES
EOF
if [ "$HAVE_PB_URL" = 0 ]; then
  BUILD_ARGS+=(--build-arg "VITE_PB_URL=https://pb.drawesome.art")
  NAMES="$NAMES VITE_PB_URL(compose default)"
fi

# ---- build --------------------------------------------------------------------------
TROOT=$(ops_tmp_root)
BUILD_DIR=$(mktemp -d "$TROOT/drawesome-build.XXXXXX") || die "mktemp failed"
ops_cleanup_add "$BUILD_DIR"
CTX=$BUILD_DIR/context
LOG=$BUILD_DIR/build.log
mkdir "$CTX"
git -C "$REPO" archive --format=tar "$FULL" | tar -xf - -C "$CTX"

say "== build $IMAGE for linux/amd64 with build values:${NAMES:- none}"
t0=$(date +%s)
# --provenance=false keeps it a plain single-platform image, so docker save/load moves exactly one.
if ! docker buildx build --platform linux/amd64 --target default --load --provenance=false \
    --progress=plain --label "org.opencontainers.image.revision=$FULL" \
    ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"} \
    -t "$IMAGE" "$CTX" >"$LOG" 2>&1; then
  tail -n 40 "$LOG" >&2
  die "the image build failed"
fi
say "   built in $(( $(date +%s) - t0 ))s"

# The image must be for the VPS's CPU and must carry this commit.
ARCH=$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$IMAGE")
[ "$ARCH" = linux/amd64 ] || die "the image is $ARCH, expected linux/amd64"
GOT=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE")
[ "$GOT" = "$FULL" ] || die "the image's revision label is '$GOT', expected $FULL"
# It must start: the bundle is there and server.js parses (runs under emulation on an arm64 Mac).
docker run --rm --network none --platform linux/amd64 --entrypoint /bin/sh "$IMAGE" \
  -c 'test -s dist/index.html && node --check server.js' \
  || die "the image did not pass its start check (dist/index.html, node --check server.js)"
SIZE=$(docker image inspect -f '{{.Size}}' "$IMAGE")
say "   $IMAGE $ARCH, $(( SIZE / 1048576 )) MB, revision $FULL"

if [ "$BUILD_ONLY" = 1 ]; then
  say "== build only: nothing was shipped and the VPS was not contacted."
  say "   The image used the Dockerfile and compose defaults for VITE_*; a real deploy uses the VPS's VITE_* lines."
  say "   Remove it with: docker image rm $IMAGE"
  exit 0
fi

# ---- guards that need the VPS -------------------------------------------------------
# When the AI chat check is on in production (its key is set and it is not switched off), the
# commit's Privacy page must say chat goes to an AI service. grep -q only: no value is read out.
AI=$(vps "cd '$D' && if grep -q '^CHAT_CHECK_OPENROUTER_API_KEY=..*' .env && ! grep -q '^CHAT_CHECK_ENABLED=false' .env; then echo on; else echo off; fi")
case "$AI" in
  on)
    git -C "$REPO" show "$FULL:src/components/PrivacyPage.jsx" | grep -q 'including an AI service' \
      || die "the AI chat check is on in production but $SHA's Privacy page lacks the 'including an AI service' wording" ;;
  off) ;;
  *) die "could not read the chat check state on the VPS" ;;
esac

# ---- ship ---------------------------------------------------------------------------
say "== ship $IMAGE"
docker save "$IMAGE" | gzip -1 | vps 'gunzip | docker load' | tail -n 1
REMOTE=$(vps "docker image inspect -f '{{.Os}}/{{.Architecture}} {{index .Config.Labels \"org.opencontainers.image.revision\"}}' '$IMAGE'")
[ "$REMOTE" = "linux/amd64 $FULL" ] || die "the VPS copy of $IMAGE does not match (got: $REMOTE)"

# The commit's compose file (it carries new settings through to the app). Check it parses with the
# VPS's .env and override before it replaces the old one; keep the old one in releases/.
vps "cat > '$D/docker-compose.yml.new'" < "$CTX/docker-compose.yml"
vps "cd '$D' && docker compose -f docker-compose.yml.new -f docker-compose.override.yml config -q \
  && mkdir -p releases && cp docker-compose.yml 'releases/docker-compose.yml.pre-$LABEL-$STAMP' \
  && mv docker-compose.yml.new docker-compose.yml" \
  || { vps "rm -f '$D/docker-compose.yml.new'" || true; die "the new docker-compose.yml did not validate on the VPS; the running app and its compose file were not changed"; }

# ---- swap ---------------------------------------------------------------------------
say "== swap the app container"
if ! vps bash -s -- "$D" "$LABEL" "$STAMP" "$SHA" <<'REMOTE_SCRIPT'
set -euo pipefail
D=$1; LABEL=$2; STAMP=$3; SHA=$4
cd "$D"
CID=$(docker compose ps -q app)
[ -n "$CID" ] || { echo "no running app container; refusing to swap"; exit 1; }
CUR=$(docker inspect "$CID" --format '{{.Image}}')
docker image tag "$CUR" happypaint-app:rollback
docker image tag "$CUR" "happypaint-app:pre-$LABEL-$STAMP"
echo "   rollback point: happypaint-app:pre-$LABEL-$STAMP (also :rollback) = ${CUR#sha256:}"
sudo -n /usr/local/bin/drawesome-snapshot
echo "   snapshot: $(ls -1t backups | head -n 1)"
docker image tag "happypaint-app:$SHA" happypaint-app:latest
docker compose up -d --no-deps --no-build --wait --wait-timeout 90 app 2>&1 | tail -n 3
printf '%s deploy %s %s prev=%s\n' "$STAMP" "$SHA" "$LABEL" "$CUR" >> releases/log
docker ps --filter name=drawesome-app --format '   {{.Names}} {{.Image}} {{.Status}}'
curl -fsS -o /dev/null -w '   VPS /healthz %{http_code}\n' http://127.0.0.1:8787/healthz
REMOTE_SCRIPT
then
  say "THE SWAP STOPPED (see above). If it got as far as 'rollback point', roll back with:"
  say "  ops/rollback-vps.sh pre-$LABEL-$STAMP"
  exit 1
fi

vps_close
say "== public checks"
if ! "$OPS_DIR/live-check.sh" health; then
  say "PUBLIC CHECK FAILED. Roll back with: ops/rollback-vps.sh pre-$LABEL-$STAMP"
  exit 1
fi
say "== deployed $SHA ($LABEL). Rollback point: happypaint-app:pre-$LABEL-$STAMP"
say "   Next: ops/live-check.sh (pages and errors), and ops/live-check.sh bots for the paint bots."
