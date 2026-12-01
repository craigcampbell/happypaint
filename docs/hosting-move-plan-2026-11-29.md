# Moving Drawesome to a Hostinger VPS (the plan, 2026-11-29)

> **Historical.** This is the plan as written and reviewed on 2026-11-29, before the move. The move
> happened the same day (cutover 18:51 UTC). The runbook for today is [OPS.md](OPS.md).
> What was done differently from this plan:
> - Images are built on the dev machine and shipped with `docker save | ssh docker load`
>   (`ops/deploy-vps.sh`). There is no GHCR registry and no digest pinning.
> - Backups are `drawesome-snapshot` on the VPS twice a day, pulled to the Mac mini's external
>   drive (`ops/vps/`, `ops/backup-mac/`). There is no restic.
> - The folder is `/srv/drawesome`, not `/opt/drawesome`. The OS is Ubuntu 26.04.
> - Root key login stays allowed as break-glass (`PermitRootLogin prohibit-password`).
> - Before cutover the VPS ran the app and PocketBase with empty data and no tunnel; there was no
>   rehearsal with a copy of user data.

Written 2026-11-29. A plan only. Nothing has been bought, changed or deployed.

## 1. The short answer

- Yes. Drawesome fits on a Hostinger **KVM 2** VPS (2 vCPU, 8 GB RAM, 100 GB NVMe, 8 TB bandwidth).
- 8 GB is far more than the site uses today. The CPU count is the tighter limit.
- **Keep Cloudflare** for DNS and the tunnel. Then the VPS needs no open web ports, its IP never shows up in DNS, and the switch takes minutes.
- Deploy **Docker images**: build them off the VPS, push them to a private registry, and have the VPS pull them by digest. To roll back, run the previous digest.
- Hostinger **shared/web hosting cannot run this**. It has to be a VPS.
- The email choice (Resend) **does not change** with hosting. Resend is an API. Only the DNS records matter, and they stay in Cloudflare.

## 2. What Hostinger sells (checked 2026-11-29)

Source: https://www.hostinger.com/vps-hosting (fetched 2026-11-29).

| Plan | vCPU | RAM | NVMe | Bandwidth | Intro price (24-month term) | Renews at |
|---|---|---|---|---|---|---|
| KVM 1 | 1 | 4 GB | 50 GB | 4 TB | $6.49/mo ($155.76 upfront) | $11.99/mo |
| **KVM 2** | **2** | **8 GB** | **100 GB** | **8 TB** | **$8.79/mo ($210.96 upfront)** | **$14.99/mo** |
| KVM 4 | 4 | 16 GB | 200 GB | 16 TB | $12.99/mo ($311.76 upfront) | $28.99/mo |
| KVM 8 | 8 | 32 GB | 400 GB | 32 TB | $25.99/mo ($623.76 upfront) | $49.99/mo |

