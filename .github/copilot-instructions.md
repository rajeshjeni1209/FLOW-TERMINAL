# FLOW TERMINAL — Project instructions

This file is the single source of truth for how this project is built. `.github/copilot-instructions.md` is an identical copy; change both together. Current progress lives in `DEVELOPMENT_STATUS.md`.

## Product
FLOW TERMINAL is a local, multi-asset trading analytics terminal for the Indian market (NSE/BSE), running on Windows 11.
- Indices (Sensex, Nifty, BankNifty, FinNifty…), stocks, futures and CE/PE options are supported **equally**. Sensex is only the first instrument tested — never write Sensex-only (or any instrument-only) logic.
- Instruments, instrument IDs, expiries, lot sizes, strike steps and strikes are **never hardcoded**; they come from the provider's scrip master / option chain at runtime.

## Stack
- **Runtime:** Node.js LTS + TypeScript (ESM), npm workspaces: `apps/server`, `apps/web`, `packages/shared`.
- **Server:** Fastify, ws (browser gateway at `/ws` + Sahi tick-stream client), pino logging, zod (env + strategy config validation), better-sqlite3 + Drizzle ORM, Vitest.
- **Web:** React + Vite + TypeScript + Tailwind + TradingView Lightweight Charts.
- **Shared:** `packages/shared` holds types and rules used by both sides (stale-tick rule, candle sizes, strategy config/evaluation types, IST helpers).

Known gaps between this decision and the code (see `DEVELOPMENT_STATUS.md`): the UI currently uses plain CSS with design tokens (Tailwind not yet installed); Drizzle is installed but queries use better-sqlite3 directly; `npm run lint` is a TypeScript type-check (ESLint not yet configured).

