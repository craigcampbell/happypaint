# Moving the whole stack to another machine

Production runs on the Hostinger VPS ([docs/OPS.md](docs/OPS.md)). To move it to a new server, follow
[ops/vps/BOOTSTRAP.md](ops/vps/BOOTSTRAP.md). This page explains what has to move and the order that
keeps data safe.

The app is **three containers** (app + PocketBase + the Cloudflare tunnel) plus one folder
(`/srv/drawesome` on the VPS). Nothing else on the host needs to travel except the snapshot job
(`ops/vps/`).

## What makes up "the app"
- **Code**: the repo. The app image is built on the dev machine for linux/amd64 and shipped
  (`ops/deploy-vps.sh`). The server never builds; `docker-compose.override.yml` makes compose run the
  shipped images.
- **Config**: `.env` on the server only (`TUNNEL_TOKEN`, keys, the public `VITE_*` values). The owner
  copies it. It never goes through chat, git, an image or an agent's output.
- **Data**: bind-mounted folders in the project folder:
  - `pb_data/`: PocketBase: accounts, Google-provider config, galleries, uploads.
  - `app_data/`: room murals, saved art, coloring-sheet picks, admin key, metrics.
  - `coloring-library/`: the 6,294 sheets (full PNGs + thumbnails). ~1.2 GB, read-only.
- **Cloud-side (nothing to move)**: the Cloudflare tunnel + DNS + hostname routing, and the Google
  OAuth client. They live in the owner's Cloudflare/Google accounts and work from any machine
  running the containers. The tunnel token is account-scoped, not tied to a machine.

## Move it (the order matters)
1. Prepare the new box: [ops/vps/BOOTSTRAP.md](ops/vps/BOOTSTRAP.md) steps 1 to 5 (users, firewall,
   Docker, the folder, images, the snapshot job).
2. Freeze the old box: `docker compose stop app pocketbase`, and check the app exited with code 0
   (a 1 means a room save failed).
3. Copy `app_data/` and `pb_data/` (rsync, or unpack the newest snapshot). Compare both sides with
   `ops/mf.sh app_data pb_data` and run `PRAGMA integrity_check` on both SQLite files. Never print file
   names or rows: they are user data.
4. Start app + PocketBase on the new box and check `/healthz`.
5. Tunnel: stop the old connector **first** (`docker compose --profile tunnel down` on the old box),
   then start it on the new one. Never run two connectors with different data.
6. Rename the old box's `.env` (e.g. `.env.retired`) so nothing can start the old tunnel, then run
   `ops/live-check.sh all`.

The move on 2026-11-29 followed exactly these steps (`ops/cutover.sh`, kept as a reference).

> Run production on **one** machine at a time. Two app copies write two different sets of rooms and
> analytics (split brain), and only one PocketBase may serve accounts.

## Local stack for testing
`docker compose up -d` (no `tunnel` profile) runs app + PocketBase on a dev machine with no token.
Never start the `tunnel` profile on a dev machine.

## Tips
- Treat `coloring-library/` as read-only data. Copy it once.
- `scripts/backup.sh` makes one tarball of `pb_data` + `app_data` + `.env` for a self-hosted box.
  Production uses `drawesome-snapshot` on the VPS and the Mac pull instead (docs/OPS.md, "Backups").
- Nothing uses absolute host paths: every volume in `docker-compose.yml` is relative to the folder,
  so the same compose file works wherever the folder lands.
