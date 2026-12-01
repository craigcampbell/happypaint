# Deploying Drawesome

**Production runs on a Hostinger VPS (since 2026-11-29).** Deploys, rollbacks, release gates, live
checks, logs, the production `.env`, backups and the secrets rules are all in
[docs/OPS.md](docs/OPS.md). The scripts are in `ops/`.

The short version, from the dev machine:

```bash
ops/gates.sh quick                    # lint, build, unit tests (production's chat settings, no keys)
ops/deploy-vps.sh main r5             # build linux/amd64 here, ship, snapshot, swap the app, check
ops/live-check.sh                     # the live site after the deploy
ops/rollback-vps.sh --list            # if needed: ops/rollback-vps.sh pre-r5-<stamp>
```

The VPS never builds images, and its `.env` never leaves it.

## History

- **Until 2026-11-29** production ran in Docker on the home machine (hp-dev-one). Deploys copied the
  changed files into its folder and rebuilt the image there. That recipe is retired. The old folder
  is a stopped fallback until 2026-12-06 (docs/OPS.md, "hp-dev-one").
- **September 2026** this page described a DigitalOcean droplet run through the DigitalOcean MCP,
  with `scripts/deploy-remote.sh`. That plan was superseded. The script now refuses to run (it
  built on the server). The old text is in git history: `git log -p -- DEPLOY.md`.
- The move to the VPS was planned in
  [docs/hosting-move-plan-2026-11-29.md](docs/hosting-move-plan-2026-11-29.md) and carried out with
  `ops/cutover.sh` (historical). Rebuilding the VPS: [ops/vps/BOOTSTRAP.md](ops/vps/BOOTSTRAP.md).
