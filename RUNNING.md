# Running and deploying Drawesome

The live stack at **https://drawesome.art** runs on the Hostinger VPS in
`/srv/drawesome` (since 2026-11-29). The app, PocketBase, and the Cloudflare
tunnel are separate services in `docker-compose.yml`, running images built on the
dev machine. **How to deploy, roll back, check, read logs and back up is in
[docs/OPS.md](docs/OPS.md).** In this guide, every production `docker compose`
command runs on the VPS in `/srv/drawesome`, and "the production `.env`" is
`/srv/drawesome/.env` there (edit it as docs/OPS.md says).

On the VPS:
- App: `http://127.0.0.1:8787`, serving the built frontend and `/ws`.
- PocketBase: `http://127.0.0.1:8090`, optional accounts and cloud galleries.
- Cloudflared routes the public domains to the existing services.
- Persistent app state is in `app_data/`; account data is in `pb_data/`.
  Coloring sheets are mounted read-only from `coloring-library/`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the current system map and
[MOVING.md](MOVING.md) for moving the stack. This guide supersedes the older
standalone-Node operating instructions.

## Contact messages and incoming email

Website visitors can reach the team at `/contact` in two ways. A visitor who
chooses email answers a short human check, then opens an addressed draft in
their own email app or copies the address into webmail. They send the draft
from their own account. This works independently of the domain's MX records.
Set `CONTACT_EMAIL` in the production Compose `.env` and recreate the app
service to change the destination. Leaving it empty turns off direct email.

Visitors can also send a private note directly to the site. The server checks
the answer before saving a new message. Open `/admin#contact` to read, resolve,
or delete these notes. A reply address is optional. The contact page works
without a Drawesome account, a CAPTCHA provider key, or an outbound mail relay.

Incoming addresses such as `mail@drawesome.art` and `admin@drawesome.art`
depend on the domain’s MX provider and its alias rules. For a switch to
Cloudflare Email Routing, verify the destination inbox first. Inventory existing
aliases, use Cloudflare’s provider migration instructions to replace the old MX
records and update the existing SPF record, then create the forwarding rules
immediately. Include `hello@` and `safety@` if people have those older addresses.
Send a test from a different mailbox and confirm receipt at the destination.
[Cloudflare mail migration](https://developers.cloudflare.com/email-service/configuration/domains/) ·
[Routing rules and verified destinations](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/)

## Outgoing email (Resend)

The welcome email for new accounts and the emails you write in `/admin#email` go
out through Resend. It is off until `EMAIL_ENABLED=true` and `RESEND_API_KEY` are
in the production `.env`; the owner's steps (domain, Cloudflare DNS records,
tracking off, a sending-only key, the test button) are in
[docs/EMAIL_SETUP.md](docs/EMAIL_SETUP.md). Resend's records live on the `send.`
and `resend._domainkey.` names, so they do not touch the MX or SPF records of
incoming mail above. Welcome emails come from `EMAIL_FROM` (hello@drawesome.art);
admin, test and account-notice emails from `EMAIL_FROM_ADMIN` (admin@drawesome.art).
Replies go to `EMAIL_REPLY_TO`, or `CONTACT_EMAIL` when that
is empty. The send log is `DATA_DIR/email/` (backed up with `app_data/`).

## Deploy an app update

From the dev machine: `ops/gates.sh quick`, then `ops/deploy-vps.sh <commit> <label>`,
then `ops/live-check.sh` (docs/OPS.md, "Ship a release"). The script builds the
image off the VPS (linux/amd64) with only the VPS's public `VITE_*` values, keeps a
rollback image, takes a data snapshot (`drawesome-snapshot`: a SQLite `.backup` plus
`app_data`), and replaces only the app service. Never build on the VPS, and never
deploy by copying files into a server folder (the retired home-machine recipe).

Only the app service needs replacement for frontend/server changes. The public
`VITE_*` values are baked into the image at build time; rebuilding `dist/` anywhere
else does not change the running container. Local environment files and mutable
app data are excluded from the Docker build context.

Clients briefly reconnect during replacement. The server closes sockets with
restart code 1012 and drains pending room writes before exiting; graceful shutdown
is bounded at 8 seconds and reports failure if the drain cannot complete.
A forced process kill or machine power loss cannot provide that guarantee.

