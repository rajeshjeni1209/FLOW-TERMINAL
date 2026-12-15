# Historical Research Database Design — `options.sqlite`

_Phase 1 design · 2026-12-15 · **DESIGN ONLY: no table has been created.** The schema below is a proposal for Phase 2; column details may still change during implementation and review._

## 1. Location and ownership

| Item | Value |
| --- | --- |
| File | `apps/server/data/options.sqlite` (gitignored via `apps/server/data/` and `*.sqlite`) |
| Path setting | `OPTIONS_DB_PATH` (default `./data/options.sqlite`, resolved against `apps/server` like `FLOW_DB_PATH`); tests use `:memory:` |
| Pragmas | `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000` |
| Writer | exactly one process: whoever holds `research_metadata.archive_lease` (normally the server) |
| Readers | API handlers (main thread, indexed queries with `LIMIT`), worker threads (`readonly: true`) |
| Schema creation | `optionsresearch/db.ts` creates its own tables (same pattern as `trading/settings.ts`); `research_metadata.schema_version` + ordered migrations |
| `flow.sqlite` | never written by research; opened read-only for `instruments` and, optionally, cached underlying `candles` |

## 2. Should bulk option candles live in `options.sqlite`? — Recommendation: **yes**

| | Store option 1m/3m in `options.sqlite` (recommended) | Keep using `flow.sqlite.candles` |
| --- | --- | --- |
| Live app safety | research writes never contend with tick batches, Market Flow snapshots or the forward runner; a corrupt or full research DB cannot take down the terminal | multi-GB inserts into the app's hot table; WAL growth and checkpoint stalls on the DB the live app uses |
| Metadata and quality flags (rules 6–8) | own columns: raw file id, flags, source | needs schema changes to an existing table, which this project forbids |
| Size control | can be moved, archived or deleted on its own; `VACUUM` without stopping the app | `flow.sqlite` is already 335 MB |
| Rollback | delete one file | rows mixed with app data |
| Cost | cross-DB joins need `ATTACH` (read-only) or two queries; underlying candles duplicated | no duplication |
| Existing premium backtests | still read `flow.sqlite.candles` (unchanged); research uses its own store | — |

Underlying 1m candles needed for ATM selection are also archived into `options.sqlite` (`underlying_candles_1m`), so research is self-contained and reproducible. The data is small: about 375 rows per underlying per day.

## 2a. Storage modes — user decision 2026-12-15

The user decided that data too large to keep is fetched temporarily, checked, reduced to results, and then deleted. Only the results are kept. Each underlying has one mode, set in the archive config:

| Mode | Used for | What is kept permanently | What is deleted |
| --- | --- | --- | --- |
| `FULL` | SENSEX, NIFTY, BANKNIFTY, FINNIFTY (~4 GB/year) | raw gz, `option_candles_1m`, `option_candles_3m`, summaries | nothing |
| `PROCESS_AND_DISCARD` | NSE F&O stocks | summaries (§3.11–3.12), coverage, a raw-file **record** (sha256, bytes, request, status, `deleted_at`) | raw gz file and that day's 1m/3m rows, **only after** the results are verified |

Processing cycle per contract-day (PROCESS_AND_DISCARD):
1. Fetch, then write the raw gz to `options-raw/tmp/`.
2. Parse and validate, then load the 1m rows into a temporary table.
3. Derive 3m and compute the result rows.
4. In one transaction, write the results and coverage, with `results_verified=1` after re-reading them (row counts, checksums of the inputs used).
5. Delete the temporary rows, then delete the raw file. Set `research_raw_files.deleted_at`.

A crash at any step leaves the raw file in `tmp/`; on restart the item resumes from step 2, so the data is never fetched twice and nothing is lost half-way. The same cycle repeats for every contract-day.

Consequences, recorded as known limitations:
- **Rule 6 (keep raw files) is relaxed for stocks by this decision.** What remains as proof of what was processed is the sha256, size, request and time of every raw response.
- **New questions need new downloads.** A study that needs something not in the stored results must download the data again. That is only possible while Sahi still serves the contract. Whether Sahi serves expired contracts after they leave the scrip master is still UNVERIFIED (Probe A re-run). If it does not, data discarded for an expired contract is **gone for good**. So the result set must be agreed **before** stock downloads start, and kept generous.
- Results are only as correct as the code that computed them. Each result row stores `calc_version`. A calculation bug found later can only be fixed by re-downloading the data (same limitation as above).

## 3. Tables

Times are epoch ms (UTC instants; IST derived via `@flow/shared`). Prices are paise. `trade_date` is IST `YYYY-MM-DD`.

