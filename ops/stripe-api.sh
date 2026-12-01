#!/bin/bash
# Call the Stripe API with the production key, which stays unprinted (ops/stripe-api.py does the call).
#
# usage: ops/stripe-api.sh MODE                            live or test key (prints only the kind)
#        ops/stripe-api.sh GET /v1/products limit=3        read
#        ops/stripe-api.sh --write POST /v1/prices k=v ... change the live account (needs --write)
#
# The Stripe dashboard is the owner's. Use --write only for a change the owner asked for.
# Runbook: docs/OPS.md.
set -euo pipefail
OPS_DIR=$(cd "$(dirname "$0")" && pwd)
case "${1:-}" in
  ""|-h|--help) sed -n '2,/^# Runbook/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
esac
command -v python3 >/dev/null || { echo "ERROR: python3 is needed" >&2; exit 1; }
exec "$OPS_DIR/with-vps-secret.sh" STRIPE_SECRET_KEY -- python3 -I "$OPS_DIR/stripe-api.py" "$@"