Do not use `docker compose down -v`, prune volumes, replace PocketBase, or alter
the tunnel for a routine app update. Keep `ENABLE_CLIENT_SNAPSHOTS` unset;
client-rendered catch-up snapshots remain experimental. Preserve the existing
billing configuration; this deployment does not enable payments.

## Chat checks (operator settings)

Room chat can be checked in every room by the chat gate (word filters, contact
details refused) and by an AI check through OpenRouter. Nobody can turn either
off from a room or from `/admin`; these server settings in the production `.env`
are the only controls. Changing one means recreating the app
(`docker compose up -d --no-deps app`); messages held at that moment are handed
back to their senders, who can send them again. The full rules and the moderator
runbook are in [docs/CONTENT_MODERATION.md](docs/CONTENT_MODERATION.md) section 12.

- `CHAT_GATE_ENABLED=true` turns the gate on in every room with no key: the
  strict filters (contact details refused, mild words masked everywhere, private
  room codes masked in public rooms). It is the default in `docker-compose.yml`
  and `.env.example`, so production runs the strict filters until the key is
  set. `false` with no key keeps the old word filter, which lets contact details
  through: for local development only (a bare `node server.js` with no settings
  also runs it). Works without accounts.
- `CHAT_CHECK_OPENROUTER_API_KEY` turns the AI check on in every room, and with it
  the gate, whatever `CHAT_GATE_ENABLED` says. Use a **dedicated** OpenRouter key,
  never the shared `OPENROUTER_API_KEY` (the check never borrows it). In OpenRouter,
  give that key a guardrail that enforces **Zero Data Retention**: Workspaces >
  Default > Guardrails (openrouter.ai/workspaces/default/guardrails), New Guardrail,
  turn on Zero Data Retention for the Anthropic and OpenAI model groups (or all
  groups), save, then assign it to the chat key under the guardrail's API Keys. The
  request's own zero-retention flag alone still allows "Safety Retention" endpoints
  on a self-serve account; the account-wide switch (Settings > Privacy) would also
  cover the coloring key. Give the key a monthly credit limit too: OpenRouter's
  smallest is $50 a month (2026-11-27), above the app's own $20 cap, so the app's
  ledger stops first and the key's limit is only the backstop. On 2026-11-27 both
  chat models had strict zero-retention endpoints on Google Vertex and Amazon Bedrock
  (the public list at openrouter.ai/api/v1/endpoints/zdr, `safety_retention: false`).
- `CHAT_CHECK_ENABLED=false` is the one way to stop the model calls on purpose,
  for a provider outage or a cost emergency. Chat then runs on the strict filters
  (never unchecked) and no room is told anything. Set it back to `true` (or remove
  it) and recreate the app to resume.
