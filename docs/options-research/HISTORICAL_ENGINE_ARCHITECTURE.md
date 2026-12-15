# Historical Options Research Engine — Architecture

_Phase 1 design · 2026-12-15 · Status: **DESIGN ONLY — nothing here is implemented.** Companion documents: `HISTORICAL_DATA_SOURCE_MATRIX.md` (what data exists), `HISTORICAL_RESEARCH_DATABASE_DESIGN.md`, `HISTORICAL_RESEARCH_API_DESIGN.md`, `HISTORICAL_RESEARCH_IMPLEMENTATION_PLAN.md`._

## 1. Purpose and hard boundaries

The engine archives and studies real Sahi option data: premium, OI, IV and Greeks, strike and expiry behaviour. It covers SENSEX, NIFTY, BANKNIFTY, FINNIFTY and NSE F&O stocks, CE and PE, ATM ±15 strikes, using 1m candles plus 3m candles derived from validated 1m.

| Boundary | Rule |
| --- | --- |
| Orders | The module never imports `trading/execution.ts`, never calls `/v1/orders*`, and never requests any scope except `marketdata.read`. A unit test greps the module for order endpoints and scopes. |
| Auth | Reuses `SahiAuthService` unchanged. No second auth path, no token copies. |
| Existing logic | Does not modify `strategy/*`, `backtest/*`, `forward/*`, `trading/*`, the Sahi adapters, or the `flow.sqlite` schema. It wraps them, or reads through a read-only repository. |
| Data | Real Sahi data only. Missing data is recorded as missing, never filled. Provider-filled minutes are flagged. Computed IV/Greeks are labelled `ESTIMATED`. |
| Claims | No profitability claim without out-of-sample validation. Every result carries the data coverage it was computed on. |
| Stack | Node 24 + TypeScript (ESM), Fastify, better-sqlite3, Vitest. No new runtime dependency is planned. `worker_threads`, `zlib` and `crypto` are Node built-ins. |

## 2. Where it plugs into the existing app

```
                      existing (unchanged)                                     new (optionsresearch/)
 ┌──────────────────────────────────────────────┐      ┌───────────────────────────────────────────────────┐
 │ index.ts  ── builds AppContext, listens        │─(1)─▶│ service.ts  OptionsResearchService (start/stop)   │
 │ SahiAuthService (marketdata.read)              │◀─────│ archive/SahiOptionsSource  (raw GET + raw store)  │
 │ SahiRestMarketDataProvider.limiter (shared)    │◀─(2)─│   uses the SAME limiter instance, background      │
 │ SahiRateLimiter / inBackground / retry…        │      │ archive/ArchiveService / ArchiveScheduler         │
 │ instruments table (scrip master, upsert-only)  │─(3)─▶│ data/ContractRegistry (copy into options.sqlite)  │
 │ candles table (flow.sqlite)                    │─(3)─▶│ data/ResearchRepository (read-only boundary)      │
 │ strategy/options.ts OptionResolver             │─(4)─▶│ data/ContinuousSeries                             │
 │ backtest/engine.ts, metrics.ts, charges.ts     │─(4)─▶│ studies/StudyRunner (in worker_threads)           │
 │ @flow/shared IST helpers                       │─(4)─▶│ analytics/* (pure)                                │
 │ api/routes/*                                   │─(5)─▶│ api/routes/optionsResearch.ts                     │
 │ apps/web TopBar VIEWS                          │─(6)─▶│ apps/web/src/components/OptionsResearchView.tsx   │
 └──────────────────────────────────────────────┘      └───────────────────────────────────────────────────┘
                                                                 │ sole writer
                                                                 ▼
                                                  apps/server/data/options.sqlite (new, gitignored)
                                                  apps/server/data/options-raw/…   (raw gz, gitignored)
```

