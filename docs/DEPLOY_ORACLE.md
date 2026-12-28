# Running FLOW TERMINAL on the Oracle Cloud free server

The app runs 24×7 on an **Oracle Cloud Always Free** VM, so the laptop can be switched off.

| Item | Value |
|---|---|
| Server | Oracle Always Free **VM.Standard.E2.1.Micro** (x86_64, 1 GB RAM + 2 GB swap, 45 GB disk), region India South (Hyderabad) |
| OS | Ubuntu 24.04, time zone Asia/Kolkata |
| Login | `ssh -i %USERPROFILE%\.ssh\flow_oracle ubuntu@<public-ip>`. The private key lives only on the laptop; never share it. |
| App | systemd service `flow-terminal`. It starts on boot and restarts if it crashes. It listens on **127.0.0.1:8787 only**. |
| Access | **Public via Tailscale Funnel** (user decision 2026-12-27): `https://flow-terminal.<your-tailnet>.ts.net` opens on any device, no Tailscale app needed. Enable: `sudo tailscale funnel --bg 8787`; back to tailnet-only: `sudo tailscale funnel --https=443 off` then `sudo tailscale serve --bg 8787`. No port other than SSH is opened in the VM firewall. |
| Data | `/opt/flow/data/flow.sqlite`, with a daily backup at 16:05 IST to `/opt/flow/backups` (7 kept). |
| Secrets | `/opt/flow/shared/.env` (chmod 600), copied from the laptop. It is never put in git. |
| Cost | ₹0. Always Free shape; the account is **not** upgraded to Pay As You Go. |

## Rules

- **Run the app on one machine at a time.** The laptop and the server use the same Sahi key: two running copies mint two tokens, hold two sets of stream connections (limit 5 per token) and keep two separate paper records. When the server is running, do not start `scripts\start.ps1` on the laptop, and disable laptop autostart.
- With Funnel on, the app login (scrypt password, 5 wrong tries → 5-minute lock, HttpOnly SameSite=Strict cookie) is the only gate — use a long password.
- LIVE orders stay locked (`LIVE_TRADING=false`). The server IP is not registered with Sahi.

## Update the app after a code change

```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy-oracle.ps1 -Server ubuntu@<public-ip>
```

The script:

1. Builds on the laptop.
2. Uploads only what the server runs.
3. Installs it as a new release in `/opt/flow/releases`. It reuses `node_modules` when `package-lock.json` is unchanged and keeps the 3 newest releases.
4. Restarts the service and waits for `/api/health`.

The database and `.env` are not touched.

| Option | What it does |
|---|---|
| `-Setup` | One-time machine setup: swap, Node 24.18.0 (checksum verified), sqlite3, systemd service and backup timer. |
| `-CopyEnv` | Copies the laptop `.env`, with `FLOW_DB_PATH` rewritten to `/opt/flow/data/flow.sqlite`. |
| `-CopyDb` | Copies the laptop database with cached tokens removed. If the server already has a database it refuses unless you add `-Force`; the old copy is moved to `/opt/flow/backups/replaced-*.sqlite`. |
| `-SkipBuild` | Uses the current build output instead of building again. |

## Everyday commands (over ssh)

| What | Command |
|---|---|
| Live logs | `journalctl -u flow-terminal -f` |
| Status / restart | `systemctl status flow-terminal`, `sudo systemctl restart flow-terminal` |
| Backup now | `/opt/flow/bin/backup.sh` |
| Memory | `free -h` |
| Tailscale | `tailscale status`, `tailscale serve status` |

## Restore a backup

```bash
sudo systemctl stop flow-terminal
gunzip -c /opt/flow/backups/flow-YYYY-MM-DD.sqlite.gz > /opt/flow/data/flow.sqlite
rm -f /opt/flow/data/flow.sqlite-wal /opt/flow/data/flow.sqlite-shm
sudo systemctl start flow-terminal
```

## Limits of the free machine

- 1 GB RAM is enough for the server and its live engines. Research, backtest and dataset CLIs, and the 825 MB options dataset, stay on the laptop.
- The VM was created as E2.1.Micro because the Ampere A1 shape was out of capacity in Hyderabad. If A1 becomes available, create one with the same SSH key and run `deploy-oracle.ps1 -Setup -CopyEnv -CopyDb`. That machine is ARM, and npm installs the matching better-sqlite3 prebuild there.
