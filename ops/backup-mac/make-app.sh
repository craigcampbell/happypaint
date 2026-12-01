#!/bin/bash
# Build ~/Applications/DrawesomeBackup.app: a tiny AppleScript applet that only runs
# ~/Backups/drawesome/pull.sh and appends to ~/Backups/drawesome/pull.log.
#
# Why an app: a launchd job may not write to an external drive until it has Full Disk Access, and
# that permission is given to an app, not to a script. Granting it to this one-purpose applet keeps
# it away from Terminal and every other script. Rebuilding the app (this script) changes its
# signature, so macOS may ask for Full Disk Access again (README.md).
# usage: ops/backup-mac/make-app.sh      (macOS only; install.sh runs it)
set -euo pipefail
[ "$(uname -s)" = Darwin ] || { echo "ERROR: macOS only" >&2; exit 1; }
APP=$HOME/Applications/DrawesomeBackup.app
SCRIPT=$HOME/Backups/drawesome/pull.sh
LOG=$HOME/Backups/drawesome/pull.log
case "$HOME" in *[\"\\]*) echo "ERROR: HOME contains a quote or backslash" >&2; exit 1 ;; esac

mkdir -p "$HOME/Applications"
rm -rf "$APP"
# The shell command is quoted for AppleScript's "do shell script".
osacompile -o "$APP" -e "do shell script \"/bin/bash '$SCRIPT' >> '$LOG' 2>&1\""
PL=$APP/Contents/Info.plist
# No Dock icon; a stable bundle id that the Full Disk Access list can remember.
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PL" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier art.drawesome.backup" "$PL" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string art.drawesome.backup" "$PL"
# Ad-hoc signature (no developer account needed) so the bundle id and code stay tied together.
codesign --force --deep --sign - "$APP"
codesign --verify "$APP"
echo "built $APP"
