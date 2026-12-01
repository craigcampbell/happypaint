#!/bin/bash
# shellcheck disable=SC2012 # snapshot names are fixed (drawesome-<UTC stamp>.tar.gz), so ls is safe here
# Pulls Drawesome data snapshots from the VPS (read-only key) every 12 hours onto the external drive Wheelie.
# Keeps the newest 14. Refuses to run if Wheelie is not mounted (never writes to the internal disk by mistake).
# Installed by ops/backup-mac/install.sh as ~/Backups/drawesome/pull.sh; run by the LaunchAgent
# art.drawesome.backup through ~/Applications/DrawesomeBackup.app (which holds Full Disk Access).
# The key may only download from /srv/drawesome/backups (forced command ops/vps/drawesome-backup-rsync),
# so the remote path must stay relative ("./").
set -euo pipefail
VOL=${DRAWESOME_BACKUP_VOLUME:-/Volumes/Wheelie}
DEST=$VOL/Drawesome-backups
VPS=${DRAWESOME_VPS:-deploy@2.24.121.228}
KEY=${DRAWESOME_BACKUP_KEY:-$HOME/.ssh/drawesome_backup}
KEEP=14
if ! /sbin/mount | grep -q " on $VOL "; then echo "$(date -u +%FT%TZ) SKIPPED: $VOL is not mounted"; exit 1; fi
mkdir -p "$DEST"; cd "$DEST"
/usr/bin/rsync -a -e "/usr/bin/ssh -o BatchMode=yes -o IdentitiesOnly=yes -i $KEY" --include="drawesome-*.tar.gz" --exclude="*" "$VPS:./" ./
ls -1t drawesome-*.tar.gz | tail -n +$((KEEP + 1)) | xargs -r rm -f
echo "$(date -u +%FT%TZ) ok $(ls -1 drawesome-*.tar.gz | wc -l | tr -d " ") snapshots on $(basename "$VOL"), newest $(ls -1t drawesome-*.tar.gz | head -1)"