Integration points, each one line or a small additive change, made in later phases:
1. `index.ts`: create `OptionsResearchService` only when `OPTIONS_RESEARCH_ENABLED=true` (new env var, default `false`), then `start()`/`stop()` it next to the other services.
2. Shared limiter: today `SahiRestMarketDataProvider` builds its own `SahiRateLimiter` privately. A later phase exposes that instance (read-only getter) or passes one limiter to both. **This is the only touch on an existing Sahi file. It is additive and needs your approval in the phase where it is made.** Until then the research source creates its own limiter, which is safe but does not coordinate with the UI.
3. Read-only access to `flow.sqlite`: `instruments`, and `candles` for underlyings already cached. Opened with a separate `readonly: true` connection.
4. Reuse pure or tested code by import only: `OptionResolver`, `optionUniverse`, `underlyingSymbol`, `istDayKey`/`istTimeOnDay`, `orderCharges`/`roundTripCharges`/`CHARGE_PRESETS`, `backtest/metrics.ts`.
5. New route module registered next to the others (one line).
6. New tab added to `VIEWS` (one line) in the UI phase.

## 3. Module layout (adapted to the project's conventions: flat, few files, pure functions separated from I/O)

```
apps/server/src/optionsresearch/
  db.ts                      opens options.sqlite (WAL), creates its own tables (pattern of trading/settings.ts), schema version
  types.ts                   server-only types (job/item rows, quality flags)
  archive/
    source.ts                SahiOptionsSource: GET candles/chain through the shared limiter; saves raw gz + sha256 first
    validate.ts              PURE: row checks → quality flags; day coverage verdict
    derive.ts                PURE: strict 3m from validated 1m (complete windows only, regular session only)
    jobs.ts                  job/item state machine, leases, checkpoints (resume, retry, pause, cancel)
    planner.ts               PURE: which contracts × days to fetch (ATM ±15 per minute-range, expiries, universe)
    scheduler.ts             daily after-close run, intraday chain snapshots; obeys pause and market hours
  data/
    contracts.ts             ContractRegistry: copy scrip-master option rows into options.sqlite with first/last seen
    repository.ts            ResearchRepository: bounded, paginated, streaming reads (iterate, never load-all)
    series.ts                ContinuousSeries: point-in-time ATM/ITM/OTM, straddle, built on OptionResolver
  analytics/
    blackScholes.ts          PURE: Black-76 price, IV solver, Greeks — output labelled ESTIMATED
    metrics.ts               PURE: PCR, OI build-up per strike, max pain, premium decay, effective delta, time-of-day buckets
    expiry.ts                PURE: weekly/monthly classification, expiry-day profiles
  studies/
    schema.ts                zod StudyConfig (+ shared type), versioned
    registry.ts              built-in study definitions
    runner.ts                runs one study over a range; reuses backtest engine/charges for trade-style studies
    worker.ts                worker_threads entry: own read-only DB connections, posts progress/results
  service.ts                 OptionsResearchService: wiring, start/stop, job queue, single writer
apps/server/src/api/routes/optionsResearch.ts
apps/server/src/cli/options-research.ts
packages/shared/src/optionsResearch.ts      types + pure helpers the UI needs (coverage states, labels)
apps/web/src/components/OptionsResearchView.tsx   (UI phase only)
```

Changes from the proposed structure:
- `ArchiveRepository`, `ArchiveCoverage` and `ResearchRepository` become `db.ts` + `data/repository.ts`. One repository per database avoids two classes writing the same tables.
- `ContractResolver` is **not** a new resolver. `series.ts` wraps the existing `OptionResolver`, so live, backtest and research pick contracts the same way.
- `ImpliedVolatility`, `Greeks`, `OptionMetrics`, `OIBuildup`, `PremiumAnalytics` and `ExpiryAnalytics` become three pure files. They split further only if they grow.

## 4. Data flow