### 3.1 `research_metadata` — key/value facts about the store
```sql
CREATE TABLE research_metadata (
  key TEXT PRIMARY KEY,          -- 'schema_version', 'archive_lease', 'created_at', 'archive_config', …
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```
`archive_lease` = `{ holder: "server:<pid>" | "cli:<pid>", heartbeatAt, acquiredAt }`.

### 3.2 `option_contracts` — contract registry (versioned copy of scrip-master option rows)
```sql
CREATE TABLE option_contracts (
  instrument_id INTEGER PRIMARY KEY,       -- Sahi instrument_id
  underlying_symbol TEXT NOT NULL,         -- from scrip master (index symbols derived via option chain; never hardcoded)
  underlying_id INTEGER,                   -- index/stock instrument id when known
  exchange TEXT NOT NULL, segment TEXT NOT NULL,   -- e.g. NSE/NFO, BSE/BFO
  instrument_type TEXT NOT NULL,           -- OPTIDX / OPTSTK
  option_type TEXT NOT NULL CHECK(option_type IN ('CE','PE')),
  expiry_date TEXT NOT NULL,               -- ISO YYYY-MM-DD
  strike INTEGER NOT NULL,                 -- paise
  lot_size INTEGER, tick_size INTEGER,     -- as listed (lot sizes change between expiries)
  symbol TEXT,
  first_seen_at INTEGER NOT NULL,          -- first scrip-master import that listed it
  last_seen_at INTEGER NOT NULL,           -- last import that listed it (< latest import ⇒ delisted)
  source TEXT NOT NULL DEFAULT 'SAHI_SCRIP_MASTER'
);
CREATE INDEX idx_oc_lookup ON option_contracts(underlying_symbol, expiry_date, option_type, strike);
```

### 3.3 `option_candles_1m` — validated raw-derived 1m option candles
```sql
CREATE TABLE option_candles_1m (
  instrument_id INTEGER NOT NULL, ts INTEGER NOT NULL,        -- ts = candle OPEN time (Sahi convention)
  open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL,
  volume INTEGER NOT NULL, oi INTEGER,                         -- oi NULL when not supplied
  flags INTEGER NOT NULL DEFAULT 0,                            -- bitmask, see §4
  raw_file_id INTEGER NOT NULL,                                -- provenance
  PRIMARY KEY (instrument_id, ts)
) WITHOUT ROWID;
```
Source, exchange and fetch time come from `raw_file_id` → `research_raw_files` and `instrument_id` → `option_contracts`. They are not repeated on each row, to save space.

### 3.4 `option_candles_3m` — derived from validated 1m only
```sql
CREATE TABLE option_candles_3m (
  instrument_id INTEGER NOT NULL, ts INTEGER NOT NULL,          -- window open, aligned to 09:15 IST
  open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL,
  volume INTEGER NOT NULL, oi INTEGER, flags INTEGER NOT NULL DEFAULT 0,
  provider_filled_minutes INTEGER NOT NULL,                     -- 0–3
  derived_at INTEGER NOT NULL, deriver_version INTEGER NOT NULL,
  PRIMARY KEY (instrument_id, ts)
) WITHOUT ROWID;
```
A window is written only when all 3 regular-session minutes exist without `OHLC_INVALID`. OI = the last minute's OI.

### 3.5 `underlying_candles_1m` — index/stock 1m used for ATM and underlying-vs-premium studies
Same columns as `option_candles_1m` (oi always NULL). Key `(instrument_id, ts)`.

### 3.6 `option_chain_points` — normalised chain snapshots (the only source of historical **Sahi** IV/Greeks)
```sql
CREATE TABLE option_chain_points (
  underlying_id INTEGER NOT NULL, expiry_date TEXT NOT NULL, captured_at INTEGER NOT NULL,
  strike INTEGER NOT NULL, option_type TEXT NOT NULL, instrument_id INTEGER NOT NULL,
  spot INTEGER,                                    -- chain last_price
  ltp INTEGER, last_trade_time INTEGER, volume_today INTEGER,
  oi INTEGER, prev_oi INTEGER, bid INTEGER, bid_qty INTEGER, ask INTEGER, ask_qty INTEGER,
  iv REAL, delta REAL, gamma REAL, theta REAL, vega REAL,   -- NULL when Sahi supplies none
  iv_source TEXT NOT NULL DEFAULT 'SAHI',                     -- 'SAHI' only here; ESTIMATED values never stored in this table
  raw_file_id INTEGER NOT NULL,
  PRIMARY KEY (underlying_id, expiry_date, captured_at, strike, option_type)
) WITHOUT ROWID;
```

