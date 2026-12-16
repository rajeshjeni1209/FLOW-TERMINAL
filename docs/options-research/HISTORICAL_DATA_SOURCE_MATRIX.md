# Historical Data Source Matrix — Options Research Engine

_Phase 0.5 / Phase 1 · 2026-12-15 · Status words: **VERIFIED** (seen in a real response, raw file kept), **UNVERIFIED** (not yet observed or only partly), **NOT AVAILABLE** (confirmed absent or impossible with this source)._

## 1. Probe run (evidence)

| Item | Value |
| --- | --- |
| Script | `apps/server/probes/sahi-history-probe.ts` (outside `src/`; not built, not part of the app or tests) |
| Run | 2026-12-15 22:53 IST (market closed), run id `2026-12-15T17-23-58-635Z` |
| Requests | 19 GET requests to Sahi market-data endpoints, background priority through `SahiRateLimiter`, plus a 1.2 s pause before each |
| Auth | Existing `SahiAuthService`, cached `marketdata.read` token (no new mint, no scope change) |
| Writes | None to `flow.sqlite`. Raw responses saved unmodified to `apps/server/data/research-probes/2026-12-15T17-23-58-635Z/01–19.json` + `report.json` (gitignored; token never saved) |
| Order endpoints | None called |

Each raw file records: source, base URL, path + query, request time, HTTP status, `Retry-After`, raw body.

## 2. Probe results

### Probe A — candles for an expired option contract
| Instrument | Underlying | Expiry | Type / strike | Request | Status | Returned |
| --- | --- | --- | --- | --- | --- | --- |
| 2101942 `NIFTY15DEC26C25950` | NIFTY | 2026-12-15 (expired 15:30, ~7 h before the probe) | CE 25,950 | 1m, oi=true, 2026-10-16 → 2026-12-15 | 200 | 2,500 rows (one page, `has_more=true`), 2026-12-07 12:50 → 2026-12-15 15:29, OI in every row |
| 2101942 | NIFTY | 2026-12-15 | CE 25,950 | 1d, oi=true, from 0 | 200 | 24 rows, 2026-11-11 → 2026-12-15 (listing date → expiry) |
| 2101941 `NIFTY15DEC26P25950` | NIFTY | 2026-12-15 | PE 25,950 | 1m, oi=true | 200 | 2,500 rows, same range, OI present |
| 2101941 | NIFTY | 2026-12-15 | PE 25,950 | 1d, oi=true | 200 | 24 rows, 2026-11-11 → 2026-12-15 |

- **VERIFIED:** a contract that expired a few hours earlier still returns full 1m and 1d history with OI.
- **VERIFIED (re-run 2026-12-16 ~10:27 IST):** #2101942 is **absent from Sahi's scrip master of 2026-12-16** (0 rows), and Sahi **still returns its candles**: 1m with OI (2,484 rows on the newest page, `has_more=true`), 1d from 2026-11-11. So expired contracts stay fetchable by ID, and the archive does not have to race the 06:00 delisting. It only has to **record contract IDs every day**. Raw response not stored (user asked for no storage).
- **Data-quality finding:** the 1m response for the expired contract also contained rows dated **2026-12-16** (after its 15:30 expiry on 12-15), almost certainly provider-filled. Rows after a contract's expiry must be dropped or flagged.
- **NOT AVAILABLE:** any contract that expired before 2026-12-15. The local table has never seen such a contract (the scrip master was first imported 2026-12-15 01:07 IST), and the IDs cannot be derived or guessed (rule: never invent IDs).

