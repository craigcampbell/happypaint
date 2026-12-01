# Operating Drawesome

The runbook for production: where things run, how to ship, roll back, check and back up.
Checked on 2026-11-30. The tools are in [`ops/`](../ops). Local development is in
[RUNNING.md](../RUNNING.md#mac-development).

## Machines and roles

- **The VPS is production.** Hostinger KVM 2, Ubuntu 26.04, x86_64. Log in as `deploy@2.24.121.228`.
  Everything lives in `/srv/drawesome`. Docker compose runs the app, PocketBase and the Cloudflare tunnel.
  The production `.env` lives only here. The VPS never builds images.
- **dinkle is the dev machine.** A Mac mini with Apple silicon, user `craigcampbell`, repo in
  `~/Projects/happypaint`. It builds images (always for linux/amd64), runs the gates and deploys.
  It also pulls the backups onto its external drive **Wheelie**.
- **hp-dev-one is retired.** It is a cold fallback until 2026-12-06. See [hp-dev-one](#hp-dev-one-retired) below.
- **The owner** holds every account: Hostinger, Cloudflare (DNS and the tunnel), Stripe, Google, GitHub.
  The owner pushes to GitHub. Agents never type the owner's credentials.

## What lives where

| What | Where |
|---|---|
| Code | GitHub; dinkle `~/Projects/happypaint` |
| Production settings (`.env`, mode 600) | VPS `/srv/drawesome/.env`, nowhere else |
| Rooms, art, admin data | VPS `/srv/drawesome/app_data` |
| Accounts (PocketBase) | VPS `/srv/drawesome/pb_data` |
| Coloring sheets (1.2 GB, read-only) | VPS `/srv/drawesome/coloring-library` |
| Compose files | VPS `/srv/drawesome/docker-compose.yml` (from the deployed commit) and `docker-compose.override.yml` (copy in `ops/vps/`) |
| Images and rollback points | VPS docker: `happypaint-app:latest`, `:rollback`, `:pre-<label>-<stamp>`; `happypaint-pocketbase:latest` |
| Release log, earlier compose files | VPS `/srv/drawesome/releases/` |
| Data snapshots | VPS `/srv/drawesome/backups` (newest 4); Wheelie `/Volumes/Wheelie/Drawesome-backups` (newest 14) |
| VPS scripts | `/usr/local/bin/drawesome-snapshot`, `/usr/local/bin/drawesome-backup-rsync` (copies in `ops/vps/`) |
| Backup job on dinkle | `~/Backups/drawesome/pull.sh`, `~/Applications/DrawesomeBackup.app`, LaunchAgent `art.drawesome.backup` |

## Set up a dev Mac (once)

1. Clone the repo. Install node 22 with nvm (`nvm install 22 && nvm use 22`), then `npm ci` and
   `npx playwright install chromium`.
2. Start Docker Desktop. Optional: Settings > General > "Use Rosetta for x86_64/amd64 emulation"
   makes the amd64 build faster.
3. The Mac's own ssh key must be in `/home/deploy/.ssh/authorized_keys` on the VPS. The backup key
   does not count: it can only download backups.
4. Check the VPS host key before the first login. Its ED25519 fingerprint is
   `SHA256:QHz3fafz8Okw+mkpRnZNSyaMDghB2239HY87GWb0Jl8`.
   `ssh-keyscan -t ed25519 2.24.121.228 | ssh-keygen -lf -` must print it. Then add it to `~/.ssh/known_hosts`.
5. Try one login: `ssh deploy@2.24.121.228 true`.
6. Never put the production `.env` on the Mac. The gates refuse to run in a checkout that has one.

The ops scripts read two settings: `DRAWESOME_VPS` (default `deploy@2.24.121.228`) and
`DRAWESOME_PUBLIC_URL` (default `https://drawesome.art`).

## Ship a release

1. Merge the work into `main`.
2. Run the gates: `ops/gates.sh quick` takes minutes. Bigger releases also run `ops/gates.sh advent`,
   `ops/gates.sh full`, or the steps that cover the change (`ops/gates.sh --list`).
3. Optional: `ops/deploy-vps.sh --build-only main` builds and checks the image without touching the VPS.
4. Deploy: `ops/deploy-vps.sh main r5`. The label is short and names the release (`r5`, `gift-fix`).
5. Check: `ops/live-check.sh`, and `ops/live-check.sh bots` when rooms or bots changed.
6. Write down the commit and the rollback point the script printed (release notes or the owner's note).

What `deploy-vps.sh` does, in order:
1. Builds `happypaint-app:<sha>` for linux/amd64 from a `git archive` of the commit. The build values
   are only the VPS's public `VITE_*` lines (they go into the browser bundle anyway).
2. Checks the image: amd64, the commit's revision label, `dist/index.html` present, `node --check server.js`.
3. Refuses if the AI chat check is on in production but the commit's Privacy page lacks the
   "including an AI service" wording.
4. Ships the image (`docker save | gzip | ssh docker load`) and checks the copy on the VPS.
5. Puts the commit's `docker-compose.yml` in place after `docker compose config -q` passes. The old
   one goes to `releases/`.
6. Tags the running image `:rollback` and `:pre-<label>-<stamp>`, runs `drawesome-snapshot`, points
   `:latest` at the new image and recreates only the app (`up -d --no-deps --no-build --wait`).
7. Checks `/healthz` on the VPS, then `/`, `/healthz` and the bundle files on the public site.

Visitors reconnect for a moment during the swap. The server saves rooms before it exits.
The amd64 build is emulated on Apple silicon, so it is slower there.

PocketBase rarely changes and `deploy-vps.sh` does not ship it. If `pocketbase.Dockerfile` changes,
ask the owner first (accounts go down for a moment), take a snapshot, build and ship it as in
[ops/vps/BOOTSTRAP.md](../ops/vps/BOOTSTRAP.md) step 4, then `docker compose up -d --no-deps pocketbase`.

## Roll back

```bash
ops/rollback-vps.sh --list                          # images on the VPS, the running one, the release log
ops/rollback-vps.sh pre-r5-20261201T120000Z         # the tag deploy-vps.sh printed
```

It keeps the image it replaces as `:pre-rollback-<stamp>`, so you can go forward again. It takes a
snapshot, recreates the app and runs the public checks. It never touches data: a code rollback never
restores old data. It refuses images built before 2026-11-29, which lack wetfix B2 (see RUNNING.md,
"Roll back the app"). The compose file stays as it is; earlier copies are in `releases/`.

## Release gates

```bash
ops/gates.sh --list            # suites and steps
ops/gates.sh quick             # check, lint, build, unit
ops/gates.sh advent            # quick + advent, gift, holiday, snow, ads, poster, site (about 2 hours)
ops/gates.sh full              # everything (hours)
ops/gates.sh lint build gift-ui
```

- They run the way production does: strict chat filters (`CHAT_GATE_ENABLED=true`), no accounts, every key blank.
- Logs go to a new `/tmp/drawesome-gates.*` folder: `SUMMARY` plus one log per step.
- They need node 22+, `npm ci` (or `--install`), and for the browser steps Google Chrome or Playwright's browser.
- `--dir PATH` tests another checkout, such as a release worktree. It must not contain a `.env`.
- Known timing flakes: the unit test "a hung line times out as resting" and poster-verify's timing
  items under load. Rerun just that step before calling it a failure.

## Live checks

```bash
ops/live-check.sh               # health, errors, pages (read-only)
ops/live-check.sh bots          # paint bots in one fresh unlisted practice room
ops/live-check.sh all
ops/live-check.sh --url http://127.0.0.1:18787 health errors
```

Never test paint, clear or chat in a community room.

## Try a candidate image (optional)

Run the built image on your machine with no keys and a free port. Never use 8090 or 8931, and keep
8787 for the local dev server.

```bash
ops/deploy-vps.sh --build-only main           # prints happypaint-app:<sha>
docker run -d --rm --name dw-candidate --platform linux/amd64 -p 127.0.0.1:18787:8787 \
  -e CHAT_GATE_ENABLED=true happypaint-app:<sha>
node ops/checks/candidate-chat.mjs http://127.0.0.1:18787
ops/live-check.sh --url http://127.0.0.1:18787 health errors
docker stop dw-candidate
```

The AI chat check on a candidate is a paid run: start it with
`ops/with-vps-secret.sh CHAT_CHECK_OPENROUTER_API_KEY -- docker run ... -e CHAT_CHECK_OPENROUTER_API_KEY ...`
(`-e NAME` with no value passes it without putting it on the command line), then run
`node ops/checks/candidate-chat-ai.mjs http://127.0.0.1:18787`. Ask the owner first.

## Read logs on the VPS

One ssh command at a time:

```bash
ssh deploy@2.24.121.228 'cd /srv/drawesome && docker compose ps'
ssh deploy@2.24.121.228 'cd /srv/drawesome && docker compose logs --since 1h app | grep -iE "error|warn" | tail -n 50'
ssh deploy@2.24.121.228 'tail -n 20 /srv/drawesome/releases/log'
ssh deploy@2.24.121.228 'tail -n 5 /var/log/drawesome-snapshot.log; ls -1t /srv/drawesome/backups | head -n 4'
ssh deploy@2.24.121.228 'sudo journalctl -t drawesome-backup --since -1d --no-pager | tail -n 5'
```

App logs can hold nicknames and chat. Read only what you need and never paste them anywhere public.
Never run `docker compose config` without `-q`, or `docker inspect` on a container's environment:
both print every secret.

## Edit the VPS .env safely

1. `ssh deploy@2.24.121.228`, then `cd /srv/drawesome`.
2. Keep a copy: `cp -p .env .env.bak-$(date -u +%Y%m%dT%H%M%SZ)`.
3. The owner types secret values in (`nano .env`). Never paste a key into chat; if one is pasted
   anyway, the owner rotates it. A switch can be changed without printing anything:
   `sed -i 's/^EMAIL_ENABLED=.*/EMAIL_ENABLED=true/' .env`.
4. Check a name is there without showing its value: `grep -c '^EMAIL_ENABLED=' .env`.
   Duplicate names: `grep -o '^[A-Z0-9_]*=' .env | sort | uniq -d`.
5. Keep it private: `chmod 600 .env`.
6. Apply it: `docker compose up -d --no-deps app` (a plain restart does not reread `.env`).
   `VITE_*` values are baked in at build time, so they need a deploy instead.
7. Check: `ops/live-check.sh health`. Delete the `.env.bak-*` copy once all is well (it holds secrets too).

## Backups and the restore test

- The VPS snapshots its data at 02:15 and 14:15 UTC and keeps 4. Every deploy and rollback takes one too.
- dinkle pulls them onto Wheelie at 08:45 and 20:45 local time and keeps 14 (seven days).
- Check on dinkle: `tail -n 3 ~/Backups/drawesome/pull.log` should end in `ok ... snapshots on Wheelie`.
  `SKIPPED: /Volumes/Wheelie is not mounted` means plug Wheelie in.
  `Operation not permitted` means DrawesomeBackup needs Full Disk Access ([ops/backup-mac/README.md](../ops/backup-mac/README.md)).
- Run the restore test monthly and after any backup change (same README). It prints counts, never data.
- Hostinger keeps only its free weekly backup. A Hostinger restore can take hours and be a week old.
- Rebuilding the VPS from a snapshot: [ops/vps/BOOTSTRAP.md](../ops/vps/BOOTSTRAP.md).

## Rate limits: never loop ssh

- Port 22 is `LIMIT`ed by ufw: 6 or more new connections in 30 seconds from one address are dropped.
- fail2ban bans an address for 1 hour after 5 failed logins in 10 minutes, longer each time.
- The home IP `45.20.192.206` is allowed ahead of the limit and fail2ban ignores it. dinkle uses it
  at home. Away from home, or if the home IP changes, the limits apply.
- The ops scripts use one shared connection per run. Never loop ssh, `nc` or `/dev/tcp` probes. If ssh
  fails, wait, then try once. Repeated probes locked us out during the first cutover attempt on 2026-11-29.
- If banned: wait an hour, or the owner opens the Hostinger browser terminal and runs
  `sudo fail2ban-client set sshd unbanip <ip>`. A changed home IP needs both the ufw rule and
  `/etc/fail2ban/jail.d/00-ignore-home.local` updated ([ops/vps/README.md](../ops/vps/README.md)).

## Secrets rules

- The production `.env` lives only on the VPS. Never copy it to a dev machine, git, chat, an image or a log.
- Never print it or any value in it: no `cat .env`, no `grep` without `-q` or `-c`, no `env` in a container.
- Paid or live-key runs go only through `ops/with-vps-secret.sh` (it allows `OPENROUTER_API_KEY`,
  `CHAT_CHECK_OPENROUTER_API_KEY` and `STRIPE_SECRET_KEY`) or `ops/stripe-api.sh`. Ask the owner first.
- Test servers never get keys. The gates blank them.
- Only `VITE_*` values are public: they are in the browser bundle.
- Never read production user data (rooms, chat, reports, accounts, backups), not even to count.

Paid run examples:

```bash
ops/with-vps-secret.sh CHAT_CHECK_OPENROUTER_API_KEY -- node scripts/chat-check-eval.mjs --dry-run
ops/with-vps-secret.sh OPENROUTER_API_KEY -- node scripts/buddy-try.mjs "a cat in a hat"
ops/stripe-api.sh MODE                       # live or test key, nothing else
ops/stripe-api.sh GET /v1/prices limit=5
ops/stripe-api.sh --write POST /v1/...       # only for a change the owner asked for
```

## hp-dev-one (retired)

- Until 2026-12-06 it is the cold fallback. Its old production folder `/home/craig/Projects/happypaint`
  is stopped, its `.env` is renamed `.env.retired`, and `STOPPED-moved-to-hostinger.txt` explains it.
- Never start that stack while the VPS runs. Two app copies would write different data, and two
  tunnel connectors would split the visitors.
- Going back to it is only for a VPS that is unusable in the first week:
  [hosting-move-plan-2026-11-29.md](hosting-move-plan-2026-11-29.md) section 14.
- After 2026-12-06 the owner archives or deletes that folder and the old snapshots in
  `~/Backups/drawesome` there (both hold user data), and removes hp-dev-one's key from the VPS.

## The ops folder

| Script | What it does |
|---|---|
| `ops/deploy-vps.sh` | Build, ship and swap one commit; `--build-only` to test the build |
| `ops/rollback-vps.sh` | `--list`, or roll back to a tag on the VPS |
| `ops/gates.sh` | The release gates (`--list`, `quick`, `advent`, `full`, single steps) |
| `ops/live-check.sh` | After-deploy checks; the Node checks are in `ops/checks/` |
| `ops/with-vps-secret.sh` | Run one command with one allowlisted key from the VPS `.env`, unprinted |
| `ops/stripe-api.sh` | Stripe API calls with the production key, unprinted |
| `ops/lib/common.sh` | Shared settings and the single ssh connection |
| `ops/vps/` | Copies of the VPS scripts and config, and how to rebuild the box |
| `ops/backup-mac/` | The Mac backup job and its installer |
| `ops/mf.sh`, `ops/cutover.sh` | Historical: the 2026-11-29 move (manifest hash, cutover) |

All scripts run on macOS's `/bin/bash` 3.2 and on Linux.