### 3.7 `option_archive_coverage` — one row per contract × trade date × size
```sql
CREATE TABLE option_archive_coverage (
  instrument_id INTEGER NOT NULL, trade_date TEXT NOT NULL, size TEXT NOT NULL,   -- '1m' | '3m' | 'chain'
  state TEXT NOT NULL CHECK(state IN ('AVAILABLE','PARTIAL','NO_DATA_RETURNED','CONTRACT_INACCESSIBLE',
                                      'NOT_COLLECTED','SOURCE_RESTRICTED','VALIDATION_FAILED')),
  expected_minutes INTEGER, received_minutes INTEGER, provider_filled INTEGER, outside_session INTEGER,
  invalid INTEGER, oi_present INTEGER,
  http_status INTEGER, error_code TEXT,
  last_raw_file_id INTEGER, updated_at INTEGER NOT NULL,
  PRIMARY KEY (instrument_id, trade_date, size)
) WITHOUT ROWID;
CREATE INDEX idx_cov_day ON option_archive_coverage(trade_date, state);
```
The API reads coverage summaries from this table, not by scanning candles.

### 3.8 `research_raw_files` — provenance of every Sahi response (rule 6)
```sql
CREATE TABLE research_raw_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,               -- relative to apps/server/data/options-raw/
  sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  source TEXT NOT NULL,                    -- 'SAHI_REST'
  endpoint TEXT NOT NULL, query TEXT NOT NULL,   -- no headers, no token
  http_status INTEGER NOT NULL, fetched_at INTEGER NOT NULL,
  parser_version INTEGER NOT NULL, job_item_id INTEGER
);
CREATE INDEX idx_raw_sha ON research_raw_files(sha256);
```

### 3.9 `research_download_jobs` and `research_download_items` — resumable downloads
```sql
CREATE TABLE research_download_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                      -- 'DAILY_ARCHIVE' | 'BACKFILL' | 'CHAIN_SNAPSHOT' | 'DERIVE_3M' | 'REVALIDATE'
  config_json TEXT NOT NULL,               -- universe, expiries, band, sizes, date range
  state TEXT NOT NULL CHECK(state IN ('PLANNED','RUNNING','PAUSED','CANCELLED','COMPLETED','FAILED')),
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  items_total INTEGER NOT NULL DEFAULT 0, items_done INTEGER NOT NULL DEFAULT 0, items_failed INTEGER NOT NULL DEFAULT 0,
  last_error TEXT, requested_by TEXT NOT NULL   -- 'scheduler' | 'api' | 'cli'
);
CREATE TABLE research_download_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES research_download_jobs(id),
  instrument_id INTEGER NOT NULL, size TEXT NOT NULL, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('PENDING','RUNNING','DONE','FAILED','SKIPPED')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, raw_file_id INTEGER, updated_at INTEGER NOT NULL,
  UNIQUE (job_id, instrument_id, size, from_ts)
);
CREATE INDEX idx_items_next ON research_download_items(job_id, state, id);
```
Duplicate detection across jobs: before fetching, the runner checks `option_archive_coverage` for an `AVAILABLE` row for the same contract, day and size, and skips the item unless `refresh` was requested.

### 3.10 `option_research_runs` — study runs
```sql
CREATE TABLE option_research_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  study TEXT NOT NULL, study_version INTEGER NOT NULL, config_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('QUEUED','RUNNING','COMPLETED','FAILED','CANCELLED')),
  range_from TEXT NOT NULL, range_to TEXT NOT NULL,
  coverage_json TEXT,          -- share of each coverage state over the inputs actually used
  split_json TEXT,             -- in-sample / out-of-sample boundaries when the study evaluates rules
  summary_json TEXT, result_json TEXT, warnings_json TEXT, error TEXT,
  created_at INTEGER NOT NULL, finished_at INTEGER
);
```

### 3.11 `option_contract_day_summary` — kept for every contract-day (both modes)
```sql
CREATE TABLE option_contract_day_summary (
  instrument_id INTEGER NOT NULL, trade_date TEXT NOT NULL,
  days_to_expiry INTEGER NOT NULL, moneyness_open_bp INTEGER,        -- (strike − underlying open) / underlying open, basis points
  open INTEGER, high INTEGER, low INTEGER, close INTEGER,             -- regular session, traded minutes only
  high_time INTEGER, low_time INTEGER, first_trade_time INTEGER, last_trade_time INTEGER,
  volume INTEGER NOT NULL, traded_minutes INTEGER NOT NULL, provider_filled_minutes INTEGER NOT NULL,
  outside_session_volume INTEGER NOT NULL,                           -- 15:30–15:44 rows, kept apart
  oi_open INTEGER, oi_close INTEGER, oi_high INTEGER, oi_low INTEGER,
  slot_close_json TEXT,     -- premium close + OI at fixed IST slots (09:20, 09:30, 10:00 … 15:00, 15:25); null where untraded
  iv_est_open REAL, iv_est_close REAL,                               -- ESTIMATED (Black-76), null when not solvable
  flags_summary INTEGER NOT NULL, coverage_state TEXT NOT NULL,
  calc_version INTEGER NOT NULL, results_verified INTEGER NOT NULL DEFAULT 0, input_sha256 TEXT NOT NULL,
  PRIMARY KEY (instrument_id, trade_date)
) WITHOUT ROWID;
```

