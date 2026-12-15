# FLOW TERMINAL — Existing Project Audit

_Audit date: 2026-12-15 · Read-only audit: no source, config or data file was changed. The only new file is this one._
_Secrets: `.env` was not opened. No key, secret, token or password appears in this document._

---

## 0. Summary

| Area | Finding |
| --- | --- |
| Overall state | Working local terminal on **real Sahi data**: auth, scrip master, live tick stream, REST quotes/candles/option chain, charts, strategy engine, backtester, forward test, Market Flow, heatmap and order blocks. |
| Verified during this audit | `vitest run` → **21 files, 210/210 tests passed**. Last Playwright run (`apps/e2e/test-results/.last-run.json`) → passed. |
| **Order placement** | **Does not exist.** The brief says the project "already has order placement functionality". It does not. There is **no code that places, modifies or cancels a real Sahi order.** Only an interface (`apps/server/src/trading/execution.ts`) and a risk engine exist. Auth mints **`marketdata.read`-only** tokens. `/api/health` reports `realOrdersEnabled: false`. Paper orders are local simulations. |
| Biggest constraint for options research | **Option premium history in the local DB only starts on 2026-11-06 (Sensex) / 2026-11-11 (Nifty).** Sahi drops expired contracts from its scrip master, so older premium history depends on the local archive. Option **OI is not archived** (the archiver syncs candles without `oi=true`). IV/Greeks from Sahi have been `null` in every chain seen so far. |
| Biggest process risk | The folder is **not a git repository**, and more than one Claude session edits it at the same time. An overwrite cannot be undone. |

---

## 1. Current architecture

```
Browser (React 19 + Vite, :5173)
   │  /api/* (HTTP, proxied)           /ws (JSON frames: tick, orderflow, marketflow, status)
   ▼                                     ▲
Fastify server (:8787, 127.0.0.1)  ──  Gateway (ws server, 30 s heartbeat, latest-tick cache)
   │
   ├─ Composition root: apps/server/src/index.ts  (everything built before listen)
   ├─ api/routes/*            → route modules receive one AppContext (api/http.ts)
   ├─ infrastructure/         → Sahi adapters (auth, scrip master, REST, protobuf tick stream, rate limiter, tick batching)
   ├─ strategy/               → JSON strategies, rules, indicators, engine, option-contract resolver
   ├─ backtest/               → candle simulator, charges, metrics, history sync
   ├─ forward/                → signal-only live forward test (runner, outcomes, report)
   ├─ trading/                → risk engine, sizing, gates, portfolio backtest, execution interface (no live impl)
   ├─ marketflow/ heatmap/ analysis/ settings/
   ├─ application/            → older Phase 4–7 engines (order-flow estimate, legacy analytics, paper, legacy EMA backtest)
   ├─ cli/                    → backtest, research, options-archive, forward replay/report, risk, autotrade-backtest, rr-study
   └─ db/database.ts          → one better-sqlite3 connection (WAL), tables created by inline SQL
             │
             ▼
   apps/server/data/flow.sqlite (gitignored, ~335 MB + WAL)

packages/shared  → types and rules both sides use (stale-tick rule, candle sizes, IST helpers, strategy/backtest/forward/marketflow/heatmap/structure types, treemap)
apps/e2e         → Playwright tests against the running app (real data only)
```

Design traits worth keeping:
- **Provider interfaces** in `apps/server/src/domain/interfaces.ts` (`InstrumentProvider`, `MarketDataProvider`, `OptionChainProvider`, `HistoricalDataProvider`, `MarketDepthProvider`). Sahi classes implement them. Dhan is not implemented.
- **Prices in paise end to end**; conversion to rupees only in UI formatters.
- **No look-ahead by construction**: only candles *closed* at decision time are visible (Sahi timestamps are open times).
- **One Sahi request pacer** (`SahiRateLimiter`) with per-endpoint gaps, UI priority over background jobs, and 429 back-off.
- **Pure, tested functions** for all maths (indicators, rules, outcomes, treemap, OI build-up, aggregation).