- `CHAT_CHECK_GLOBAL_MONTHLY_USD` (default 20) is the provider cost allowed per UTC
  month for all checks together; OpenRouter's 5.5% credit fee comes on top. To
  raise the budget, raise this **and** the key's limit in OpenRouter, then recreate
  the app; the new cap applies from the restart, and checks resume (within
  today's share, worked out again from the new cap) if the old one was used up. `0` means no AI check (strict filters). `CHAT_CHECK_DAY_FLOOR` (0.5) sets how
  much of an even day's budget each later day keeps.
- `CHAT_CHECK_MODEL`, `CHAT_CHECK_FALLBACK_MODEL` (empty = no fallback, the default since
  the 2026-11-27 eval failed gpt-oss-safeguard) and
  `CHAT_CHECK_PROVIDER_ORDER` (fastest first) come from the owner's eval
  (`node scripts/chat-check-eval.mjs --dry-run` shows what it would send and cost;
  the paid run needs `--i-understand-this-costs-money` and the dedicated key).
- `MOD_ALERT_WEBHOOK_URL` (optional, https) receives one fixed sentence, with no
  names or text, for urgent chat reports, the 50/80/100% budget alerts and the
  fallback alert.
- `INBOX_ENABLED=true` turns on the account inbox at `/inbox` (needs `PB_URL`).

**What the strict filters do.** Whenever the AI check cannot run (no key, the
operator setting, the month's budget or the day's share used up, the provider
down, the key refused or at its limit, the ledger unwritable), every message still
goes through the gate: contact details and blocked words are refused in every room
and mild words are masked in every room. Chat is never delivered unchecked and
never switched off for everyone. The Chat checks card on `/admin` names the reason,
and the server log has one line per change, such as
`[chat-check] strict filters: budget (2026-11-26T14:02Z)`.

**After a deploy with the key:** press `Try one check` on the `/admin` Chat checks
card and confirm the serving provider is a zero-retention one and the latency is
near 0.9 s. The boot log has one `[chat-check]` line with the gate mode, the models
and the budget.

## Advent Calendar (December 2026)

`/advent` shows 25 wrapped doors; each day's coloring page lives under `DATA_DIR/advent/`.
The homepage banner, countdown and snow follow each visitor's own date from November 28
through December 31 and disappear by themselves on January 1. `/admin` → Overview →
**Seasonal homepage** switches them Auto / On / Off at once (no deploy). `/admin` → **Advent**
shows every day, the budget, and Generate / Approve / Reject / Upload replacement / Hide.

| Variable | Default | Meaning |
|---|---|---|
| `ADVENT_AI_ENABLED` | unset (off) | `true` lets the server make missing pages itself (today + 2 days, every 15 minutes; needs `OPENROUTER_API_KEY`). |
| `ADVENT_BUDGET_USD` | `15` | The spend cap for the whole event, CLI runs included. |
| `ADVENT_MODEL` | `AI_COLORING_MODEL` | The image model for advent pages. |
| `ADVENT_AUTO_PUBLISH` | on | `off`: every new page waits for Approve. |
| `ADVENT_PLACEHOLDERS` | off | Tests and staging only. Never in production. |

A page publishes by itself only when every automated check passed, the second image
reviewer ran (`AI_COLORING_SECOND_REVIEW_MODEL` not empty) and the day has no page yet.

**Make the pages with the CLI** (inside the app container, as the `node` user so the server
can read the files; dry run first, it sends nothing):

```bash
docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25          # dry run: prompts + cost
docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25 --live   # spends (about $0.04 a page)
```

Run `--live` only while `ADVENT_AI_ENABLED` is unset. Pages land in `DATA_DIR/advent/inbox/`
and the server imports them within 15 minutes (or at once when `/admin` → Advent is open).
`--hold` keeps them waiting for Approve; `--model ID` tries another model; failed attempts are
still counted against the cap.

**Take a page down:** `/admin` → Advent → **Hide** (instant for new requests). Images are
cached for up to 5 minutes; for an urgent takedown purge the Cloudflare cache for
`drawesome.art/api/advent/days/<N>/*` in your Cloudflare dashboard (Caching → Purge by URL),
then upload a replacement or generate a new one.

## Admin sign-in (two-factor)

`/admin`, `/admin/*` and `/watch/*` sign in with the admin key **and** a 6-digit
code from an authenticator app (Google Authenticator, Authy, 1Password…). The
server issues a session token that lives in the tab's sessionStorage for
`ADMIN_SESSION_HOURS` (default 12) and nothing is saved on the device.

```bash
node scripts/admin-2fa-setup.mjs            # enroll (writes app_data/.admin-totp.json + a backup folder on the Desktop)
node scripts/admin-2fa-setup.mjs --verify 123456   # check a code from the phone
node scripts/admin-2fa-setup.mjs --status   # enrolled? recovery codes left?
node scripts/admin-2fa-setup.mjs --rotate   # new secret + new recovery codes (old phone entry stops working)
```

The backup folder holds the QR code, the manual-entry key and ten one-time
recovery codes (the server keeps only their hashes). Lost phone: sign in with a
recovery code, then `--rotate` and scan again. Lost everything: `--rotate` on
the host; shell access to the box is the last resort by design.

While `.admin-totp.json` is absent (fresh checkout, verify scripts) the raw key
alone still signs in, which is why the harness scripts keep working.

## Verify the release

```bash
ops/live-check.sh            # /, /healthz, the bundle files, page errors, the poster
ops/live-check.sh bots       # paint bots in a fresh unlisted practice room
ssh deploy@2.24.121.228 "docker inspect drawesome-app-1 --format '{{.State.Health.Status}}'"
```

`/healthz` also returns `online: { painting, active, watching, sockets, visitors5m }`,
the same headcount /admin's "Who's on" shows for "Right now". The old
`hpclients` / `hphealth` / `hpstatus` monitors on hp-dev-one read it (CLIENTS = painting +
watching), so a `?` there means the running container predates this field.

`ops/live-check.sh` covers the asset files and the pages loading in a real browser.
Test anonymous drawing and a second client's replay in a fresh
private room. Do not test paint, clear, or chat in a community room. Confirm
coloring sheets and the existing account-service health still work.

Paint bots: in a fresh private room, turn the bots on, see one doodle, send them
home; never test in a community room. `ROOM_BOTS=off` in `.env` switches the
whole bot engine off (no doodles, no Messy Bots rounds, and the Play Messy Bots
page says the bots are resting). `/admin` has two live switches: "Doodle bots in
public rooms" (off by default) and "Pause all paint bots".

Connect (`FRIEND_MESSAGES_ENABLED`, `SOCIAL_HANDLES_ENABLED`, both `false` by
default, both need accounts): with them off the release still ships the art share
sheet, the Wall card (`/wall-card/<id>.jpg`, named in `og:image`), the
reserved-nickname rule and the friend-code mask in public room chat. Read-only
checks: `GET /api/messages/unread` answers `503 messages_disabled`, and a Wall
post's card is a 1200 x 630 JPEG. Before switching messages on: someone must read
the report queue daily, the public Parents, Safety, FAQ and Privacy copy for
messages must ship with it, look at `DATA_DIR/.friends.json` for nicknames the
reserved-name rule would refuse, and confirm AdSense Auto ads is off or excludes
`/messages`. Then set the flags in the production `.env` and recreate the app
container. If the server log says friend-message files could not be removed,
account deletion fails for everyone until those files are deleted from
`DATA_DIR/.messages`.

AI paint buddy (`AI_BUDDY_ENABLED`, `false` by default; needs accounts, Stripe,
`OPENROUTER_API_KEY` and the room bots): first run the owner's real-key check,
`node scripts/buddy-try.mjs "a cat in a hat"` from a checkout with the key in the
environment (it costs about a tenth of a cent per run; try ten ideas, as the
buddy spec's section 10.4 describes), then set `AI_BUDDY_ENABLED=true` and
recreate the app container. Caps: `AI_BUDDY_CAP_MONTHLY_PLAN_USD` (1.00),
`AI_BUDDY_CAP_YEARLY_PLAN_USD` (0.50), `AI_BUDDY_MAX_REQUEST_USD` (0.02),
`AI_BUDDY_GLOBAL_MONTHLY_USD` (25), `AI_BUDDY_DAILY_REQUESTS` (40). `/admin`
"Pause all paint bots" stops Buddy at once; `AI_BUDDY_ENABLED=false` and a
recreate switch it off. If account deletion answers `buddy_erasure_failed`,
`DATA_DIR/.ai-buddy.json` is damaged: move it aside (it holds only one-way codes
and counters). If `/admin` shows `resting: cost_guard`, a request cost more than
`AI_BUDDY_MAX_REQUEST_USD`: fix the model or raise the setting and recreate; that
breaker does not reopen by itself.

Homepage poster pictures: `POSTER_PICTURES` empty or `on` shows every picture;
`off` shows headlines only; a comma list (`mona-lisa,snail,whale`) allows only
those. Recreate the app container after changing it. It takes effect on the next
page load; tabs that are already open keep what they have.

## Roll back the app

```bash
ops/rollback-vps.sh --list
ops/rollback-vps.sh pre-<label>-<stamp>     # the tag ops/deploy-vps.sh printed
```

Use the exact dated rollback tag recorded for a release when available
(docs/OPS.md, "Roll back"). Keep the
existing data mounts; never overwrite newer user artwork with an old backup as
part of an ordinary code rollback. Restore data only as a separately reviewed
recovery operation.

Paint mixing (brushmix deploy B, 2026-11-28): after deploy B, never roll back
to an app image built before deploy A (`docker image ls` CreatedAt before
2026-11-26 12:13 UTC), such as the one tagged `pre-brushmix-a-20261126T121327Z`.
A tag's name says when it was made, not when its image was built. Such an image
does not understand `mixModel: "vivid"`, so it shows every vivid stroke
unmixed (and its checkpoints are built that way) until it is rolled forward;
no op is lost. To undo the new look instead, ship the seven mixing presets and
`BOT_DABS.paint` back to `"km"`: saved vivid strokes keep rendering as vivid.

## Mac development

Install Git and Node.js 24.x for macOS. Running `git --version` on a new Mac
may prompt you to install Apple's Command Line Tools. Check `node --version`
and `npm --version` in a new Terminal window. The Mac installs its own native
dependencies from the lockfile. [Node.js downloads](https://nodejs.org/en/download)

Use a GitHub account with access to the repository. If you prefer a graphical
sign-in, GitHub Desktop can clone it into `~/Projects/happypaint`. Then start
at the `cd` command below. [GitHub Desktop cloning guide](https://docs.github.com/en/desktop/adding-and-cloning-repositories/cloning-a-repository-from-github-to-github-desktop)

To clone and start the realtime server in Terminal, run:

```bash
mkdir -p ~/Projects
git clone https://github.com/craigcampbell/happypaint.git ~/Projects/happypaint
cd ~/Projects/happypaint
npm ci
node server.js
```

Open a second Terminal tab:

```bash
cd ~/Projects/happypaint
npm run dev
```

Visit **http://127.0.0.1:5175**. Vite reloads frontend edits and forwards API,
room and coloring-sheet requests to the local server on port 8787. Restart
`node server.js` after server edits. To check the backend in a browser, visit
**http://127.0.0.1:8787/healthz**. Press Control-C in each tab to stop.

A fresh checkout supports guest painting, rooms, and the private contact inbox
without a production environment file or Docker. Local server data goes in
the ignored `.data/` folder. To try the contact page's email option, start
the backend with `CONTACT_EMAIL=artist@example.test node server.js`. Use
sandbox credentials for work on paid features and a local PocketBase for
account work.

### Coloring sheets on the Mac

The optional coloring library (1.2 GB, the owner's sheets) is not in git. Copy
it once from the VPS (one ssh connection; your key must be on the VPS, see
docs/OPS.md):

```bash
cd ~/Projects/happypaint
mkdir -p coloring-library
rsync -a deploy@2.24.121.228:/srv/drawesome/coloring-library/ coloring-library/
```

Restart the local server after the copy and open
**http://127.0.0.1:5175/api/coloring-sheets** to check the count. The
production collection contained 6,294 sheets when this guide was written.

### Continue in Codex

Open `~/Projects/happypaint` as the local project folder in Codex. If you
use the Codex CLI, run `codex` from that directory. A useful first request
is “Read ARCHITECTURE.md and AGENTS.md, start the local drawing site, and
check that two guests can draw in a room.” [Codex quickstart](https://developers.openai.com/codex/quickstart/)

Use GitHub to hand changes between the two development machines. Push
completed work from the first machine, then run `git pull --ff-only` on a
clean `main` checkout on the other before starting. Deploying to the VPS is
described in [docs/OPS.md](docs/OPS.md).

Security-relevant defaults (2026-09 audit, `node scripts/security-verify.mjs`):

- `node server.js` listens on **127.0.0.1 only**. To test from a phone/tablet on
  the LAN, opt in with `HOST=0.0.0.0` (the Docker image sets this itself).
- Local data lives in `.data/` unless `DATA_DIR` is set.
- `cf-connecting-ip` is believed only from the tunnel: `TRUSTED_PROXY_HOSTS`
  (compose sets `cloudflared`) or, when unset, loopback/private-range peers.
  A tunnel running on the HOST rather than in compose needs
  `TRUSTED_PROXY_HOSTS=` (empty) in `.env`, or every visitor shares one
  rate-limit bucket.
- The repo `.env` sets `PB_URL`, which turns the private-room account gate on.
  Harnesses that join private rooms as guests need `PB_URL= POCKETBASE_URL=`.

## Troubleshooting

- On the VPS, `docker compose ps` in `/srv/drawesome` shows the app healthy.
- If local health succeeds but the public URL fails, inspect the existing tunnel
  status. DNS/tunnel account changes are owner-operated; do not recreate them.
- If a deploy serves stale UI, inspect the public entry-script filename and try
  an ordinary reload. The service worker refreshes the shell from the network;
  API and billing responses are never cached by it.
- Read the app logs on the VPS (docs/OPS.md, "Read logs on the VPS"). Do not paste
  credentials, private room contents, or account records into public issues.
