# Historical Research API and CLI Design

_Phase 1 design · 2026-12-15 · **DESIGN ONLY: no route or CLI exists yet.** Existing routes are not changed._

## 1. Conventions (same as the existing API)
- Fastify route module `apps/server/src/api/routes/optionsResearch.ts`, registered with one line in `index.ts`, and only when `OPTIONS_RESEARCH_ENABLED=true`. When disabled, the routes don't exist (404).
- Errors go through the existing central handler: `HttpError` → `{ error, details? }`. Validation with zod → 422 with `details[]`. Sahi errors keep the existing mapping (401/429/502).
- Prices in paise, times in epoch ms, dates as IST `YYYY-MM-DD`.
- **Bounded:** every list endpoint takes `limit` (default 100, max 1,000) and a keyset `cursor`. No endpoint scans candles without an instrument and a date range. Range limits are listed per endpoint.
- Every data response includes `coverage` (counts per coverage state) and `labels` (e.g. `ESTIMATED` fields).
- **No endpoint places, modifies or cancels orders, or touches auth scopes.**

## 2. Endpoints

### Status and coverage (read)
| Method + path | Purpose | Notes |
| --- | --- | --- |
| `GET /api/options-research/status` | enabled flag, schema version, DB size, lease holder, running job (progress, ETA), last daily archive, last error | cheap; no scans |
| `GET /api/options-research/coverage?underlying=&from=&to=&size=1m` | per-day counts of each coverage state for an underlying | reads `option_archive_coverage`; max range 366 days |
| `GET /api/options-research/coverage/contracts?underlying=&date=&size=` | per-contract coverage for one day | paginated |
| `GET /api/options-research/sources` | the verified/unverified source matrix as data (from probe results stored in `research_metadata`) | |

### Contracts (read)
| Method + path | Purpose |
| --- | --- |
| `GET /api/options-research/underlyings` | underlyings with contracts in the registry, expiry counts, first/last seen |
| `GET /api/options-research/expiries?underlying=` | expiries (incl. delisted), weekly/monthly label, collected or not |
| `GET /api/options-research/contracts?underlying=&expiry=&type=&strikeFrom=&strikeTo=` | registry rows, paginated |

### Series (read, bounded)
| Method + path | Purpose | Limits |
| --- | --- | --- |
| `GET /api/options-research/candles?instrumentId=&size=1m|3m&from=&to=&includeFlagged=false` | candles + flags | max 5 trading days at 1m, 15 at 3m; `cursor` for more |
| `GET /api/options-research/series?underlying=&kind=ATM|ITM|OTM|STRADDLE|STRANGLE&offset=&type=&expiryRule=NEAREST|NEXT&size=&from=&to=` | point-in-time continuous series (built on `OptionResolver`) | same limits; each point carries the contract it came from |
| `GET /api/options-research/chain-points?underlyingId=&expiry=&at=` | stored Sahi chain snapshot nearest to `at` (IV/Greeks `SOURCE`) | one snapshot |

### Download jobs (write; only when enabled)
| Method + path | Body / effect | Errors |
| --- | --- | --- |
| `POST /api/options-research/jobs` | `{ kind, underlyings[], expiries: n, band: 15, sizes: ['1m'], from, to, refresh?: false }` → plans the items, returns `{ jobId, itemsTotal, estimatedRequests, estimatedMinutes, estimatedBytes }`. Does not start during market hours unless `kind=CHAIN_SNAPSHOT`. | 409 if a job is already running or the lease is held elsewhere; 422 invalid config |
| `GET /api/options-research/jobs` / `GET /api/options-research/jobs/:id` | state, progress, failures (first 100), last error | 404 |
| `POST /api/options-research/jobs/:id/start` | PLANNED/PAUSED → RUNNING | 409 wrong state / lease |
| `POST /api/options-research/jobs/:id/pause` | finishes the in-flight request, then PAUSED | 409 |
| `POST /api/options-research/jobs/:id/cancel` | remaining items SKIPPED(cancelled) → CANCELLED | 409 |
| `POST /api/options-research/jobs/:id/retry-failed` | FAILED items → PENDING | 409 |

### Studies (write → worker; only when enabled)
| Method + path | Purpose |
| --- | --- |
| `GET /api/options-research/studies` | registry: id, version, description, config schema (JSON Schema from zod), required data |
| `POST /api/options-research/runs` | `{ study, config, from, to, split? }` → validates, checks coverage, queues a worker run → `{ runId }` (202). 422 if the coverage is too low for the study's minimum (reported, not overridden). |
| `GET /api/options-research/runs` / `GET /api/options-research/runs/:id` | state, progress, summary, coverage used, warnings; `result` paginated |
| `POST /api/options-research/runs/:id/cancel` | stops the worker |

### WebSocket
Reuses the existing `/ws` gateway with one new message type, `optionsresearch` (`{ jobId | runId, state, done, total, message }`), throttled to 1/s. This adds a variant to `GatewayMessage` in `@flow/shared` in the API phase.

## 3. Status codes used
| Code | When |
| --- | --- |
| 200 / 202 | read / queued |
| 400 | malformed id or date |
| 404 | unknown job, run or contract; module disabled |
| 409 | lease held by another process, job already running, wrong state transition, bulk download requested during market hours |
| 422 | config invalid (zod `details[]`), range too large, insufficient coverage |
| 429 | Sahi rate limit surfaced (existing mapping) |
| 503 | `options.sqlite` unavailable (locked, disk full, integrity failure) |

## 4. CLI — `npm run options:research -- <command>`

| Command | Responsibility | Network |
| --- | --- | --- |
| `probe [--underlying <id>]` | re-run the Phase 0.5 probes (same script logic), print and store a report | ~20 GET |
| `contracts sync` | copy today's scrip-master option rows into `option_contracts` (first/last seen) | none (reads flow.sqlite) |
| `plan --kind DAILY_ARCHIVE --underlyings … --expiries 2 --band 15 --from … --to …` | create a job and show the estimated requests, time and bytes; nothing is downloaded | none |
| `run <jobId>` | run a job **only if the lease is free** (server stopped or its research service disabled) | yes, paced |
| `status [<jobId>]` / `pause <jobId>` / `resume <jobId>` / `cancel <jobId>` | job control via the DB (the running holder obeys the state change) | none |
| `validate [--from --to]` | re-run validation from raw files (no network); reports flag counts | none |
| `derive-3m [--from --to]` | build 3m from validated 1m; cross-check a sample against Sahi native 3m only with `--crosscheck` | optional |
| `coverage --underlying … --from … --to …` | coverage table to stdout / CSV | none |
| `study <id> --config file.json --from … --to … [--split …]` | run a study in-process (CLI is allowed to block) and save it to `option_research_runs` | none |
| `db check` / `db optimize` / `db backup <path>` | integrity, optimize/vacuum, online backup (lease required for write operations) | none |

CLI rules:
- It uses the same `optionsresearch/` services as the server; there is no separate logic.
- It refuses to write while another process holds the lease.
- It never imports `trading/execution.ts`.
- It prints the coverage states with every result.