Weak spots:
- Route modules and some services call `sqliteDb` directly (no repository layer in older code).
- `AppContext` takes concrete Sahi classes, not the interfaces, so swapping in Dhan is not yet plug-in.
- Schema is inline SQL spread over three files (`db/database.ts`, `trading/settings.ts`, `cli/autotrade-backtest.ts`). No migration versioning.

---

## 2. Technology stack

| Layer | In use | Notes |
| --- | --- | --- |
| Runtime | Node ≥ 24, TypeScript 7, ESM, npm workspaces | `apps/server`, `apps/web`, `apps/e2e`, `packages/shared` |
| Server | Fastify 5, ws 8, pino (via Fastify), zod 4, dotenv, protobufjs 8, csv-parse, otpauth | |
| Storage | better-sqlite3 13 (WAL, `synchronous=NORMAL`) | Drizzle 0.45 is installed with a 2-table partial schema; **no query uses it** |
| Tests | Vitest 5 (in-memory SQLite), Playwright 1.66 (installed Chrome) | 210 unit tests; ~37 browser tests |
| Web | React 19, Vite 8, Lightweight Charts 5, plain CSS with design tokens | **Tailwind not installed** (CLAUDE.md decision not yet applied) |
| Lint | `npm run lint` = `tsc --noEmit` | `eslint.config.js` files exist, but no script runs ESLint |
| Scripts | `scripts/setup.ps1`, `start.ps1`, `validate.ps1`, `e2e.ps1`, `archive-options.ps1` | Windows PowerShell |
| Paid services | None | Within the Rs 2,000/month budget |

---

## 3. Module-by-module findings

### 3.1 Frontend (`apps/web/src`)
- **Shell:** `App.tsx` (213 lines) holds selection, stream mode, timeframe/range, watchlists, health, and view routing. State persists to `localStorage` (wrapped in try/catch). Deep links `?view=` and `?i=`.
- **Views (TopBar `VIEWS`):** Market Flow, Chart, Heatmap, Options, Strategy, Paper.
- **Components:** `TopBar`, `SearchBox` (Ctrl K), `WatchlistRail`, `InstrumentHeader`, `PriceChart`, `MarketDepth` (`DepthPanel`, `OrderFlowPanel`), `OptionChainView`, `StrategyView` + `StrategyWorkbench`, `BacktestPanel`, `ForwardPanel`, `PaperView`, `MarketFlowView` (canvas), `HeatmapView` (treemap), `OrderBlockPanel`, `ui.tsx` (Panel, Badge, Stat, Empty, Segmented, Spinner).
- **Data access:** `lib/api.ts` (fetch wrapper), `hooks/useGateway.ts` (WebSocket with reconnect), `lib/market.ts` (session, candle ranges), `lib/format.ts` (INR/IST formatting).
- **No Auto Trade screen, no Settings screen, no Options Research screen.**

### 3.2 Backend APIs
See section 5 for the full list. One central error handler maps Sahi 401/403 → 401, 429 → 429, other upstream errors → 502, validation → 4xx.

### 3.3 Sahi authentication (`infrastructure/SahiAuthService.ts`)
- `POST {SAHI_AUTH_BASE_URL}/api/v1/apikeys/token` with key id + secret, **scopes `['marketdata.read']` only**, optional TOTP.
- Token cached in memory and in SQLite table `auth_tokens` until expiry (60 s margin), so dev restarts do not spend the daily mint limit.
- Clear messages for 403 (key not approved today), 429 (`MintLimitReached` / rate limited).
- REST 401 or stream close 4401 invalidates the cached token.
- `LIVE_TRADING` is listed in `.env.example` but **not parsed** in `config.ts`; nothing reads it yet.

### 3.4 Live market data and WebSocket
- **Sahi tick stream** (`SahiMarketDataProvider.ts`): protobuf schema parsed once; LTP/QUOTE/DEPTH modes; per-instrument modes (pinned background instruments + UI-requested ones, richer mode wins, 1000-ID cap); diff-based subscribe/unsubscribe/mode-change; exponential reconnect (max 30 s); close codes 4401 / 4408 / 4429 handled (4429 → 2-minute cool-down); feed load + event-loop-delay metrics at `GET /api/stream/metrics`.
- **Tick persistence:** `TickBatchRepository` flushes once per second in one transaction (hard rule 5 respected).
- **Browser gateway** (`api/Gateway.ts`): `/ws`, JSON `GatewayMessage`, heartbeat, replays latest status and ticks to new clients, recomputes staleness via shared `isTickStale` (15 s).
- **Market Flow** pins ~436 instruments (218 F&O cash + 218 futures) in QUOTE mode on one connection; those ticks become minute snapshots, not per-tick rows.