Notes on these facts:
- The intro price moves. Today's page said $8.79 for KVM 2. Third-party trackers from Sep to Nov 2026 said $8.99 (https://geekchamp.com/products/hostinger/, https://learnwithhasan.com/self-hosting-hub/vps-providers/hostinger-vps/). Check the price at checkout. The **renewal price ($14.99) is the real long-term cost**.
- Shorter terms (1 or 12 months) cost more per month (same sources). Not checked to the cent.
- **Locations:** "10 data centers across 4 continents" (vps-hosting page). The US VPS sites look like **Boston and Phoenix**. Asheville is for web hosting only (https://www.hostinger.com/support/1583267-where-are-your-servers-located, searched 2026-11-29). The sources partly disagree. **Unverified until the hPanel setup screen shows it.** Pick the US site nearest most players. The vps-hosting page advertises "change location anytime", but its own FAQ says a location change means a **reinstall that wipes the VPS**. Treat the location as fixed.
- **Money-back:** 30 days (vps-hosting page). Do the rehearsal (step 9) inside that window.
- **CPU:** the page says AMD EPYC. It never says whether vCPUs are dedicated or shared, so assume shared.
- **Backups:** weekly automatic backups by default. Daily backups are a paid add-on. "Up to four are retained, two daily and two weekly." Only **one manual snapshot** exists at a time, and a new one overwrites it. Restoring overwrites the whole VPS and cannot be cancelled (https://www.hostinger.com/support/1583232-how-to-back-up-or-restore-a-vps/, fetched 2026-11-29).
  - The support article (re-read 2026-11-29) says snapshots are deleted "after 1 day". Other Hostinger copies say 20 days. **Plan on 1 day.** A snapshot is also deleted by an OS reinstall or a backup restore.
  - A restore takes "about 10 minutes to a few hours", locks the VPS, and can't be cancelled.
  - The daily-backup price showed as $6/mo in one place and $12/mo in another. Check in hPanel.
  - The vps-hosting page (re-read 2026-11-29) says weekly backups are **free**.
- **Docker template:** Hostinger's support article describes an "Ubuntu 24.04 VPS template" with docker-ce and Docker Compose already installed (https://www.hostinger.com/support/8306612-how-to-use-the-docker-vps-template/, re-read 2026-11-29). We only need Docker and Compose. We will not use Docker Manager or the Traefik template, because the tunnel does the routing.
- **CPU architecture:** our PocketBase image downloads the `linux_amd64` binary, and images are built on this x86_64 machine. Check that `uname -m` shows `x86_64` on the new box.

### Why shared/web hosting is out

Hostinger's own support pages say:
- Web and Cloud hosting plans "only allow for outgoing connections via WebSocket". Drawesome needs **incoming** WebSockets for every room (https://www.hostinger.com/support/which-web-standards-and-connectivity-features-are-supported-at-hostinger/, searched 2026-11-29).
- Managed Node.js apps cannot accept incoming WebSockets, cannot listen on their own ports, cannot run Docker, and stop each request after 120 seconds. Hostinger points such apps to a VPS (Hostinger Node.js limits article, via search 2026-11-29; https://www.hostinger.com/support/?p=1388).

So only a VPS works. We also need Docker, a long-running Node process, and PocketBase next to it.

## 3. Why 8 GB is enough

Measured live on 2026-11-29 with no real users yet:

| Container | RAM |
|---|---|
| app (Node, rooms, WebSockets, sharp) | ~140 MB |
| PocketBase | ~8 MB |
| cloudflared | ~38 MB |
| **Total** | **~186 MB** |

- App CPU at idle sits around 0.4 to 0.5 % of one core, with short spikes (one sample hit 25 %).
- Ubuntu, Docker and the page cache need roughly 0.5 to 1 GB (an estimate, not measured on Hostinger).
- That leaves **about 6.5 to 7 GB free**. The app could grow **40 times** before RAM gets tight.
- Rooms load into memory only when someone joins and are dropped after they sit idle, so RAM follows **active** rooms, not the number of rooms on disk. One room can hold up to 20,000 ops (12,000 for kid-safe public rooms; `MAX_HISTORY`, `MAX_PUBLIC_HISTORY` in server.js). A full room's mural is several MB on disk and more once parsed. That is still small next to 8 GB.
- sharp only runs for small jobs (wall cards, featured-room images, AI coloring pages, book images capped at 4 decodes at once). GIF/video export happens in the browser, not on the server. `@tensorflow/tfjs` and `nsfwjs` are in package.json but the server code does not load them.
- Disk: the coloring library is 1.2 GB, app_data 179 MB, pb_data 2 MB. Each app image is about 1 GB (985 MB measured), and we keep 3 to 5. AI coloring pages may use up to 512 MB (`AI_COLORING_STORE_MB`). The pre-deploy app_data tarballs add up fast: the home box's `backups/` folder is already **1.9 GB**. So the deploy script must prune old tarballs (keep about 10). With that, the total stays under 15 GB of the 100 GB.
- Add a **2 GB swap file** in the bootstrap (an assumption: check `free -h`, because VPS templates often ship with no swap). It is a cushion against a sudden OOM kill, not extra capacity.
- Bandwidth: 8 TB/month is plenty. Cloudflare sits in front.

What would change this:
- **Many busy rooms at once.** Each room holds its op history and mural in memory. Rendering on the server and sharp thumbnails use CPU. With **2 vCPU, CPU runs out before RAM**. Watch the load average.
- **The checkpoint renderer** (`docker-compose.checkpoints.yml`, which runs Chromium). Production does not use it today (checked: no Chromium in the live container). Turning it on adds a browser (likely several hundred MB per render, an estimate) and heavy CPU spikes. On KVM 2, run it only after a load test.
- **Building images on the VPS.** `npm ci` plus a Vite build takes a lot of RAM and CPU on 2 vCPU. That is why we build elsewhere (section 6).
- **Moving other projects onto the same VPS.** Don't. Keep this box for Drawesome only.

Upgrade path: KVM 2 to KVM 4 ($12.99 intro, $28.99 renewal) if the load average stays above 2 at peak or RAM use passes about 5 GB. The vps-hosting page has an Upgrade button and says you can move to higher tiers. It says nothing about downgrades, so assume you can't go back down. **The upgrade steps and downtime are unverified.**

KVM 1 (1 vCPU, 4 GB) would run today's load. One vCPU leaves no headroom for a busy room night or a deploy, so we don't recommend it.

## 4. DNS: keep Cloudflare (recommended) or move to Hostinger

### Option A: keep Cloudflare DNS and the tunnel (recommended)

- Nothing in DNS changes. `drawesome.art` and `pb.drawesome.art` already route through the tunnel to the `app` and `pocketbase` service names.
- **No open ports.** cloudflared connects out from the VPS. The firewall can block all inbound traffic except SSH.
- **The VPS IP never appears in DNS**, so attackers can't hit the box directly. Cloudflare keeps its DDoS protection and cache.
- **Switching is just moving the connector.** The tunnel token belongs to the tunnel, not to a machine. The same compose file and token on the VPS bring the same hostnames up there.
- **The catch:** if the token runs on two machines at once, Cloudflare treats them as two replicas of one tunnel and **spreads visitors across both**. That is the split-brain risk. Only one box may ever run cloudflared with this token (see sections 8 and 14).
- cloudflared connects out to Cloudflare on **port 7844** (TCP for `--protocol http2`). It is not 443. Outbound must stay open in ufw and in the Hostinger panel firewall.
- Resend, Stripe and Google OAuth records stay as they are.
- Stripe webhooks, Google OAuth redirect URLs and `PUBLIC_ORIGIN` all use the hostnames, not an IP. **They do not change.**
  - **Stripe:** same endpoint URL, so the same signing secret. A webhook that fails during the freeze gets retried by Stripe, so it is not lost (live mode retries for up to 3 days). Processed-event state lives in app_data and moves with it. Checkout is off today (`STRIPE_CHECKOUT_ENABLED=false` by default).
  - **Google OAuth:** PocketBase handles it. The redirect is `https://pb.drawesome.art/api/oauth2-redirect`, and the client ID and secret are stored **inside pb_data**, so they move with pb_data. Nothing changes in Google Cloud.
  - **Outbound IP changes.** If any key has an IP allowlist (for example a Stripe restricted key, or an OpenRouter or Resend setting), the owner adds the VPS IP before cutover. Owner to check; probably none.

### Option B: move DNS (and maybe the registrar) to Hostinger

Pros:
- One bill and one dashboard.

Cons:
- **Losing the tunnel is the big one.** Tunnel public hostnames need the zone's DNS on Cloudflare. Without the tunnel you would open ports 80/443, put the VPS IP in DNS, and run a reverse proxy with TLS (Caddy or Traefik). That means more moving parts and an exposed IP.
- Every record must be copied exactly: Resend's SPF and DKIM records, plus any MX, CNAME and DMARC records, Google site verification, and AdSense/GAM verification. One miss quietly breaks email or sign-in.
- No Cloudflare cache or WAF in front of the site.

The registrar move is **optional and separate**. Transferring the domain's registration doesn't have to touch DNS hosting, but do it after the server move, never during it. It is not needed for this migration.
- If you do move the registration to Hostinger, keep the **Cloudflare nameservers** set at Hostinger. That keeps DNS and the tunnel exactly as they are.
- Transfers are refused within 60 days of registration or a previous transfer (standard registrar lock).
- If the domain is with Cloudflare Registrar today, it can only use Cloudflare DNS while it stays there. Transferring it out is allowed.
- Whether Hostinger accepts `.art` transfers: **unverified**, check before starting.

**Recommendation: Option A.** Move the server only. DNS and the tunnel stay where they are.

## 5. Email (Resend) does not depend on hosting

- Resend is an HTTPS API. The app calls it the same way from any machine.
- Sending only needs the domain verified in Resend. That means SPF and DKIM records (TXT and MX or CNAME) with the exact values Resend shows. Resend says not to proxy (orange cloud) any CNAME it gives you. DMARC is a recommended extra step (https://resend.com/docs/add-a-domain.md, fetched 2026-11-29).
- These records live in Cloudflare DNS. With Option A they never move.
- Only `RESEND_API_KEY` (and any `RESEND_*` settings) goes into the VPS `.env`, the same as the other keys.
- If PocketBase sends its own mail through Resend SMTP, those settings are stored in pb_data and move with it. Use port 465 or 587. Hostinger's support page says outbound port 25 is not blocked on VPS, but nothing here needs port 25.
- The Resend free-tier limits are covered in the email workstream, not here.

## 6. Image-based deploys

Today the deploy runs `git archive` into the prod folder and then `docker compose build` on the same machine. The new flow:

1. **Build** the app image off the VPS, either on this machine or in GitHub Actions. The `VITE_*` build args are public values. Read them from a local, non-secret `build.env` (never from the server `.env`).
2. **Push** to a **private GitHub Container Registry (GHCR)** package, e.g. `ghcr.io/<owner>/drawesome-app`. Tag it with the git SHA and record the **digest** (`sha256:...`).
3. Build and push **PocketBase** the same way (`drawesome-pb`). It changes rarely.
4. On the VPS, `docker-compose.yml` uses `image: ghcr.io/<owner>/drawesome-app@sha256:<digest>` and has **no `build:` section**. A small `compose.prod.yml` override or a `DEPLOY_DIGEST` variable in a non-secret `release.env` sets the digest.
5. **Deploy script** (`scripts/deploy-image.sh`, to be written by Claude):
   - builds and pushes, and prints the digest;
   - over SSH, saves the current digest to `releases/previous`;
   - backs up app_data to a dated tarball;
   - runs `docker compose pull app && docker compose up -d --no-deps --wait app`;
   - checks `https://drawesome.art/healthz` and `/`;
   - if a check fails, redeploys `releases/previous` on its own.
   - prunes old pre-deploy tarballs (keep about 10).
   - `docker compose up` recreates the app with SIGTERM. server.js finishes its room saves within 8 s, which fits Docker's default 10 s stop grace. **Don't shorten `stop_grace_period`.** If the old container exits non-zero, a room save failed, so stop and look before going on.
6. **Rollback** = `deploy-image.sh --digest <previous>`. The old image stays in GHCR and is cached on the VPS. Keep the last 5 digests on the box (`docker image prune` for older ones). The existing rollback limits carry over: never roll back past the paint-mixing deploy A, and never past wetfix B2 without first removing wetBlend from presets in a new deploy (production-env memory note). The script should refuse any digest it did not deploy itself. The home box's `happypaint-app:pre-*` tags do not exist on the VPS.
7. **Registry tokens:** GHCR only accepts a **classic** personal access token. It does not take fine-grained tokens (GitHub docs, checked 2026-11-29).
   - VPS: a classic token with only `read:packages`.
   - This machine: a classic token with only `write:packages`. Create it from `https://github.com/settings/tokens/new?scopes=write:packages` so `repo` doesn't get added.
   - The owner creates both and runs `docker login ghcr.io` himself. They are never pasted into chat.
   - GHCR storage is "currently free" per GitHub's billing docs, with a month's notice before that changes.
8. The existing safety checks move into the script unchanged, e.g. the privacy-wording guard for the AI chat check. That guard runs `grep -q` on the server `.env` and never prints values.

GitHub Actions or this machine: start with **this machine** (fast, already works, 16 cores). Move to Actions later if wanted. Actions needs `VITE_*` values as repository variables and a `GITHUB_TOKEN` with `packages: write`. Note that `git push` over SSH has hung on this machine before and `gh` is not installed.

**On cutover day, retire the old recipe everywhere.** The deploy recipe in the production-env memory note, `DEPLOY.md` and `RUNNING.md` all say to deploy into `/home/craig/Projects/happypaint`. A later session that follows them would deploy to the stopped home stack, and if it brings cloudflared up, that is split brain. Update all of them in the same hour as the cutover. No feature deploys from the start of the rehearsal until cutover is done.

## 7. Secrets

- The **`.env` lives only on the VPS** (`/opt/drawesome/.env`, mode 600, owned by the deploy user).
- The **owner copies it** from the home box, e.g. `scp` from their own terminal. It never goes through chat, git, the image, or Claude's output.
- Claude never reads `.env` values. Scripts use `grep -q` for "is this set" checks only.
- The image holds no secrets. Only `VITE_*` public values are baked in at build time, the same as today.
- After the move, optionally rotate the tunnel token, the admin key/TOTP, and the OpenRouter and Stripe keys. This is the owner's choice and not required.

## 8. Moving the data

| Data | Size | When | How |
|---|---|---|---|
| `coloring-library/` | 1.2 GB, read-only | Once, days before | `rsync -a --checksum` to `/opt/drawesome/coloring-library/` |
| `app_data/` | 179 MB | At cutover | Pre-sync the day before, final `rsync -a --delete` during the freeze |
| `pb_data/` | 2 MB | At cutover | Same, with PocketBase **stopped** so SQLite is consistent |

Cutover with a **short write freeze** (about 5 to 10 minutes):
1. Announce a short break (optional at today's traffic).
2. On the home box: `docker compose stop app pocketbase`. Leave cloudflared running for now. Visitors get a Cloudflare error page, not a stale site.
3. **Check the app shut down cleanly.** `docker inspect -f '{{.State.ExitCode}}' happypaint-app-1` must print `0`. A `1` means a room save didn't finish, and the log line says which. Don't copy data until this is understood.
4. Final `rsync -a --delete --checksum` of `app_data/` and `pb_data/` to the VPS. pb_data includes `data.db`, `auxiliary.db` and `storage/`. After a clean stop there should be no `-wal` file. If there is one, PocketBase didn't stop cleanly.
5. **Verify without printing data.** Make a sorted `sha256sum` manifest on each side and compare **only the hash of the manifest** and the file count, because file names include room codes. Run `PRAGMA integrity_check` (expect `ok`) on both SQLite files on the VPS copy. `sqlite3` needs installing in the bootstrap. Never print rows or file names.
6. On the VPS: `docker compose up -d app pocketbase`, wait for healthy.
7. On the home box: `docker compose --profile tunnel down`. **Then** on the VPS: `docker compose --profile tunnel up -d cloudflared`. In this order there are never two connectors. The other order lets Cloudflare send half the visitors to the dead home connector.
8. **Make the home stack hard to start by accident.** In the home prod folder, move `.env` to `.env.retired` (no TUNNEL_TOKEN, so cloudflared can't connect) and add a `STOPPED-moved-to-hostinger.txt` note. `restart: unless-stopped` won't bring containers back after `down`, but a deploy recipe or a person might.
9. Smoke test: home page, join a room, draw, chat, coloring sheet, Google sign-in, /admin login, Stripe test webhook (if on).
10. Check the Cloudflare dashboard shows exactly **one** connector, from the VPS IP (owner).

Why not "zero downtime": switching the tunnel connector is instant. But two live app servers would write two different copies of rooms and analytics, the split-brain problem we already had to recover from once. A few minutes of freeze is safer. **Never run two app connectors on the tunnel with different data.** The same goes for PocketBase: only one box serves accounts at a time.

The pre-sync and the rehearsal both put a copy of user data on the VPS before cutover. That is a transfer. Nobody opens or counts the data.

## 9. Backups off the box

Do both:
1. **Hostinger backups:** keep the weekly default. Consider the daily add-on (price unverified). Take a **manual snapshot before every risky change**. Only one snapshot exists at a time, and it may expire after 1 day (unverified).
2. **Nightly off-box backup with `restic`**, run by a systemd timer on the VPS:
   - backs up `app_data/` (its files are written atomically, so a live copy is consistent per file), `pb_data/` (through `sqlite3 .backup` or PocketBase's own backup, never by copying the live `data.db`), and a **separately encrypted** copy of `.env`;
   - skips `coloring-library/` (it doesn't change; a copy stays on the home box and in the repo's source location);
   - sends it to somewhere not at Hostinger. Options: Backblaze B2, a Hetzner Storage Box, or the home box over SSH (the home box would then need an SSH path, e.g. Tailscale). **Prices for these are not checked here.**
   - Keep 7 daily, 4 weekly and 6 monthly copies. Run a **restore test monthly** into a scratch folder.
   - **For the first 7 days, run it hourly.** If the VPS dies outright during that week, the home box only has data from cutover time. Hourly copies cut the loss to at most an hour.
   - The off-box target must exist **before** cutover, not after.
3. The deploy script also keeps a pre-deploy app_data tarball on the VPS, the same as today.

## 10. Security hardening

- **SSH keys only.** Set `PasswordAuthentication no` and `PermitRootLogin no`.
- A **`deploy` user** in the `docker` group. Day-to-day work never uses root.
- **ufw:** deny all inbound, allow outbound, allow SSH (port 22, or limit it to the owner's IP if it is static). No 80/443, because the tunnel connects out.
- Also set the **Hostinger panel firewall** to match, if it has one (unverified feature).
- **unattended-upgrades** for security patches, with automatic reboot at a quiet hour (e.g. 09:00 UTC).
- **fail2ban** on SSH (cheap insurance).
- Containers already drop to non-root users (`node`, `pb`). Ports stay bound to `127.0.0.1`.
- **Docker skips ufw for published ports.** A `ports: "8787:8787"` without the `127.0.0.1:` prefix would be open to the internet even with ufw set to deny. Keep every port bound to `127.0.0.1`, or remove the `ports:` lines on the VPS, since cloudflared reaches the services by name.
- Pin `cloudflare/cloudflared` to a version instead of `:latest`, the same as the other base images.
- Docker log rotation (`max-size: 10m`, `max-file: 5`) so logs can't fill the disk.

## 11. Monitoring

- **Uptime:** a free external check (e.g. UptimeRobot or Better Stack free tier, not compared here) on `https://drawesome.art/healthz` every 1 to 5 minutes, alerting the owner by email or phone.
- **Box health:** a cron script every 5 minutes checks disk over 80 %, memory over 80 %, load over 2 and any container not healthy, and posts to the existing `MOD_ALERT_WEBHOOK_URL` style webhook or by email via Resend.
- **Weekly report:** `docker stats` peak values, disk use, last backup age, and last restore-test date.
- The Hostinger panel shows CPU, RAM and bandwidth graphs too (feature named on the VPS page; details unverified).

## 12. Cost

| Item | Monthly |
|---|---|
| Hostinger KVM 2, first 24 months | ~$8.79 to $8.99 (paid upfront, ~$211) |
| Hostinger KVM 2, after renewal | $14.99 |
| Daily backups add-on (optional) | unverified ($6 to $12 seen) |
| Off-box backup storage (~1 GB of mutable data) | likely under $1 (unverified) |
| Cloudflare DNS + tunnel | $0 (unchanged) |
| GHCR private images | likely within the free allowance (unverified) |
| Resend, OpenRouter, Stripe | unchanged by hosting |

For comparison, DEPLOY.md's earlier DigitalOcean plan was ~$15.60/mo for 2 GB RAM.

## 13. Steps and who does each

| # | Step | Who |
|---|---|---|
| 1 | Buy KVM 2 (US location near players, Ubuntu 24.04 with Docker template). Turn on weekly backups. | **Owner** |
| 2 | Add the SSH public key in hPanel. Send Claude **only the IP**. | **Owner** |
| 3 | Write `scripts/vps-bootstrap.sh` (deploy user, ufw, sshd, unattended-upgrades, fail2ban, log rotation, 2 GB swap, `sqlite3`, `/opt/drawesome`). | Claude |
| 4 | Run the bootstrap on the VPS and check `uname -m`, Docker and Compose versions. Take a Hostinger snapshot of the clean box (it expires after a day). | Claude (owner takes the snapshot) |
| 5 | Write `scripts/deploy-image.sh`, the prod compose override, and the restic backup timer. | Claude |
| 6 | Create two **classic** GitHub tokens: `read:packages` for the VPS and `write:packages` for this machine. Run `docker login ghcr.io` on each. | **Owner** |
| 7 | rsync `coloring-library/` and a first copy of app_data/pb_data. | Claude |
| 8 | Copy `.env` to the VPS yourself (scp). Claude never sees it. Do **not** copy it into the rehearsal folder with the live `TUNNEL_TOKEN` in use (see step 9). | **Owner** |
| 9 | **Rehearsal:** in a separate folder (`/opt/drawesome-rehearsal`, its own data copy), start app + PocketBase with **no tunnel** and an env override that blanks `TUNNEL_TOKEN`, `STRIPE_*`, `RESEND_*`, `MOD_ALERT_WEBHOOK_URL`, so the copy can't email people, charge cards or alert moderators. Test through an SSH port-forward on a **free local port**: `ssh -L 18787:127.0.0.1:8787`. Never use local 8787 or 8090, which are live production on this machine. Run the verify scripts. Stop it and delete the rehearsal folder afterwards. | Claude |
| 10 | Set up the off-box backup target and give the VPS its credentials (in the VPS env file only). | **Owner** (account) + Claude (script) |
| 11 | Pick a quiet cutover time. | **Owner** |
| 12 | Cutover (section 8). | Claude, with the owner watching |
| 13 | Check the Cloudflare dashboard shows the tunnel connector from the VPS only. | **Owner** |
| 14 | Same hour as cutover: update DEPLOY.md, RUNNING.md, MOVING.md and the production-env memory note for the new flow. Retire the git-archive deploy. | Claude |
| 15 | After the 7 quiet days: optionally refresh the tunnel token in Cloudflare and put the new one only in the VPS `.env`. Then a stray copy of the old token can never connect. | **Owner** |

Claude never enters the owner's Hostinger, GitHub or Cloudflare credentials and never changes Cloudflare DNS or tunnel settings. The owner does those steps.

## 14. Rollback

- The **home box stays warm for 7 days**: stack stopped, `.env` renamed, data frozen at cutover, images kept.
- If the VPS has trouble in the first days, use this order:
  1. On the VPS, `docker compose --profile tunnel down`. That stops cloudflared, the app **and PocketBase**. PocketBase must be stopped before pb_data is copied, or SQLite can arrive half-written.
  2. Check the app exited with `0`.
  3. rsync app_data/pb_data **back** to the home box with the same manifest-hash and `integrity_check` steps, to keep anything new.
  4. Rename `.env.retired` back to `.env` at home and run `docker compose --profile tunnel up -d`.
  5. Revert the deploy docs and memory note.
  Users see a few minutes of downtime. DNS doesn't change.
- If the VPS is **unreachable** (so its data can't be copied back): restore the newest restic copy to the home box instead. Up to an hour of drawings and sign-ups made since then are lost (hourly backups in week 1). Say so to the owner before choosing this path.
- If a deploy goes bad later: `deploy-image.sh --digest <previous>`, within the rollback limits in section 6.
- If the VPS itself breaks: rebuild a fresh VPS from bootstrap + restic + GHCR images (target: under 1 hour), or restore the Hostinger backup. A Hostinger restore can take "a few hours", can't be cancelled, and its data can be up to a week old.
- After 7 quiet days: archive the home box's prod folder (including its `backups/` tarballs, which hold user data), then free it up.

## 15. What stays on the home machine

- Development, `npm run dev`, the Preview MCP and UI checks.
- All tests and verify scripts, including throwaway WebSocket test servers.
- **Paid-key runs** (chat-check evals, coloring model bake-offs) on test keys, never on the VPS.
- Image builds (until GitHub Actions takes over).
- The test environment from the production-env memory note.
- A copy of `coloring-library/` and the restic repo password (owner-held).

## Sources (all accessed 2026-11-29)

- Hostinger VPS plans and prices: https://www.hostinger.com/vps-hosting
- Hostinger VPS backups and snapshots: https://www.hostinger.com/support/1583232-how-to-back-up-or-restore-a-vps/
- Hostinger daily backups add-on: https://www.hostinger.com/support/1665153-how-to-activate-daily-backups/
- Hostinger Docker VPS template: https://www.hostinger.com/support/8306612-how-to-use-the-docker-vps-template/
- Hostinger server locations: https://www.hostinger.com/support/1583267-where-are-your-servers-located
- Hostinger WebSocket support on Web/Cloud plans: https://www.hostinger.com/support/which-web-standards-and-connectivity-features-are-supported-at-hostinger/
- Hostinger Node.js support: https://www.hostinger.com/support/?p=1388
- Price cross-checks: https://geekchamp.com/products/hostinger/ (updated Sep 2026), https://learnwithhasan.com/self-hosting-hub/vps-providers/hostinger-vps/ (checked Nov 2026)
- Resend domain records: https://resend.com/docs/add-a-domain.md
- GHCR tokens (classic PAT only): https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry
- GHCR billing ("currently free"): https://docs.github.com/en/billing/concepts/product-billing/github-packages
- Hostinger port 25 on VPS: https://www.hostinger.com/support/7854530-is-smtp-port-25-blocked-on-vps/
- Local: docker-compose.yml, Dockerfile, pocketbase.Dockerfile, DEPLOY.md, MOVING.md, RUNNING.md, scratchpad deploy-release.sh; live `docker stats` and container check on 2026-11-29 (no .env values or production data read).

## Review notes (adversarial review, 2026-11-29)

Rechecked online: the plan table, prices, free weekly backups, the Ubuntu 24.04 Docker template, the backup article (snapshots kept 1 day, only one at a time, restores can't be cancelled), and the US locations (Boston/Phoenix, still unverified). Rechecked in the repo: compose, both Dockerfiles, the room lifecycle and history caps, the shutdown path, sharp use, and image size. No `.env` values or production data were read.

What changed:
1. **GHCR token was wrong.** GHCR takes only **classic** tokens, not fine-grained ones. Added the `write:packages` push token for this machine, which was missing.
2. **Rehearsal port-forward used local 8787, which is live production on this machine.** Changed it to 18787. The rehearsal now runs in its own folder with the tunnel, Stripe, Resend and alert settings blanked.
3. **Cutover connector order.** VPS cloudflared used to start while the home connector was still up, so for a while there were two replicas. Now home goes down first, then VPS cloudflared comes up.
4. **Clean-shutdown check.** server.js exits `1` when a room save fails during shutdown. Cutover and rollback now require exit code `0` before copying, and `stop_grace_period` must not be shortened.
5. **Rollback copied pb_data with PocketBase still running on the VPS.** It now stops PocketBase first and runs the same integrity checks.
6. **Accidental restart of the home stack.** Rename the home `.env`, retire the old deploy recipe (DEPLOY.md, RUNNING.md, memory note) in the same hour, freeze deploys during the migration, and optionally refresh the tunnel token after 7 days.
7. **Data-loss window if the VPS dies in week 1.** Added hourly restic for the first week, a restic restore path, and set up the off-box target before cutover.
8. **Verification printed file names.** Room codes are user data, so now only the manifest hash and the file count are compared. `sqlite3` added to the bootstrap.
9. **Disk:** pre-deploy tarballs are already 1.9 GB at home, so the deploy script now prunes them. Image size confirmed at 985 MB. Added swap.
10. **RAM reasoning made concrete:** rooms load on join and unload when idle, history caps are 20k/12k ops, sharp jobs are small, and GIF export runs in the browser. tfjs/nsfwjs are listed as deps but the server never loads them. The conclusion stands: 8 GB is plenty and CPU is the limit.
11. **Rollback limits** (never past deploy A or B2) now carry over to digest rollbacks.
12. **Hostinger facts:** location change wipes the box, 30-day money-back, AMD EPYC with shared/dedicated not stated, no downgrade mentioned, restore can take hours, weekly backups confirmed free, Docker template confirmed 24.04.
13. **Network:** cloudflared needs outbound 7844, not 443. Docker-published ports skip ufw. Added an outbound-IP allowlist check for API keys.
14. **Stripe/OAuth details:** webhooks retry through the freeze; OAuth secrets and PocketBase SMTP settings live in pb_data. Added registrar-transfer caveats (keep Cloudflare nameservers, 60-day lock, `.art` support unverified).

Remaining doubts:
- Snapshot retention (1 day vs 20), daily-backup price, the exact US VPS locations, vCPU sharing and upgrade downtime: all unverified until hPanel.
- Whether drawesome.art is at Cloudflare Registrar, and whether Hostinger takes `.art` transfers.
- Whether any API key has an IP allowlist (owner to check).
- The 2 GB swap assumes the template ships without swap.
- Resend welcome-email plumbing (app API vs PocketBase SMTP) is decided in the email workstream. Either works from the VPS.
