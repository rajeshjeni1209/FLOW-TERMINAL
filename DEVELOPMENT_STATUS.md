# Development Status

_Last updated: 2026-12-15. Project rules and stack: see `CLAUDE.md` (single source of truth)._

## Current status
| Stage | Status |
| --- | --- |
| Phase 1 — Foundation | **Done.** Real Sahi data flowing: auth (token cached until 06:00 IST), scrip master, tick stream with reconnect, REST quotes/candles/option chain, live terminal UI. |
| Stage 1 — Strategy engine | **Done** (2026-12-15). JSON-config strategies, 6 rules with PASS/FAIL/NO_DATA, score, freshness, invalidation, API + UI + CLI validator; 64 tests passing. Fresh-signal path not yet observed live during market hours. |
| Stage 2 — Backtest on historical data | **Done** (2026-12-15), started on the user's request to backtest + research a strategy. Backtester, charges, CLI, UI, history probe, strategy research. See Stage 2 section. |
| Stage 3 — Live forward test | **Built** (2026-12-15): runner, signal log, outcomes, daily report, replay; live run started on Sensex (strategy #8). Evidence accumulates daily. |
| Stage 4 — Paper trading | **Next** — waiting for "next stage" (a basic manual paper ticket exists from earlier work). |
| Auto trading (replaces Stage 5) | Step 1 risk engine done; **Step 2 backtest: design failed (2–3 trades in 399 sessions), unseen 30 % untouched** — waiting for the user's decision. |
| Analytics track — Market Flow | **Done** (2026-12-15). See "Analytics track" below. |
| Analytics track — Market heatmap | **Done** (2026-12-15). |
| Analytics track — Order blocks | **Done** (2026-12-15). Next: liquidity → order-book heatmap → scanner, each on the user's OK. |
| Historical Options Research Engine | **Phase 0 safety + 0.5 probes + Phase 1 design done** (2026-12-15) — design only, no engine code. Waiting for approval of Phase 2. See its section below. |

Last validation (2026-12-20, new laptop): validate ✔ (build, type-check, 273/273 unit tests); Playwright 46 passed, 10 skipped.

## Decisions
- **Product:** FLOW TERMINAL, a local multi-asset trading analytics terminal for the Indian market (NSE/BSE). Instruments are never hardcoded: indices (Sensex, Nifty, BankNifty, FinNifty), stocks, futures and CE/PE options are supported equally. Sensex is only the first instrument tested.
- **Stack:** Node.js LTS + TypeScript, Fastify, ws, pino, zod, better-sqlite3 + Drizzle ORM, Vitest. Frontend: React + Vite + TypeScript + Tailwind + TradingView Lightweight Charts. npm workspaces: `apps/server`, `apps/web`, `packages/shared`. (Replaces the original .NET/ASP.NET/EF Core/xUnit plan; the unused `Flow.*` .NET leftovers were deleted 2026-12-15.)
- **Data provider:** Sahi API first (https://docs.sahi.com/), Dhan (paid Data API plan) later. Both behind `MarketDataProvider`, `InstrumentProvider`, `OptionChainProvider`, `HistoricalDataProvider`, `MarketDepthProvider`.
- **Sahi:** market-data-only key; token expires 06:00 IST; a regular key must be approved each trading day (TOTP keys excepted); prices in paise; `instrument_id` from the scrip master; tick stream max 5 connections per token.
- **Credentials:** `SAHI_KEY_ID`, `SAHI_SECRET` (optional `SAHI_TOTP_SECRET`; later `DHAN_CLIENT_ID`, `DHAN_ACCESS_TOKEN`) from environment variables only. Never hardcoded, never committed.
- **Budget:** max Rs 2,000 per month; ask before adding any paid dependency.
- **Hard rules:** real Sahi data only (no fake/mock live data, no invented endpoints/fields/IDs, unverified ⇒ UNVERIFIED); no real order placement code in current stages; signals are analytical, stale data ⇒ warning and no new signals; estimates labelled, broker depth ≠ full book; batch SQLite writes, don't block the event loop; build + lint + tests after every step; update this file after every stage.
- **Way of working:** one stage at a time; stop and wait for "next stage".

## Stage plan
1. **Phase 1 — Foundation:** workspace, SQLite, Sahi auth, scrip master, tick-stream client with reconnect, minimal live-tick screen. ✔
2. **Stage 1 — Strategy engine:** JSON-config strategies, rule-by-rule status, score, invalidation, unit tests. ✔
3. **Stage 2 — Backtest on historical data:** no look-ahead, charges and slippage included, re-runnable.
4. **Stage 3 — Live forward test:** signal-only, no money, daily report vs backtest.
5. **Stage 4 — Paper trading:** risk limits and a journal.
6. **Stage 5 — Design only, no real-order code:** manual one-tap approval, feature flag OFF, kill switch, audit log; entry criteria only after good paper results and explicit user confirmation.

## Gaps between the decisions and the code (no code changed yet)
- **Tailwind:** decided, but the UI uses plain CSS with design tokens (`apps/web/src/terminal.css`); Tailwind is not installed.
- **Drizzle ORM:** installed with a partial schema (`apps/server/src/db/schema.ts`), but all queries use better-sqlite3 directly and tables are created by inline SQL in `db/database.ts`.
- **Lint:** `npm run lint` is `tsc --noEmit`; ESLint is not configured.
- **`WEB_PORT`:** listed in `.env.example` but not read; the UI port is fixed at 5173 in `apps/web/vite.config.ts`.
- **`.NET` leftovers:** removed 2026-12-15 (`Flow.*` projects and `Flow.sln` deleted).
- **Legacy pieces superseded by the stage plan:** old fixed EMA backtest (`/api/backtest`, "Legacy backtest" panel) until Stage 2; old `/api/analytics/:id` endpoint (no longer used by the UI); manual paper ticket until Stage 4; alerts are stored but never evaluated.

## UNVERIFIED (consolidated)
- **Live, not yet confirmed (docs describe them):** market-depth levels (docs: 5 or 20 per side by feed type); option-chain IV/Greeks (docs: IV in %, null when untracked; Greeks only with IV — field names unconfirmed, every chain observed so far returned Greeks null); instruments per connection (docs: 1000).
- **Not documented:** how far back candle history goes per timeframe; whether expired option/future contracts keep candle history; request rate limits (one docs summary mentioned candles 2/s & 250/min, quotes 1/s — not found on the reference page).
- **Not yet observed live:** the fresh-signal path of the strategy engine during market hours; tick-stream reconnect behaviour under real disconnects.
- **Exchange holidays:** not known to the app; weekdays 09:15–15:30 IST are treated as the session.

## Stage 2 — Backtest on historical data (2026-12-15)

Started on the user's request ("build a strategy, test it on old data, analyse years of data").

### Built
- `apps/server/src/backtest/`: `engine.ts` (candle-by-candle simulator reusing the Stage 1 engine), `charges.ts` (approximate Indian charges, presets FUTURES / OPTIONS / EQUITY_INTRADAY / NONE, all editable), `metrics.ts`, `history.ts` (Sahi paging + throttling + 429 back-off, SQLite cache), `service.ts` (validate settings → sync → run → persist).
- Simulation rules (no look-ahead): evaluate at each candle close with only closed candles; fill at the next candle open; exit-rule exits at the next open; stop/target checked on later candles, gap through a level fills at the open, a candle touching both levels counts as STOP; intraday square-off at the configured time or the session's last candle; adverse slippage per fill (target fills without slippage); charges per order; sizing by risk (rounded to lot) or fixed quantity; today is never included.
- Report: trade list (entry/exit, reason, qty, gross, charges, net, R, rules at entry), net P&L, win rate, profit factor, avg win/loss, expectancy, avg R, max drawdown (closed-trade equity), max losing streak, by day / time of day / weekday / month, equity curve, blocked-signal counts, warnings.
- Re-runnable: `npm run backtest -- --strategy <id> --from YYYY-MM-DD` (CLI) and the Backtest panel in the Strategy tab (with previous runs). Runs saved in `strategy_backtests`. API: `POST /api/backtests`, `GET /api/backtests`, `GET /api/backtests/:id`, `GET /api/backtests/defaults`.
- Research tool: `npm run research -- --family PRICE|VOLUME ...` — fixed hypothesis grid, ranked on a design period only, then ONE held-out test + a cross-instrument check.
- Legacy fixed EMA backtest panel removed from the UI (old `/api/backtest` endpoint still exists, unused).
- Fixes found on the way: candle cache was `INSERT OR IGNORE`, so a cached partial (chart) candle was never replaced by final values — now an upsert; backtest/evaluation ~3.5× faster (cached number formatters, integer IST day keys, sorted fast path) with identical results.
- Tests: 79 passing (15 new backtest tests: next-open fills, stop-first, gaps, slippage, exit rules, square-off, session end, date range, max trades, short P&L, no look-ahead, risk sizing, charges, metrics).

### Verified on real Sahi data (probed 2026-12-15)
- **History depth:** daily candles from **2016-12-19**; intraday (1m–1h) from **2024-08-16/19**. Same for Sensex (#736320) and Nifty 50 (#10854).
- **Rate limit:** HTTP 429 `RATE_LIMITED` after ~55 candle requests at ~1.5 req/s. Sync now paces ~1 req/s and retries 429 with back-off (5/15/30/60 s).
- **Index volume:** Sahi returns **volume 0 for every index candle before July 2025** (Sensex and Nifty 50; ~99–100% non-zero from Jul 2025). VWAP and volume rules therefore return NO_DATA on index history before Jul 2025, and strategies using them cannot signal there.
- **Scrip master:** index rows have no `symbol`/`underlying_symbol`; the index → futures/options link was derived from the index's option chain. Futures lot sizes change between expiries (Sensex 20 for Dec-2026, 25 from Jan-2027; Nifty 65; BankNifty 30).
- Template 01 (VWAP+EMA trend) on Sensex 5m, 2024-09-02 → 2025-12-31: 115 trades, 23.5% win, PF 0.40, net −₹22,510 (charges ₹14,238).

### UNVERIFIED (Stage 2)
- Charge rates (STT, exchange, stamp, SEBI, GST, ₹20/order brokerage) are approximations — check against a Sahi contract note.
- Option premium history: not used. Expired contracts are not in the scrip master; whether Sahi keeps their candles is unknown. Option strategies are simulated on the underlying (warned in every result).
- Historical futures (continuous) not available for the same reason; index-level P&L × current futures lot is a proxy (historic lot sizes differed).

### Strategy research result (2026-12-15) — no strategy recommended
Method: fixed hypothesis grid → rank on a design period only (bar: ≥ 40 trades and profit factor ≥ 1.1) → ONE held-out test + Nifty 50 cross-check. Sizing 1 lot of the nearest index future (Sensex 20, Nifty 65); FUTURES charges; 0.01% slippage; index-level P&L as a futures proxy. 512 configs tried in total (selection bias grows with this number).
- **PRICE family** (EMA stack, breakout + EMA filter, EMA cross; 5m/15m; long/short; SL 0.2/0.4%; 1.5/3R; full/morning window; optional EMA-cross exit) on Sensex, design 2024-09-02 → 2025-12-31: **0 of 256 passed**; only 6 were net-profitable. Best: 5m breakdown short, morning — 166 trades, PF 1.08, net +₹36,990, max DD −₹72,586.
- **VOLUME family** (VWAP/volume rules; design 2025-07-01 → 2025-12-31 because index volume starts Jul 2025): **0 of 256 passed** — best had 18 trades (too few to judge).
- Informational only (not a selection step): the PRICE near-miss on unseen data — Sensex 2026: 119 trades, PF 1.01, net +₹4,639, DD −₹83,415; Nifty design PF 1.17 / Nifty 2026 PF 1.05. **Gross P&L was positive in every run but charges (₹50–80k) consumed most or all of it.** Time-of-day results flip between periods (noise).
- Conclusion: with Sahi index data and these rule types, no simple intraday strategy shows a robust edge after realistic costs. The near-miss is saved as `apps/server/strategies/research/breakdown-short-5m-morning.candidate.json`, clearly labelled NOT validated, for Stage 3 forward-testing only.
- Re-check anytime on fresher data: `npm run research -- --family PRICE --underlying <id> --cross <id> --design <from>:<to> --test <from> [--sync]`.

### Stage 2 add-on — user strategy: hammer + index-vs-premium divergence + premium volume (2026-12-15)
User's spec (choices confirmed): volume build-up on the **option premium**; hammer → CE and shooting star → PE; **divergence** comparison; **5m**.
- New rules: `CANDLE_PATTERN` (HAMMER / SHOOTING_STAR at a fresh N-candle extreme; wick ratio, close position, min range; on index or premium), `PREMIUM_DIVERGENCE` (index makes a fresh extreme against the option while its premium does not make a new low), `VOLUME_BUILDUP` (recent avg vs prior avg; index or premium). Schema: premium rules require segment OPTIONS.
- Option leg: `strategy/options.ts` resolves the contract at each decision — nearest expiry (expiry day valid until 15:30) → ATM by spot → ITM/OTM offset — from the scrip master (no hardcoding). Same resolver live and in backtests. Levels (stop/target) are on the premium; evaluations report the contract.
- Backtests of OPTIONS strategies now simulate the **premium** (always bought; OPTIONS charges); a signal without a premium candle at entry is skipped and counted. For an underlying proxy, use segment FUTURES.
- **Correctness guard:** the local scrip master only knows contracts imported so far (one import, 2026-12-15) and Sahi drops expired ones, so "nearest expiry" is only trustworthy after the last known expiry. Premium backtests are clamped to that date (estimated from listed-expiry spacing when no expired contract is known) with a warning.
- Archive: `npm run options:archive -- --underlying <id>` / `scriptsrchive-options.ps1` (Task Scheduler, after 15:30) — refreshes the scrip master, then stores candles of the nearest 2 expiries, ATM ±15 strikes, CE+PE. Expired contract rows stay in the local table, so premium history grows with every run. First run: Sensex 124 contracts / 72,152 candles, Nifty 124 / 169,146.
- Templates `05-hammer-divergence-ce.json`, `06-shooting-star-divergence-pe.json` (20% premium stop, 2R, window 09:30–14:30, square-off 15:15).
- Tests: 100 passing (21 new: patterns, divergence, build-up, resolver incl. expiry-day roll and ITM/OTM, coverage, premium levels, premium fills, missing-premium skip, schema).
- **Results (real data):** full strategy — premium coverage today is only Sensex 2 sessions (0 setups) and Nifty 4 sessions (1 CE trade −₹315, 1 PE trade −₹275): mechanics verified, no statistical meaning. **Index-only component** (pattern at a fresh 10-candle extreme, 5m, SL 0.2%, 2R, futures proxy, 2024-09-02 → 2026-12-14): Sensex hammer 468 trades, win 27.8%, PF 0.45, gross −₹3.88L; Nifty hammer 472, 30.7%, PF 0.51, gross −₹3.09L; shooting stars PF 0.72 / 0.77. A fresh-low hammer on 5m index candles is a losing long signal even before costs; any edge must come from the premium filters, which can only be judged via the archive and the Stage 3 forward test.

### Stage 2 add-on — user's chart: higher-low hammer / lower-high shooting star, R:R study (2026-12-15)
User shared a Sensex 2m chart (tops, the 84,098 low, three higher-low hammers) and asked for high win rate with 1:3 … 1:12 targets, small losses and bigger profits. Choices: higher low above the swing low; mirror for PE; entry on a close beyond the hammer high/star low; 2m from Sahi 1m.
- New: `2m` timeframe derived from real 1m candles (aligned to 09:15 IST, complete windows only; `candleAggregation.ts`). Rule `SWING_REJECTION` (higher-low hammer / lower-high star, swing lookback, min swing age, max distance, confirmation within N candles, fires once). `PREMIUM_DIVERGENCE` mode `HOLDS`. Stop type `STRUCTURE` (just beyond the level reported by the passing rule) and `management` (breakeven at +N R, trail M R after +N R; applied from the next candle). Exit reasons BREAKEVEN / TRAIL. CLI `npm run rr-study`. Templates 07/08 (premium versions) and 09 (index edge). Tests: 123 passing.
- Rule check vs the user's chart (Sensex 2m, 2026-12-14): day low ₹84,098.32 at 12:15 (as on the chart); confirmed higher-low hammers at lows ₹84,274.74 (13:33), ₹84,201.48 (14:19), ₹84,242.53 (14:33), ₹84,256.95 (15:09) — the last three match the user's marks.
- 2.3 years, index level, fixed 0.2% stop, 1:2, futures costs: Sensex hammer long PF 0.59 (gross −₹4.96L), star short PF 0.75 (gross −₹0.62L); Nifty hammer PF 0.60 (gross −₹4.57L), star short PF 0.79 (gross +₹0.26L).
- R:R study (Sensex 2m, design 2024-09-02 → 2025-12-31, futures costs): 72 configs, **0 profitable**. Win rate falls as the target grows (1:1 ≈ 42–45% → 1:3 ≈ 30–35% → 1:12 ≈ 16–29%; 1:6 and 1:12 rarely reach target). STRUCTURE stops are worse (tight stop ⇒ fixed costs ≈ 0.5 R per trade); breakeven/trailing did not help.
- **Gross (no costs, no slippage)**: long hammers ≈ break-even or negative. **Short lower-high shooting star, 0.2% stop, 1:3: Sensex design PF 1.25 (+₹2.10L, 518 trades), Sensex 2026 unseen PF 1.24 (+₹1.66L), Nifty design PF 1.22 (+₹1.93L), Nifty 2026 unseen PF 1.31 (+₹2.11L).** Consistent gross edge of ~₹360–540 per lot-trade; futures costs (~₹490 + slippage) erase it. Next: test it through PE buying (cheaper per trade, but delta < 1 and theta) — needs premium history (archive) and the Stage 3 forward test. Saved as template 09.

## Stage 3 — Live forward test (2026-12-15)
Started on the user's "next page" (read as "next stage"). Signal-only: no money, no orders.

### Built
- `apps/server/src/forward/`: `runner.ts` (background, 5 s tick; during 09:15–15:30 IST evaluates each enabled strategy once per CLOSED candle, 4 s after the close, retrying up to 60 s until Sahi returns the candle; logs MISSED_EVALUATION for gaps), `outcome.ts` (pure; outcome with the backtest conventions on strategy-timeframe candles built from real 1m candles; price and option premium 5/15/30 min after the signal; MFE/MAE), `repository.ts`, `report.ts` (pure summaries, live-vs-backtest matching, data-quality stats), `daily.ts`.
- Live signal snapshot: signal-candle close, stop/target (on `levelsOn`), live LTP + tick time, rules, invalidation, and the option that would be bought — the strategy's own leg, or a **shadow** nearest-expiry ATM CE/PE (chosen by the shared resolver) for index strategies, with its LTP from a Sahi quote.
- Overlap rule (as in the backtest): a signal that fires while an earlier counted signal is still open is logged as `overlap` and not counted as a trade; `maxTradesPerDay` uses counted signals. Duplicates (same strategy + candle) are rejected and logged.
- Events: STARTED/STOPPED, EVALUATED (latency = evaluation time − candle close; tick age), STALE, MISSED_EVALUATION, DUPLICATE_SIGNAL, WS_CONNECTED/WS_DISCONNECTED (from the tick stream), ERROR.
- Stream pinning: forward-tested instruments stay subscribed whatever the UI selects (`SahiMarketDataProvider.pin/unpin`).
- Daily report: signals (counted/overlapping/duplicates), outcomes (target/stop/square-off, win rate, Σ R), average move in R and premium change at 5/15/30 min, same-day backtest (synced finalised candles, no costs) with matched / missed / extra signal times, evaluations, stale/missed evaluations, WS disconnects/connects, errors, latency avg/max, tick age avg/p95.
- API `/api/forward` (status), `POST /api/forward/:strategyId {enabled}`, `/api/forward/signals`, `/api/forward/events`, `/api/forward/report?compare=true`, `POST /api/forward/outcomes/refresh`. CLI `npm run forward:report -- --strategy <id> [--date] [--compare]`, `npm run forward:replay -- --strategy <id> --from <date> [--to]` (REPLAY of past sessions through the same pipeline; not stored). UI: Forward test panel in the Strategy tab.
- Tests: 135 passing (12 new: outcome rules, candle boundaries, report helpers).

### Verified on real data
- Replay, template 09 on Sensex 2026-12-08 → 2026-12-14 (5 sessions): 8 counted signals, **8/8 matched the same-day backtest with identical Σ R per day** (+3.00, +0.21, +1.22, −3.00, +0.83). Shadow ATM PE premiums logged; e.g. 12-10 12:03 the index moved +0.16 R in favour at +30 min while the PE was −₹15.35 (theta/IV) — the forward test must judge the option, not just the index.
- Live API on the running server: enable/disable, validation, events, report with backtest comparison.
- **Live run started 2026-12-15 ~10:50 IST**: strategy #8 = template 09 on Sensex (2m), forward test enabled. Stop it from the Forward test panel or `POST /api/forward/8 {"enabled":false}`.

### UNVERIFIED / limits (Stage 3)
- Exchange holidays are not known; on a holiday every evaluation is STALE (no ticks) and the report says so.
- The shadow option LTP comes from a REST quote at signal time (not a tick); its 5/15/30-min values come from 1m candles.
- Sahi candle finalisation delay is not documented; the runner waits up to 60 s after a candle close.
- Forward evidence needs weeks: judge on ≥ 30–50 counted signals before drawing conclusions.

## Auto trading — Step 1: risk engine (2026-12-15)
User request: fully automated trading engine (BACKTEST > PAPER > APPROVAL > LIVE). Real orders only in LIVE after all gates (CLAUDE.md hard rule 2 updated). Plan approved ("start everything"); the user's Sahi key has full access — market-data code keeps minting `marketdata.read`-only tokens.

### Sahi order API audit (docs.sahi.com, 2026-12-15)
- Orders: `POST/PUT/DELETE /v1/orders`, `GET /v1/orders`, `/v1/orders/{id}`, `/trades`; types MKT, LMT, SL-LMT, SL-MKT (`trigger_price`); products C/I/M/F; segments NSE/NFO/BSE/BFO; statuses Open/OpenPartial/PartialFilled/Completed/Cancelled/Rejected; `filled_qty`, `avg_price`; MKT/SL-MKT always carry market protection (SEBI retail-algo).
- Order updates: `WSS /v1/stream/orders` + bootstrap via `GET /v1/orders`, reconcile by `last_modified_at`.
- Funds `GET /v1/funds`; order margin `POST /v1/margins/order` (`required_margin`, `available_margin`); positions `GET /v1/positions` (`net_qty`, `realised_pnl`; no order linkage, no unrealised P&L).
- Scopes: orders.write, orders.read, positions.read, holdings.read, funds.read, profile.read, marketdata.read.
- **Static IP mandatory for order writes** (SEBI retail-algo framework since 1 Apr 2026): 2 slots per account, 7-day slot lock, `403 IP_NOT_ALLOWED` otherwise. Not needed for reads/streams.
- **Not documented:** client order id / idempotency (docs: a timed-out POST may have reached the exchange — check the order book before resending), bracket/OCO/GTT, per-endpoint rate limits, charges breakdown / brokerage schedule, intraday leverage, algo-id tagging.
- Existing code: Market Flow (other session) provides breadth (advance/decline), NSE Nifty 500 sectors, OI build-up and a shared Sahi rate limiter. **Order blocks, liquidity sweeps and break of structure are not built yet** — they will be strategy rules (Step 2).

### Built
- `apps/server/src/trading/`: `types.ts` (modes, settings, ledger, sizing types), `settings.ts` (validated risk settings in SQLite + audit log; own tables `risk_settings`, `risk_state`, `risk_audit`), `sizing.ts`, `riskEngine.ts`, `execution.ts` (one ExecutionProvider interface for all modes, shaped around the Sahi facts above).
- Defaults: capital ₹5,000, risk 2 %, min reward:risk 2 after charges, max daily loss 4 %, 3 trades/day, 1 open position, stop after 2 losses in a row, 15 % drawdown lock → PAPER until reset, slippage 0.05 %/side, leverage 1 (cash only), options off.
- Sizing: qty = floor((risk − charges) / (|entry − stop| + slippage)) iterated until charges are consistent, rounded down to the scrip-master lot, capped by funds × leverage and the broker margin check; below one lot → skipped with the reason; reward:risk checked after charges.
- Risk rules: daily loss (realised + open loss), trades/day, open positions, losing streak, no averaging/adding, drawdown lock (forces PAPER), never widen a stop; all rules reported as a checklist.
- Charges: equity intraday preset now "₹20 or 0.03 % per order, whichever is lower" (`brokerageCapPct`) — **UNVERIFIED for Sahi; needs the user's contract note**.
- CLI `npm run risk -- show | set k=v | size --entry --stop --target | reset-lock --mode PAPER`.
- Tests: 173 passing (19 new: charges cap, sizing formula/lot/funds/margin/skip/reward-risk/shorts, daily loss incl. open loss, streak, trades/day, open positions, averaging, drawdown lock → PAPER, day roll, stop widening, settings validation/persistence, ledger reset).

### Observed with the defaults
- ₹500 stock, ₹5 stop, ₹15 target: risk allows 16 shares, cash allows 9 → qty 9, risk ₹54.22 incl. ₹4.74 charges, reward:risk 2.32 → accepted.
- ₹2,850 stock, ₹15 stop, ₹35 target: cash allows 1 share → reward:risk after charges 1.39 → skipped. With ₹5,000 cash, high-priced stocks are mostly untradeable.

### Open items
- Sahi equity-intraday brokerage (user to confirm). Intraday leverage (`leverage` setting stays 1 until verified with `/v1/margins/order` in LIVE).
- Static IP and order-scoped token are prerequisites for Step 6 only.
- API routes / UI for settings come with the Auto Trade screen (Step 4); shared files are coordinated with the other session.

## Auto trading — Step 2: entry rules + strict backtest (2026-12-15) — DESIGN FAILED, test set NOT used
### Built
- Rules (shared strategy engine, so every mode evaluates the same thing): `HTF_TREND` (closed 15m EMA 20/50 + close), `ORDER_BLOCK` (last opposite candle before an impulse ≥ k × ATR, fresh = untouched since, first return + close holding; reports the zone edge for the STRUCTURE stop), `SWEEP_OR_BOS` (closed candles), `BREADTH` (universe + same-sector stocks up/down vs previous close; NO_DATA for sectors with < 3 members), `SPREAD` (live only; reported "not checkable in a backtest" — no historical order book). Volume ≥ 1.5× (existing rule); window 09:30–14:45; square-off 15:10.
- `trading/portfolioBacktest.ts`: one ledger across the universe; same risk engine + sizing as live; decisions at 5m closes on closed data (15m via binary search on closed 15m candles, breadth from closes up to that moment); fill next open; candle touching stop AND target = loss; real charges (equity-intraday preset, UNVERIFIED) + 0.05 %/side slippage; every signal with all rules passing is logged with rule results and the skip reason.
- `trading/strategyV1.ts` (long + short configs, a-priori grid 2.5/3 R × OB 1.5/2 ATR × sweep/BOS within 6/12), `trading/gates.ts` (LIVE gates exactly as specified), `trading/universe.ts` (NSE Nifty 50 list `apps/server/reference/nifty50list.csv`, 2026-12-15; IDs/lot sizes from the scrip master; 49 mapped, 1 not in the Sahi master).
- CLI `npm run autotrade:backtest -- sync | design | test | report`; the test refuses to re-use the unseen 30 %. Sync resumes and retries network errors (history.ts now retries `fetch failed` like 429).
- Tests: 192 passing (19 new: rules, portfolio fills/limits/both-touched loss/15:10 square-off/skip logging, 15m build, configs, gates).

### Result (Nifty 50, 578 sessions 2024-08-16 → 2026-12-14; design = oldest 70 %: 2024-08-23 → 2026-04-01, 399 sessions)
- All 8 grid points: **2–3 trades in 399 sessions** (selected config: 3 trades, all wins, +₹223.87 — meaningless sample). LIVE gate needs ≥ 100 trades in the unseen 30 %: **not reachable** with this rule set and capital.
- Not a bug: rule diagnostic on the design period (337,128 evaluations with volume ≥ 1.5×): all rules pass 947 times; order block passes 2.7 % (main filter), 15m trend 35.8 %, breadth 26.7 % (NO_DATA for the 13 stocks in sectors with < 3 members), sweep/BOS 67.7 %.
- Of 664 signals in the selected config: **552 skipped because reward:risk after charges < 2** (the stop just beyond a 5m order block is tight, so 0.05 %/side slippage + charges turn a 2.5–3 R chart target into ~0.75–1.5 R net), 60 skipped because ₹5,000 cannot buy one share, 44 lost to a stronger simultaneous signal, 4 blocked by an open position. 3 traded.
- **The unseen 30 % (2026-04-02 → 2026-12-14) was NOT used** — it stays available for one final test of whatever version the user chooses.

### Waiting for the user's decision (no loosening or re-tuning done)
Options: keep the rules (strategy fails → no LIVE); ground costs in facts (Sahi brokerage, measured live spreads instead of the 0.05 % assumption); define the target on the net risk so ≥ 1:2 after costs holds by construction (a design change, re-run design once); more capital (60 skips); larger universe (Nifty 100/200) for more signals.

## Historical Options Research Engine — Phase 0 / 0.5 / 1 (2026-12-15)
Scope agreed with the user: SENSEX, NIFTY, BANKNIFTY, FINNIFTY + NSE F&O stocks; CE/PE; ATM ±15; 1m (+3m derived from validated 1m); separate `options.sqlite`; Sahi `marketdata.read` only; free data sources. Never places orders.
- **Phase 0:** project put under git (baseline commit `1833691`, no `.env`/DB/token; `.gitignore` hardened). Concurrent sessions idle at start. Baseline: server + web type-check OK, 210/210 unit tests, app health OK.
- **Phase 0.5 probes** (`apps/server/probes/sahi-history-probe.ts`, 19 read-only requests, raw responses in `apps/server/data/research-probes/`):
  - Option candles with `oi=true` return OI (7th field) at 1m/3m/5m/1d, index and stock options — **VERIFIED**.
  - A contract expired the same day still returns full 1m + OI history — **VERIFIED**. After it leaves the scrip master — **UNVERIFIED**; re-run after 06:00 IST 2026-12-16.
  - Contracts that expired before 2026-12-15 — **NOT AVAILABLE** (IDs never seen locally).
  - Option chain IV and Greeks (delta/gamma/theta/vega) are **returned and populated** for ~50 % of legs (traded / near-money strikes), null for the rest. This supersedes the earlier "Greeks always null" note. Chain = snapshot only; no historical IV from Sahi.
  - Data quality: Sahi returns provider-filled no-trade minutes (vol 0, O=H=L=C) and option candles from 15:30 to 15:44 IST with volume (meaning UNVERIFIED). The existing 2m aggregation treats post-15:30 windows as complete — noted, not changed.
- **Phase 1 design:** `docs/options-research/` — `HISTORICAL_ENGINE_ARCHITECTURE.md`, `HISTORICAL_DATA_SOURCE_MATRIX.md`, `HISTORICAL_RESEARCH_DATABASE_DESIGN.md`, `HISTORICAL_RESEARCH_API_DESIGN.md`, `HISTORICAL_RESEARCH_IMPLEMENTATION_PLAN.md`.
- **Not built:** any research engine code, tables, routes or UI. Next: Phase 2a (Probe A re-run) and Phase 2 (research DB foundation), on the user's approval and storage-scope decision.

## Strategy research — daily index strategies + RSI(2) dip-buy (2026-12-15/16)
User asked for a high-win-rate strategy found and tested on past data. Nothing stored: analyses read flow.sqlite read-only; NSE files were downloaded to a temp folder, reduced to 3 index rows/day and deleted.
- **Method:** 34 pre-registered configs (intraday ORB / gap fade / first-hour momentum on 5m; daily SMA trend / RSI(2) dip-buy / Donchian / overnight). Best per family chosen on NIFTY 2016-12 → 2023-11 by profit factor (min trades), then ONE test on 2023-11 → 2026-12 and SENSEX. Costs: FUTURES preset (UNVERIFIED) + 0.01 %/fill slippage + a rollover round trip per month-end held; 1 lot (current lot sizes); index level as a futures proxy.
- **Intraday:** every family loses after costs in the design period (PF 0.65–0.81). No intraday edge — consistent with Stage 2 research.
- **Extra unseen data (NSE):** `nsearchives.nseindia.com/content/indices/ind_close_all_DDMMYYYY.csv` — VERIFIED available from **2012-02-21** (404 before), plain curl, no cookies; names change over time (S&P CNX Nifty / CNX Nifty / Nifty 50; CNX Bank / Nifty Bank; CNX Finance / Nifty Financial Services); date format dd-mm-yyyy or dd/mm/yyyy. Overlap with Sahi (11 days, Dec 2016): closes identical (0.00 diff).
- **RSI(2) < 10 above SMA 200, exit close > SMA 5** on unseen data: NIFTY 2012–16 35 tr, win 69 %, PF 1.18; BANKNIFTY 2012–26 123 tr, win 64 %, PF 1.28; FINNIFTY 2012–26 129 tr, win 67 %, PF 1.77 — positive after costs everywhere, but **PF ≥ 1.3 LIVE gate not met on NIFTY/BANKNIFTY**; far below buy-and-hold in rupees (small time in market). SMA trend: positive but below buy-and-hold (beta). Donchian: inconsistent. Overnight: weak, ~flat 2023–26.
- **Built:** rules `RSI` (Wilder; needs 10 × period + 1 candles so live and backtest windows agree) and `PRICE_VS_MA` (SMA/EMA); template `10-rsi2-dip-buy-index-daily.json` (research candidate, not LIVE). 10 new tests (indicator hand values, window insensitivity, PASS/FAIL/NO_DATA, schema, backtester entry/exit).
- **Engine check (cached Sahi daily, 2017–2026):** trade counts identical to the standalone study (NIFTY 67/27, SENSEX 71/26). SENSEX: 97 tr, win 68 %, PF 1.76 overall, but only PF 1.12 in 2017–23 vs 4.85 in 2023–26 (same pattern as NIFTY; SENSEX is highly correlated with NIFTY, so not independent evidence). The engine has no rollover cost, so its PF is slightly higher than the study's. The template's 5 % safety stop **hurts** (5 stop-outs that later recovered; SENSEX 2017–23 PF 0.98) — open decision for the user. A 10-day maximum hold (part of the study) is not in the engine; it affected 1–2 trades in 10 years.
- **Options buying (the user's actual instrument), 2026-12-16 — FAILS.** Same signals, BUY the ATM CE (strike nearest the signal close, nearest expiry ≥ 7 days after entry), entry/exit at the contract's daily OPEN from the NSE F&O bhavcopy (expiry-day CLOSE if the exit falls after expiry), OPTIONS charges + 0.5 %/fill slippage, 1 lot. 201 trades 2017-10 → 2026-12: **win 43 % (index moved the right way 62 %), PF 0.87, net ₹ −1.27 L**; NIFTY PF 0.85, BANKNIFTY 0.96, FINNIFTY 0.75; median trade −11 % of premium; premium per trade avg ₹15.8k, max ₹53k. Buying calls right after a sharp dip pays elevated IV that then falls, plus theta — the index edge does not survive in the premium. 19 entries skipped (ATM CE untraded at the open), 28 FINNIFTY signals before its options existed (2021), 2 exits missing. **Do not forward-test this as an option-buying strategy.**
- **Data finding (rule 8):** Sahi daily index candles include **99 provider-filled exchange holidays** per index (O=H=L=C = previous close, volume 0; e.g. 2018-02-13, 2018-10-02, 2021-11-05), 2016-12 → 2026-12. They are not trading days but the strategy engine and backtester currently treat them as candles (RSI/SMA/breakouts shift; holiday "signals"). The options test dropped them (250 signals instead of 270); the earlier futures/engine numbers above include them. Fix in the shared engine needs the user's approval.
- **Weekday filter (user request, 2026-12-16):** same option test split by entry weekday. Mon PF 1.02, Tue 1.13, Wed 0.56, Thu 0.88, Fri 0.68. **Without Monday and Friday (Tue–Thu): 113 tr, win 43 %, PF 0.86, net ₹ −76k** (2017–23 PF 1.00, 2023–26 PF 0.69), so still a loss. The "no weekend held" subset (win 79 %, PF 13) is look-ahead, because short holds are winners by construction, and is not a usable rule. A forced Friday exit would be the fair test (not run).
- **Probe A re-run — VERIFIED 2026-12-16:** an option contract dropped from today's scrip master still returns 1m + OI candles by ID (plus filled rows after its expiry, to be dropped). Intraday option history locally: NIFTY 5m from 2026-11-11 (23 days), SENSEX 5m from 2026-11-06 (27 days); none for BANKNIFTY/FINNIFTY. That is too little for intraday time-window tests (e.g. 09:30–10:00).
- **Intraday option-buying momentum (user rules: simple, high profit ratio, morning until 10:30, no holding), 2026-12-16.** Real Sahi 5m premiums archived locally, NIFTY + SENSEX, 2026-11-11 → 2026-12-15 (~24 sessions). Rules: index 5m close beyond the previous 3 candles' high/low → ATM CE/PE, +30 % / −15 % on premium, max 30 min, OPTIONS charges + 0.5 %/fill. **09:30–10:30: 51 tr, win 49 %, PF 1.00, net ₹ +75 (break-even)**; by zone best 10:15–10:45 (18 tr, PF 1.83) and 09:45–10:15 (24 tr, PF 1.14); after 10:45 mostly losing; whole day 260 tr, win 38 %, PF 0.62. Target hit only 9×, so the time exit decided most trades. Limits: tiny sample; November used next-month contracts (weekly ones were never archived); 232 signals skipped because the premium candle was provider-filled (no trade); NSE has no free historical intraday option data. **Not reliable; needs months of archived 1m data.**
- **Data-driven morning setup search (user brief: options buying, NIFTY + SENSEX, entries to 10:15, exit by 10:30, small SL / big target, high win rate), 2026-12-16.** Data: validated third-party 1m dataset (nearest-weekly ATM ±10), decisions on minute closes (no wick-based fills, because of spurious highs/lows), fill at the next minute open, 0.5 %/fill + OPTIONS charges. Splits: design 2021-11 → 2024 (study and search only), validation 2025, test 2026 (untouched).
  - Behaviour (design, 138,619 candidate minute-entries): buying the ATM at any minute 09:16–10:15 and exiting by 10:30 loses **≈ −2.2 to −2.8 % of premium per trade** after costs for every SL/target pair (SL 5–20 %, target 10–80 %). Single conditions shift the win rate by a few points (e.g. index already moved 0.2–0.5 % in the trade direction: 34.7 % vs 31.5 % base at −10/+30); none is positive alone except tiny buckets.
  - Search: 2,760 setups (92 condition combos × 30 SL/target pairs), first qualifying entry per index-day; 21 positive in every design year with ≥ 150 trades. The recurring core is "index already moved 0.2–0.8 % in the direction + this contract's OI not piling up (< +10 %) + 5-min momentum in the direction".
  - Chosen before validation: that core, SL −15 % / target +50 %. Design: 235 tr, win 39.6 %, +1.52 %/trade, PF 1.15. **Validation 2025: 32 tr, win 34.4 %, −0.88 %/trade, PF 0.93 → FAILED** (NIFTY 20 tr PF 0.68, SENSEX 12 tr PF 1.48). Test 2026 not used. The design period is mostly before the Nov-2024 SEBI F&O changes (one weekly expiry per exchange, larger contracts), so behaviour may have shifted.
- **Morning setup search, round 2 (user: "2 then 1"), 2026-12-16.** New chain features added (ATM ±10 PCR change, opposite-side OI shift, CE/PE IV gap, option volume surge, ESTIMATED expiry day = the week's lowest 09:20 ATM straddle). Behaviour (2021–24): the opposite-side OI shift is monotonic (win 28 % → 37 %); the estimated expiry day is the worst (win 27–28 %); volume spikes hurt.
  - (2) 2021–24 search (5,250 setups, robust = positive every year AND on both indices): "oiFlat + pcrUp", −15 % / +50 %: design 565 tr, win 43.0 %, +3.99 %/trade, PF 1.42 → 2025 (second use of 2025) 310 tr, win 34.8 %, +1.06 %, PF 1.09 (NIFTY PF 0.97, SENSEX 1.18). Weak.
  - (1) Post-SEBI-change design 2024-11-20 → 2025-12 (5,250 setups, 177 robust). The top family is again **oiFlat + noExp + pcrUp** (also robust in 2021–24). Chosen before the test: entry = first minute 09:16–10:15 where (a) this ATM contract's OI is < +10 % since 09:16, (b) not the estimated expiry day, (c) ATM ±10 PCR moved ≥ 0.03 in the trade direction since 09:16; SL −5 %, target +10 %, exit by 10:30, decisions on minute closes, fill at the next open, 1 trade per index-day. Design: 270 tr, win 52.6 %, +3.13 %/trade, PF 1.77, 13/14 months positive, max DD ₹ 5.9k (1 lot).
  - **Final test 2026 (Jan → Nov 13, used once): 281 tr, win 47.3 %, +1.23 %/trade, PF 1.24 (NIFTY 1.11, SENSEX 1.35); net ₹ +16.7k at 1 lot per trade, max DD ₹ −21.5k, 6/11 months positive, longest losing streak 9; premium per trade median ₹ 9.1k, max ₹ 25.4k.** Positive out of sample on both indices, but below the PF ≥ 1.3 gate and much weaker than design. Candidate for a signal-only forward test, not for LIVE.
  - Caveats: third-party data (validated, see the matrix); expiry day estimated; lot sizes current (NIFTY 65, SENSEX 20); 0.5 %/fill slippage assumed; stops fill at the next minute open (losses average ~ −10 % of premium, not −5 %); ~8,000 setups tried in total (selection bias).
- **Round 3: trend-day research, full day (user brief: win > 60 %, ≤ 5 trades/week, high profit ratio that rides long moves), 2026-12-16.** Full-day cache (09:15–15:29). Splits: design 2021-11 → 2024-10, check 2024-11 → 2025-12, final 2026.
  - Trend days (|close − open| ≥ 0.5 % and efficiency ≥ 0.6): ~29–33 % of days, ~1.4–1.7 per week per index, stable across periods. Buying in the direction since the open with no filter: win 23–39 %. Holding until the index returns to the day open (E4) is +0.3 to +3.1 %/trade even unfiltered; on actual trend days (hindsight) E4 wins 63–81 % at +59–65 %/trade, so detection is the bottleneck (precision 26–29 %).
  - Search 1 (design 2021–24, 5,568 setups incl. partial booking E6–E8: book half at +X %, rest at breakeven, ride): best ≥ 60 % win = "move ≥ 0.5 % from open + previous day closed the same way", E8 (index-at-open stop, half at +30 %): design 104 tr, win 68.3 %, +13.7 %/trade, PF 2.02 → **check 76 tr, win 53.9 %, −3.2 %, PF 0.83; final 2026 49 tr, win 44.9 %, −12.4 %, PF 0.48 → FAILED.**
  - Search 2 (design = post-change check period, 5,568 setups, 49 robust): "gap ≥ 0.2 % + move ≥ 0.5 % in the same direction" (gap-and-go), E8: design 41 tr, win 75.6 %, +16.3 %, PF 4.00 (it lost in 2021–24: PF 0.72) → **final 2026 (third use of 2026): 38 tr, win 65.8 %, −0.8 %/trade, PF 0.95 → win-rate target met, but no profit** (avg win +22 %, avg loss −44 %).
  - Conclusion so far (~19,000 setups across rounds): no setup holds both > 60 % win and positive expectancy out of sample. Behaviour changed after the Nov-2024 SEBI F&O changes; 2021–24 patterns do not carry over. The best out-of-sample result remains the morning "oiFlat + noExp + pcrUp" setup (2026 PF 1.24, win 47 %). Further searching on the same data mostly fits noise; the clean judge from here is live forward data.
- **CORRECTION (2026-12-16) — look-ahead bug in the morning OI/PCR research.** The "change since 09:16" features (contract OI and chain PCR) used the 09:16 candle CLOSE as their baseline while entries were allowed at the 09:16 OPEN, so the first entry minute saw one minute of the future. Fixed: the baseline is the 09:15 close and entries start at 09:17. **Re-run of "oiFlat + noExp + pcrUp", SL −5 % / +10 %: 2021–24 PF 0.77, post-change design PF 0.74, 2026 PF 0.64, new Sahi period (2026-11-14 → 12-15, 19 tr) PF 0.63 — it LOSES everywhere.** The earlier figures for this setup (PF 1.36 / 1.77 / 1.24 and "best out-of-sample result") are void. Rounds 1–2 setups that used `oiChg`/`pcrChg` near 09:16 carry the same flaw. The trend-day (checkpoints ≥ 09:45), expiry-day and IV/RV studies are not affected.
- **Further ideas, 2026-12-16 (split: design 2024-11-20 → 2025-06, check 2025-07 → 12, final 2026):** (1) expiry-day afternoon range breakout from 13:00, SL −30 % / +100 %: design 41 tr PF 1.76 → check PF 0.51, final PF 0.51, FAILED. (2) Buy only when ATM IV ÷ 10-day realised vol < 1.1, move ≥ 0.3 % by 10:00, E8: design 33 tr PF 1.87 → check 6 tr, final 41 tr PF 0.76, FAILED. Gap-and-go (E8) on the new Sahi period: 6 tr, PF 0.56.
- **Overall research conclusion:** across ~20,000 tested setups, **no systematic NIFTY/SENSEX option-buying setup holds a positive edge out of sample** once costs, slippage and no-look-ahead are enforced. The user reports a profitable discretionary SENSEX approach (2 lots, ~₹ 5k/day) undone by overtrading, so the recommended next work is a discipline guard plus analysis of the user's own trade history (not done yet).
- **Support/resistance study (user brief: S/R only, ≤ 2 trades/day, entries 09:30–11:00), 2026-12-16.** Levels known at the open: L1 PDH/PDL, L2 + opening range, L3 floor pivots, L4 all + round numbers (10 × strike step). Setups on 5m index closes: breakout or rejection → ATM CE/PE; exits X1 (index stop at the signal candle, target at the next level) or X2 (−10 % / +25 % premium); exit 11:00 or 11:30; 32 combos. Design (2024-11-20 → 2025-06): only PDH/PDL setups were ≥ break-even, best "rejection at PDH/PDL, X2, 11:00" 183 tr, win 40 %, +0.83 %, PF 1.11. **Check 2025 H2: 173 tr, PF 0.67 (₹ −79k at 2 lots); 2026: 265 tr, PF 0.79 (₹ −82k); new Sahi period: 17 tr, PF 1.42 (too few) → FAILED.** Intraday S/R cannot be backtested on NSE/BSE bhavcopy alone (daily only); the 1m dataset used was validated against it.
- **Intraday iron fly (defined risk; research only, no orders), 2026-12-16.** Rationale: buyers lost ~2.4 %/trade in every study. SELL ATM CE+PE, BUY wings ±2/±4 strikes at 09:30/10:00/11:00; take profit 50 % of credit or hold; optional stop at 100 % of credit; exit 15:15; 4 legs × 2 fills with 0.5 % slippage + OPTIONS charges; 96 configs. **Normal (non-expiry) days lose in every config** (e.g. NIFTY 10:00 ±2: 116 tr, win 9 %, PF 0.05). A hand check of 2025-02-10 confirms this is real, not a bug: the credit at 10:00 was 88.8, the close at 15:15 was 88.7, so the day's intraday decay is ≈ 0 and costs decide the result. Only SENSEX expiry-day configs were profitable in design; the one with PF ≥ 1 in all periods (SENSEX expiry, 09:30, ±4 wings, TP 50 %): design 32 tr PF 1.42 → check 26 tr PF 1.27 → 2026 46 tr PF 1.05. It was **selected after viewing all periods (not clean)**, expiry days before Nov 2026 are ESTIMATED, and it is below the PF ≥ 1.3 gate. Not a validated setup; at most a paper/forward-test candidate.
- **Expiry-day iron fly with REAL expiry days (user request), 2026-12-16.** Expiry days detected from the contract roll: the day's first-minute ATM straddle ≥ 1.8 × the previous day's last-minute straddle means the previous day was an expiry. 112 per index since Oct 2024; NIFTY mostly Tue (Thu before Sep 2025), SENSEX mostly Thu (Tue in 2025), holiday shifts included; consistent with the known Nov 2026 dates. Grid shown in full (12 configs per index; entry 09:30/10:00/11:00, wings ±2/±4, TP 50 % or hold, exit 15:15, 1 lot per leg, after costs): **NIFTY: PF < 1 in design (0.43–0.96) and in 2026 (0.44–0.88) for every config → FAILS.** **SENSEX: only 09:30 ±4 wings TP 50 % stays > 1 in all periods: design 33 tr PF 1.59 (₹ +17.1k), check 26 tr PF 1.27 (₹ +6.3k), 2026 46 tr PF 1.05 (₹ +2.2k)**; a shrinking edge, 1 of 24 configs (consistent with chance), every other SENSEX config < 1 in 2025 H2 and 2026. Not validated.
- **User's own trading record (Sahi F&O P&L, 21 Sep – 11 Dec 2026, analysed 2026-12-16):** 275 option trades over 50 days; gross ₹ −40.8k, charges ₹ 36.0k, net ₹ −76.8k; win 38.5 %. Days with 1–2 trades net ₹ +4.9k (60 % green); 3 days with 13+ trades ₹ −41.8k; trades > 10 lots ₹ −54.9k. What-if (row order assumed chronological, UNVERIFIED): stop after 1 trade/day ₹ −1.4k; daily stop at −₹ 2k ₹ −37.4k. The figures behind the discipline-guard defaults.
- **Chart: support/resistance + level signals + order book (user request "load SENSEX and see everything"), 2026-12-16 — built.** Server: `analysis/levels.ts` (pure: holiday-filled daily candles dropped, opening range from the 09:15/09:20/09:25 candles, PDH/PDL/PDC, floor pivots P/R1/S1/R2/S2, round numbers = 10 × the strike step from the scrip master; breakout/rejection events on CLOSED 5m candles, opening-range levels only from 09:30, in-window events numbered with `overLimit` beyond 2 per day) and `analysis/levelService.ts` (read-only Sahi candles, 30 s cache); `GET /api/analysis/levels?instrument_id=`. Web: S/R price lines and signal markers on the chart (intraday timeframes; only counted signals are coloured, the rest grey dots) with toggle chips; new "Levels & signals" panel (nearest support/resistance with distance, all levels, today's events, the honest backtest note); the Chart view switches the stream to DEPTH; the order book highlights the largest visible order per side. Works for any instrument (nothing SENSEX-specific). Checked on real SENSEX data 2026-12-16: 13 levels, 15 events (10 in 09:30–11:00, the first two bearish on a falling day, #3+ flagged over the limit), "no new signals" after the close. 9 new unit tests; build ✔, server/web type-check ✔, 229/229 unit tests ✔; Playwright 36 passed, 2 failed + 1 flaky, all from API timeouts / 502 (event-loop stall of 8.1 s seen in `/api/stream/metrics`, not caused by the levels endpoint: 3 calls ≈ 2.1 s each with max loop delay 44 ms). The stall source is open.
- **Paper → Replay practice (user: "next stage", 2026-12-16) — built.** Pick a date and the day replays minute by minute (Play/Pause, 1×/5×/15× minutes per second, +1/+5 min) on a 5-minute chart that forms as the clock advances, with that day's S/R levels (opening range only from 09:30) and level events shown only once they had happened. Buy CE (support) / Buy PE (resistance) at the ATM strike for the clock minute, lots, optional stop % / target % (checked on minute closes), Exit any time; day end closes. **The server computes every fill** from the recorded series: a click at minute m fills at the OPEN of the next recorded minute, 0.5 % slippage, OPTIONS charges, current scrip-master lot (warned: historical lots differed). Journal table `practice_trades` (module-owned), with rule flags (outside 09:30–11:00, over 2 trades/day, > 2 lots) and a summary. Data: dataset days (2021-11-17 → 2026-11-14, nearest-weekly ATM±10, read in Node from the unmodified tars via a tar-header index; no external tar binary) or later days from Sahi (index 1m + locally known contracts ±4 strikes, expiry may not be the nearest weekly; warned). API: `GET /api/practice/range | day?instrument_id=&date=`, `GET/POST /api/practice/trades`, `DELETE /api/practice/trades/:id`. Paper tab has a "Replay practice | Live paper" switch (the existing live paper ticket is unchanged). 7 new unit tests (5m bars, fills with no look-ahead, flags, strike step, tar reader); build ✔, 236/236 ✔. Driven in Chrome on SENSEX 2025-03-20: Buy CE 76,000 clicked 09:31 → filled 09:32 open ₹ 443.36; exit clicked 09:41 → 09:42 open ₹ 433.37; net ₹ −479.20 (charges ₹ 79.6); third trade flagged "over 2 per day"; test trades deleted afterwards. Playwright: 34 passed, 4 flaky + 1 failed all from ERR_CONNECTION_TIMED_OUT / missing panel during server stalls; the order-blocks spec passes alone (3/3). Open: intermittent API / dev-server stalls (8 s event-loop block seen earlier); a watchlist still subscribes the expired contract #2101942 (Sahi UNKNOWN_INSTRUMENT banner).
- **Layout: left navigation, separate paper tabs, Order Flow tab (user request, 2026-12-16) — built.** All views are now a vertical menu on the left (grouped Market / Research / Paper trading; Alt+1…8; on phones a horizontal strip); the top bar keeps search + server/feed/auth/session/clock. **Live Paper** and **Replay Practice** are separate tabs (old `Paper` links/stored view open the one last used). New **Order Flow** tab: per-candle (1m / 5m, 09:15-aligned) order flow for the selected instrument — OHLC, volume, **ESTIMATED** buy/sell volume and delta (tick rule), visible book bid : ask with imbalance at the candle close, and the biggest bid / ask level seen inside the candle — with a candle + delta chart, a table of the last 40 candles and the depth / order-flow panels; switches the stream to DEPTH. Built **live only, in memory** (`CandleFlowStore`, max 400 minutes per instrument) from QUOTE/DEPTH ticks since the app started streaming the instrument; stale ticks (incl. the after-hours snapshot) are ignored; there is no history for this data. Book quantities are broker-visible levels (5 levels), not the full exchange book. API `GET /api/orderflow/:id/candles?size=1m|5m`. 5 new unit tests; validate ✔ (241/241). Checked in Chrome (desktop 1600 px with SENSEX, phone 412 px): no page errors, no sideways scroll. Playwright: layout (8 views × desktop/laptop/phone) + navigation + order-blocks 32 passed, 2 flaky (passed on retry; ERR_CONNECTION_TIMED_OUT during the known dev-server stalls). UNVERIFIED: per-candle values during market hours (built after the close; first live session still to be observed).
- **Price-action support / resistance zones (user: "S/R sariya varala — PDH/PDL/ORH/ORL mattum", 2026-12-16) — built.** New level kind `ZONE`: swing highs/lows (fractals) of EARLIER sessions — 15-minute candles of the last 30 days (k = 5) and daily candles of ~6 months (k = 2, "D") — clustered within a tolerance of 1/10 of the median daily range; strength = touches + 2 per daily swing + 1 for role reversal; ≥ 2 touches or a daily swing; the 4 strongest zones on each side within 3 median daily ranges of the previous close. Known at the open (today never used), so events on them have no look-ahead. Shown on the Chart (solid lines `S ×n` / `R ×n`, D = daily swing, light bands from the last swing), in the Levels panel (nearest support/resistance now prefer zones) and in Replay Practice (dataset days before Aug 2024 get daily-swing zones only; warned). Formula levels stay but are dashed/dotted. 6 new unit tests (swings, equal highs, clustering, strength ranking, distance cap, no look-ahead); validate ✔ 247/247; Chrome check on SENSEX 5m ✔. **Study (local Sahi candles, 547 days 2024-10 → 2026-12, first touch of a level approached from one side, held = moves 1/5 median daily range away before closing that far beyond):** zones held SENSEX 66.6 % / NIFTY 68.0 %; random levels of the same width at the same distance 67.7 % / 68.7 %; zones ≥ 10 strength 69.6 / 68.8 %, daily 67.0 / 69.7 %; PDH/PDL 55 %, pivots 60–64 %. **No zone subset holds clearly more often than random** — zones are context, not an edge. The panel says so.
- **Pattern success study (user question 2026-12-17, local Sahi 5m candles, 547 days 2024-10 → 2026-12, index points, NO costs, entry = next candle open, closed candles only).** (a) Chart level events (levelSignals on PDH/PDL, ORH/ORL, pivots, S/R zones): breakout and rejection win 1:1 40–46 % all day and 46–56 % in 09:30–11:00 with losses about as frequent; 1:2 wins 18–33 % (break-even 33 %) — no positive group. (b) User-drawn pattern (1–3 doji / small-body candles at a 6-candle high/low, then a strong opposite candle closing beyond them; stop beyond the dojis): SENSEX BUY 42 % / SELL 47 % at 1:1; NIFTY 41 % / 47 %; at S/R zones no better. Only SELL in 09:30–11:00 at 1:2 was above break-even (SENSEX 37 %: halves 42 % / 33 %; NIFTY 36 %: 36 % / 37 %, n ≈ 55 per half, ≈ +0.1R before costs — not significant); BUY in the window fell to 22–24 % in the later half. No edge established; a PE-side variant would need a forward test with option premiums and costs.
- **Doji-reversal pattern on real option premiums (2026-12-17).** Dhan 1m dataset (nearest-weekly ATM), SENSEX + NIFTY 2021-11 → 2026-11; SELL pattern → buy ATM PE, BUY pattern → buy ATM CE; signal on the closed 5m index candle, fill at the next minute open + 0.5 % slippage, exit on index minute close at stop (beyond the dojis) / target 1R or 2R / 15:15, OPTIONS charges, 1 lot at today's size (SENSEX 20, NIFTY 65; historical lots differed), max 2 trades/day. Every variant lost: SENSEX PE 09:30–11 1:2 PF 0.56 (n 129, ₹ −37,977), unseen 2021-11 → 2024-09 PF 0.39; NIFTY PE 09:30–11 1:2 PF 0.60 (n 156); all-day PF 0.59–0.82. Best: NIFTY CE 09:30–11 1:2 PF 1.00 (n 164, ≈ ₹ 0), unseen part PF 0.85. The earlier index-point hint for the SELL side does not survive premiums and costs. Not recommended.
- **Wick rejection at S/R (user screenshots, 2026-12-17), real option premiums.** Same dataset/fill/charges as above, 09:30–11:00, max 2/day. Levels known at the open: swing zones (15m swings of the previous 30 days from the dataset minute prices + Sahi daily swings) and PDH/PDL. Pin = the 6 previous 5m closes on one side of the level, the candle wicks into/through it and closes back with that wick ≥ 50 % of its range; stop beyond the wick; buy CE at support, PE at resistance. Pin only (n 231): PF 0.53 / 0.88 / 0.83 for 1R / 2R / next-level targets — loses. Pin + confirmation candle (next candle same direction, closing beyond the pin close; n 95 in 5 years, ≈ 19/year): PF 1.09 / 1.18 / 1.26 overall, but the unseen 2021-11 → 2024-09 part loses (PF 0.67 / 0.79 / 0.71, n 40/40/35) and only 2024-10 → 2026-11 wins (PF 1.38 / 1.44 / 1.63, n 55/55/52). Not robust; small sample. Candidate for forward/paper testing only, not for real money.
- **Wick rejection → entry on the RETEST of the wick candle (user idea, 2026-12-17), real option premiums.** Same setup as above; after the pin (or pin + confirmation) wait until 11:00 for the index minute price to come back to the pin body (or half the wick); a break of the wick first cancels; fill next minute open + 0.5 %; stop beyond the wick, targets 1R / 2R / next level from the retest price. Retest frequency: pin → body 69 % (161/233), half wick 44 %; pin+confirm → body 43 % (41/95), half wick 25 % (24/96). Results: pin → retest loses in every variant (PF 0.23–0.89): the index reaches 1R about 50 % of the time but the retest makes R so small that slippage, spread and charges dominate (option win 31–38 %). Pin+confirm → retest body 2R PF 1.73 (n 41; unseen 2021-24 PF 0.78), next level PF 1.42 (n 39; unseen 0.96); half-wick next level PF 2.38 (n 24 in 5 years, unseen 1.41 on 12 trades). Samples too small; the better numbers come from 2024-10 onward. No robust edge.
- **Auto trading — Step 2 (gate check) + Step 3 (auto PAPER engine) for the user's setup (user: "ennoda setup-a automation pannanum, inime manual trade pannama irukanum" → "neeye decide pannu", 2026-12-17).** Rules fixed as the best tested variant: S/R band (swing zones + PDH/PDL) → wick pin (6 closes on one side, wick ≥ 50 %) → confirmation candle → ATM nearest-expiry CE at support / PE at resistance; stop beyond the wick, target next band beyond 1R; entries 09:30–11:00 on the confirmation close; time exit 15:15. **Gate check: FAIL** — the rule was studied on all dataset data (2021-11 → 2026-11: 87 trades, PF 1.26; 2021-11 → 2024-09 PF 0.71), so no unseen data is left and 87 < 100 trades; LIVE stays locked, shown on the screen. **Built:** `apps/server/src/autopaper/` (`setup.ts` pure rules, `engine.ts`, `repository.ts` with own tables `autopaper_settings / autopaper_trades / autopaper_events`, `deps.ts` real Sahi data) — every 5 s during the session: manages open positions on live underlying ticks (stop / target / time; option price from live ticks or REST quote; 0.5 % slippage per fill; OPTIONS charges), evaluates each closed 5-minute candle 4 s after its close (waits up to 60 s for Sahi), takes only setups confirmed on the candle just closed (late ones logged MISSED), stale ticks → no entry, limits: trades/day, one open position, daily loss ₹, stop after N losses; positions left open on an earlier day are closed at that day's last option close before the exit time. No execution provider, no order endpoint: paper only. API `GET /api/autopaper`, `PUT /api/autopaper/settings`, `GET /api/autopaper/trades | events`. New left-menu tab **Auto Trade** (start/stop, instruments, settings, today, open position, levels per instrument, results, LIVE gates, rules, decision log). Turned ON for SENSEX + NIFTY 50 (1 lot, 2/day, daily loss ₹3,000). 8 new unit tests (rules both sides, window, confirmation, targets, bands, engine entry → stop exit with charges, loss streak, settings validation); validate ✔ 255/255; Playwright layout + navigation 34 passed; Chrome desktop + phone ✔. UNVERIFIED: first live session (levels prep, contract resolution and fills on real ticks).
- **Every chart signal traded (user: "signal neraya varudhu, full-ah trade eduthu check pannu", 2026-12-17), real option premiums.** Dhan 1m dataset 2021-11 → 2026-11, SENSEX + NIFTY; levels as on the Chart (PDH/PDL/PDC, pivots, opening range from 09:30, round numbers 10 × strike step, swing zones); every levelSignals BREAKOUT / REJECTION, no daily cap, one position at a time; fill next minute open + 0.5 %, stop = signal candle extreme, target 1R / 2R / next level, 15:15 exit, OPTIONS charges, 1 lot (SENSEX 20, NIFTY 65). 55,757 signals; traded 23,703 at 1R (11.4/day): win 45 %, **PF 0.67, net ₹ −33.2 lakh** (≈ ₹ −140/trade); 2R PF 0.75 (₹ −24.4 lakh); next level PF 0.75 (₹ −26.9 lakh). Both periods alike (unseen 2021-24 PF 0.64–0.73), 09:30–11:00 only PF 0.72–0.81; no level type or signal type above PF 0.83. Trading every signal is strongly negative — the same pattern as the user's overtrading days.
- **Auto Trade one-day override (user: "innaiku mattum full day trade", 2026-12-17).** New setting `dayOverride {date, windowEnd, maxTradesPerDay}` applied only on its date (normal settings return the next day by themselves); "Full day today / Normal window today" button on the Auto Trade screen and a badge while active. Applied for 2026-12-17: entries until 15:00, max 5 trades (paper). Setups confirmed between 11:00 and the change are logged MISSED, never traded late. +1 unit test (override only on its date; validation). validate ✔. Note: today's full-day trades are outside the researched 09:30–11:00 rule and are mixed into the paper results.
- **First live day of the auto PAPER engine (2026-12-17) — what happened.** Engine ran 09:54 → 12:05 (levels prepared, every 5m candle evaluated, no setup until 12:00). **At 12:05 the laptop went to sleep** (Windows Kernel-Power: clock jump 12:05 → 15:05, sleep 15:05, resume 23:06) — the engine was down for the rest of the session. Settings were changed on the screen during the day (2 lots, 10/day, stop after 5 losses, normal window until 13:00) and the SENSEX 26D17 83400 CE/PE contracts were added as underlyings. **Fixes:** options / futures are now rejected as underlyings (and skipped if already saved; the two contracts were removed); evaluation errors are logged at most once a minute per instrument (was every 5 s: 32 rows in 40 s). +1 test; validate ✔. **What-if for the full day (real Sahi 1m option candles, next-minute open ± 0.5 %, exits on index 1m closes, charges, 2 lots):** the auto setup had 1 setup (NIFTY 13:55 PE at S/R ×11) → stop, ₹ −1,631; SENSEX none. Every chart signal at 1R: SENSEX 8 trades ₹ −9,286 (expiry day), NIFTY 12 trades ₹ −22,708 — ₹ −31,994 together.
- **Live Paper = Sahi-style paper terminal (user: "paper trading-la index + options paakura maadhiri, Sahi-la maadhiri", 2026-12-17).** New `PaperTerminal` + `LiveChart`: the selected index / stock is the underlying (options and futures ignored); bar with live price, expiry, candle size 1m / 3m / 5m; **index chart** (real Sahi intraday candles refreshed each minute, forming candle from live ticks, S/R zones + PDH/PDL/ORH/ORL lines) and **option chart** of the picked contract (avg-price line when held); **option chain ladder** ATM ±6 (CE | strike | PE, ITM shaded, live LTP when streaming, "snap" = REST snapshot), click a price to chart it, B / S buttons; **ticket** with lots × lot size (scrip master), BUY at live LTP, EXIT the whole position; **positions** with live LTP, P&L and Exit. Orders go through the existing `/api/paper/orders` (fills only at a fresh live LTP, never a broker). The visible strikes + picked contract are merged into the app's stream subscription. Expiries / chain retry every 10 s on Sahi errors (a 502 was seen). The old account / order history / journal panel stays under "Account, order history & journal". Chrome check on SENSEX (desktop 1680 px + phone 412 px): chain 13 rows, charts load, no page errors, no sideways scroll; Playwright layout Live Paper + Auto Trade 6/6 (Auto Trade header badges now wrap on phones). validate ✔ 256/256. UNVERIFIED: live-session behaviour (tick-driven candles and fills) — market was closed during the check. Known: paper positions in expired contracts (SENSEX 26D17 83400 PE, NIFTY 15DEC26 25950 CE) have no live price and cannot be exited; expiry settlement is not simulated.
- **S/R BUY / SELL signals in Live Paper (user: "support and resistance-la buy and sell kudura maadhiri setup kudu", 2026-12-17).** Uses the Auto Trade setup rules (no new strategy). Server: `AutoPaperEngine.live(id)` + `GET /api/autopaper/live/:id` for any index / stock — bands known at the open, today's setups (window start → 15:00, flagged in / outside the entry window), `pendingPin` (last closed candle is a valid pin, the next candle decides), nearest support (BUY zone) / resistance (SELL zone); recomputed once per closed 5m candle. Web: "S/R signal" card above the charts — active signal for 30 min after confirmation (▲ BUY CE / ▼ BUY PE, band, stop, target, one-click paper BUY of the ATM contract; disabled without a target or live data), or "waiting for confirmation" with the deciding candle, or "no signal"; BUY / SELL zones with distance; markers on the index chart (dimmed outside the window / without target) and STOP / TARGET lines while active; the research result is printed under it. +2 tests (pending pin, live view). validate ✔; Chrome NIFTY desktop + phone ✔ (13:55 SELL shown). Seen: Sahi banner NOT_SUBSCRIBED (mode change for instruments not subscribed) after subscription changes — to watch in a live session.
- **Replay Practice shows options too (user: "replay trade-la-yum ellame paakkanum, options and index chain", 2026-12-17).** New `ReplayOptions.tsx`: option chain at the replay clock (ATM ±6 of the strikes recorded that day — dataset ATM±10, Sahi days ±4; price = close of the last recorded minute ≤ clock, no look-ahead; ITM shaded, held contract outlined) with B buttons for any strike, and an option chart of the picked contract (1m / 5m candles up to the clock with an Entry line; highs / lows approximate because the data has only minute open / close — labelled). Buying any strike uses the same server fill (next recorded minute open + 0.5 %, charges). The ATM chart opens when a day loads; the Trade panel offers "Buy <picked strike>". Chrome check SENSEX 2025-03-20 (dataset): 13 chain rows, bought ATM PE from the chain at 09:45 → entry 359.49 at 09:46 open, chart + P&L update, no page errors, no sideways scroll. validate ✔. Seen again: intermittent API stalls (one practice-day request dropped after 21 s; the retry took 1 s).
- **Intermittent stalls — root cause found (2026-12-18 00:30).** The user reported Replay errors. Reproduced: requests to 127.0.0.1:5173 / :8787 time out (ERR_CONNECTION_TIMED_OUT, `fetch failed`, a practice-day request dropped after 21 s) while both processes are alive (same PID). Windows had **21,000 sockets in TIME_WAIT** (IPv4 dynamic range 16,384 ports): ~6,200 on :8787, ~6,800 on :5173, ~7,300 to external :443. **They do not expire** — all 13,687 IPv4 TIME_WAIT entries were still present after 150 s (normal: ~120 s), the count stayed flat with no traffic, TcpTimedWaitDelay is default. The laptop slept 12:05 → 23:06 with clock jumps on 2026-12-17; a stuck TCP stack is the likely trigger (UNVERIFIED). Per-view request rates are small (≤ 1/s; Vite proxy already uses keep-alive since 2026-12-15), so the app is not the source of the leak. **Fix: reboot Windows** (restarting node does not clear kernel TIME_WAIT); keep the laptop from sleeping during market hours. NIFTY replay days from Sahi take ~22 s on first load (18 option contracts at ~1 req/s), then cached in memory.
- **User's own manual rule replicated and tested (2026-12-18).** Rule as stated: SENSEX, strike with premium ≈ ₹300, pin bar at support / resistance (bands = swing zones known at the open + PDH/PDL; pin = 6 closes on one side, wick ≥ 50 %), NO confirmation; support → CE, resistance → PE; SL 20 / target 100 premium points. Dhan 1m dataset (SENSEX premiums usable from 2023 — weekly SENSEX options relaunched 2023), fill next minute open + 0.5 %, exits on minute closes filled next minute open − 0.5 %, 15:15 exit, 2 lots (40 qty), OPTIONS charges. Chosen premium median ₹301 (10–90 % ₹282–320). **09:30–11:00, max 2/day: 109 trades, target 17 %, SL 81 %, win 20 %, avg win ₹3,774, avg loss ₹1,228, PF 0.78, net ₹ −23,826, max DD ₹45,360**; by year 2023 PF 0.58, 2024 0.57, 2025 0.63, 2026 1.43 (+₹9,955). Full day: 363 trades PF 0.73, ₹ −89,417. Target 50: PF 0.74; target 150: PF 0.45. SL 20 / target 100 on the INDEX instead: PF 0.67. CE at support PF 0.78, PE at resistance 0.77. NIFTY with the same ₹300 rule (deep ITM there): PF 0.61–0.71. Conclusion: as a mechanical rule it loses; the 20-point premium stop (~7 % of ₹300) is hit in ~80 % of trades.
- **Same rule at STRONG S/R only (user, 2026-12-18).** Filters fixed before the run (9 tested, so the best one is partly luck): PDH/PDL only; zone strength ≥ 5 / ≥ 8 / ≥ 10; zone with a daily swing; flip zone; zone + PDH/PDL confluence; strength ≥ 8 and daily (identical to ≥ 8). SENSEX 2023 → 2026-11, same fills / SL 20 / TG 100 / 2 lots / charges. **09:30–11:00, max 2/day:** baseline 109 trades PF 0.78; PDH/PDL 38 PF 0.84; strength ≥ 5: 62 PF 1.01 (₹ +311); **strength ≥ 8: 36 trades, win 33 %, PF 1.38, ₹ +10,862, max DD ₹13,880 — by year 2024 PF 2.36 (5 trades), 2025 PF 0.56 (19), 2026 PF 3.24 (11)**; strength ≥ 10: 21 PF 1.18; daily-swing zone 54 PF 1.04; flip 56 PF 0.81; confluence 25 PF 1.05. **Full day:** baseline PF 0.73; strength ≥ 5 PF 0.98; ≥ 8 PF 0.97; others 0.49–0.90. Stronger zones cut the losses toward break-even, but the only positive group is small (36 trades in ~3.5 years), loses in its largest year (2025) and is the best of 9 filters — not a robust edge; a candidate for paper forward testing only.
- **Option SELLING + hedging study (user: "option selling-ku profitable setup / hedging irukkaa", 2026-12-18).** Dhan 1m dataset (NIFTY 1,229 days 2021-11 → 2026-11, SENSEX 861 days 2023 → 2026-11), configs fixed before the run, 1 lot per leg at today's lot (SENSEX 20, NIFTY 65), every fill next minute open ± 0.5 %, OPTIONS charges per leg; expiry day = next day's opening ATM straddle ≥ 1.8 × this day's last (ESTIMATED; 261 NIFTY / 175 SENSEX). **(1) 09:20 ATM short straddle, per-leg stop 30 % / 50 %, exit 15:15:** non-expiry days lose in every variant (PF 0.70–0.89); with ±5-strike wings all-day PF 0.80–0.87 (wings cost more than they save); **expiry days only, naked legs with per-leg stop: SENSEX PF 1.69 (SL 30 %, 175 days, ₹ +1.35 L) / 1.60; NIFTY PF 1.57 (261 days, ₹ +1.48 L) / 1.54; by year 2024–2026 every year > 1 (1.14–2.47)**, worst day ≈ ₹ −10k to −12k per lot; hedged ±5 on expiry PF 1.11–1.25. **(2) Overnight hedged strangle into expiry (sell ±3 OTM, buy ±7 wings at 15:10 the day before expiry):** exit 10:00 — SENSEX PF 0.98, NIFTY 1.33; **exit 15:15 on expiry — NIFTY 252 trades, win 76 %, PF 1.35, ₹ +93.8k, every year PF > 1 (2021 1.71, 2022 1.60, 2023 1.82, 2024 1.05, 2025 1.27, 2026 1.49), worst day ₹ −11.4k, max DD ₹39.8k; SENSEX 164 trades PF 1.19, every year 1.13–1.29.** These are the first setups in this project positive in every year. Caveats: expiry days estimated; minute open/close data (no intrabar highs); margin not checked (UNVERIFIED — hedged condor margin is much lower than naked); all data now seen, so the next test is PAPER forward; the engine currently paper-trades option buying only.
- **Move to a new laptop (user, 2026-12-18).** Code pushed to the private GitHub repo `rajeshjeni1209/FLOW-TERMINAL` (history scanned first: no keys / tokens; `.env`, database and dataset are gitignored). New: `scripts/export-data.ps1` (online SQLite backup via `scripts/db-transfer.cjs` with cached Sahi tokens deleted + VACUUM, options dataset with SHA256SUMS, research probes, Claude Code notes; `-Zip` makes one file with Windows tar), `scripts/import-data.ps1` (`-From` folder or .zip; refuses while the app runs; keeps the old DB as `.before-import`; integrity check; dataset SHA256 check), `scripts/keep-awake.ps1` (on charger: no sleep / hibernate, lid does nothing; `-Undo`), `scripts/autostart.ps1` (Task Scheduler: start at login, optional weekday 16:00 option archive; `-Remove`), `docs/NEW_LAPTOP.md` step by step, README updated. Tested: export 52–102 s → `Desktop/flow-terminal-transfer.zip` 868 MB; unzip → DB integrity ok (112,534 instruments, 3,335,395 candles, auto-trade settings), auth_tokens 0 rows, 8/8 dataset files SHA256 match. Not run here: import into a running install (blocked by design), keep-awake and autostart (they change Windows settings — the user runs them on the new laptop).
- **Smaller transfer + dataset download (user: "vera vazhi irukkaa", 2026-12-18).** `export-data.ps1 -NoDataset -Zip` → database-only zip 116 MB (`Desktop/flow-terminal-db-only.zip`). New `scripts/download-dataset.ps1`: downloads the 8 tars from the public release (`Ved-Aghera-15/dhan-nifty-sensex-options-1min`, data-v1) with curl (retry, resume), checks each against `apps/server/reference/dataset-dhan-1min/SHA256SUMS.txt` (copied into the repo with SOURCE.json, LICENSE, README; SHA256SUMS is not a release asset), keeps finished files. Tested: all 8 local files pass the skip check; a fresh download of dhan_rolling_2021.tar is byte-identical to the verified copy. NEW_LAPTOP.md lists transfer options (pen drive, Google Drive, Gmail → Drive link, WhatsApp / Telegram ≤ 2 GB, Quick Share).
- **Option selling study RE-RUN on the new laptop (2026-12-19).** The 2026-12-18 script did not travel (it was in the old research folder), so it was rewritten from the rules above as `apps/server/probes/option-selling-study.ts` (dataset read-only, no Sahi calls, results in `data/research-probes/option-selling-<run>/`: results.json + strangle-trades.csv). Same rules: estimated expiry (next open straddle ≥ 1.8 × last), next-minute open ± 0.5 %, OPTIONS charges, lot from the scrip master (NIFTY 65, SENSEX 20). **Expiry-day straddle reproduces:** NIFTY SL 30 % 260 days PF 1.68 ₹ +1.66 L, max DD ₹12.9k, every year > 1 (1.41–4.42); SL 50 % PF 1.49 (2025 0.99). SENSEX SL 30 % 175 days PF 1.87 ₹ +1.61 L, max DD ₹18.0k, every year 1.40–2.58; SL 50 % PF 1.93. **Overnight hedged strangle does NOT reproduce:** exit 15:15 NIFTY 258 trades PF 1.10 ₹ +31.9k (2022 0.96, 2024 1.01, 2026 0.98), SENSEX 173 trades PF 0.90 ₹ −26.6k; exit 10:00 NIFTY 0.94, SENSEX 0.64; with zero slippage still NIFTY 1.13 / SENSEX 0.95. It wins on ~97 % of days when the index moves < 3 strikes by the exit and loses on every day it moves ≥ 5 strikes (avg loss ≈ the full wing width). The cause of the 12-18 vs 12-19 difference is unknown (the old script is not available); until it is explained, the 12-18 strangle numbers are not to be relied on. Expiry days estimated; minute open/close only (stops on minute closes, intrabar spikes unseen); margin UNVERIFIED.
- **Hedged expiry-day straddle grid (user: "hedge version idea kudu" → "mm", 2026-12-19).** `apps/server/probes/option-selling-hedged.ts` (same dataset and rules as the straddle study: estimated expiry, 09:20 ATM CE+PE sell, short-leg stop 30 % on minute closes, exit 15:15, next-minute open ± 0.5 %, OPTIONS charges, 1 lot per leg; results in `data/research-probes/option-selling-hedged-<run>/`). Grid fixed before the run: wings ±5 / ±8 / ±10 / CHEAP (first strike from ±3 out with 09:20 close ≤ ₹5, else ±10) × on a leg stop KEEP the same-side wing to 15:15 or SELL it with the stop; compared with the unhedged straddle on the same days. **SELL beats KEEP in all 16 pairs** (KEEP: when both legs stop, the wings decay to nothing; SENSEX ±5 KEEP worst day ₹ −17.2k, DD ₹68k). Best: **SENSEX ±8 SELL 175 tr PF 1.56 (unhedged 1.87), ₹ +95.5k, exp ₹546 vs ₹921, DD ₹18.4k, worst ₹ −6.7k, every year > 1 (2025 1.11)**; SENSEX CHEAP SELL PF 1.62 / ±10 SELL 1.58 on fewer days (146 / 138, ±10 strike often missing). **NIFTY ±8 SELL 259 tr PF 1.42 (unhedged 1.68), ₹ +105.6k, exp ₹408 vs ₹638, DD ₹15.4k, every year > 1 (2023 1.18, 2025 1.14)**; ±10 SELL PF 1.38. Wings cost ~40 % of the edge; the worst day barely changes because the leg stops already cap normal days — the wing pays only on gaps through the stop (not in minute data) and in margin. Caveats: 8 configs per index on data already seen; far wings with no bar at exit are valued at intrinsic (usually 0, conservative); expiry days estimated; hedged margin UNVERIFIED.
- **Expiry-day straddle added to PAPER trading (user: "expiry straddle-a paper trading-la add pannu", 2026-12-19).** New engine next to Auto Paper (that engine is unchanged): `apps/server/src/straddle/` (engine, repository with its own tables `straddle_settings / straddle_positions / straddle_legs / straddle_events`, deps on the same market-data providers), API `GET /api/straddle`, `PUT /api/straddle/settings`, `GET /api/straddle/positions`, `GET /api/straddle/events`, shared types `packages/shared/src/straddle.ts`, UI `StraddlePanel` on the Auto Trade screen. Rules: only on the underlying's expiry day (nearest expiry from the scrip master = today — real dates, not the study's estimate); at the entry time (09:20) with fresh underlying ticks sell the ATM CE + PE of today's expiry (same strike, lots × scrip-master lot size); per-leg stop at entry × (1 + 30 %) checked on live option prices (tick, else a REST quote at most every 15 s); rest bought back at 15:15; one straddle per underlying per day; no entry within 10 min of the entry time → day skipped (never entered late); fills LTP ± slippage against us, OPTIONS charges per order; a position left open by an app shutdown is closed next start from that day's 1-minute candles (stop on the first bar high ≥ stop, else last close by the exit time). Paper only — no execution provider, no order endpoint. Enabled for SENSEX + NIFTY 50 with 2 lots per leg (the user's sizing); next expiries NIFTY 2026-12-22, SENSEX 2026-12-24. +5 tests (entry/stop/time exit/charges, non-expiry day, stale data → skip, close from history, settings validation); validate ✔ 263/263. Not yet observed live.
- **±8 wings in the straddle PAPER engine + "Test Results" page (user: "paper engine-la ±8 wing add pannu and ithu varaikum namma test pannathula oru pagela … add pannu", 2026-12-19).** Engine: new setting `wingSteps` (0 = none, 0–20, **default 8**, so the saved SENSEX + NIFTY 2-lot settings now run with wings); at entry it also BUYS the nearest-expiry OTM CE `wingSteps` listed strikes above and OTM PE below the ATM (`OptionResolver.resolve(…, 'OTM', steps)` from the scrip master — no hardcoded step), same expiry/lot; no wing contract or price → no entry (never enters unhedged when wings are set). A wing is sold (LTP − slippage, charges) in the same step its side's short leg stops (`LEG_STOP`), else at the exit time; app-off positions close wings from 1m candles at the minute of their side's stop, else the last close. Legs carry `role` SHORT / WING (column added to `straddle_legs`, old rows = SHORT); the summary adds `netWithoutWings` / `profitFactorWithoutWings` = the same straddles on their short legs only, shown on the Auto Trade straddle panel next to the real result. Checked read-only: next expiries resolve SENSEX 83700 ATM → wings 84500 CE / 82900 PE (2026-12-24), NIFTY 25750 → 26150 CE / 25350 PE (2026-12-22). New left-menu tab **Test Results** (Research group, `ResearchView.tsx`, static content in `apps/web/src/lib/research.ts` copied from this log): headline cards, glossary, expiry-straddle explainer (rules, example, PF by year unhedged vs ±8, capital per lot as UNVERIFIED estimates, risks), all 23 tests with verdict filter (works / weak / failed / void) and a one-line Tanglish "Simple-aa" summary each, the user's own record, method and next steps. Note: option-selling run `option-selling-2026-12-19T06-05-37-658Z` is the zero-slippage check (straddle PF NIFTY 1.77 / SENSEX 1.96); the 0.5 % figures are 1.68 / 1.87. +2 tests (wings: entry, LEG_STOP, time exit, without-wings summary; no wing strike → skip), wing validation; validate ✔ 265/265; Playwright layout + navigation 35 passed (Test Results on desktop / laptop / phone, no sideways scroll). Not yet observed live.
- **Footprint (cluster) view in Order Flow (user: screenshot of a footprint chart, "enaku orderflow intha mathiri varanum", 2026-12-19).** `CandleFlowStore` now keeps per-candle price rows (`CandleFlow.levels`: price, buy, sell, volume; merged for 5m). Side rule changed for buy/sell estimates and the footprint: volume between two quotes is a BUY when the last price is at/above the previous best ask, a SELL at/below the previous best bid, else the tick rule (unchanged without depth levels). The volume between two quotes is placed at the current last price — Sahi sends quotes, not single trades — so rows are approximate; labelled ESTIMATED everywhere (hard rule 4). `/api/orderflow/:id/candles` adds `tickSize` (scrip master). UI `Footprint.tsx`: Order Flow tab → View Footprint / Candles (default Footprint); each candle a column of price rows, "sell × buy" / delta / volume, green = buyers dominated the row, red = sellers, amber = highest-volume row (POC), candle body strip, Δ per candle, row size Auto (≤ 60 rows) or ×1…×50 ticks, last 40 candles, last price on the axis. Live only (no history); indices have no traded volume, so use a future / option / stock, ideally in DEPTH mode for the bid/ask rule. +1 test; validate ✔ 266/266. Not yet seen with live data (market closed when built).
- **App login + forgot password by email (user: "login password set panni and login screen, forget password … otp poganum" + a default password, 2026-12-20).** Server `src/auth/service.ts`: one app password stored only as a scrypt hash (`app_auth`), created once from `APP_DEFAULT_PASSWORD` when none is stored (the value itself is in the user's `.env`, never in code); sessions = 32-byte random tokens in an HttpOnly SameSite=Strict cookie `ft_session` (7 days; only SHA-256 stored in `app_sessions`); 5 wrong passwords → 5-minute lock. Forgot password: `POST /api/auth/forgot` mails a 6-digit code (crypto.randomInt, hash stored in `app_otps`, 10 min, one use, 5 tries, 1 per minute / 5 per hour) to `APP_RECOVERY_EMAIL` only (never an address from the request) via nodemailer SMTP (`SMTP_HOST/PORT/USER/PASS`, Gmail App Password; new free dependency nodemailer 10.6.8, MIT-0); `POST /api/auth/reset` sets the new password (≥ 8 chars) and signs every session out; `POST /api/auth/change` (signed in, needs the current password). An `onRequest` hook returns 401 `AUTH_REQUIRED` for every `/api` route except `/api/auth/*` and `/api/health`; the `/ws` gateway refuses upgrades without a session. Web: `AuthGate` + `LoginScreen` (sign in, forgot password → code + new password), any 401 returns to the login screen, Sign out in the top bar. E2E: global setup signs in with `E2E_PASSWORD` (else `APP_DEFAULT_PASSWORD` from .env) and stores the cookie in `apps/e2e/.auth/` (gitignored); new `login.spec.ts`. Verified live: API without cookie 401, health 200, wrong password 401, right password → cookie (HttpOnly, SameSite=Strict, 7 days), API with cookie 200, /ws refused without / open with cookie, logout → 401; forgot → 409 until SMTP_USER / SMTP_PASS are filled. +7 unit tests; validate ✔ 273/273; Playwright 42 passed + login test passed. **Email VERIFIED 2026-12-20:** SMTP settings from the user (Gmail, port 587 STARTTLS with requireTLS, new optional `SMTP_SECURE` and `SMTP_FROM` = "RJ trader <…>"); SMTP login verified, and a real code sent through `POST /api/auth/forgot` was accepted by Gmail (delivery to the inbox to be confirmed by the user).
- **Brand: RJ Support Trader logo + dark "positive" theme (user: "intha logo update pannu and namma design ah yum update pannu very positive ah irukanum", 2026-12-20).** The user's logo is in `apps/web/public/brand/`: `logo-full.jpg` (560 px) for the login screen, and `mark-64.png` / `mark-192.png` (an RJ + bull emblem cropped onto a square) for the sidebar, favicon and touch icon. The old `logo.svg` was removed. Tab title "RJ Support Trader". The design tokens in `terminal.css` switched from the light theme to the logo's palette: deep navy backgrounds, growth green `--up`/`--brand-green`, and gold `--accent` (new `--on-accent` for text on gold). Warnings are now orange, so they are not confused with gold. `color-scheme: dark`. There is a green→gold line under the top bar. The login page has the full logo, "Welcome back", the tagline "Analyze • Trade • Grow" and a green→gold Sign in button. Charts, heatmap and footprint read the same tokens, so they followed without code changes (checked by screenshots of login, Market Flow, Chart with real Sensex candles, Auto Trade). validate ✔ 273/273; Playwright 43 passed, 10 skipped.
- **Option Selling tab (user: "ithula selling statergy ah kanum", 2026-12-20).** The expiry-day straddle panel was at the very bottom of Auto Trade and easy to miss. It now has its own sidebar tab, **Paper trading › Option Selling** (`OptionSellingView.tsx` = `StraddlePanel` + its own log-date picker), and is no longer shown on Auto Trade. No engine change. validate ✔; Playwright 46 passed, 10 skipped (layout test covers the new tab).
- **New laptop setup fix (2026-12-19).** On the new laptop (Node 24.18, no Python / Visual Studio C++ tools) `npm ci` failed: better-sqlite3 13.2.0 has no install script but contains `binding.gyp`, so npm runs `node-gyp rebuild`, which needs a compiler, although the package already ships `prebuilds/win32-x64.node`. `scripts/_common.ps1` now has `Install-Dependencies` (used by `setup.ps1` and `start.ps1`): `npm ci --ignore-scripts`, then `npm rebuild esbuild` (the only other package with an install script on Windows; fsevents is macOS-only), then a SQLite load check. Tested: `setup.ps1` completes on the new laptop; validate 258/258 tests ✔; app starts (no Sahi key or data imported yet).
- **Read-only account access — VERIFIED 2026-12-16 (CLAUDE.md read-only exception):** a token minted with scopes `orders.read positions.read` (granted exactly, expires 06:00 IST). `GET /v1/orders` → 200 (0 orders today), `GET /v1/positions` → 200 (`{positions: []}`). The token was held in memory only, and no write endpoint exists in the probe. Sahi docs: order book, order details and trades are **current day only**, with no history endpoint, so past trades need the user's exported tradebook / P&L report.
- **NSE F&O bhavcopy — VERIFIED:** old format `content/historical/DERIVATIVES/YYYY/MON/foDDMONYYYYbhav.csv.zip` (untraded contracts show OPEN 0) and UDiFF `content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip` (index options `FinInstrmTp=IDO`), plain curl; daily OHLC/settle/OI for every contract incl. expired ones. EOD only.

## History
Detailed log of earlier work, kept for reference. The "Phase 2–8" entries below come from the original phase plan, which has been replaced by the stage plan above.


### Completed — Phase 1
- npm-workspace scaffold: apps/server, apps/web, packages/shared
- SQLite database and initial Drizzle migration SQL
- One-second batched tick persistence
- Provider-independent InstrumentProvider and MarketDataProvider interfaces
- Sahi token minting with marketdata.read scope, 06:00 IST expiry handling, 403 approval message, 429 handling, optional TOTP
- Daily Sahi scrip-master download and SQLite import (`https://assets.sahi.com/external/instruments.csv`)
- Sahi protobuf tick-stream client with reconnect and subscription re-send
- Five-connection-per-token limit surfaced to the UI; close-code handling for 4401, 4429, and 4408
- Native WebSocket gateway for browser status/tick updates
- React search-and-select screen showing real LTP ticks in paise converted to INR
- Stale-data warning and signals-disabled state when a tick is older than 15 seconds
- Vitest tests; workspace build and lint/type checks passing

### Pending
- End-to-end credentials test with a real approved marketdata-only Sahi key
- Real tick decode test from a live binary WebSocket frame
- Confirm whether the environment's public egress causes any Sahi host restrictions
- Tailwind integration (functional CSS is present but Tailwind package is not configured)
- TradingView Lightweight Charts integration (not required for the Phase 1 live-tick screen)

### Bugs
- npm audit reports 4 moderate dependency vulnerabilities; no `--force` upgrade was applied.
- The live Sahi host/WS URL is based on the project brief and official docs relative paths; a live handshake is still required.

### UNVERIFIED
- Exact production API host: docs show relative `/v1` paths and the project brief provides `https://direct.sahi.com`; live connectivity has not been tested.
- Exact production auth host: the project brief provides `https://apis.sahi.com/api/v1/apikeys/token`; live mint has not been tested.
- Live protobuf field values: schema is from the official docs, but no real frame was decoded in this environment.
- Sahi key approval and TOTP setup depend on the user's account.

### Decisions
- Node.js + TypeScript stack overrides the original .NET brief.
- Dhan remains unimplemented and untouched.
- No order, modify, cancel, portfolio, funds, or static-IP order code was created.
- Broker depth is not implemented in Phase 1 and is not treated as full exchange book.
- SQLite tick writes are batched once per second.
- A 15-second received-tick freshness threshold disables live signal interpretation in the UI.

### Next
- Copy `.env.example` values into `.env`.
- Set only a MARKET-DATA-ONLY approved key and secret.
- Run `npm run dev`.
- Open `http://127.0.0.1:5173`, search the scrip master, select an instrument, and verify a real tick.
- Report server auth/WS close messages if live testing fails.
- Stop here; do not start Phase 2 until the user says `next phase`.

### Completed — Phase 2
- Official Sahi REST contract implemented for full quotes and depth snapshots
- Historical candle endpoint implemented for 1m, 3m, 5m, 15m, 30m, 1h, and 1d
- Option-chain expiry and option-chain endpoints implemented
- Provider-independent OptionChainProvider, HistoricalDataProvider, and MarketDepthProvider interfaces
- Sahi REST provider uses the minted marketdata.read token and no order APIs
- CE/PE discovery route derives contracts from the imported scrip master
- Tick-stream provider supports LTP, QUOTE, and DEPTH modes
- SQLite candles and option snapshot persistence added
- React controls for stream mode, 1D candles, quote/depth, and nearest option expiry chain
- Market depth UI explicitly labelled as broker/provider snapshot, not full exchange book
- Phase 2 build, lint/type-check, and tests passing

### Phase 2 Pending Live Verification
- Quote and depth REST calls require a real approved marketdata-only key
- Historical candle response and pagination need live validation
- Option-chain expiries and payload need live validation
- Live quote/depth protobuf frame fields need live decoding verification
- CE/PE discovery should be verified against the actual daily scrip master

### Phase 2 UNVERIFIED
- Live quote endpoint response headers, edge behavior, and host routing remain subject to end-to-end testing
- Live candle has_more pagination behavior remains subject to a real response
- Live option analytics availability and null IV/Greeks behavior remain subject to a real chain response
- Depth side depth level count remains provider/feed dependent and may be 5 or 20

### Phase 2 Decisions
- All instrument IDs, expiries, option legs, strikes, and lot metadata remain sourced from Sahi scrip master/API data
- No strike step or expiry logic is hardcoded
- Historical OHLC values are stored in paise and candle volume remains exchange quantity units
- Option-chain IV and Greeks are displayed only as data supplied by Sahi; no estimates are fabricated
- Stale market data remains warning-only and signals remain disabled

### Phase 2 Next
- Test the UI with a real Sahi key
- Verify quotes, depth, 1D candles, and option-chain loading
- Report exact live API/WS errors for any contract mismatch
- Stop here; do not start Phase 3 until the user says `next phase`.

### Completed — Phase 3
- Dashboard layout with persistent-left watchlist rail and main workspace
- SQLite watchlists and watchlist instruments with create/add/remove APIs
- TradingView Lightweight Charts candlestick chart for real Sahi OHLC data
- Timeframes: 1m, 3m, 5m, 15m, 30m, 1h, and 1d
- Timeframe-specific live-range requests; no fabricated candle data
- Stream mode controls for LTP, QUOTE, and DEPTH
- Option-chain expiry discovery and expiry dropdown
- CE/PE option-chain table using instrument IDs and provider-returned prices
- Browser WebSocket tick updates remain connected to stale-data warnings
- Phase 3 build, lint/type-check, and tests passing

### Phase 3 Pending Live Verification
- Watchlist persistence and instrument selection require a running server with imported scrip master
- Candle chart depends on real Sahi historical responses for each timeframe
- Option-chain expiry dropdown and table depend on real Sahi option-chain responses
- Quote/depth and live tick display still require a real approved marketdata-only key

### Phase 3 Decisions
- Lightweight Charts is used only for real OHLC returned by Sahi
- Watchlists contain only scrip-master instrument IDs; no instruments are hardcoded
- The option-chain UI does not assume CE/PE column logic beyond the fields returned by Sahi
- Stale live ticks continue to disable signal interpretation; no fake chart fallback is generated
- Native WebSocket remains the browser real-time transport; no SignalR dependency is required by Node.js stack

### Phase 3 Next
- Test watchlist creation and instrument selection in the browser
- Load each supported timeframe and verify real candle output
- Load option expiries and verify the option-chain table
- Stop here; do not start Phase 4 until the user says `next phase`.

### Completed — Phase 4
- Bid/ask displayed quantity and imbalance snapshot
- Top bid and top ask quantities
- Volume and last trade quantity
- Estimated CVD labelled ESTIMATED from consecutive quote price direction
- Footprint explicitly unavailable where no trade-by-price feed exists
- Liquidity heatmap/market-depth UI labelled as provider snapshot
- Stale order-flow snapshots do not feed signals

### Completed — Phase 5
- VWAP calculation from returned OHLC candles and volume
- EMA 9/20/50 calculation
- Bullish/bearish/neutral signal with score, reasons, and invalidation
- Signal persistence in SQLite
- Alert storage API
- Stale or insufficient data always returns neutral/no-trade state

### Completed — Phase 6
- Local paper account and simulated cash
- Paper BUY/SELL positions and orders
- No real broker order endpoint or real order payload
- Journal entries in SQLite
- Paper performance summary; real-order count explicitly zero

### Completed — Phase 7
- Local backtest engine using returned historical candles only
- EMA fast/slow crossover example
- No look-ahead; no fabricated fills or OHLC data
- Backtest run persistence
- UI displays gross result and drawdown with warning

### Completed — Phase 8
- Windows PowerShell start and validation scripts
- Vitest unit coverage for auth errors, stale ticks, analytics, and backtest behavior
- Workspace build and lint/type-check passing
- 5 tests passing
- README and development status updated

### All-Phases Unverified
- Live Sahi authentication, tick protobuf, quote/depth, candle, and option-chain responses
- Real market freshness and reconnect behavior
- Actual EMA/PCR data because PCR requires option-chain integration with live underlying data
- Footprint and true CVD are unavailable without exchange trade-by-price data
- Paid dependencies and Dhan provider remain intentionally unimplemented

### All-Phases Decisions
- Estimates are never presented as exchange facts
- Real orders stay impossible: no trade-write implementation exists
- Broker depth is not a full exchange book
- Backtests use only persisted/returned provider candles
- Dhan remains unimplemented until official Dhan docs are inspected and paid-data requirements are verified

### Completed — Hardening & UI redesign (2026-12-15)

### Bugs fixed
- Backtest reported a fabricated trade count (`equity.length / 20`), ignored realised P&L in equity/drawdown, and filled on the signal bar's close. Now: real trade list, signal on close → fill at next open, correct mark-to-market and drawdown.
- Estimated CVD re-added `lastTradeQty` on every repeated quote. Now signs the volume delta between quotes by the tick rule.
- Stale rule never fired for ticks without `last_trade_time` (indices). Now falls back to receive time; single rule in `@flow/shared` (`isTickStale`).
- Protobuf schema was re-parsed on every incoming frame; now parsed once.
- Tick-stream reconnect: backoff never reset after a successful connect; after a 4429 connection-limit close it never reconnected. Both fixed.
- API could receive requests before `provider`/`restProvider` were assigned (assigned after `listen`). Everything is composed before listening.
- Sahi token held only in memory: every `tsx watch` restart minted a new token (daily mint limit). Token now cached in SQLite until expiry; REST 401 invalidates it.
- Paper orders accepted any client-supplied price. Fills now use the server's latest fresh live LTP; refused when stale; lot size validated from the scrip master.
- Scrip master re-downloaded on every server restart; now skipped if already imported since 06:00 IST (`POST /api/instruments/refresh` forces).
- `scripts/validate.ps1` didn't stop on failures (PS 5.1 ignores native exit codes); `start.ps1` hardcoded the Node path.
- UI: duplicate search results list, IST label on a local-time clock, nav tabs that did nothing, no WebSocket reconnect, socket re-created on every selection.

### Setup
- Dependencies pinned (`^x.y.z`) instead of `latest`; lockfile synced (`npm ci` works).
- New `scripts/setup.ps1`; shared `_common.ps1` (Node discovery, version check, exit-code checks).
- `.gitignore` covers dist, SQLite DB/WAL/SHM, tsbuildinfo.
- `FLOW_DB_PATH` resolves relative to `apps/server`, not the shell cwd. Tests use in-memory SQLite.
- Removed dead files: unused `styles.css`, legacy `.eslintrc.cjs`.
- Server split: `index.ts` (composition) + `api/routes/{market,watchlists,trading}.ts`, central error handler (upstream Sahi errors → 502/401 with message).

### UI redesign
- Componentised React app (TopBar, SearchBox, WatchlistRail, InstrumentHeader, PriceChart, MarketDepth, OptionChainView, StrategyView, PaperView) on a CSS design-token system.
- Working views (Terminal / Options / Strategy / Paper), Ctrl K search with keyboard navigation and ranked results, Alt 1–4 view switching, deep links.
- Watchlists show live LTP / change; one stream subscription covers selection + active watchlist + open positions, re-sent after server restarts.
- Chart: persistent instance, volume pane, IST axis, Indian price format, live update of the current candle only (no synthesised candles).
- Option chain: OI, ΔOI, IV, LTP, ATM/ITM, PCR from returned OI.
- Health indicators (server / feed / auth / session), credential and scrip-master banners, toasts.

### Verified
- `scripts/validate.ps1`: build, type-check, 18 tests passing.
- Against the running dev server with the real key: health, search, validation errors, watchlists, paper account, REST quote, 1Y daily candles, option chain (Sensex, 249 strikes) and stream connect all render correctly.

### Still open
- (Resolved 2026-12-15) The unused `Flow.*` .NET template stubs and `Flow.sln` were deleted.
- Tailwind is not used (plain CSS with tokens); ESLint is not configured (lint = `tsc --noEmit`).
- Alerts are stored but never evaluated.
- Signal and backtest use candles stored when the chart loads; no background candle sync yet.

### Completed — Pipeline Stage 1: Strategy engine (2026-12-15)

### Built
- Strategy = validated JSON config (`@flow/shared` `StrategyConfig`, zod schema `apps/server/src/strategy/schema.ts`; compile-time check keeps both in sync).
  Fields: instrument (signal `underlyingId` + trade segment EQUITY/FUTURES/OPTIONS, CE/PE, ATM/ITM/OTM — strikes resolved later, never hardcoded), timeframe, direction, entry rules (logic ALL or weighted SCORE ≥ minScore, per-rule `required`), exit rules, stop loss (% / points), target (% / points / R-multiple), max trades per day, IST time window + square-off, risk per trade (amount or % of capital).
  Option buying only: BULLISH ⇒ CE, BEARISH ⇒ PE (validated).
- Rules (`strategy/rules.ts`), each returns PASS / FAIL / NO_DATA + reason + value/threshold + invalidation: PRICE_VS_VWAP, EMA_RELATION (stack / above / below / cross, configurable periods, default 9/20/50), BREAKOUT (up/down), VOLUME_EXPANSION, OI_CHANGE (own or another instrument's OI), BID_ASK_IMBALANCE (live only).
- Indicators (`strategy/indicators.ts`): SMA, SMA-seeded EMA, session VWAP (IST-day reset), rolling VWAP (daily), lookback high/low/average excluding the current candle, imbalance.
- Engine (`strategy/engine.ts`) — one code path for LIVE and HISTORICAL (Stage 2 reuses it):
  - only candles CLOSED at the decision time are visible (Sahi timestamps are open times; intraday close = open + interval, daily close = 15:30 IST) → no look-ahead by construction;
  - output: BULLISH/BEARISH/NEUTRAL, weighted confirmation score, rule-by-rule status (entry + exit), timestamps, freshness (FRESH/STALE/INCOMPLETE with reasons), window state, `blockedBy`, stop/target levels, invalidation text;
  - never signals when: data stale (LIVE: market closed, no/stale tick, last closed candle older than 1 interval + 2 min), warm-up incomplete, ANY entry rule is NO_DATA, outside the entry window, or max trades/day reached.
- Persistence: `strategies` table (configs) and `strategy_evaluations` (append-only log of every saved-strategy evaluation).
- API: `GET/POST /api/strategies`, `GET/PUT/DELETE /api/strategies/:id`, `POST /api/strategies/validate`, `GET /api/strategies/templates`, `POST /api/strategies/:id/evaluate` (live, logged), `POST /api/strategies/evaluate` (dry run), `GET /api/strategies/:id/evaluations`. Invalid configs → 422 with `details[]`.
- Templates (`apps/server/strategies/templates/*.json`, no instrument IDs): VWAP+EMA trend → CE, breakdown → PE, futures OI build-up (live), daily equity trend.
- CLI: `npm run strategy -- templates`, `npm run strategy -- validate <file.json> [--underlying <id>]` (no DB, no Sahi calls).
- UI (Strategy tab): saved list, new-from-template for the selected instrument, JSON editor with validation errors, live evaluation with rule table, freshness/window badges, blocked reasons, levels and invalidation. Old fixed "Signal" panel removed (old `/api/analytics/:id` endpoint kept). Old fixed EMA backtest kept as "Legacy backtest" until Stage 2.

### Verified
- `scripts/validate.ps1`: build, type-check, 64 tests (46 new: every indicator, every rule PASS/FAIL/NO_DATA, engine look-ahead/freshness/warm-up/window/limits/scoring/levels/exits, schema + all templates).
- Live, real Sahi data (Sensex #736320, 2026-12-15 ~01:40 IST, market closed): 5m template evaluated 300 real candles, daily template 58; rule values consistent with the chart; both correctly NEUTRAL/STALE (market closed, no live tick). Test strategies deleted afterwards.

### Verified against docs.sahi.com (market-data reference)
- Candles: sizes 1m/3m/5m/15m/30m/1h/1d; `from`/`to` epoch ms; max 2500 candles per response, newest first page, `has_more` → page backwards; row `[ts, o, h, l, c, v(, oi)]`; timestamp = candle OPEN time, IST-aligned; OI only with `oi=true`, 0 for non-derivatives; zero-volume windows repeat the previous close.
- Quotes: `average_price` = day VWAP; `total_buy_qty`/`total_sell_qty` cover the full book; depth 5 or 20 levels per side.
- Option chain: IV in percent, null when not tracked; Greeks only when IV is present.
- Tick stream: modes LTP/QUOTE/DEPTH; max 1000 instruments per connection; 5 connections per token.

### UNVERIFIED (Stage 1)
- How far back Sahi candle history goes per timeframe (not documented) — Stage 2 must probe it.
- Whether expired option/future contracts keep candle history (not documented).
- Request rate limits: one docs summary mentioned candles 2/s & 250/min and quotes 1/s; the reference page itself did not state numbers. Treat as unverified; Stage 2 must throttle conservatively.
- Live behaviour during market hours (fresh-signal path) is unit-tested but not yet observed live — needs a market-hours check with the instrument subscribed in QUOTE/DEPTH mode.
- Exchange holidays are not known; LIVE freshness treats weekdays 09:15–15:30 IST as the session.

### Decisions
- Candle VWAP is an approximation (typical price × volume), labelled as such. Exchange VWAP (`average_price`) is only available live/day-level.
- BID_ASK_IMBALANCE is live-only (no historical order book from Sahi); a strategy using it can never signal in a backtest — it reports NO_DATA rather than guessing.
- `maxTradesPerDay` is enforced via an engine input (`tradesToday`); trade counting starts in Stages 3/4.
- Daily-timeframe strategies in HISTORICAL mode decide at the 15:30 close, so the intraday entry window is not applied there.

### Next
- Stage 2 (backtest on Sahi history) — waiting for "next stage".

## Analytics track (user request 2026-12-15): Market Flow, heatmaps, order blocks, liquidity, scanner

Order agreed: Market Flow → market heatmap → order blocks → liquidity → order-book heatmap → scanner; stop for the user's OK after each.
The reference file `docs/market-flow-reference.html` was **not found** in the project; the screen uses the existing dark theme tokens and will be re-coloured when the file is added.

### Audit of Sahi data (docs + live probes, 2026-12-15 11:08 IST, market open)
| Data | Status |
| --- | --- |
| Live ticks | LTP / QUOTE / DEPTH; mixed modes per instrument on one connection (docs); max 1000 instruments per connection, 5 connections per token |
| Candles | 1m–1d, ≤2500 per request; intraday from ~Aug 2024, daily from Dec 2016 (probed earlier) |
| Volume | candles, quotes, QUOTE/DEPTH ticks (not LTP) |
| OI | **derivatives only** — cash stocks return `null` (verified live: SBIN, RELIANCE); futures give OI + previous-day OI |
| Depth | **5 levels per side** observed live (SBIN, RELIANCE cash, RELIANCE future); docs: 5 or 20 by feed type |
| Sector / market cap / index members | **not available from Sahi** |
| F&O universe | 218 stocks (distinct FUTSTK underlyings with an unexpired contract), all matched to an NSE cash row |
| Rate limits | not documented. Observed: candles 429 at ~1.5 req/s; quotes 429 on a second request ~0.5 s after the first; 100 IDs per quote request; 100 token mints/day |
| WS close 4408 | docs: "ping timeout — no pong within 15 s". Seen before and after this work (10:57, 11:29, 11:38, 11:39), reconnects automatically within ~30 s; coincided with heavy local CPU (builds, headless Chrome). Feed load measured at ~590 frames/s, ~15 ms handling per second, p99 event-loop delay ~40 ms. Diagnostics: `GET /api/stream/metrics`. |

### Foundation changes
- **One Sahi request pacer** (`infrastructure/SahiRateLimiter.ts`): minimum gap per endpoint family (quotes 1.1 s, candles 0.8 s, option chain 1.1 s, other 1 s); UI requests go ahead of background work (`inBackground(...)`); a 429 holds the family for `Retry-After` and is retried once when ≤ 5 s (same rule as Sahi's SDK). The old per-module pacing in `backtest/history.ts` still applies on top.
- Sahi 429 now returns **HTTP 429** with a readable message (was 502).
- **Per-instrument stream modes** (`SahiMarketDataProvider`): pinned instruments keep their own mode (Market Flow pins 436 instruments in QUOTE; the forward runner pins in QUOTE); UI instruments use the UI mode; an instrument wanted by both gets the richer mode. Changes are sent as unsubscribe / subscribe / mode-change diffs (`planSubscriptionChange`, unit-tested).
- Ticks of Market-Flow-only instruments are **not** stored tick-by-tick or forwarded to browsers (they become minute snapshots); they are when the UI also asks for the instrument.
- **Settings** (`settings/settings.ts`, table `app_settings`, `GET/PUT/DELETE /api/settings`): every threshold is a default the user can change. Market Flow: `topN` 20, `priceNeutralPct` 0, `oiNeutralPct` 0, `unchangedPct` 0. (Settings screen in the UI: still to do — editable through the API for now.)

### Market Flow — built
- Universe: NSE cash stocks with an unexpired stock future, from the scrip master (no list in code); near-month future per stock for OI. Recomputed each IST day.
- Sectors: NSE Nifty 500 list (column "Industry") from niftyindices.com, refreshed weekly. Node's fetch is blocked by the site's bot protection, so the loader falls back to `curl`, then to a bundled copy (`apps/server/reference/nifty500-industries.csv`, 2026-12-15). 217/218 covered; UJJIVANSFB shows "Sector not available".
- Data: live QUOTE stream for 218 cash + 218 futures (one connection); REST quotes seed previous close / previous OI on start (background priority). Minute snapshots → `market_flow_snapshots` (one transaction per minute, state at the end of each minute, `source=LIVE`).
- Backfill: today's missing minutes from Sahi 1-minute candles (cash close + future close/OI with `oi=true`), paced in the background; live rows are never overwritten (`source=BACKFILL`). 218 stocks took ~5 min.
- Pure, tested functions (`marketflow/analytics.ts`, `@flow/shared` marketflow): % change in bp, OI build-up classification (with neutral bands), A/D counts and ratio, ranking, frame building (a stock with no trade in a minute keeps its last real state; nothing is interpolated), candle → row conversion, Nifty 500 CSV parsing.
- API: `GET /api/marketflow/status | days | day?date= | live`, `POST /api/marketflow/backfill`, `GET /api/stream/metrics`. Gateway pushes a live frame every 5 s (`type: 'marketflow'`).
- UI (`MarketFlowView.tsx`, canvas): rank lines for every stock through 09:15–15:30 (green advancing / red declining), white advance/decline split line, ranked strip, curves to top-20 gainer and loser tiles (symbol, % change, mini chart, OI label), A/D counts + ratio, sector filter, symbol search (highlights line + tile), play/pause, time slider, speed (1–30 min/s), Live button, day picker (replay of stored days). Click a tile → Chart. Stale warning when no trade for > 60 s in market hours; "market closed" note; backfill progress. Laptop (one-line tiles below 940 px height), phone (chart above tiles, no strip/curves) and desktop layouts checked in headless Chrome.
- Navigation: tabs are now Market Flow, Chart (was Terminal), Options, Strategy, Paper; Heatmap / Scanner / Backtest tabs are added as those features land. Old `view=Terminal` deep links / stored view map to Chart.

### Verified (real Sahi data, 2026-12-15 ~11:20–11:47 IST)
- 218 stocks streaming, ~3,900 live rows + ~28,400 backfilled rows (09:15 →), A/D 102/114 → 111/107, OI labels from futures (e.g. PATANJALI short build-up, TVSMOTOR short covering), IT filter → 13 stocks with its own A/D, search, slider/replay, play, Live, tile → chart. Forward test (strategy #8) stayed FRESH throughout.
- 154/154 tests (19 new: pacer ordering/penalty/priority, per-instrument modes, Market Flow analytics).

### Not done / limits (Market Flow)
- Settings have no UI yet (API only).
- `docs/market-flow-reference.html` missing — colours/look not matched to it.
- A minute is stored only while the server runs; a gap is refilled from candles on the next start (only for stocks missing > 1 minute that day). Past days can be replayed only if they were captured or backfilled on that day (backfill covers today only).
- Exchange holidays are not known; snapshots need a same-day trade, so holidays store nothing.

## Browser tests — Playwright (2026-12-15, user request)
- New workspace `apps/e2e` (`@playwright/test` 1.66, free). Uses the Chrome already installed (`channel: 'chrome'`), so no browser download; on a machine without Chrome: `npx playwright install chromium` and `E2E_BROWSER=chromium`.
- Run: `scripts\e2e.ps1` (or `npm run e2e`), `-Ui` (Playwright UI), `-Headed`, `-Report`, `-Grep <text>`. Reuses a running `npm run dev`, otherwise starts it. One worker (keeps CPU and Sahi load low). Waits for `/api/health` before starting.
- Real data only: no mocked market data. Tests skip with a reason when there is nothing to test (e.g. no Market Flow day stored yet). The one test that blocks requests simulates a server outage — it never shows invented data. Tests never place paper or real orders.
- Coverage (30 tests, 3 viewports — desktop 1600×1000, laptop 1280×800, phone Pixel 7): health says REAL data and real orders off; every tab opens without page/console errors, failed requests or 5xx; deep links; search → chart with real candles; Market Flow tiles/A-D/OI labels, canvas actually drawn, sector filter, symbol search, slider/play/Live, tile → chart, failed load recovers; no sideways scrolling on any tab at any size; all 40 tiles fit on desktop/laptop.
- Result: 29 passed, 1 skipped (tile-fit check is desktop/laptop only).
- Bugs the tests found and fixed: (1) on 1600×1000 desktops the loser tiles were cut off → compact tiles now up to 1150 px tall windows; (2) `?view=` deep links were applied only after the live WebSocket connected → now read on first load; (3) a failed Market Flow load showed "No data for today" and waited a minute → now shows "Could not load… retrying" and retries every 5 s.
- Known: runs are noisy while another session is editing server files (tsx watch restarts the API; seen as 502 / connection errors). Run e2e when no one is editing.

## Analytics track — Market heatmap (2026-12-15)
### Built
- Treemap of the 218-stock F&O universe grouped by sector (Nifty 500 industries). **Size = traded value today** (volume × day VWAP, Sahi `average_price`); market cap is not available from Sahi and the screen says so. Stocks with no traded value are not drawn (count shown).
- Colour toggle: **% change** (±3% saturates), **volume vs average** (today's volume so far ÷ average daily volume of the last 20 completed sessions; 1× = an average full day, warms to full at 3×), **OI change** (near-month future OI vs previous day, ±10% saturates). Scales and the 20 days are settings (`heatmap.pctScale`, `heatmap.oiScale`, `heatmap.volumeAvgDays`). Sector filter; hover tooltip with all values; click → Chart.
- Colours come from the theme tokens via `color-mix` (works with the light "RJ Terminal" theme and the old dark one); strong tiles switch to white text.
- Data: no extra Sahi calls for live values — reads Market Flow's stream state (`MarketFlowService.liveStocks()`; live state now also keeps the day VWAP). Average daily volume per stock is computed once per IST day from Sahi daily candles in the background and stored (`volume_averages`, also for the scanner later). UI polls `GET /api/heatmap` every 5 s.
- Pure, tested functions: squarified treemap (`@flow/shared` `squarify`: proportional areas, inside the box, no overlaps, near-square), traded value, volume ratio, average daily volume (excludes today and zero-volume days; null below half the requested days).
- Background Sahi jobs (Market Flow backfill and quote seeding, volume averages) now use `retryRateLimited`: on a 429 or a dropped connection they wait 5 s → 60 s and continue instead of stopping. Needed because other processes on the same key (CLI backtests from the auto-trading session) share Sahi's limit — first run stopped at 7/218 with "rate limit exceeded", the second at 206/218 with "fetch failed"; with the retry the job completes.
- Stale / market-closed notices as in Market Flow; "waiting for first quotes" right after a server start (instead of an empty map).

### Verified (real Sahi data, session of 2026-12-15)
- 218/218 stocks with traded value and futures OI change; 218/218 20-day volume averages computed. Largest sectors by traded value: Financial Services ₹18,575 Cr, Auto ₹6,261 Cr, Information Technology ₹5,148 Cr, Consumer Services ₹5,010 Cr.
- Tests: 201/201 unit (+9: treemap, heatmap maths, background retry); browser 36 passed / 1 skipped (+4 heatmap tests: tiles = stocks with traded value, inside the box, largest tile among the top traded values, colour toggle + legend, sector filter, click → chart; heatmap added to the no-sideways-scroll check on desktop/laptop/phone).

### Limits
- "Volume vs avg" during the session compares a partial day with full days (a value below 1× is normal before the close); a time-of-day-adjusted average would need intraday history for every stock and is not done.
- Sector headers take a 16 px strip, so tile areas are proportional within a sector and only approximately across sectors.

## Analytics track — Order blocks (2026-12-15)
### Built (to the user's spec; every number is a setting under `orderBlocks`)
- `apps/server/src/analysis/structure.ts` — pure, tested, CLOSED candles only:
  - swing high/low = 3-candle pivot each side (strictly higher/lower; ties are not swings), confirmed only when the 3rd right candle closes;
  - break of structure = a candle CLOSE beyond the last confirmed, unbroken swing (each swing breaks once);
  - bullish OB = last down candle before the BOS move (bearish: last up candle), searched ≤ 20 candles back; move (BOS close − OB low, or OB high − BOS close) ≥ 1.5 × Wilder ATR(14) at the BOS candle;
  - zone = OB candle high..low; `confirmedAt` = BOS candle close; states Fresh → Tested (trades into the zone) → Broken (close beyond the far side), each with its time.
  - Candle close = open + interval, capped at 15:30 IST (Sahi's 15:15 1h candle closes at 15:30).
- No look-ahead / no repaint: unit test runs the detector on prefixes of a 400-candle series — every zone found on a prefix is identical on the full series, and no zone confirmed inside the prefix appears late. Zones are stored on first detection (`order_blocks`, keyed by instrument/timeframe/side/OB time/settings) and never rewritten; only tested/broken times are filled in once.
- Timeframes 5m, 15m, 1h. A chart shows its own timeframe plus every higher one (5m chart → 5m+15m+1h; 1m–3m charts → all three; 1d → none, with a note). History: 5 / 15 / 60 days. `GET /api/analysis/orderblocks?instrument_id=&size=` (candles cached 60 s per instrument/timeframe).
- Chart: zones drawn behind the candles (Lightweight Charts series primitive), green bullish / red bearish, solid = Fresh, dashed = Tested, grey = Broken (ends at the break), thicker outline for higher timeframes, label "OB 15m ▼ Fresh"; BOS arrows on the chart's own timeframe. Toggles: Order blocks / Broken zones / BOS (remembered per browser; FVG, liquidity, sweeps will join). Side panel "Order blocks": active zones nearest to price, with timeframe, zone, state and confirmation time. No buy/sell wording.
- The auto-trading session's `ORDER_BLOCK` / `SWEEP_OR_BOS` strategy rules (rules.ts) use their own, different definitions and were not changed; switching them to `analysis/structure.ts` is that session's decision (it changes its backtests).

### Verified (real Sahi data, RELIANCE, 2026-12-15 evening)
- 5m chart: zones on 5m/15m/1h with all three states; e.g. 1h bearish 1,314.70–1,321.80 confirmed 10 Dec 14:15 (move 4.5× ATR), 15m bearish 1,279.40–1,283.00 Tested. 15m chart: 22 zones, 18 BOS.
- Tests: 210/210 unit (+9 structure: ATR, pivots, ties, close-vs-wick BOS, one break per swing, OB selection, states, ATR filter, session-close times, no repaint); browser +3 (API sizes / confirmed-only / OB before BOS; zones not rewritten between requests; chart toggles persist and panel lists zones).

### Test-environment findings (fixed)
- Flaky browser runs came from two machine-level causes, not the app:
  1. Every `npm run build/test/lint/dev` (from any session) rewrote `packages/shared/dist`, which restarts the tsx-watched API server mid-test. `packages/shared` now builds incrementally (`dist/.tsbuildinfo`): an unchanged build writes nothing.
  2. Port exhaustion: ~15,000 sockets in TIME_WAIT against Windows' 16,384 ephemeral ports → random `ERR_CONNECTION_TIMED_OUT`. The Vite `/api` proxy opened a new connection per request; it now uses a keep-alive agent (40 proxied requests → 0 new TIME_WAIT). The existing backlog did not drain within 15 minutes (OS-level); a Windows restart clears it.
- Playwright now retries a failed test once and reports it as "flaky" (not hidden). Last run: 36 passed, 3 flaky (all page-load timeouts), 1 skipped.
