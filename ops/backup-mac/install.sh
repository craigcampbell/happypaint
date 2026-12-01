#!/bin/bash
# Install (or update) the twice-daily Drawesome backup on this Mac:
#   ~/Backups/drawesome/pull.sh                        the pull script (copied from this folder)
#   ~/Applications/DrawesomeBackup.app                 the wrapper that holds Full Disk Access (make-app.sh)
#   ~/Library/LaunchAgents/art.drawesome.backup.plist  08:45 and 20:45 local time
#
# usage: ops/backup-mac/install.sh                install or update (builds the app only if it is missing)
#        ops/backup-mac/install.sh --rebuild-app  also rebuild the app (macOS will want Full Disk Access again)
#        ops/backup-mac/install.sh --run-now      change nothing; run the job once now and show the log
# Before it: the backup key ~/.ssh/drawesome_backup exists and its public half is on the VPS with the
# forced command (ops/vps/README.md), and the VPS host key is in ~/.ssh/known_hosts.
# After it: give DrawesomeBackup Full Disk Access (README.md), then run it once with --run-now.
# Stop it: launchctl bootout gui/$(id -u)/art.drawesome.backup
set -euo pipefail
[ "$(uname -s)" = Darwin ] || { echo "ERROR: macOS only" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
RUN_NOW=0
REBUILD=0
case "${1:-}" in
  "") ;;
  --run-now) RUN_NOW=1 ;;
  --rebuild-app) REBUILD=1 ;;
  -h|--help) sed -n '2,/^# Stop it/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "ERROR: unknown option $1" >&2; exit 2 ;;
esac

VPS=${DRAWESOME_VPS:-deploy@2.24.121.228}
VPS_HOST=${VPS#*@}
KEY=$HOME/.ssh/drawesome_backup
DIR=$HOME/Backups/drawesome
PLIST=$HOME/Library/LaunchAgents/art.drawesome.backup.plist
LABEL=art.drawesome.backup
UID_NOW=$(id -u)

if [ "$RUN_NOW" = 1 ]; then
  launchctl print "gui/$UID_NOW/$LABEL" >/dev/null 2>&1 || { echo "ERROR: $LABEL is not installed; run install.sh first" >&2; exit 1; }
  launchctl kickstart -k "gui/$UID_NOW/$LABEL"
  sleep 15
  tail -n 3 "$DIR/pull.log" || true
  launchctl print "gui/$UID_NOW/$LABEL" | grep -E "last exit code" || true
  exit 0
fi

# ---- checks ---------------------------------------------------------------------------
if [ ! -f "$KEY" ]; then
  echo "No backup key yet. Make one (no passphrase, it is restricted on the VPS):"
  echo "  ssh-keygen -t ed25519 -N '' -C drawesome-backup@$(hostname -s) -f $KEY"
  echo "Then have its public half added on the VPS with the forced command (ops/vps/README.md):"
  echo "  cat $KEY.pub"
  exit 1
fi
if ! ssh-keygen -F "$VPS_HOST" >/dev/null 2>&1; then
  echo "The VPS host key is not in ~/.ssh/known_hosts. Check its fingerprint against docs/OPS.md,"
  echo "then add it, e.g.: ssh-keyscan -t ed25519 $VPS_HOST >> ~/.ssh/known_hosts (after checking!)"
  exit 1
fi
[ -d /Volumes/Wheelie ] || [ -n "${DRAWESOME_BACKUP_VOLUME:-}" ] \
  || echo "note: /Volumes/Wheelie is not mounted now; the job skips runs until it is."

# ---- install --------------------------------------------------------------------------
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
if [ -f "$DIR/pull.sh" ] && ! cmp -s "$HERE/pull.sh" "$DIR/pull.sh"; then
  cp -p "$DIR/pull.sh" "$DIR/pull.sh.bak-$(date -u +%Y%m%dT%H%M%SZ)"
  echo "kept the old pull.sh as $DIR/pull.sh.bak-*"
fi
install -m 700 "$HERE/pull.sh" "$DIR/pull.sh"
# Rebuilding the app changes its signature, which can drop its Full Disk Access; only do it when asked.
if [ "$REBUILD" = 1 ] || [ ! -x "$HOME/Applications/DrawesomeBackup.app/Contents/MacOS/applet" ]; then
  "$HERE/make-app.sh"
else
  echo "kept the existing DrawesomeBackup.app (--rebuild-app to rebuild it)"
fi
sed "s#__HOME__#$HOME#g" "$HERE/art.drawesome.backup.plist.template" > "$PLIST"
plutil -lint "$PLIST"
launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NOW" "$PLIST"
echo "installed: $LABEL runs at 08:45 and 20:45; log $DIR/pull.log"
cat <<EOF

If DrawesomeBackup does not have Full Disk Access yet (once, at the Mac):
  1. System Settings > Privacy & Security > Full Disk Access.
  2. Click +, go to your home folder > Applications, choose DrawesomeBackup, and turn it on.
Then run: $HERE/install.sh --run-now   and check the log says "ok ... snapshots".
EOF
