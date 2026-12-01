#!/bin/bash
# shellcheck disable=SC2317,SC2086,SC2029 # historical: kept for reading, never run
# HISTORICAL: used 2026-11-29 (18:3x-18:51 UTC) to move production from the home machine hp-dev-one
# to the Hostinger VPS. Kept as a reference for any future move; it is not meant to run again as is.
# What it did, in order: copy .env and compose up (hash compared, never printed); check the image
# matched; empty the VPS data folders; stop the home app and PocketBase (clean exit, no SQLite WAL
# left); rsync app_data and pb_data; compare manifest hashes (ops/mf.sh) and PRAGMA integrity_check;
# start the VPS app and PocketBase; stop the home tunnel FIRST, then start the VPS tunnel (never two
# connectors); retire the home .env. The steps for a future move are in ops/vps/BOOTSTRAP.md.
# Differences from the run on 2026-11-29: SSH_CFG was a session ssh config (Host vps, one
# ControlMaster connection), and mf.sh was a copy of ops/mf.sh.
echo "ops/cutover.sh is historical (2026-11-29) and does not run; read it, or see ops/vps/BOOTSTRAP.md" >&2
exit 1
# Cutover home -> VPS. Stops on any failure; on failure after the freeze, restart home with: cd $P && docker compose start pocketbase app
set -euo pipefail
P=/home/craig/Projects/happypaint; C="-F ${SSH_CFG:?}"; D=/srv/drawesome
cd $P
ssh $C vps true
echo "== users: $(curl -s https://drawesome.art/healthz | grep -o '"sockets":[0-9]*')"
# settings + compose (identical copies, hash compared, never printed)
scp -q $C .env vps:$D/.env; scp -q $C docker-compose.yml vps:$D/docker-compose.yml; ssh $C vps "chmod 600 $D/.env"
[ "$(sha256sum < .env)" = "$(ssh $C vps "sha256sum < $D/.env")" ] || { echo "settings mismatch"; exit 1; }
[ "$(ssh $C vps "docker image inspect -f '{{.Id}}' happypaint-app:latest")" = "$(docker image inspect -f '{{.Id}}' happypaint-app:latest)" ] || { echo "image mismatch"; exit 1; }
ssh $C vps "cd $D && docker compose --profile tunnel down >/dev/null 2>&1; sudo -n rm -rf $D/app_data $D/pb_data; mkdir -p $D/app_data $D/pb_data"
echo "== settings, compose and image match; VPS data folders empty"
# freeze
docker compose stop app pocketbase >/dev/null 2>&1
[ "$(docker inspect -f '{{.State.ExitCode}}' happypaint-app-1)" = 0 ] || { echo "app did not exit cleanly"; exit 1; }
[ -z "$(ls pb_data/*-wal 2>/dev/null)" ] || { echo "pocketbase wal left"; exit 1; }
echo "== home stopped cleanly $(date -u +%T)"
rsync -a --delete -e "ssh $C" app_data/ vps:$D/app_data/
rsync -a --delete -e "ssh $C" pb_data/ vps:$D/pb_data/
scp -q $C "$(dirname "$0")/mf.sh" vps:/tmp/mf.sh
L=$("$(dirname "$0")/mf.sh" app_data pb_data)
R=$(ssh $C vps "cd $D && bash /tmp/mf.sh app_data pb_data")
echo "== manifest home: $L"; echo "== manifest vps:  $R"
[ "$L" = "$R" ] || { echo "MANIFEST MISMATCH"; exit 1; }
for db in data.db auxiliary.db; do r=$(ssh $C vps "sqlite3 $D/pb_data/$db 'PRAGMA integrity_check'"); echo "== $db integrity: $r"; [ "$r" = ok ] || exit 1; done
ssh $C vps "cd $D && docker compose up -d --wait --wait-timeout 90 app pocketbase 2>&1 | tail -2; curl -s -o /dev/null -w 'vps app %{http_code}\n' http://127.0.0.1:8787/; curl -s -o /dev/null -w 'vps pb %{http_code}\n' http://127.0.0.1:8090/api/health"
[ "$(ssh $C vps "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/healthz")" = 200 ] || { echo "VPS app not healthy; home still has the tunnel, restart home"; exit 1; }
[ "$(ssh $C vps "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8090/api/health")" = 200 ] || { echo "VPS pocketbase not healthy; restart home"; exit 1; }
# switch connector: home down first, then VPS up
docker compose --profile tunnel down >/dev/null 2>&1
echo "== home stack down $(date -u +%T)"
ssh $C vps "cd $D && docker compose --profile tunnel up -d cloudflared 2>&1 | tail -1"
mv .env .env.retired
printf 'Drawesome moved to the Hostinger VPS (2.24.121.228, /srv/drawesome) on %s.\nThis folder is the stopped fallback for 7 days. .env renamed to .env.retired so nothing here can start the tunnel.\nRollback: see docs/hosting-move-plan-2026-11-29.md section 14.\n' "$(date -u)" > STOPPED-moved-to-hostinger.txt
echo "== done $(date -u +%T)"
