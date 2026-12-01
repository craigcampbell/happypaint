# VPS files

Copies of what runs on the production VPS (`deploy@2.24.121.228`, Ubuntu 26.04, x86_64).
The VPS copies are the live ones. These are here so the box can be rebuilt and so changes are
reviewed in git. The four files below were byte-identical to the VPS on 2026-11-30.

| File here | Lives on the VPS at | What it does |
|---|---|---|
| `drawesome-snapshot` | `/usr/local/bin/drawesome-snapshot` (root, 755) | Makes a consistent data snapshot: `sqlite3 .backup` of PocketBase's two databases, plus a tar of `app_data` and the rest of `pb_data`, into `/srv/drawesome/backups/drawesome-<UTC stamp>.tar.gz` (600, owned by deploy). Keeps the newest 4. |
| `drawesome-snapshot.cron` | `/etc/cron.d/drawesome-snapshot` | Runs the snapshot at 02:15 and 14:15 UTC. Log: `/var/log/drawesome-snapshot.log`. |
| `drawesome-backup-rsync` | `/usr/local/bin/drawesome-backup-rsync` (root, 755) | Forced command for the Mac backup key. It allows only a read-only rsync download from `/srv/drawesome/backups`. It logs each request with `logger -t drawesome-backup`. |
| `docker-compose.override.yml` | `/srv/drawesome/docker-compose.override.yml` | Makes compose run the shipped images (`happypaint-app:latest`, `happypaint-pocketbase:latest`) and never build or pull them. |

The deploy script also runs `drawesome-snapshot` before every swap, through `sudo -n`.

## Check for drift (one ssh call)

```bash
ssh deploy@2.24.121.228 'sha256sum /usr/local/bin/drawesome-snapshot /usr/local/bin/drawesome-backup-rsync /etc/cron.d/drawesome-snapshot /srv/drawesome/docker-compose.override.yml'
shasum -a 256 ops/vps/drawesome-snapshot ops/vps/drawesome-backup-rsync ops/vps/drawesome-snapshot.cron ops/vps/docker-compose.override.yml
```

## Install or update one (on the VPS)

Copy the file up with `scp`, then:

```bash
sudo install -m 755 -o root -g root drawesome-snapshot /usr/local/bin/drawesome-snapshot
sudo install -m 755 -o root -g root drawesome-backup-rsync /usr/local/bin/drawesome-backup-rsync
sudo install -m 644 -o root -g root drawesome-snapshot.cron /etc/cron.d/drawesome-snapshot
```

## The backup key's line in authorized_keys

The Mac backup key may only run the forced command. In `/home/deploy/.ssh/authorized_keys`:

```
command="/usr/local/bin/drawesome-backup-rsync",restrict ssh-ed25519 AAAA...(the Mac's drawesome_backup.pub)... drawesome-backup@dinkle
```

`rrsync -ro` was tried first and rejected: macOS's built-in rsync (openrsync) sends options rrsync
does not accept. The forced command was attack-tested on 2026-11-30: a shell, `../`, an absolute
path, an upload, a delete and a terminal were all refused.

## Firewall, fail2ban and ssh (as set up on 2026-11-29)

- **ufw**: deny incoming, allow outgoing. Port 22 only. Rule 1 allows the home IP
  `45.20.192.206` on 22 (comment "home machine"). Then 22 is `LIMIT` for everyone else (v4 and v6):
  6 or more new connections within 30 seconds from one address are dropped.
  No 80 or 443: the Cloudflare tunnel connects out.
- **fail2ban** `sshd` jail (`/etc/fail2ban/jail.d/sshd-drawesome.local`): systemd backend,
  5 failures in 10 minutes ban an address for 1 hour, and repeat bans get longer.
  `/etc/fail2ban/jail.d/00-ignore-home.local` sets `ignoreip = 127.0.0.1/8 ::1 45.20.192.206`.
- **sshd** (`/etc/ssh/sshd_config.d/10-drawesome-hardening.conf`): no passwords, no keyboard-interactive,
  `PermitRootLogin prohibit-password` (root key login kept as break-glass), `MaxAuthTries 3`.
- The deploy user has passwordless sudo (`/etc/sudoers.d/90-deploy`) and is in the docker group.

What this means in practice: from home you are never rate-limited. From anywhere else, a burst of
ssh connections gets dropped and failed logins get banned. Use one connection (the ops scripts
share one ControlMaster connection) and never retry ssh or port probes in a loop.

Rebuilding the box from scratch: [BOOTSTRAP.md](BOOTSTRAP.md).