### Probe B — historical option OI on candles
| Contract | Size | Request | Rows | Row shape | OI populated |
| --- | --- | --- | --- | --- | --- |
| SENSEX 17-Dec CE 84,700 (#2098418) | 1m | oi=true, last 5 days | 1,170 | `[ts,o,h,l,c,v,oi]` (7) | 1,170 / 1,170 |
| same | 1m | **oi=false** | 1,170 | 6 fields, no OI | — |
| NIFTY 22-Dec CE 25,950 (#2108614) | 3m | oi=true | 390 | 7 | 390 / 390 |
| same | 5m | oi=true | 234 | 7 | 234 / 234 |
| same | 1d | oi=true, from 0 | 19 (from 2026-11-18) | 7 | 18 / 19 |
| GRASIM 29-Dec CE 3,160 (#2012178) | 1m | oi=true | 1,170 | 7 | 1,167 / 1,170 |
| same | 1d | oi=true, from 0 | 52 (from **2026-09-30**) | 7 | 22 / 52 (OI 0 on early, untraded days) |
| BANKNIFTY | 1m | — | not run | — | **UNVERIFIED** (no cached index price locally to pick ATM; chain shows OI for all 880 legs) |

- **VERIFIED:** `oi=true` returns OI as the 7th field for option candles at 1m, 3m, 5m and 1d, for index (NSE and BSE) and stock options. Values are populated.
- **VERIFIED:** history for a contract starts at its **listing date** (weekly index option ≈ 4–5 weeks before expiry; stock monthly ≈ 3 months before).
- **UNVERIFIED:** how far back 1m pages go for a long-listed contract (only the newest 2,500-row page was read). Index 1m history from ~Aug 2024 was probed earlier, so full-life 1m is likely but not confirmed for options.
- **UNVERIFIED:** OI for FINNIFTY / BANKNIFTY option candles (expected, not tested).

### Probe C — option chain IV and Greeks (nearest expiry)
| Underlying | Expiry | Strikes | Legs | `implied_volatility` | `greeks` (delta, gamma, theta, vega) | OI non-null |
| --- | --- | --- | --- | --- | --- | --- |
| NIFTY (#10854) | 2026-12-22 | 229 | 458 | present, 236 non-null | present, 236 non-null each | 458 |
| SENSEX (#736320) | 2026-12-17 | 249 | 498 | present, 267 non-null | present, 267 non-null each | 498 |
| BANKNIFTY (#10829) | 2026-12-29 | 440 | 880 | present, 457 non-null | present, 457 non-null each | 880 |
| FINNIFTY (#10811) | 2026-12-29 | 276 | 552 | present, 200 non-null | present, 200 non-null each | 552 |

| Field | Status |
| --- | --- |
| IV | **VERIFIED — returned and populated** for ~50 % of legs (all strikes within 5 % of spot for NIFTY/BANKNIFTY/FINNIFTY; 140/168 for SENSEX); **returned but null** for the rest (mostly far, untraded strikes). Units: percent (e.g. NIFTY ATM 13.42). |
| Delta / Gamma / Theta / Vega | **VERIFIED — returned and populated** exactly where IV is non-null; null otherwise. Field names `greeks.delta/gamma/theta/vega` now confirmed (were UNVERIFIED). |
| Theta / vega units | **UNVERIFIED** (theta looks like rupees/day on premium; not confirmed in docs). |
| Model | **UNVERIFIED.** Observation: CE and PE at the same strike carry the **same IV, gamma, theta and vega** (delta differs by exactly 1) → one IV per strike, consistent with a forward-based model with zero rate. Method not documented. |
| Historical IV / Greeks | **NOT AVAILABLE** from Sahi: the chain is a live snapshot only; candles have no IV. History exists only if we snapshot chains ourselves, or as **ESTIMATED** values computed from premiums. |

Note: `DEVELOPMENT_STATUS.md` says Greeks were null in every chain seen before. This probe saw them populated. That earlier note is now superseded, though Greeks may still be null at other times. Keep treating null as "not supplied".

### Data-quality observations from the raw files (rule 8)
| Observation | Evidence | Status / handling |
| --- | --- | --- |
| **Provider-filled minutes.** Rows with volume 0 and O=H=L=C (Sahi docs: zero-volume windows repeat the previous close). | GRASIM CE 1m: 498 of 1,170 rows. NIFTY PE 1m: 19 of 2,500. | VERIFIED. Must be stored with a `PROVIDER_FILLED` flag and never counted as traded data. |
| **Candles after 15:30 IST with real volume.** 1m option candles run 09:15 → **15:44** (390/day); 3m to 15:42; 5m to 15:40. | All option 1m/3m/5m files; post-15:30 rows have volume > 0. | VERIFIED that they exist; **meaning UNVERIFIED** (not explained in Sahi docs). Flag `OUTSIDE_SESSION`; exclude from analytics by default. |
| Existing 2m aggregation (`candleAggregation.ts`) treats windows after 15:30 as complete single-minute windows. | Code reading: `expected = max(1, …)` | Risk for existing 2m option candles; **not changed** in this phase (logged in the plan). |
| Prices in paise, strikes in paise (chain `strike` 2,590,000 = ₹25,900). | All files | VERIFIED |

## 3. Source matrix

| Data | Sahi (current) | Coverage achievable | Status |
| --- | --- | --- | --- |
| Option 1m OHLCV + OI, currently listed contracts | `GET /v1/marketdata/candles?size=1m&oi=true` | from each contract's listing date (≈ 2026-09-30 for current stock monthlies; ≈ 2026-11-11 for current index weeklies) | VERIFIED (newest page); full depth UNVERIFIED |
| Option 1m, contract expired today | same | full life | VERIFIED (hours after expiry) |
| Option 1m, contract removed from scrip master | same, by stored ID | ? | **UNVERIFIED** — re-run Probe A after 06:00 IST 2026-12-16 |
| Option history before ~Sep 2026 (contracts never seen locally) | — | none | **NOT AVAILABLE** from Sahi (IDs unknown) |
| Native 3m candles | `size=3m` | as 1m | VERIFIED (used later to cross-check 3m derived from 1m) |
| Underlying index 1m | `size=1m` | from ~2024-08 (earlier probe) | VERIFIED (earlier); index volume 0 before Jul 2025 |
| Underlying stock 1m | `size=1m` | from ~2024-08 (earlier probe, Nifty 50 universe) | VERIFIED (earlier) |
| Option chain (LTP, OI, prev OI, bid/ask, volume, IV, Greeks) | `GET /v1/marketdata/optionchain` | **live snapshot only** | VERIFIED |
| Historical IV / Greeks | — | only from our own snapshots, or ESTIMATED from premiums | NOT AVAILABLE from source |
| Contract metadata (expiry, strike, lot, tick) | scrip master CSV (daily) | from 2026-12-15 (first import) | VERIFIED; lot sizes change between expiries |
| Expired-contract metadata | local `instruments` table (upsert-only) | only contracts seen in a daily import | VERIFIED design; depends on the import running every day |
| Exchange holiday calendar | — | — | NOT AVAILABLE from Sahi |
| Rate limits | — | candles 429 at ~1.5 req/s (observed); not documented | UNVERIFIED (observed only) |

### Free external sources
| Source | Gives | Status |
| --- | --- | --- |
| NSE F&O daily bhavcopy | EOD OHLC, settlement, contracts/volume, OI for **all** NSE contracts incl. expired | **VERIFIED 2026-12-16** (plain curl, no cookies): old format `nsearchives.nseindia.com/content/historical/DERIVATIVES/YYYY/MON/foDDMONYYYYbhav.csv.zip` (2017 → mid-2024 used; untraded contracts show OPEN 0) and UDiFF `nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip` (index options `FinInstrmTp=IDO`). EOD only, no 1m. Terms of use not reviewed — keep request rates low. |
| NSE daily index close (`content/indices/ind_close_all_DDMMYYYY.csv`) | daily OHLC of all NSE indices | **VERIFIED** from 2012-02-21 (404 before); index names change over time; matched Sahi closes exactly on 11 overlapping days |
| NSE F&O bhavcopy, depth | | **VERIFIED 2026-12-16:** old-format files exist for 2001-07-02, 2005-01-03, 2010-01-05 (NIFTY options from index-option launch, 2001). Early years: many strikes untraded (OPEN 0, theoretical close). |
| BSE derivatives bhavcopy (UDiFF) | daily OHLC, settle, OI, volume, underlying price, lot for SENSEX/BANKEX options and futures | **VERIFIED 2026-12-16:** `www.bseindia.com/download/Bhavcopy/Derivative/BhavCopy_BSE_FO_0_0_0_YYYYMMDD_F_0000.CSV` (plain CSV, plain curl) for 2024-12-16 and 2026-12-14; index options `FinInstrmTp=IDO`, `TckrSymb=SENSEX`. Files before the UDiFF switch (mid-2024) and their URL format: **UNVERIFIED**. SENSEX weekly options were relaunched in 2023; earlier SENSEX options were thinly traded. |

### Third-party 1m options dataset (Dhan-derived, GitHub) — validated 2026-12-16
Source: `github.com/Ved-Aghera-15/dhan-nifty-sensex-options-1min` release `data-v1`. Kept unmodified at `apps/server/data/external/dhan-github-nifty-sensex-1min/` (gitignored), with SHA256 verified and metadata in `SOURCE.json`.
| Check | NIFTY | SENSEX |
| --- | --- | --- |
| Coverage | 2021-11-17 → 2026-11-13, 0 of 1,234 trading days missing (6 short days) | 2023-05-15 → 2026-11-13, 0 of 866 missing (18 short days) |
| Series | ATM ±10, CE+PE, **nearest weekly expiry** (all 54 sample days), 09:15–15:29, OHLC + volume + IV + OI + strike + spot | same |
| OHLC consistency / non-positive prices | 0 / 0 | 0 / 0 |
| Spot vs Sahi 1m index (Aug 2024 → Nov 2026) | 207,930 min: = Sahi close 83.7 %, ≤ 1 pt 95.6 %, max 86.3 | 207,932 min: = 92.4 %, ≤ 1 pt 95.5 %, max 231.3 |
| vs official bhavcopy (sample days) | 36 days, 1,227 contract-days: OPEN exact 99.7 %, HIGH 85.0 %, LOW 87.9 % | 18 days, 493: OPEN 98.4 %, HIGH 67.8 %, LOW 69.2 % |
**Verdict: USABLE WITH CORRECTIONS.** Minute highs and lows go beyond the official exchange day range on about 13 % (NIFTY) and 25 % (SENSEX) of contract-days (spurious wicks). Such minutes must be **flagged** against the bhavcopy day range before any stop/target simulation; they are never deleted or altered. The exchange CLOSE (weighted average of the last 30 min) is not comparable with the 15:29 minute close. IV is null on 8.7 % / 4.5 % of leg-minutes. Direct option comparison with Sahi is impossible: the dataset ends before the earliest contract ID known locally (15-Dec-2026 expiry).

### Sahi daily index candles on exchange holidays (rule 8)
**VERIFIED:** Sahi's 1d index candles include provider-filled exchange holidays: O=H=L=C = previous close, volume 0. That is 99 per index between 2016-12 and 2026-12 (e.g. 2018-02-13, 2018-10-02, 2021-11-05). They must be flagged or dropped before any daily indicator is computed.

No external source may be used until it is probed, its terms checked, and its limits recorded here (rule 4).

## 4. What this means for coverage promises
- **No 2010–2026 intraday option history.** Through Sahi, research data starts around **Sep–Nov 2026** (listing dates of contracts still listed today) and grows forward one day at a time.
- If the post-delisting re-run of Probe A succeeds, the requirement is only to **record contract IDs every day**. Candles can then be fetched later, even after expiry. If it fails, candles must be downloaded **before** the contract leaves the scrip master (by 06:00 IST the day after expiry). The archive design supports both cases.
- A continuous "nearest-expiry ATM" series is only valid from the date the nearest expiry is knowable (`OptionResolver.coverageFrom`).
