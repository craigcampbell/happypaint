# Rebuilding the production VPS

Use this if the VPS is lost or moved. It is the order used on 2026-11-29, written down.
Target: a fresh Ubuntu 26.04 x86_64 box with about 8 GB of RAM (Drawesome uses about 200 MB of RAM
and under 2 GB of disk for data, plus 1.2 GB of coloring sheets).

Who does what:
- **The owner** buys or rebuilds the box, adds an ssh public key in the Hostinger panel, copies the
  production `.env` up, and does everything in Cloudflare. The owner's credentials are never typed
  by an agent and never pasted into chat.
- **An agent or the owner** does the rest from the dev machine, over one ssh connection at a time.

## 1. Base system (as root, once)

```bash
apt-get update && apt-get -y upgrade
apt-get install -y ufw fail2ban unattended-upgrades sqlite3 rsync curl
adduser --disabled-password --gecos "" deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-deploy && chmod 440 /etc/sudoers.d/90-deploy && visudo -c
```

Install Docker Engine with the compose plugin (Docker's own apt repository), then
`usermod -aG docker deploy`. `/etc/docker/daemon.json`:

```json
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "default-address-pools": [
    { "base": "172.17.0.0/12", "size": 24 },
    { "base": "192.168.0.0/16", "size": 24 }
  ],
  "live-restore": true
}
```

A 2 GB swap file (`/swapfile`, listed in `/etc/fstab`). Journald limits in
`/etc/systemd/journald.conf.d/99-drawesome.conf`:

```ini
[Journal]
SystemMaxUse=500M
SystemKeepFree=2G
MaxRetentionSec=1month
```

Security updates on, automatic reboot off (the owner decides when to reboot).
`/etc/apt/apt.conf.d/20auto-upgrades`:

```
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
```

`/etc/apt/apt.conf.d/52unattended-upgrades-drawesome`:

```
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
```

## 2. ssh, firewall, fail2ban

`/etc/ssh/sshd_config.d/10-drawesome-hardening.conf` (it sorts before `50-cloud-init.conf`, and sshd
keeps the first value it sees):

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
MaxAuthTries 3
PubkeyAuthentication yes
```

Check with `sshd -t`, reload ssh, and confirm a NEW login as deploy works before closing the root session.

```bash
ufw default deny incoming && ufw default allow outgoing
ufw allow from 45.20.192.206 to any port 22 proto tcp comment "home machine"
ufw limit 22/tcp comment "ssh rate-limited"
ufw enable
```

If the home IP changes, replace that rule (and the fail2ban line below).

`/etc/fail2ban/jail.d/sshd-drawesome.local`:

```ini
[sshd]
enabled = true
backend = systemd
mode = normal
maxretry = 5
findtime = 10m
bantime = 1h
bantime.increment = true
```

`/etc/fail2ban/jail.d/00-ignore-home.local`:

```ini
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1 45.20.192.206
```

Then `systemctl reload fail2ban`. Record the new host key fingerprint
(`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) in docs/OPS.md, and check it from each
machine before its first connection. The old box's ED25519 key was
`SHA256:QHz3fafz8Okw+mkpRnZNSyaMDghB2239HY87GWb0Jl8`.

## 3. The Drawesome folder

```bash
sudo install -d -o deploy -g deploy /srv/drawesome
```

From the dev machine, copy the stack files from a checkout of the deployed commit:
`docker-compose.yml`, `docker-compose.checkpoints.yml`, `Dockerfile`, `pocketbase.Dockerfile`, and
`ops/vps/docker-compose.override.yml`. Then:

- **The owner** copies the production `.env` up (`scp`, then `chmod 600 /srv/drawesome/.env`).
  Never print it. Never let two machines run the tunnel with the same token.
- `coloring-library/` (1.2 GB, read-only sheets): `rsync -a` it from any existing copy.
- Data: unpack the newest snapshot from the Mac backup drive:
  `tar -xzf drawesome-<stamp>.tar.gz -C /srv/drawesome` (it holds `app_data/` and `pb_data/`).
  Check both databases with `sqlite3 pb_data/data.db 'PRAGMA integrity_check'` (and `auxiliary.db`);
  expect `ok`. Never print rows or file names: they are user data.
- `mkdir -p /srv/drawesome/backups /srv/drawesome/releases`.

## 4. Images

The VPS never builds. On the dev machine (any CPU; the build is always linux/amd64):

```bash
ops/deploy-vps.sh --build-only <commit>          # leaves happypaint-app:<sha>
docker buildx build --platform linux/amd64 --load -f pocketbase.Dockerfile -t happypaint-pocketbase:latest .
docker save happypaint-app:<sha> happypaint-pocketbase:latest | gzip -1 | ssh deploy@<new-ip> 'gunzip | docker load'
ssh deploy@<new-ip> 'docker image tag happypaint-app:<sha> happypaint-app:latest'
```

`--build-only` uses the compose defaults for the public `VITE_*` values. If the `.env` sets other
`VITE_*` values, run a normal `ops/deploy-vps.sh` once the stack is up so the bundle gets them.

## 5. Snapshots and the Mac backup key

Install `ops/vps/drawesome-snapshot`, `drawesome-backup-rsync` and the cron line (see
[README.md](README.md)), run `sudo /usr/local/bin/drawesome-snapshot` once and check
`/srv/drawesome/backups`. Add the Mac's backup key with its forced command (README.md). Then update
the host in `ops/backup-mac/pull.sh` (or `DRAWESOME_VPS`) and in `ops/lib/common.sh` if the IP changed.

## 6. Start, then switch the tunnel

```bash
cd /srv/drawesome && docker compose up -d --wait app pocketbase
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/healthz     # 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8090/api/health  # 200
```

Only one tunnel connector may run. Stop the old one first (old box:
`docker compose --profile tunnel down`), then start it here:
`docker compose --profile tunnel up -d cloudflared`. The owner checks that the Cloudflare dashboard
shows exactly one connector, from the new IP. Then run `ops/live-check.sh all`.

Finally set `DRAWESOME_VPS` (or the default in `ops/lib/common.sh`) and docs/OPS.md to the new address.
