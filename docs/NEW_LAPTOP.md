# Moving FLOW TERMINAL to a new laptop (Windows 11)

The code is on GitHub (private repo `rajeshjeni1209/FLOW-TERMINAL`). The **data** (database + options dataset) and your
**Sahi key** are not on GitHub — the data travels as one zip file, the key you type again.

## On the OLD laptop
1. Make the transfer zip (the app may keep running):
   ```powershell
   cd C:\Users\Admin\Downloads\flow-terminal-starter\flow-terminal
   powershell -ExecutionPolicy Bypass -File scripts\export-data.ps1 -Zip
   ```
   Result: `Desktop\flow-terminal-transfer.zip` (~870 MB): the database (instruments, candles, watchlists, strategies,
   paper / replay / auto-trade records; the cached Sahi token is removed), the NIFTY/SENSEX options dataset with its
   SHA256 checksums, research probes, and Claude Code's notes. Your `.env` (Sahi key) is **not** included.
2. Send the zip — any of these:
   | Way | Size limit | Notes |
   | --- | --- | --- |
   | Pen drive / external disk | any | fastest; no internet |
   | Google Drive (drive.google.com → New → File upload) | 15 GB free | sign in with the same Google account on the new laptop and download |
   | Gmail | 25 MB attached; larger becomes a Drive link by itself | uses your Drive space |
   | WhatsApp Desktop / Web → "Message yourself" → Document | 2 GB | open WhatsApp Web on the new laptop and download |
   | Telegram → Saved Messages | 2 GB (4 GB Premium) | same idea |
   | Windows Quick Share / Nearby sharing | any | both laptops on the same Wi-Fi, Bluetooth on |

   **Smaller option (116 MB):** `scripts\export-data.ps1 -NoDataset -Zip -To $HOME\Desktop\flow-terminal-db-only` packs only
   the database; on the new laptop download the 825 MB options dataset straight from its source with
   `scripts\download-dataset.ps1` (step 4b).
3. When the new laptop works: stop the app here (close its window) and switch off auto-start
   (`scripts\autostart.ps1 -Remove`), so both laptops do not use the same Sahi key at once.

## On the NEW laptop
1. **Install** (once):
   - Node.js **24 LTS** or newer — https://nodejs.org (default options).
   - Git — https://git-scm.com/download/win (default options).
   - Google Chrome (only for the browser tests).
2. **Get the code** (PowerShell; sign in to GitHub when the window asks — the repo is private):
   ```powershell
   cd $HOME\Downloads
   git clone https://github.com/rajeshjeni1209/FLOW-TERMINAL.git flow-terminal
   cd flow-terminal
   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
   ```
   `setup.ps1` installs the dependencies, creates `.env` from `.env.example` and builds.
3. **Sahi key**: open `.env` in Notepad and fill `SAHI_KEY_ID=pk_...` and `SAHI_SECRET=sahi_sk_...`
   (from the Sahi dashboard). A regular key must be approved in the Sahi dashboard every trading day; a **TOTP key**
   (`SAHI_TOTP_SECRET=`) needs no daily approval — better for running unattended. Never share or commit `.env`.
4. **Data**: download the zip, then
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\import-data.ps1 -From $HOME\Downloads\flow-terminal-transfer.zip
   ```
   It unzips, puts the database and dataset in `apps\server\data`, and checks them (database integrity, dataset SHA256).
   (Use `-From ...\flow-terminal-db-only.zip` if you sent the small database-only zip.)

   4b. **Only if you sent the database-only zip** — download the options dataset (825 MB, resumable, SHA256-checked):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\download-dataset.ps1
   ```
5. **Start**:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\start.ps1
   ```
   Open http://127.0.0.1:5173. Auto Trade settings, watchlists and paper records come from the database.
   Check: top-right Server / Feed / Auth dots green during market hours; Auto Trade → "Running" after 09:15.
6. **Keep it running during market hours** (run once, yourself):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\keep-awake.ps1                    # on charger: no sleep, lid close does nothing
   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Archive 736320,10854  # start at login + daily option archive 16:00
   ```
   Undo with `keep-awake.ps1 -Undo` / `autostart.ps1 -Remove`.
7. **Optional — Claude Code notes**: the zip's `claude-memory\` folder holds Claude Code's notes about how you work.
   Open Claude Code once in the new `flow-terminal` folder, then copy the files into
   `%USERPROFILE%\.claude\projects\<folder named after the flow-terminal path>\memory\`.

## Check that everything works
```powershell
powershell -ExecutionPolicy Bypass -File scripts\validate.ps1     # build, type-check, unit tests
```
Then in the app: Chart → SENSEX loads candles; Replay Practice → a 2025 date loads (uses the dataset);
Live Paper → option chain appears.

## Notes
- Market data needs no static IP. A registered static IP matters only for LIVE orders, which stay locked
  (see DEVELOPMENT_STATUS.md › LIVE gates).
- If localhost requests start timing out after a long sleep, restart Windows (2026-12-18: thousands of TIME_WAIT
  sockets never expired and exhausted the ports).
- Sahi limits token mints per day; the new laptop mints its own token on first start.
