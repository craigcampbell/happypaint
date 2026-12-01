# Mac backups of production data

The Mac mini **dinkle** pulls the VPS's data snapshots twice a day onto the external drive
**Wheelie** (`/Volumes/Wheelie/Drawesome-backups`) and keeps the newest 14 (seven days).

How it fits together:

1. On the VPS, `drawesome-snapshot` makes a snapshot at 02:15 and 14:15 UTC and keeps 4
   (`ops/vps/README.md`).
2. On dinkle, the LaunchAgent `art.drawesome.backup` starts at 08:45 and 20:45 local time. It runs
   `~/Applications/DrawesomeBackup.app`, which runs `~/Backups/drawesome/pull.sh`.
3. `pull.sh` checks that Wheelie is mounted (if not, it logs `SKIPPED` and stops, so it never fills
   the nearly full internal disk), then rsyncs `drawesome-*.tar.gz` down and deletes the oldest past 14.
4. It logs one line per run to `~/Backups/drawesome/pull.log`.
5. The key `~/.ssh/drawesome_backup` can only download from `/srv/drawesome/backups` on the VPS
   (forced command `ops/vps/drawesome-backup-rsync`). It cannot run commands, upload or delete.

## Files

| File | Installed as |
|---|---|
| `pull.sh` | `~/Backups/drawesome/pull.sh` (700) |
| `art.drawesome.backup.plist.template` | `~/Library/LaunchAgents/art.drawesome.backup.plist` (`__HOME__` filled in) |
| `make-app.sh` | builds `~/Applications/DrawesomeBackup.app` (osacompile, ad-hoc codesign) |
| `install.sh` | does all of the above and loads the LaunchAgent |

## Install or update

```bash
ops/backup-mac/install.sh            # copies pull.sh, writes the plist, loads the job (keeps an existing app)
ops/backup-mac/install.sh --run-now  # runs the job once and shows the end of the log
```

`install.sh` stops and says what to do if the backup key or the VPS host key is missing.

## The Full Disk Access step (once, at the Mac)

A job started by launchd may not write to an external drive until it has Full Disk Access.
Without it the log shows `rsync: ./: open: Operation not permitted`.
macOS gives that permission to apps, not scripts, which is why the small app exists.

1. Open **System Settings > Privacy & Security > Full Disk Access**.
2. Click **+**, sign in if asked, open your home folder > **Applications**, and choose **DrawesomeBackup**.
3. Make sure its switch is **on**.
4. Run `ops/backup-mac/install.sh --run-now`. The log should end with `ok ... snapshots on Wheelie`.

Rebuilding the app (`install.sh --rebuild-app` or `make-app.sh`) changes its signature, so macOS may
need step 2 again.

## Restore test (do it after any change, and monthly)

It only checks that a snapshot is whole. It prints counts, never names or contents (they are user data).

```bash
T=$(mktemp -d)
tar -xzf "$(ls -1t /Volumes/Wheelie/Drawesome-backups/drawesome-*.tar.gz | head -1)" -C "$T"
for db in data.db auxiliary.db; do echo "$db: $(sqlite3 "$T/pb_data/$db" 'PRAGMA integrity_check')"; done
echo "app_data files: $(find "$T/app_data" -type f | wc -l)  pb_data files: $(find "$T/pb_data" -type f | wc -l)"
rm -rf "$T"
```

Both databases should say `ok`. On 2026-11-30 the counts were about 618 and 51.
To restore for real, see `ops/vps/BOOTSTRAP.md` step 3.

## Stop or remove

```bash
launchctl bootout gui/$(id -u)/art.drawesome.backup     # stop the schedule
rm ~/Library/LaunchAgents/art.drawesome.backup.plist    # and remove it
```

## Moving the backups to another Mac

Make a new key there (`install.sh` prints the command), have its public half added on the VPS with
the same forced command, remove the old Mac's key line from the VPS, then run `install.sh` there.
Set `DRAWESOME_BACKUP_VOLUME` in the job only if the drive is not called Wheelie (edit `pull.sh`'s
default instead, since launchd passes no environment).