### 4.1 Daily archive (after market close)
```
scrip master (already imported daily by the app)
   └▶ ContractRegistry.sync()  — copy option rows into option_contracts (first_seen/last_seen, lot, tick, exchange)
underlying 1m candles (Sahi, oi=false)            ┐
   └▶ ATM per minute → band ±15 strikes per expiry ├▶ planner → research_download_items (one per contract × day × size)
expiry selection (configurable N per underlying)  ┘
jobs.run(): for each PENDING item (checkpointed)
   source.get() ─▶ raw gz file + sha256 (written FIRST, never modified)
              ─▶ parse ─▶ validate (flags) ─▶ batch insert option_candles_1m (one transaction per response)
              ─▶ coverage row (state, counts, flags summary)
   derive 3m from validated 1m ─▶ option_candles_3m (+ cross-check vs Sahi native 3m on a sample)
```

**Storage modes (user decision 2026-12-15):** indices are `FULL` (everything above is kept). F&O stocks are `PROCESS_AND_DISCARD`: the same fetch → raw → validate → derive steps run into temporary storage. Results are computed into `option_contract_day_summary` / `option_underlying_day_metrics` and verified. Only then are the raw file and the day's 1m/3m rows deleted (a sha256 record is kept). This repeats per contract-day. See DB design §2a.

### 4.2 Intraday chain snapshots (market hours, optional, low rate)
Index chains every N minutes, and stock chains once at the close (configurable). Each response is stored raw, then normalised into `option_chain_points` with `iv_source='SAHI'`. This is the only way to get a history of the IV and Greeks **Sahi supplies**.

### 4.3 Research
```
UI/CLI ─▶ POST study run ─▶ research_runs row (QUEUED) ─▶ worker_threads
worker: read-only connections → ResearchRepository.iterate(…) (streaming, bounded)
        → series / analytics (pure) → optional trade simulation via existing backtest engine + OPTIONS charges + slippage
        → result + coverage used + warnings → posted to main thread → main writes research_runs (single writer)
```

## 5. Database ownership