### 3.5 Orders: placement, modification, cancellation
| Item | Status |
| --- | --- |
| Real order place / modify / cancel | **Not implemented.** No call to `/v1/orders` anywhere in `src`. |
| Order-scoped token | Not implemented (auth always requests `marketdata.read`). |
| `ExecutionProvider` interface | Defined (`place`, `modify`, `cancel`, `orderBook`, `positions`, `availableFunds`, `maxQtyByMargin`, `onUpdate`), shaped around audited Sahi facts (no client order id, no bracket/OCO, static IP required). **No implementation** for PAPER/APPROVAL/LIVE. |
| Risk engine / sizing / gates | Implemented and tested (`trading/riskEngine.ts`, `sizing.ts`, `gates.ts`, `settings.ts`). CLI only (`npm run risk`); no API routes, no UI. |
| Paper trading | Manual ticket: `POST /api/paper/orders` fills at the server's latest **fresh** live LTP, lot size validated; local tables only. |
| Order update stream (`/v1/stream/orders`) | Not implemented. |

This matches CLAUDE.md hard rule 2 (real orders only via the auto-trading engine in LIVE mode after all gates). Auto-trading Step 2 (strategy design) **failed** (2–3 trades in 399 sessions) and is waiting for the user's decision.

### 3.6 Charting and indicators
- **Chart** (`PriceChart.tsx`): Lightweight Charts v5, candlestick + volume histogram, IST axis, Indian price format, live update of the forming candle only, timeframe and range selectors, series markers and a custom **zones primitive** (`lib/zonesPrimitive.ts`) for order-block zones and BOS markers.
- **Indicators are server-side only** (`strategy/indicators.ts`): SMA, SMA-seeded EMA, session VWAP (IST reset, labelled approximation), rolling VWAP, highest/lowest/average before index, bid/ask imbalance. `analysis/structure.ts`: Wilder ATR, swings, break of structure, order blocks, zone state.
- **No indicator overlays are drawn on the chart** (no EMA/VWAP lines). Order blocks are the only analytical overlay.
- **Strategy rules** (`strategy/rules.ts`): PRICE_VS_VWAP, EMA_RELATION, BREAKOUT, VOLUME_EXPANSION, OI_CHANGE, BID_ASK_IMBALANCE (live only), CANDLE_PATTERN, PREMIUM_DIVERGENCE, VOLUME_BUILDUP, SWING_REJECTION, HTF_TREND, ORDER_BLOCK, SWEEP_OR_BOS, BREADTH, SPREAD (live only).
- **Order-flow estimate** (`OrderFlowAnalytics.ts`): CVD labelled ESTIMATED; footprint marked unavailable.

### 3.7 Options support today
- **Option chain view:** expiries + chain from Sahi; OI, ΔOI, IV (as returned), LTP, ATM/ITM, PCR from returned OI. Every chain fetch is also stored raw in `option_snapshots` (JSON blob).
- **Contract resolver** (`strategy/options.ts`): nearest expiry (valid until 15:30 on expiry day) → ATM by spot → ITM/OTM offset, from the local scrip master. Shared by live and backtest. `coverageFrom()` clamps premium backtests to the period where "nearest expiry" is knowable.
- **Archiver** (`npm run options:archive`): refreshes the scrip master, then syncs candles for the nearest 2 expiries, ATM ±15 strikes, CE+PE, default 5m, last 45 days. **Syncs without OI.** Meant to run daily via Task Scheduler (`scripts/archive-options.ps1`).
- **Premium backtests** exist for OPTIONS strategies (always long premium, OPTIONS charge preset).

---

## 4. Working vs incomplete modules