## Data providers
- **Sahi API first** (https://docs.sahi.com/), **Dhan** (paid Data API plan, DhanHQ v2) later.
- Both sit behind the provider interfaces in `apps/server/src/domain/interfaces.ts`: `MarketDataProvider`, `InstrumentProvider`, `OptionChainProvider`, `HistoricalDataProvider`, `MarketDepthProvider`. New providers implement these; application code must not depend on a specific provider.
- Read the provider's official docs before using any endpoint, field, payload or packet layout. **Never invent** endpoints, fields or instrument IDs. Anything not confirmed is marked **UNVERIFIED** in `DEVELOPMENT_STATUS.md`.

### Sahi notes
- Scopes are narrowed per token, whatever the key allows (the user's key has full access). All market-data code mints **`marketdata.read`-only** tokens and never calls order endpoints. Only the auto-trading engine in **LIVE** mode — after every LIVE gate in hard rule 2 passes — may mint a token with order scopes (`orders.write`, `orders.read`, `positions.read`, `funds.read`) and call order endpoints, from a registered static IP (Sahi returns `403 IP_NOT_ALLOWED` otherwise).
- **Read-only account exception (user decision 2026-12-16):** the trade journal / discipline guard may mint a separate token with **only `orders.read` and `positions.read`** and call **only** `GET /v1/orders`, `GET /v1/orders/{id}`, `GET /v1/orders/{id}/trades` and `GET /v1/positions`. It must never request `orders.write` or `funds.read`, never call any write endpoint, and must cache its token separately from the market-data token. Sahi exposes today's orders only; past trades come from the user's exported tradebook.
- Auth: key id (`pk_…`) + secret (`sahi_sk_…`) exchanged at `apis.sahi.com/api/v1/apikeys/token`. The token expires at **06:00 IST**. A regular key must be **approved each trading day** in the Sahi dashboard (TOTP keys use `SAHI_TOTP_SECRET` instead). The token is cached in the local DB until expiry so restarts don't spend the daily mint limit.
- API base `direct.sahi.com`. **Prices are in paise** end to end. `instrument_id` comes from the Sahi scrip master.
- Tick stream: max **5 connections per token** (close code 4429 beyond that).
- **UNVERIFIED (live):** market-depth levels, option-chain Greeks/IV, instruments per connection, historical candle range. The docs state depth is 5 or 20 levels, IV/Greeks may be null, and the limit is 1000 instruments per connection, but none of these has been confirmed against live data yet. The docs do **not** state how far back candle history goes.

## Credentials
- `SAHI_KEY_ID` and `SAHI_SECRET` (optional `SAHI_TOTP_SECRET`) — from environment variables / `.env` only. Optional later: `DHAN_CLIENT_ID`, `DHAN_ACCESS_TOKEN`.
- `LIVE_TRADING` (default `false`): must be `true` in `.env` — plus a typed confirmation in the UI each day — before LIVE mode can send any order. Never set it from code or the UI.
- App login (user decision 2026-12-20): `APP_DEFAULT_PASSWORD` creates the first login password (stored only as a scrypt hash; later changes go through the login screen), `APP_RECOVERY_EMAIL` receives the "Forgot password" one-time code, sent through `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS` (Gmail App Password). Every `/api` route except `/api/auth/*` and `/api/health`, and the `/ws` stream, require the session cookie.
- Never hardcode credentials, never commit `.env`, never log secrets. `.env.example` lists every variable without values.

## Budget
Max **Rs 2,000 per month** in total. Ask before adding any paid dependency or service.

## Hard rules
1. **Real Sahi data only.** Never use fake or mock live data. Never invent endpoints, fields or instrument IDs; mark anything unverified as UNVERIFIED. (Unit tests may use synthetic candles to test pure logic; they never feed the running app.)
2. **Real orders only through the auto-trading engine in LIVE mode, and only when every LIVE gate passes** (user decision 2026-12-15): backtest on unseen data ≥ 100 trades, positive expectancy after charges, profit factor ≥ 1.3, drawdown < 15 %, 30 trading days of PAPER with positive expectancy; `LIVE_TRADING=true` in `.env`; a typed confirmation in the UI each day; a registered static IP; an order-scoped token. Default mode is PAPER. Nothing else in the codebase (strategy engine, backtests, forward test, Market Flow, research tools) may ever place, modify or cancel an order. Never loosen the gates or retune until they pass.
3. **Signals are analytical, not profit guarantees.** Stale or incomplete data means a visible warning and **no new signals**.
4. **Estimates are labelled.** CVD and footprint are estimates and must be labelled so. Broker depth is **not** the full exchange order book.
5. **Batch SQLite writes; never block the event loop** (ticks are flushed in batches).
6. **Run build, lint and tests after every step.** Update `DEVELOPMENT_STATUS.md` after every stage.
7. Never hardcode instruments, IDs, expiries, lot sizes, strike steps or instrument-specific logic.

## Stage plan
Work **one stage at a time** and stop for the user's **"next stage"**.
- **Phase 1 — Foundation:** workspace, SQLite, Sahi auth, scrip master, tick-stream client with reconnect, minimal live-tick screen.
- **Stage 1 — Strategy engine:** JSON-config strategies, rule-by-rule status, score, invalidation, unit tests.
- **Stage 2 — Backtest on historical data:** no look-ahead, charges and slippage included, re-runnable (CLI + UI).
- **Stage 3 — Live forward test:** signal-only, no money, daily report vs backtest.
- **Stage 4 — Paper trading:** risk limits and a journal.
- **Stage 5 — Auto-trading engine (replaces "design only", user decision 2026-12-15):** BACKTEST > PAPER > APPROVAL > LIVE with one strategy + risk engine; order: risk engine → backtest → paper → Auto Trade screen → approval → live, stopping for the user's OK after each step. Risk limits, sizing, order safety, kill switch and gates as specified in DEVELOPMENT_STATUS.md › Auto trading.

## Working conventions
- Commands (Windows): `scripts\setup.ps1` (first run), `scripts\start.ps1` (dev), `scripts\validate.ps1` (build → type-check → tests; stops on first failure), `scripts\e2e.ps1` (Playwright browser tests against the running app with real data; run after UI changes, while no other session is editing — the dev server restarts on every edit). npm: `npm run dev | build | lint | test | validate`, `npm run strategy -- validate <file.json> --underlying <id>`, `npm run backtest -- --strategy <id> --from <date>`, `npm run research -- --family PRICE|VOLUME ...`, `npm run forward:report -- --strategy <id> --compare`, `npm run forward:replay -- --strategy <id> --from <date>`, `npm run capture:report -- --date <day>` (order-flow capture, `docs/ORDERFLOW_CAPTURE.md`), `npm run capture:simulate`. The forward runner (`apps/server/src/forward/`) is signal-only and must never place orders. Cloud deployment (user decision 2026-12-21): Oracle Always Free VM, `scripts\deploy-oracle.ps1 -Server ubuntu@<ip>` (builds on the laptop, uploads, installs a release, restarts the systemd service; see `docs/DEPLOY_ORACLE.md`); the app stays on 127.0.0.1; since 2026-12-27 (user decision) it is public over HTTPS through Tailscale Funnel (`sudo tailscale funnel --bg 8787`, off: `sudo tailscale funnel --https=443 off`) so any phone can open it — the app login is then the only gate, and no other port is opened. Run the app on **one** machine at a time (same Sahi key).
- Node may not be on the Git Bash PATH; scripts locate `C:\Program Files\nodejs` automatically.
- Times are IST. Sahi candle timestamps are candle **open** times; only **closed** candles may be used for decisions (no look-ahead).
- Sahi history limits (probed): intraday candles from ~Aug 2024, daily from Dec 2016, index volume only from Jul 2025; candle requests are rate-limited (429 at ~1.5 req/s) — pace history syncs at ~1 req/s.
- Options: Sahi drops expired contracts from its scrip master; the local `instruments` table is upsert-only and `npm run options:archive` stores premium candles, so premium history only exists from when archiving started. Contract selection (nearest expiry → ATM → offset) lives in `apps/server/src/strategy/options.ts` and is shared by live and backtest; premium backtests are clamped to the period where "nearest expiry" is knowable. Index scrip-master rows have no underlying symbol — derive it from the option chain, never hardcode it.
- Tests use an in-memory SQLite DB (`apps/server/vitest.config.ts`) and never touch `apps/server/data/flow.sqlite`.
- Keep `packages/shared` the single home for rules both sides need (e.g. `isTickStale`).
