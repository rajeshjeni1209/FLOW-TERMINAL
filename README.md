# RJ Terminal

Local, multi-asset trading analytics terminal for the Indian market (NSE/BSE): indices (Sensex, Nifty, BankNifty, FinNifty…), stocks, futures and CE/PE options, all supported equally — no instrument is hardcoded. Market data comes from the **Sahi API** (Dhan planned later) using a **market-data-only** key.

**No real order placement code exists.** Signals are analytical, not profit guarantees; stale data shows a warning and blocks new signals.

Project rules, stack and stage plan: [`CLAUDE.md`](CLAUDE.md). Progress, decisions and UNVERIFIED items: [`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md).

## Stack
Node.js LTS + TypeScript · Fastify · ws · pino · zod · better-sqlite3 (+ Drizzle ORM) · Vitest · React + Vite · TradingView Lightweight Charts · npm workspaces (`apps/server`, `apps/web`, `packages/shared`).
Tailwind is the decided styling approach but is not installed yet — the UI currently uses plain CSS design tokens (see DEVELOPMENT_STATUS.md › Gaps).

## Quick start (Windows 11)
Requires Node.js LTS (24+).

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1     # installs deps (no compilers needed), creates .env from .env.example, builds
# edit .env: set SAHI_KEY_ID / SAHI_SECRET (market-data-only key)
powershell -ExecutionPolicy Bypass -File scripts\start.ps1     # API 127.0.0.1:8787 + UI http://127.0.0.1:5173
```

**New laptop?** Follow [`docs/NEW_LAPTOP.md`](docs/NEW_LAPTOP.md) (clone, setup, Sahi key, import the data zip, keep-awake, auto-start).

A regular Sahi key must be approved in the Sahi dashboard each trading day; the token expires at 06:00 IST. Deep links: `?i=<instrumentId>&view=market flow|chart|options|strategy|paper` (`terminal` still opens Chart).

| Script | Purpose |
| --- | --- |
| `scripts\setup.ps1` | Checks Node, installs deps (`npm ci --ignore-scripts` + esbuild step; uses better-sqlite3's bundled Windows binary, so no Python / C++ tools), creates `.env`, builds |
| `scripts\start.ps1` | Refuses to start if ports are busy or `.env` is missing, then `npm run dev` |
| `scripts\validate.ps1` | Build → type-check → tests; exits non-zero on the first failure |
| `scripts\export-data.ps1` | Packs the database (tokens removed) + options dataset for another computer; `-Zip` makes one file |
| `scripts\import-data.ps1` | `-From <folder or .zip>`: puts the data in place and verifies it (integrity, SHA256) |
| `scripts\download-dataset.ps1` | Downloads the NIFTY/SENSEX options 1m dataset from its public source (resumable, SHA256-checked against `apps/server/reference/dataset-dhan-1min`) |
| `scripts\keep-awake.ps1` | On charger: no sleep / hibernate, lid close does nothing (`-Undo` to revert) |
| `scripts\autostart.ps1` | Task Scheduler: start the app at login; `-Archive <ids>` daily option archive; `-Remove` |
| `scripts\e2e.ps1` | Browser tests (Playwright, installed Chrome) against the running app with real Sahi data — desktop, laptop and phone. `-Ui` to pick/watch tests, `-Headed` to see Chrome, `-Report` for the last report, `-Grep <text>` to filter. Read-only: never places orders |

npm: `npm run dev`, `npm run build`, `npm run lint` (currently a type-check), `npm run test`, `npm run validate`, `npm run strategy -- validate <file.json> --underlying <instrumentId>`.

Backtests and research (Stage 2), re-runnable on fresh data:
```powershell
npm run backtest -- --strategy <id> --from 2024-09-02                       # saved strategy; --to defaults to yesterday
npm run backtest -- --file my.json --underlying 736320 --from 2025-01-01 --fixed 20 --no-sync
npm run research -- --family PRICE --underlying 736320 --cross 10854 --design 2024-09-02:2025-12-31 --test 2026-01-01 --sync
npm run options:archive -- --underlying 736320                              # archive option premiums (run daily after 15:30)
npm run rr-study -- --underlying 736320 --lot 20 --cross 10854 --cross-lot 65   # reward:risk study (targets 1:1…1:12, stops, breakeven/trailing)
npm run forward:report -- --strategy <id> --compare                          # live forward-test daily report (Stage 3)
npm run forward:replay -- --strategy <id> --from 2026-12-08 --to 2026-12-14  # replay the forward pipeline over past sessions
```
Sahi history: intraday from ~Aug 2024, daily from Dec 2016; index volume only from Jul 2025; option contracts only while listed — run `scripts\archive-options.ps1 -Underlyings 736320,10854` daily (Task Scheduler) so premium backtests can grow. OPTIONS strategies are backtested on the option premium. Results and conclusions are in DEVELOPMENT_STATUS.md.

## Stage plan
| Stage | Scope | Status |
| --- | --- | --- |
| Phase 1 | Foundation: SQLite, Sahi auth, scrip master, tick stream with reconnect, live-tick UI | Done |
| Stage 1 | Strategy engine: JSON-config strategies, rule-by-rule status, score, invalidation | Done |
| Stage 2 | Backtest on Sahi history: no look-ahead, charges + slippage, re-runnable | Done |
| Stage 3 | Live forward test: signal-only, daily report vs backtest | Built — running |
| Stage 4 | Paper trading with risk limits and journal | Next |
| Stage 5 | Real-order **design only**: manual approval, flag OFF, kill switch, audit log | — |

Work proceeds one stage at a time.

## Layout
```
apps/server       Fastify API + /ws gateway, SQLite
  src/index.ts          composition root, error handler, shutdown
  src/api/              Gateway (browser WS), routes: market, watchlists, trading, strategies
  src/strategy/         schema (zod), indicators, rules, engine, repository, live service, templates
  src/application/      order flow, paper trading, legacy analytics/backtest
  src/infrastructure/   Sahi auth, scrip master, tick stream (protobuf), REST provider, tick batching
  src/domain/           provider interfaces (Dhan implements the same later)
  src/cli/              strategy CLI
  strategies/templates  strategy JSON templates (no instrument IDs)
  test/                 Vitest, in-memory SQLite
apps/web          React UI: Terminal, Options, Strategy, Paper
packages/shared   types and rules shared by server and UI
```

## UI
Left menu: **Market** (Market Flow, Chart, Order Flow, Heatmap, Options) · **Research** (Strategy) · **Paper trading** (Auto Trade — the S/R setup traded automatically on paper; Live Paper — index + option charts, option chain with buy/sell and S/R signals; Replay Practice — any past day with index, option chain and option chart). Older notes below.

- **Terminal** — quote header, candles + volume (IST axis, 1m–1d), broker depth ladder, order flow with estimated CVD
- **Options** — CE | strike | PE chain with OI, ΔOI, IV, LTP; ATM/ITM; PCR from returned OI
- **Strategy** — strategy workbench (templates, JSON editor, live rule-by-rule evaluation) + Backtest panel (date range, slippage, charges, sizing, results, previous runs)
- **Forward test** (in the Strategy tab) — start/stop a signal-only live run per strategy, today's signals with 5/15/30-min moves and option premium, daily report vs backtest
- **Paper** — basic manual paper ticket, positions, orders, journal (Stage 4 replaces this)

Shortcuts: `Ctrl K` search · `Alt 1–4` switch views.

## Data rules
- Prices are paise end to end; times are IST.
- Stale = no trade (or, for feeds without trade time, no receive inside market hours) within 15 s ⇒ warning, no signals, no paper fills.
- Strategies decide on **closed** candles only (Sahi timestamps are candle open times).
- CVD is a labelled estimate; footprint is unavailable; depth is a broker snapshot, not the full book.
- Ticks are batched to SQLite once per second. The Sahi token is cached locally until 06:00 IST.

## Troubleshooting
| Symptom | Check |
| --- | --- |
| "Local server unreachable" | Is `start.ps1` running? Port 8787 free? |
| Banner about SAHI_KEY_ID | `.env` credentials missing |
| "not approved for the current trading day" | Approve the key in the Sahi dashboard (or use a TOTP key) |
| "mint limit reached" | Wait for 06:00 IST; the cached token is reused automatically |
| Strategy always NEUTRAL / STALE | Market closed, or the instrument isn't subscribed (select it; stream QUOTE/DEPTH) |
| Search returns nothing | Scrip master still importing — use **Retry import** |