### Working (verified by tests and/or real-data runs recorded in `DEVELOPMENT_STATUS.md`)
| Module | Evidence |
| --- | --- |
| Sahi auth with token cache | tests + live use |
| Scrip master import (daily, upsert-only) | 111,403 instruments locally |
| Tick stream + reconnect + per-instrument modes | live; 4408 reconnects observed and recovered |
| REST quotes, candles (paging, 2m from 1m), option chain | live |
| Rate limiter + background retry | tests + live jobs completed |
| Watchlists | e2e |
| Strategy engine (Stage 1) | tests; live evaluation |
| Backtester + charges + research CLI (Stage 2) | tests; 29 stored runs |
| Forward test runner (Stage 3) | replay matched backtest 8/8; live run on strategy #8 |
| Risk engine (Auto-trade Step 1) | 19+ tests |
| Market Flow, Heatmap | e2e + live |
| Order blocks / BOS (chart overlay + API) | e2e `orderblocks.spec.ts`; 31 stored zones |
| Paper ticket (manual) | 8 paper orders stored |

### Incomplete / gaps
| Item | State |
| --- | --- |
| Real order execution (any mode) | Not built (interface only) |
| Auto-trade Steps 2–6 | Step 2 design failed; waiting for user decision; no Auto Trade UI/API |
| Stage 4 paper trading with risk limits + journal | Not started (only the manual ticket) |
| Settings UI | API only (`/api/settings`) |
| Alerts | Stored, never evaluated |
| Liquidity, order-book heatmap, scanner | Not built |
| Indicator overlays on chart | Not built |
| Dhan provider | Not built (by decision) |
| Tailwind, Drizzle queries, ESLint | Decided but not applied |
| Exchange holiday calendar | Unknown to the app |
| Option OI history, local IV/Greeks | Not built |
| Legacy endpoints | `/api/backtest` (old EMA), `/api/analytics/:id` still exist, unused by UI |
| Docs drift | `DEVELOPMENT_STATUS.md` still lists "order blocks" as next, but they are built; it says 154 tests in one place, 201 in another (210 now) |

---

## 5. Existing API endpoints

All under `http://127.0.0.1:8787` (proxied by Vite at `:5173`). **No authentication** on any endpoint (localhost only; see risk R8).

| Group | Method + path | Purpose |
| --- | --- | --- |
| Health | `GET /api/health` | provider, REAL data, credentials set, scrip master time, `realOrdersEnabled:false` |
| Instruments | `GET /api/instruments?q=` · `GET /api/instruments/:id` · `POST /api/instruments/refresh` | search, lookup, force master import |
| Discovery | `GET /api/discovery/underlyings` · `GET /api/discovery/options` | underlyings; CE/PE contracts from master |
| Market | `GET /api/market/quotes?ids=` · `GET /api/market/candles` · `GET /api/market/optionchain/expiries` · `GET /api/market/optionchain` | Sahi REST pass-through (paced, stored) |
| Stream | `POST /api/subscriptions` · `GET /api/stream/metrics` | set UI subscriptions + mode; feed load |
| Order flow | `GET /api/order-flow/snapshot` · `GET /api/orderflow/:id` | estimated order-flow snapshot |
| Watchlists | `GET/POST /api/watchlists` · `DELETE /api/watchlists/:id` · `POST /api/watchlists/:id/items` · `DELETE /api/watchlists/:id/items/:instrumentId` | |
| Strategies | `GET/POST /api/strategies` · `GET/PUT/DELETE /api/strategies/:id` · `GET /api/strategies/templates` · `POST /api/strategies/validate` · `POST /api/strategies/:id/evaluate` · `POST /api/strategies/evaluate` · `GET /api/strategies/:id/evaluations` | |
| Backtests | `GET /api/backtests/defaults` · `POST /api/backtests` · `GET /api/backtests` · `GET /api/backtests/:id` | |
| Forward test | `GET /api/forward` · `POST /api/forward/:strategyId` · `GET /api/forward/signals` · `GET /api/forward/events` · `GET /api/forward/report` · `POST /api/forward/outcomes/refresh` | signal-only |
| Market Flow | `GET /api/marketflow/status` · `GET /api/marketflow/days` · `GET /api/marketflow/day?date=` · `GET /api/marketflow/live` · `POST /api/marketflow/backfill` | |
| Heatmap | `GET /api/heatmap` · `POST /api/heatmap/volume-averages` | |
| Analysis | `GET /api/analysis/orderblocks` | order blocks, swings, BOS |
| Settings | `GET/PUT/DELETE /api/settings` | app thresholds |
| Paper / journal | `GET /api/paper/account` · `POST /api/paper/orders` · `GET/POST /api/journal` · `GET /api/performance` | local simulation only |
| Legacy | `GET /api/analytics/:id` · `GET/POST /api/alerts` · `POST /api/backtest` | superseded |
| WebSocket | `/ws` | `tick`, `orderflow`, `marketflow`, `status` messages |