### 3.12 `option_underlying_day_metrics` — per underlying × expiry × day (both modes)
```sql
CREATE TABLE option_underlying_day_metrics (
  underlying_id INTEGER NOT NULL, expiry_date TEXT NOT NULL, trade_date TEXT NOT NULL,
  underlying_open INTEGER, underlying_high INTEGER, underlying_low INTEGER, underlying_close INTEGER,
  atm_strike_open INTEGER, atm_strike_close INTEGER,
  slots_json TEXT NOT NULL,  -- per fixed IST slot: ATM CE/PE close, straddle, ±1/±2/±5 strangles, PCR (OI, volume),
                             -- total CE/PE OI in band, max pain (flagged if strikes missing), ATM IV ESTIMATED
  oi_buildup_json TEXT,      -- per strike: price change × OI change class for the day
  coverage_json TEXT NOT NULL, calc_version INTEGER NOT NULL, results_verified INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (underlying_id, expiry_date, trade_date)
) WITHOUT ROWID;
```
`research_raw_files` gains `deleted_at INTEGER` (NULL = file still present).

## 4. Candle flag bits
| Bit | Flag |
| --- | --- |
| 1 | `PROVIDER_FILLED` |
| 2 | `OUTSIDE_SESSION` |
| 4 | `OHLC_INVALID` |
| 8 | `OFF_TICK` |
| 16 | `OI_MISSING` |
| 32 | `CHANGED_ON_REFETCH` |

Defined once in `packages/shared/src/optionsResearch.ts` so the UI shows the same labels.

## 5. Size estimates (from the probe's real responses)

Assumptions:
- 390 rows per contract-day (including the 15 post-15:30 rows).
- About 50 bytes per row in SQLite (WITHOUT ROWID with PK).
- Raw JSON at about 53 bytes/row, about 17 bytes/row gzipped (measured: 62 KB → 20 KB for 1,170 rows).
- Band drift during a day adds about 20 % more contracts.

| Scope per trading day | Contracts | 1m rows | SQLite | Raw gz | Sahi requests (1/contract-day) | Time at ~1 req/s |
| --- | --- | --- | --- | --- | --- | --- |
| 4 indices × 2 expiries × 31 strikes × CE/PE | ~600 | ~0.23 M | ~12 MB | ~4 MB | ~600 | ~10 min |
| + ~218 F&O stocks × 1 expiry | ~16,800 | ~6.5 M | ~330 MB | ~110 MB | ~16,800 | ~4.7 h |
| + stocks × 2 expiries | ~33,000 | ~12.9 M | ~650 MB | ~220 MB | ~33,000 | ~9.2 h |

At 250 trading days, indices-only is about 4 GB/year. All stocks at 1 expiry is about 110 GB/year (SQLite + raw). **Free disk today is 56 GB.** Stock coverage therefore needs one of these choices:
- a narrower stock band;
- fewer stocks;
- dropping provider-filled rows from SQLite (they remain in the raw files and are counted in coverage);
- external storage.

**Decision (2026-12-15): indices `FULL`, stocks `PROCESS_AND_DISCARD`.** Stocks then keep about 16,800 summary rows/day (~200 bytes each, about 3–4 MB/day) plus underlying metrics, i.e. **about 1 GB/year**. Temporary space during a run is one contract-day at a time (a few KB to MB). Download time is unchanged (~4.7 h/day for stocks at 1 expiry), because every minute is still fetched and checked.

The 3m table adds about one-third of the 1m row count. One-time backfill of currently listed contracts (history from listing): indices about 2–3 h of requests, stocks about 1–2 days of after-hours runs. Both are estimates to be confirmed in Phase 3.

## 6. Retention and maintenance
- Raw files and candles are never deleted automatically.
- A weekly `PRAGMA optimize` and an on-demand `VACUUM` run through the CLI, only while the lease is held.
- Integrity check (`PRAGMA integrity_check`) runs on demand and after crashes.
- Backups: copy the file while no job is running (the lease is free), or use the SQLite online backup API through the CLI.
