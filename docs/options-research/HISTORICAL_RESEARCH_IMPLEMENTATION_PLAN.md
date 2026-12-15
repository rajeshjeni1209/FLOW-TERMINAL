# Historical Research Engine — Implementation Plan

_Phase 1 plan · 2026-12-15 · Phases 0, 0.5 and 1 are done (see §1). **Phase 2 and later are NOT started and need your explicit approval.** One phase at a time; a phase is done only when its exit tests pass (rules 1, 11, 13)._

## 1. Completed so far
| Phase | Result | Evidence |
| --- | --- | --- |
| 0 — Safety | Git initialised; baseline commit `1833691` (no `.env`, no DB, no token); `.gitignore` hardened; concurrent sessions idle; baseline type-check OK, 210/210 tests | `git log`; this report |
| 0.5 — Probes | 19 read-only requests; raw responses kept | `HISTORICAL_DATA_SOURCE_MATRIX.md` |
| 1 — Architecture | 5 design documents | `docs/options-research/` |

## 2. Phases

Every phase:
- ends with `scripts\validate.ps1` (build → type-check → all tests) and the existing 210 tests still passing;
- runs `scripts\e2e.ps1` when the UI is touched;
- updates `DEVELOPMENT_STATUS.md` and `HISTORICAL_DATA_SOURCE_MATRIX.md`;
- ends in its own git commit.

| Phase | Scope | Touches existing files? | Exit criteria (tests) | Estimate |
| --- | --- | --- | --- | --- |
| **2a — Probe A re-run** | After 06:00 IST 2026-12-16, re-run `probes/sahi-history-probe.ts` on the 15-Dec contracts (now delisted) | no | result recorded as VERIFIED or NOT AVAILABLE | 15 min |
| **2 — Research DB foundation** | `optionsresearch/db.ts` (schema v1, migrations, lease), `contracts.ts` (registry sync from `instruments`), raw-file store (gz + sha256), shared flag/coverage types; CLI `contracts sync`, `db check` | `packages/shared/src/index.ts` (+1 export line) | unit: schema creation in-memory, lease acquire/steal/heartbeat, registry first/last seen, raw store idempotency (same sha → no duplicate), flags enum; **no network** | 1–2 days |
| **3 — Downloader (indices only)** | `source.ts` (raw GET via limiter, background), `validate.ts`, `jobs.ts` (plan/resume/retry/pause/cancel), `planner.ts` (ATM ±15 from underlying 1m, N expiries); CLI `plan/run/status/pause/resume/cancel`; small real run: 1 underlying × 1 day | none (CLI only; own limiter) | unit: every validation flag, coverage state per case, state machine incl. crash-resume and cancel, planner band from a recorded real day; **integration:** local HTTP stub that serves the **recorded real raw probe files** (labelled fixtures, not live data) → end-to-end item → raw → rows → coverage; rerun = no duplicates | 3–4 days |
| **4 — 3m derivation + checks** | `derive.ts` (complete windows, regular session), cross-check vs Sahi native 3m, 1m volume vs 1d | none | unit: complete/incomplete windows, provider-filled count, post-15:30 exclusion, alignment; integration: derived vs native 3m on recorded data | 1 day |
| **5 — Server integration + scheduler** | `OptionsResearchService`; daily after-close job, market-hours pause; chain snapshots → `option_chain_points`; shared limiter instance | `index.ts` (+ guarded lines), `SahiRestMarketDataProvider` (additive getter for its limiter — **ask first**), `.env.example` (+2 vars) | unit: scheduler windows (IST), pause at 09:00, lease with server+CLI; existing 210 tests unchanged; manual: live UI responsive during a background job (stream metrics p99 delay) | 2–3 days |
| **6 — Scale-out to F&O stocks (process-and-discard)** | universe from scrip master; summary calculators (§3.11–3.12) + verify-then-delete cycle; backfill of listed contracts | none | unit: summaries from recorded real days match a full recomputation; crash at every step of the cycle resumes without re-download or loss; raw deleted **only** after `results_verified=1`; coverage report for all underlyings; disk stays flat | 2–3 days + runtime |
| **7 — Analytics (pure)** | Black-76 IV/Greeks (ESTIMATED), PCR, OI build-up, max pain, straddle/strangle, premium decay, effective delta, expiry and time-of-day | none | unit: textbook IV/Greeks values, put–call parity, solver edge cases (deep ITM/OTM, at expiry, no solution); **validation against stored Sahi IV snapshots** (error report, no tuning to fit) | 2–3 days |
| **8 — Studies + workers** | zod `StudyConfig`, registry, runner in worker_threads, reuse of backtest engine + OPTIONS charges + slippage; in/out-of-sample split enforced | none | unit: no look-ahead (future candle cannot change a past result), coverage gating, charges and slippage applied, OOS split refuses reuse; integration: worker run on recorded data, cancel mid-run | 3–4 days |
| **9 — API** | `optionsResearch.ts` routes per the API design; gateway message type | `index.ts` (+1), `@flow/shared` `GatewayMessage` (+1 variant) | Fastify `inject` tests for every route: limits, 409/422/503, disabled → 404 | 2 days |
| **10 — UI** | `OptionsResearchView` tab: coverage calendar, job control, series chart, study runs with coverage and labels | `TopBar.tsx` `VIEWS` (+1), `App.tsx` (+1 view) | Playwright: tab opens without errors, coverage renders real data, no sideways scroll | 3–4 days |