Sahi endpoints used (all read-only): `POST /api/v1/apikeys/token`, `GET /v1/marketdata/quotes`, `GET /v1/marketdata/candles`, `GET /v1/marketdata/optionchain/expiries`, `GET /v1/marketdata/optionchain`, `WSS /v1/stream/marketdata`, scrip master `assets.sahi.com/external/instruments.csv`.

---

## 6. Database structure

Single SQLite file `apps/server/data/flow.sqlite` (~335 MB + ~24 MB WAL), WAL mode, one connection per process. CLI tools open their own connection to the same file.

| Table | Rows (2026-12-15) | Key / content |
| --- | --- | --- |
| `instruments` | 111,403 | PK `id` (Sahi instrument_id); symbol, underlying, segment, type, option_type, expiry (DD-MM-YYYY), strike/tick in paise, lot size. **Upsert-only** → expired contracts stay. |
| `candles` | 2,935,150 | UNIQUE(instrument_id, size, timestamp); OHLC paise, volume, OI (nullable). 5m 2.47 M, 2m 218 k, 1m 196 k, 15m 29 k, 1d 18 k |
| `ticks` | 83,367 | per-tick LTP (batched); unbounded growth |
| `option_snapshots` | 52 | raw option-chain JSON per fetch |
| `market_flow_snapshots` | 81,750 | PK(trade_date, minute, instrument_id); LIVE / BACKFILL |
| `order_blocks` | 31 | PK(instrument, size, side, ob_time, params) |
| `volume_averages` | 218 | 20-day ADV per stock per day |
| `sectors` | 500 | Nifty 500 industry map |
| `strategies` / `strategy_evaluations` / `strategy_backtests` | 1 / 93 / 29 | JSON configs + logs + results |
| `forward_tests` / `forward_signals` / `forward_events` | 2 / 5 / 415 | forward test |
| `risk_settings` / `risk_state` / `risk_audit` | 0 / 0 / 0 | created by `trading/settings.ts` |
| `autotrade_runs` | 1 | created by `cli/autotrade-backtest.ts` |
| `paper_accounts` / `paper_positions` / `paper_orders` / `journal_entries` | 1 / 1 / 8 / 0 | paper |
| `watchlists` / `watchlist_items` | 2 / 4 | |
| `app_settings`, `alerts`, `analytics_signals`, `backtest_runs` | small | |
| `auth_tokens` | 1 | cached Sahi access token (plaintext; file is gitignored) |

**Local option data coverage (the base for any historical options research):**
| Underlying | Size | Contracts | Rows | From → To |
| --- | --- | --- | --- | --- |
| SENSEX | 5m | 123 | 72,171 | 2026-11-06 → 2026-12-15 |
| NIFTY | 5m | 125 | 170,191 | 2026-11-11 → 2026-12-14 |
| SENSEX | 1m / 2m | 12 / 3 | 8,500 / 2,969 | Dec 2026 only |
| Others (BANKNIFTY, FINNIFTY…) | — | 0 | 0 | not archived |

Known expiries locally: Nifty 7, Sensex 7, BankNifty 3, FinNifty 3. Option candles carry **no OI**.

---

## 7. Integration opportunities (reuse, do not rebuild)

