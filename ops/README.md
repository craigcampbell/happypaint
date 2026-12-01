# ops/

Tools for running production from a dev machine (macOS or Linux, bash 3.2+). The runbook is
[docs/OPS.md](../docs/OPS.md); start there.

- `deploy-vps.sh`, `rollback-vps.sh`: ship a commit to the VPS, or go back to an image already there.
- `gates.sh`: the release gates. `live-check.sh` (+ `checks/`): after-deploy checks.
- `with-vps-secret.sh`, `stripe-api.sh`: paid or live-key runs without printing the key.
- `vps/`: copies of the VPS scripts and config, and how to rebuild the box.
- `backup-mac/`: the twice-daily backup pull onto the Mac's external drive.
- `mf.sh`, `cutover.sh`: historical, from the 2026-11-29 move.
