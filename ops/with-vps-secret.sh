#!/bin/bash
# Run one command with one production key in its environment, read from the VPS .env over ssh.
# The value is never printed, logged, written to disk or put on a command line.
#
# usage: ops/with-vps-secret.sh NAME -- command [args...]
#   e.g. ops/with-vps-secret.sh CHAT_CHECK_OPENROUTER_API_KEY -- node scripts/chat-check-eval.mjs --dry-run
#
# Only these names are allowed: OPENROUTER_API_KEY, CHAT_CHECK_OPENROUTER_API_KEY, STRIPE_SECRET_KEY.
# With one OpenRouter key set, the other is set empty, so a tool can never borrow the wrong key.
# Paid runs (evals, bake-offs, Stripe calls) go through this script only. Do not run env/printenv/set
# under it, and do not hand the key to a command that echoes its environment.
# Settings: DRAWESOME_VPS (default deploy@2.24.121.228). Runbook: docs/OPS.md.
set +x
set -euo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/common.sh
. "$OPS_DIR/lib/common.sh"

usage() { sed -n '2,/^# Settings/p' "$0" | sed 's/^# \{0,1\}//'; }

case "${1:-}" in -h|--help) usage; exit 0 ;; esac
if [ $# -lt 3 ] || [ "$2" != "--" ]; then usage >&2; exit 2; fi
NAME=$1
shift 2
case "$NAME" in
  OPENROUTER_API_KEY|CHAT_CHECK_OPENROUTER_API_KEY|STRIPE_SECRET_KEY) ;;
  *) die "refusing $NAME: only OPENROUTER_API_KEY, CHAT_CHECK_OPENROUTER_API_KEY and STRIPE_SECRET_KEY may be taken from the VPS" ;;
esac
command -v "$1" >/dev/null 2>&1 || die "command not found: $1"

vps_open
# The last NAME= line wins, as in compose. The value travels only over ssh into this variable.
SECRET_VALUE=$(vps "sed -n 's/^$NAME=//p' '$DRAWESOME_DIR/.env' | tail -n 1")
vps_close
SECRET_VALUE=${SECRET_VALUE%$'\r'}
SECRET_VALUE=$(strip_quotes "$SECRET_VALUE")
[ -n "$SECRET_VALUE" ] || die "$NAME is not set in the VPS .env"

export "$NAME=$SECRET_VALUE"
unset SECRET_VALUE
case "$NAME" in
  OPENROUTER_API_KEY) export CHAT_CHECK_OPENROUTER_API_KEY= ;;
  CHAT_CHECK_OPENROUTER_API_KEY) export OPENROUTER_API_KEY= ;;
esac
say "== running with $NAME from the VPS (value not shown): $1" >&2
exec "$@"