| Need | Reuse |
| --- | --- |
| Pick the right contract at a past time | `OptionResolver` + `optionUniverse` + `underlyingSymbol` (`strategy/options.ts`) |
| Download history safely | `syncCandles` (`backtest/history.ts`), `SahiRateLimiter`, `inBackground`, `retryRateLimited` |
| Read history | `loadCandles`; `candles` table and its unique index |
| N-minute candles | `aggregateMinutes` (`infrastructure/candleAggregation.ts`) |
| Costs | `CHARGE_PRESETS.OPTIONS`, `orderCharges`, `roundTripCharges` |
| Trade simulation + metrics | `backtest/engine.ts`, `backtest/metrics.ts` (premium fills already supported) |
| No-look-ahead rule | `strategy/engine.ts` closed-candle visibility; IST helpers in `@flow/shared` |
| Studies as config | the zod + shared-type pattern of `strategy/schema.ts` |
| Live context | `option_snapshots` raw chains; forward runner's shadow ATM option |
| UI building blocks | `ui.tsx`, `PriceChart` + `zonesPrimitive`, `format.ts`, canvas approach of `MarketFlowView` |
| Background job pattern | `MarketFlowService` / `HeatmapService` (start/stop, background priority, progress) |
| Self-owned tables | the `trading/settings.ts` pattern (module creates its own tables) avoids editing `db/database.ts` |

---

## 8. Risks of modifying existing code

| # | Risk | Why it matters | Mitigation |
| --- | --- | --- | --- |
| R1 | **No git repository** | Any bad edit or overwrite is permanent | `git init` + first commit (excluding `.env`, `data/`) before any change |
| R2 | **Parallel Claude sessions** | Shared files have been overwritten mid-edit before | Check running sessions first; keep new work in new files; touch shared files last and re-read right before editing |
| R3 | Shared hot files | `index.ts`, `api/http.ts` (`AppContext`), `db/database.ts`, `packages/shared/src/index.ts`, `App.tsx`, `TopBar.tsx`, Sahi adapters | New feature = new folder + one registration line in each shared file |
| R4 | Sahi rate limits are shared | Every process on the same key (server, CLI backtests, archiver) shares the ~1 req/s candle limit; a research sync can starve the live UI and Market Flow | Use the shared limiter; run bulk syncs in background priority or after hours |
| R5 | Event-loop blocking | better-sqlite3 is synchronous; heavy scans of the 2.9 M-row `candles` table inside the server can delay the Sahi pong → 4408 disconnects (seen before) | Run heavy research in a CLI or `worker_threads`, not the request path |
| R6 | DB growth and locking | 335 MB already; `ticks` and `option_snapshots` grow without limit; CLI and server write the same file | Consider a separate options-research DB file; add retention later |
| R7 | Changing shared rules | `strategy/options.ts`, `strategy/engine.ts`, `backtest/engine.ts` are used by live, backtest and forward test; a change shifts all their results | Do not change them for research; wrap them |
| R8 | Unauthenticated local API | Vite allows `.ts.net` hosts (Tailscale); anyone on the tailnet could call `/api/paper/orders` or `/api/settings` | Acceptable today (no real orders); must be closed before any LIVE order code |
| R9 | Token stored in plaintext in SQLite | A copied DB file leaks a valid token until 06:00 IST | Never share the DB; consider OS-protected storage before order scopes |
| R10 | Order-scope creep | Hard rule 2: only the LIVE auto-trading engine may hold order scopes | Research code must use the existing `marketdata.read` auth path only |
| R11 | Unverified data | IV/Greeks field names, expired-contract candle availability, holiday calendar | Mark UNVERIFIED; probe before relying on them |
| R12 | Doc drift | `DEVELOPMENT_STATUS.md` partly stale; brief overstated order placement | Update status doc at the end of each stage |

---

## 9. Recommended architecture — Historical Options Research Engine

### 9.1 Goal and boundaries
Study option premium, OI, IV and strike/expiry behaviour on **real archived Sahi data**, with no look-ahead, for any underlying (Sensex, Nifty, BankNifty, stocks — nothing hardcoded). It is **research only**: it never places, modifies or cancels orders, and uses only `marketdata.read` tokens.

### 9.2 The data problem comes first
Sahi drops expired contracts, and the local archive starts in **November 2026**. The research engine is only as good as the archive. So the first job is to widen and deepen the archive. Questions to answer first, each by a small real probe, recorded as VERIFIED/UNVERIFIED:
1. Does Sahi still return candles for an **expired** contract ID that is in the local `instruments` table? (If yes, history can be back-filled for every expiry we know.)
2. Do option candles return OI with `oi=true`, and from when?
3. Do option-chain responses ever contain IV/Greeks for these underlyings?

