# Order-flow capture

Records NIFTY futures, option quotes, spot and India VIX for later research. Market data only: no order, funds or account call.
Off unless `ORDERFLOW_CAPTURE=true`. Live view: **Order Flow** tab, or `GET /api/capture/status`.

## Schedule (IST, weekdays)

| Time | Action |
|---|---|
| 08:45 | Refresh the scrip master if today's copy is missing |
| 09:00 | Choose and subscribe the instruments; retried every 20 s until it works |
| 09:15–15:30 | Every futures, spot and VIX tick; one option snapshot per minute |
| 15:31 | Close files, write `analysis.json` and `CAPTURE_REPORT.md`, back up with SHA-256 |

Files: `/opt/flow/data/orderflow/<day>/{fut,idx,opt,events}_<HHMM>_<ms>.ndjson.gz`, a new file every 15 minutes, never deleted by the app.
Backup: `/opt/flow/data/orderflow-backup/<day>/`. That is the **same disk**, so also copy to the laptop:
`powershell -ExecutionPolicy Bypass -File scripts\pull-orderflow.ps1 -Server ubuntu@<ip>`.

Alerts go to the server log, the Order Flow tab and the recovery e-mail. There is no holiday calendar, so an exchange holiday also sends the 09:16 "no ticks" alert.

## Deploy (only after approval, never 09:00–15:45 IST)

1. Back up the settings: `cp /opt/flow/shared/.env /opt/flow/shared/.env.before-capture`
2. Add to `/opt/flow/shared/.env`: `ORDERFLOW_CAPTURE=true`, `ORDERFLOW_CAPTURE_UNDERLYING_ID=<index id>`, `ORDERFLOW_CAPTURE_VIX_ID=<VIX id>`
3. From PowerShell, not Git Bash (its `tar` cannot read Windows paths): `powershell -ExecutionPolicy Bypass -File scripts\deploy-oracle.ps1 -Server ubuntu@<ip>`
4. Check `/api/health`, the log line "Order-flow capture enabled", and that the paper engines started.

## Rollback

There is no database change, so both ways are safe at any time outside market hours.

- **Capture off, new version stays** (about 10 s): set `ORDERFLOW_CAPTURE=false` in `/opt/flow/shared/.env`, then `sudo systemctl restart flow-terminal`.
- **Back to the old version:** `ls -1t /opt/flow/releases`, then `ln -sfn /opt/flow/releases/<old> /opt/flow/app && sudo systemctl restart flow-terminal`.

Captured files stay in place either way.

## Reports

- One day: `npm run capture:report -- --date YYYY-MM-DD` (`--recompute` re-reads the raw files)
- All days and the Dhan check: enter values in `backtest_cvd_orb/dhan_first_hour_cvd.csv`, then `npm run capture:report -- --all`
- Simulated replay: `npm run capture:simulate`