| Store | Writer | Readers | Connection |
| --- | --- | --- | --- |
| `flow.sqlite` | the existing app (unchanged) | research: **read-only** (`instruments`, `candles`) | separate `readonly: true` handle in research code |
| `options.sqlite` | **one writer**: the process that holds the archive lease (normally the server's `OptionsResearchService`; the CLI only when it obtains the lease) | API handlers (small indexed queries), worker threads (read-only) | WAL; writer handle in main thread only; workers open `readonly: true` |
| `options-raw/` files | same single writer, append-only | validation / re-parse tools | file system |

- Research never writes `flow.sqlite`. Research downloads use a raw `GET` through `SahiOptionsSource`, **not** `SahiRestMarketDataProvider.getCandles` (which writes into `flow.sqlite.candles`).
- The lease row in `research_metadata` (`archive_lease`: holder pid + heartbeat) guarantees one writer across server and CLI. A stale lease (no heartbeat for 2 min) can be taken over. The takeover is logged.

## 6. Background processing, rate limits, event loop

| Risk | Design |
| --- | --- |
| Shared Sahi limit (~1.5 req/s on candles, observed) | Every research request goes through the limiter in `inBackground` priority, so UI requests always go first. One research request is in flight at a time. Optional extra spacing (`research.minGapMs`, default 1,200 ms). 429 → `penalize` + back-off 5 s → 60 s (`retryRateLimited`). A circuit breaker pauses the job after 5 consecutive 429s and records `SOURCE_RESTRICTED`. |
| Other processes on the same key | The limiter is per process. Bulk work runs in the server process only (the lease), so a CLI backtest still competes. The scheduler runs bulk downloads **after 15:45 IST** and pauses at 09:00 IST. |
| Market-hours priority | During 09:15–15:30 only the low-rate chain snapshots run. Bulk downloads are paused automatically. |
| Event-loop blocking (4408 disconnects seen before) | Writes: one transaction per Sahi response (≤ 2,500 rows, a few ms). Requests are serial, so writes never pile up. Reads in HTTP handlers: only indexed lookups with `LIMIT` (coverage summaries come from pre-aggregated tables). Studies: worker_threads with their own read-only connections, streaming `iterate()`, never loading a full dataset. |
| Memory | Repository exposes `iterate()` and keyset pagination (`WHERE (instrument_id, ts) > (?, ?) LIMIT n`). Studies process one trade-day at a time. |
| Pause / resume / cancel | Job state lives in `research_download_jobs`, items in `research_download_items`. The runner checks the job state before each item. Pause finishes the in-flight request, then stops. Resume continues from the first non-DONE item. Cancel marks remaining items `SKIPPED(cancelled)`. A process crash leaves the item `RUNNING` with a stale lease, which is reset to PENDING on restart (the raw file, if written, is re-used, so no duplicate request). |
| Duplicates | Items are unique on (contract, size, trade_date). Candles are unique on (instrument_id, ts) with upsert. A raw file is skipped if the same sha256 already exists. Re-fetch only on explicit `refresh`. |

## 7. Data quality (rules 6–8)

- **Raw first:** every Sahi response is written as gzip to `options-raw/<yyyy-mm-dd>/<instrument_id>-<size>-<from>-<to>-<fetchedAt>.json.gz` before parsing, with request metadata and sha256 in `research_raw_files`. Raw files are never modified or deleted by code.
- **Metadata on every dataset:** source (`SAHI_REST`), endpoint + params, fetched_at, exchange/segment (from the contract), parser version, raw file id, quality flags.
- **Validation flags per candle:**

| Flag | Meaning | Default treatment |
| --- | --- | --- |
| `PROVIDER_FILLED` | volume 0 and O=H=L=C (Sahi repeats the last close for no-trade minutes) | stored, excluded from "traded" statistics |
| `OUTSIDE_SESSION` | open time ≥ 15:30 or < 09:15 IST (Sahi returns 15:30–15:44 rows; meaning UNVERIFIED) | stored, excluded from analytics by default |
| `OHLC_INVALID` | low > min(open, close), high < max(open, close), or price ≤ 0 | stored, item marked `VALIDATION_FAILED`, never used |
| `OFF_TICK` | price not a multiple of the contract tick size | stored, warning |
| `OI_MISSING` | `oi=true` requested but no OI field | stored, OI treated as missing |
| `CHANGED_ON_REFETCH` | a re-fetch returned different values for a final candle | both raw files kept, latest final wins, logged |

- **Never fill:** a missing minute stays missing. Coverage records expected vs received counts. 3m is derived only when all 3 regular-session minutes exist and none is `OHLC_INVALID`. Otherwise the 3m candle is not produced and is counted as `INCOMPLETE_WINDOW`.
- **Cross-checks:** derived 3m vs Sahi native 3m on a sample of days, and the sum of 1m volume vs the 1d candle. Mismatches go to the run log, not silently corrected.

## 8. Coverage states (per contract × trade date × size)

| State | Meaning |
| --- | --- |
| `AVAILABLE` | fetched, validated, expected regular-session minutes present (provider-filled counted separately) |
| `PARTIAL` | fetched, some expected minutes absent |
| `NO_DATA_RETURNED` | Sahi answered 200 with no rows for a day the contract was listed (historical data unavailable) |
| `CONTRACT_INACCESSIBLE` | Sahi refuses the ID (e.g. 4xx after delisting); recorded with status and code |
| `NOT_COLLECTED` | planned or known but never fetched (e.g. before archiving started, outside the configured band) |
| `SOURCE_RESTRICTED` | rate-limited beyond retries, auth/approval missing, or outside the documented history range |
| `VALIDATION_FAILED` | fetched but rows failed validation |

Every study result reports the share of each state over its range. Days that aren't `AVAILABLE` are excluded and counted, never interpolated.

## 9. Analytics (design)

| Analysis | Inputs | Output label |
| --- | --- | --- |
| ATM/ITM/OTM performance, CE vs PE, strike-wise | 1m/3m premiums, point-in-time ATM from the underlying 1m close | VERIFIED data / derived |
| Premium momentum, premium decay (theta realised) | premium series by days-to-expiry | derived |
| Expiry-day behaviour; weekly vs monthly | expiry calendar from `option_contracts` | derived |
| OI build-up (price × OI change per strike), PCR (OI and volume), max pain | option candle OI, chain snapshots | derived; max pain flagged when strikes are missing |
| Straddle / strangle | CE+PE at ATM / ±k at the same minute (both present, else skipped) | derived |
| IV | (a) Sahi chain snapshots → `SOURCE`; (b) Black-76 inversion on premium with a parity-implied forward → **ESTIMATED** | labelled per value |
| Greeks | (a) Sahi → `SOURCE`; (b) from the estimated IV → **ESTIMATED** | labelled per value |
| Underlying vs premium move (effective delta) | aligned 1m underlying + premium | derived |
| Time-of-day | IST minute buckets, regular session only | derived |

ESTIMATED IV assumptions, all stored with each run as settings:
- Black-76 on a forward taken from put–call parity at the same strike and minute, with risk-free rate r (default 0, since Sahi's own Greeks look r=0, UNVERIFIED).
- Time to expiry runs to 15:30 IST on expiry day, in calendar-year fraction (alternative: trading minutes).
- Mid price when bid/ask exist (chain only), otherwise candle close.
- No IV when the premium is ≤ intrinsic, or for provider-filled minutes.

The estimator is validated against Sahi's own IV snapshots before any study uses it.

## 10. Error handling

| Error | Handling |
| --- | --- |
| 401 / token expired | `SahiAuthService.invalidate()` (existing behaviour), item retried once, job paused with `AUTH` if the key is not approved for the day |
| 403 (approval / IP) | job paused, `SOURCE_RESTRICTED` |
| 404 / 4xx on a contract | item `CONTRACT_INACCESSIBLE`, job continues |
| 429 | back-off + circuit breaker (section 6) |
| Network (`fetch failed`) | retry with back-off, then item `FAILED` (retryable) |
| Parse error | raw file kept, item `VALIDATION_FAILED` |
| SQLite busy / disk full | job paused, error recorded. The app's own DB is unaffected (separate file). |
| Worker crash | run marked `FAILED` with the error; no partial result is published |

## 11. Security

- Market-data scope only. A test asserts that the module contains no `/v1/orders`, `orders.write`, or import of `trading/execution`.
- The token is never logged or stored in research files. Raw files store the request path and query only (no headers).
- `options.sqlite` and `options-raw/` live under the gitignored `apps/server/data/`.
- API inherits the app's localhost binding. Research write endpoints (start/pause jobs) are off unless `OPTIONS_RESEARCH_ENABLED=true`. The existing unauthenticated-API risk (audit R8) applies and is not widened.

## 12. Rollback

- All code sits in new files. The integration lines (index.ts, route registration, VIEWS, limiter getter) are separate small commits.
- Kill switch: `OPTIONS_RESEARCH_ENABLED=false` (default). The service is not constructed, and no route or timer exists.
- Data: deleting `options.sqlite` and `options-raw/` removes everything research created. `flow.sqlite` is never written by research.
- Git: baseline commit `1833691`. Each phase ends in its own commit, so `git revert <phase commit>` restores the previous state.

## 13. Known limitations

- Option history through Sahi starts around Sep–Nov 2026 (listing dates of contracts listed today). Nothing earlier is available without a verified external source.
- Whether expired contracts stay fetchable after leaving the scrip master is UNVERIFIED (re-run Probe A after 06:00 IST, 2026-12-16).
- The archive grows only on days the job runs. A missed day after an expiry may lose that expiry if delisted contracts are not fetchable.
- Full F&O-stock scope is storage-heavy (see the database design: about 0.3 GB/day). 56 GB of free disk is about 6 months at full scope.
- No exchange holiday calendar: a holiday shows up as `NO_DATA_RETURNED` for the whole universe and is labelled "probable holiday" when every underlying is empty.
- The meaning of the 15:30–15:44 candles is UNVERIFIED.
- Sahi IV/Greeks: method and units UNVERIFIED. They exist only as snapshots from the day we start collecting.