### 9.3 Layers

```
apps/server/src/optionsresearch/          (new folder; no edits to existing modules except one-line registrations)
  archive/        ArchiveService: scheduled after-close job + CLI
                  - all listed expiries (configurable N), ATM ± band, CE+PE, 1m with oi=true
                  - records coverage per contract/day (what exists, what is missing)
                  - optional intraday chain snapshots (normalised, every K minutes, background priority)
  data/           ResearchRepository: read-only queries over candles + instruments + new tables
                  ContinuousSeries: "ATM CE of nearest expiry", "ATM ± k", "straddle", "1 week to expiry"
                  built point-in-time with OptionResolver (no look-ahead)
  analytics/      pure functions, fully unit-tested:
                  - IV and Greeks from premium (Black-76 / Black-Scholes), labelled ESTIMATED
                  - PCR, OI build-up per strike, max pain, straddle/strangle decay, expiry-day profiles,
                    premium move vs underlying move (effective delta), IV vs realised vol
  studies/        StudyConfig (zod schema + shared type, like strategies)
                  StudyRunner: runs a study over a date range, coverage-aware (skips/flags days without data),
                  reuses backtest/engine.ts + charges for any "trade" style study
  service.ts      orchestrates; heavy runs in a worker thread or CLI
apps/server/src/api/routes/optionsResearch.ts   GET coverage, POST run study, GET runs, GET series
apps/server/src/cli/options-research.ts         npm run options:research -- ...
packages/shared/src/optionsResearch.ts          types + pure maths both sides need
apps/web/src/components/OptionsResearchView.tsx new "Options Research" tab
```

### 9.4 New tables (created by the module itself)
| Table | Purpose |
| --- | --- |
| `option_archive_coverage` | (instrument_id, size, trade_date) → candles received, OI present, source, fetched_at |
| `option_chain_points` | normalised chain snapshot: (underlying_id, expiry, strike, type, time) → LTP, OI, volume, bid/ask, IV-as-returned |
| `option_research_runs` | study config, data coverage used, summary, result JSON, created_at |

Premium candles stay in the existing `candles` table (same shape, same upsert). **Recommended:** put the three new tables, and later the bulk 1m option candles, in a **separate SQLite file** (`options.sqlite`, attached read-only where needed) so the main DB and live tick writes are not slowed or locked by research jobs. This is a decision for you (see 9.7).

### 9.5 Rules the engine must follow
- No look-ahead: a value at time T uses only candles closed by T and only contracts known at T.
- Coverage first: every result shows which days and strikes had data; days with gaps are excluded and counted, never filled.
- Estimated values (computed IV/Greeks, effective delta, max pain from partial strikes) are labelled ESTIMATED.
- Risk-free rate, dividend yield, expiry time (15:30 IST) are settings, not constants.
- No instrument, expiry, strike step or lot size in code; all from the scrip master.
- Sahi calls only through the shared limiter, background priority; bulk syncs run after market hours.

### 9.6 Suggested build order (one step at a time, stop for your OK after each)
1. **Safety:** `git init` + first commit; confirm no other session is editing.
2. **Probes** (9.2) — short CLI, results into `DEVELOPMENT_STATUS.md`.
3. **Archive v2** — wider band, 1m + OI, coverage table, scheduled task; keep the existing archiver untouched.
4. **Continuous series + analytics** (pure, tested).
5. **Study runner + CLI.**
6. **API + Options Research tab.**
7. Validate (build, type-check, unit tests, e2e) and update `DEVELOPMENT_STATUS.md`.

### 9.7 Decisions needed from you
1. **Underlyings to archive** (e.g. Nifty, Sensex, BankNifty, FinNifty, specific stocks) — each adds Sahi requests per day.
2. **Depth vs breadth:** strike band (±15 today) and number of expiries; 1m or 5m.
3. **Separate `options.sqlite`** for research data (recommended) or keep one DB.
4. **Studies to build first** (e.g. ATM straddle decay to expiry, OI build-up vs next-day move, premium divergence, expiry-day behaviour).
5. Whether to proceed with **git init** first (strongly recommended).

---

_No changes will be made until you approve._