Order rationale: correctness and data integrity first (2–4), then live-app integration (5), scale (6), and only then analytics, studies and UI.

## 3. Testing plan (rule 10)

| Level | What | Data |
| --- | --- | --- |
| Unit (Vitest) | every pure function: validation, flags, coverage verdicts, derivation, planner, state machine, IV/Greeks, metrics, study config | synthetic values for pure logic only (allowed by CLAUDE.md); never fed to the running app |
| Integration (Vitest) | downloader end-to-end against a local stub serving **recorded real Sahi raw files**; DB in `:memory:`; worker runs | recorded real responses, labelled as fixtures |
| Safety tests | module never references `/v1/orders`, `orders.write`, `trading/execution`; never writes `flow.sqlite` (opened read-only, a write attempt throws) | static + runtime |
| Regression | the existing 210 tests and e2e suite after every phase | existing |
| Live checks | small, after-hours, real runs with results recorded in the source matrix | real Sahi |

## 4. Rollback plan
1. Kill switch: `OPTIONS_RESEARCH_ENABLED=false` (default) means no service, no routes, no timers.
2. Revert: each phase is its own commit; `git revert <commit>`. The baseline is `1833691`.
3. Data: delete `apps/server/data/options.sqlite*` and `apps/server/data/options-raw/`. `flow.sqlite` is never written by research, so it needs no restore.
4. The existing-file touches are listed per phase above, so they can be reviewed and reverted on their own.

## 5. Risks
| Risk | Mitigation |
| --- | --- |
| Expired contracts not fetchable after delisting | Phase 2a decides it. If not fetchable, the daily job must finish **before 06:00 IST** the day after each expiry, and the scheduler alerts when that deadline is missed. |
| Shared rate limit with the live app and CLI tools | background priority, one in-flight request, after-hours bulk, circuit breaker, lease |
| Event-loop stalls → Sahi 4408 | single small transactions, workers for reads, metrics watched in Phase 5 |
| Disk exhaustion at full stock scope (~0.4 GB/day incl. raw; 56 GB free) | resolved by process-and-discard for stocks (~1 GB/year); disk check before each job remains |
| Discarded stock data cannot answer new questions; if expired contracts are not re-fetchable (Probe A re-run), it is lost for good | agree a generous result set before Phase 6; `calc_version` on every result; Phase 2a decides how much risk there is |
| Unverified Sahi semantics (15:30–15:44 candles, IV method, theta units) | flagged and excluded by default; recorded as UNVERIFIED |
| Concurrent Claude sessions editing shared files | research lives in new files; shared-file lines in separate commits; check sessions before each phase |
| Existing 2m aggregation accepts post-15:30 windows (`candleAggregation.ts`) | not changed here; listed for your decision because it affects existing 2m strategy results |
| Status doc drift | update `DEVELOPMENT_STATUS.md` every phase |

## 6. Decisions needed from you before Phase 2+
1. ~~Stock storage scope~~ **Decided 2026-12-15:** indices kept in full (`FULL`). Stocks fetched temporarily, checked, reduced to stored results, then deleted (`PROCESS_AND_DISCARD`, DB design §2a). About 1 GB/year instead of about 110 GB. **Still open:** confirm the result set (DB design §3.11–3.12, e.g. the fixed IST slots) before stock downloads start, because anything not in the results needs a re-download later.
2. **Expiries per underlying:** suggested 2 for indices (weekly + next), 1 for stocks.
3. **Chain snapshots:** interval for indices during market hours (suggested 5 min) and whether to snapshot stocks at the close.
4. **Shared limiter:** approve the small additive change to `SahiRestMarketDataProvider` in Phase 5, so the UI keeps priority over research.
5. **Status files:** you asked earlier for `PROJECT_STATUS.md` and `DATA_SOURCE_COVERAGE.md`. Proposal: rename `DEVELOPMENT_STATUS.md` → `PROJECT_STATUS.md`, and use `HISTORICAL_DATA_SOURCE_MATRIX.md` as the basis of `DATA_SOURCE_COVERAGE.md`. Not done yet (not authorised in this task).
6. **External EOD sources** (NSE/BSE bhavcopy): probe them later or not at all.
7. **Existing 2m post-15:30 issue:** fix it in its own small task, or leave it.

## 7. Recommended next phase
**Phase 2a** (re-run Probe A after 06:00 IST on 2026-12-16, about 4 requests). It decides whether the archive must race the 06:00 delisting. Then **Phase 2** (research DB foundation, no network), after your approval and your answers to §6.1–6.2.
