# DATA_REPORT — Step 1 (data inspection)

Generated 2026-12-27 by `src/inspect.ts` (raw numbers in `out/inspection.json`, per-year tables by `src/inspect-summary.ts`).
All raw files were opened **read-only**; nothing was extracted, moved or changed.

## 1. What data exists

| Source | Location | Instrument(s) | Timeframe | First → last | Notes |
|---|---|---|---|---|---|
| **Dhan options dataset** (third-party, free, "as-is") | `apps/server/data/external/dhan-github-nifty-sensex-1min/data-v1/dhan_rolling_20YY.tar` | NIFTY weekly options ATM±10 strikes, CE+PE (42 series) + one spot value per minute | 1 minute | **2021-11-17 → 2026-11-13** | Main 5-year source. 914 NIFTY files (2 days each), 140 empty (weekends) → **1,236 sessions**. SHA-256 verified on download (2026-12-16). |
| same, `dhan_rolling_alt_M1.tar` | same folder | NIFTY/SENSEX alternate rolling series (`expiryFlag`, `expiryCode`: M1 = monthly, W2 = next weekly) | 1 minute | 2025-07-24 → 2026-11-08 | Not needed for these setups. |
| same, `dhan_live_expiry_contracts.tar` | same folder | per-contract candles of named strikes, with `open_interest` | 1 minute | Nov 2026 only | Too short; not used. |
| **Sahi** (the app's provider), server DB | `/opt/flow/data/flow.sqlite` on the Oracle VM | NIFTY 50 index (id 10854) OHLCV | 5 minutes | 2024-08-16 → 2026-12-24 | Index volume > 0 only from **Jul 2025** (Sahi index volume — meaning UNVERIFIED). 1-minute OHLC is fetchable from Sahi from ~Aug 2024 (probed), not stored yet. |
| Sahi, laptop DB | `apps/server/data/flow.sqlite` | NIFTY 1m/2m/… | 1m | 2026-11-23 → 2026-12-18 | Live-capture only; no overlap with the dataset. |
| **India VIX** | — | — | — | **not stored anywhere** | Sahi scrip master has *India VIX* (instrument id 10485, IDX/NSE). Daily history can be requested from Sahi; depth UNVERIFIED. |
| **NIFTY futures** | — | — | — | **none** | Sahi scrip master has only live contracts (Sahi drops expired ones). No historical futures candles, no futures OI, no futures volume anywhere in the workspace. |
| Ticks / bid-ask / aggressor flags | — | — | — | **none** | The `ticks` table holds a few days of LTP only (no size, no side, no bid/ask). |

### Dataset file format (rolling)
`{index, from, to, errors, series: {ATM_CALL, ATM_PUT, ATM±k_CALL/PUT (k = 1..10)}}`; each series has per-minute arrays
`open, high, low, close, volume, iv, oi, strike, spot, timestamp`. The **strike moves with the spot** (rolling ATM), so one fixed
contract has to be followed across series by its `strike` value. There is **no expiry field**; the source states it is the nearest weekly
expiry (checked against bhavcopy on 54 sample days, see `SOURCE.json`).

## 2. Timezone and candle labels
- Timestamps are Unix seconds (UTC). Converted to IST (+05:30) the session runs 09:15 → 15:29 (plus a 15:30 closing-print row on 476 sessions, and 09:15–15:39 rows from 2026-08-03 onward — the extra 15:30–15:39 rows are post-close and must be ignored).
- **Labels are candle OPEN times, and `spot` is the minute's CLOSE.** Evidence vs Sahi 5m NIFTY candles (Sahi labels = open time), 41,663 bars, Aug 2024 → Nov 2026:

| Comparison | exactly equal | within 1 pt |
|---|---|---|
| dataset spot at label **+4 min** vs Sahi 5m **close** | **84.1 %** | **95.1 %** |
| dataset spot at label +5 min vs Sahi 5m close | 1.1 % | 16.5 % |
| dataset spot at label +0 vs Sahi 5m open | 0.9 % | 16.4 % |

  So a dataset row labelled 10:14 closes at 10:15, and the first candle whose data is usable "at 10:15" is the 10:14 row.

- **Spot has no OHLC and no volume.** Only one value (the close) per minute. Highs/lows built from minute closes understate the true
  extremes: per 5-minute bar, Sahi high − max(close) averages **4.1 pts** and min(close) − Sahi low **4.3 pts** (Aug 2024 → Nov 2026).

## 3. Sessions, gaps and bad rows (NIFTY rolling series)

| Year | Sessions | Full (375 labels) | Short | Weekend sessions | Missing minutes | Bad OHLC (h<max(o,c) / l>min(o,c)) | Non-positive price | Zero volume | OI missing | IV null/0 | Leg-minutes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2021 | 32 | 32 | 0 | 0 | 0 | 0 | 0 | 7.34 % | 0.00 % | 6.60 % | 504,599 |
| 2022 | 246 | 245 | 1 | 0 | 375 | 0 | 0 | 5.35 % | 0.00 % | 7.95 % | 3,862,702 |
| 2023 | 246 | 245 | 1 | 1 | 375 | 0 | 0 | 6.13 % | 0.00 % | 12.03 % | 3,844,723 |
| 2024 | 248 | 246 | 2 | 3 | 643 | 0 | 0 | 2.86 % | 0.00 % | 8.51 % | 3,883,645 |
| 2025 | 249 | 248 | 1 | 1 | 270 | 0 | 0 | 2.42 % | 0.00 % | 8.10 % | 3,900,443 |
| 2026 | 215 | 210 | 1 | 2 | 315 | 0 | 0 | 1.16 % | 0.00 % | 7.18 % | 3,403,061 |

("Missing minutes" are almost entirely the special sessions below; ordinary sessions with gaps: only 4, each 1–4 minutes:
2026-03-27 and 2026-11-05 miss 09:15–09:18/09:17, 2026-07-20 misses 09:15–09:16, 2026-04-28 misses 11:58.)

- **Duplicates:** no duplicate labels inside a session. 3 dates appear in two files (2025-12-01, 2026-10-06, 2026-10-07); the first copy is
  used. `src/check-duplicates.ts` confirms the two copies are **identical** (every series-minute equal; 0 differences).
- **Spot:** 0 null/zero minutes; no minute-to-minute jump > 1 %.
- **Strikes:** step 50 on every session; the ATM series is the strike nearest to spot on all but 1 minute.
- **Incomplete series (download errors in the file):** 2023-03-08 and 2023-03-09 (only 17 of 42 series), 2025-02-21 (19), 2025-04-28 and 2025-04-29 (40).
- **Known source issue (from the 2026-12-16 bhavcopy check, `SOURCE.json`):** option minute **high/low wicks outside the official day range on ~13 % of NIFTY contract-days**. Option high/low therefore cannot be trusted for stop fills without a sanity filter; OPEN matches bhavcopy 99.7 %.
- **Same contract through the day:** following the 10:15 ATM call to 15:15, the strike leaves the ±10 window on 68 of 1,230 sessions;
  > 30 minutes lost on 6 (2024-06-04 election result 253 min, 2025-02-21 189 min [incomplete file], 2025-04-28 83, 2024-06-05 36, 2025-05-15 34, 2025-04-07 32).

### Special sessions
| Date | What | Data |
|---|---|---|
| 2022-10-24 (Mon), 2023-11-12 (Sun), 2024-11-01 (Fri) | Diwali Muhurat | 18:00–19:15 only → no 09:15 session, excluded |
| 2025-10-21 (Tue) | Diwali Muhurat | 13:45–15:29 → excluded |
| 2026-11-08 (Sun) | presumably Muhurat (UNVERIFIED) | 14:20–15:39 → excluded |
| 2024-01-20 (Sat) | full special session (Jan 22 made a holiday) | full |
| 2024-03-02 (Sat) | DR-site test session (two short slots) | 09:15–12:30, 107 labels → excluded |
| 2024-05-18 (Sat) | DR-site special session | full (UNVERIFIED whether normal market conditions applied) |
| 2025-02-01 (Sat), 2026-02-01 (Sun) | Union Budget | full |

### Weekdays with no data (74)
All match NSE trading holidays as far as I can check from memory, **except three that look like real gaps**:
**2022-07-13, 2022-07-14 (a Thursday weekly expiry) and 2024-06-28** — no holiday on those dates that I know of.
The 2026 holidays (2026-01-15, 01-26, 03-03, 03-26, 03-31, 04-03, 04-14, 05-01, 05-28, 06-26, 09-14, 10-02, 10-20, 11-10) are
**UNVERIFIED** against the NSE circular. Full list in `out/inspection.json` → `summary.weekdaysWithoutData`.
A dated holiday file with sources will be built in Step 3.

## 4. Expiries (options)
No expiry field, so I inferred expiry days from the data: next session's 09:20 ATM straddle ≫ this session's 15:25 straddle, and
15:25 time value tiny (median 0.07 % of spot on expiry days vs 0.94 % otherwise).

| Year | Inferred expiry weekdays |
|---|---|
| 2021 | Thu 7 |
| 2022 | Thu 50, Wed 1 (holiday shift) |
| 2023 | Thu 49, Wed 3 |
| 2024 | Thu 49, Wed 2 |
| 2025 | Thu 33 (to 2025-08-28), **Tue 17 (from 2025-09-02)**, Wed 2, Fri 1 (false positive: 2025-04-04 IV spike) |
| 2026 | Tue 40, Mon 6 (holiday shifts; 2026-02-02 looks like a false positive) |

So: **Thursday weekly expiry until Aug 2025, Tuesday from Sep 2025**, moved one day earlier when the day is a holiday. This will be
written as a dated rule in the config (with the NSE circular as source) and cross-checked against the inference above; disagreements
will be listed, not silently fixed. The series is the **expiring** contract on expiry day itself (time value collapses by 15:25).

Lot size is not in the dataset. It changed several times in 2021-2026 (50, then 25, then 75, then 65 per the current Sahi scrip master);
the exact effective dates are **UNVERIFIED** and will go in the dated config with NSE circular sources in Step 3.

## 5. Futures
**No futures data of any kind.** Contract/expiry coverage and rollover cannot be handled; front-month futures order flow is not available.

## 6. Options availability
| Item | Available? |
|---|---|
| Strikes | ATM±10 (±500 pts), step 50, rolling with spot |
| Expiries | nearest weekly only (no next-week or monthly in the main series) |
| OHLC | yes, 1-minute (high/low wicks unreliable on ~13 % of contract-days) |
| Bid/ask | **no** |
| Volume | yes (zero on 1–7 % of leg-minutes) |
| OI | yes (0 % missing) |
| IV | yes but null/0 on ~8 % of leg-minutes |

## 7. Order-flow level per date range

| Date range | Futures | Spot | Options | Order-flow level |
|---|---|---|---|---|
| 2021-11-17 → 2024-08-15 | none | close only, no volume | OHLCV + OI | **D** (and not even on futures) |
| 2024-08-16 → 2025-06 | none | Sahi OHLC (5m stored, 1m fetchable), no volume | OHLCV + OI | **D** |
| 2025-07 → 2026-11-13 (and Sahi to today) | none | Sahi OHLC + index "volume" (meaning UNVERIFIED) | OHLCV + OI | **D** |

**Levels A, B and C do not exist for any date.** There is no aggressor volume, no trade ticks with bid/ask, and no trade ticks at all.

## 8. What can be tested, over which dates

| Setup | Testable? | Dates | Caveats |
|---|---|---|---|
| **1. First-hour CVD** | **No, not as an order-flow test.** | — | No futures, no level A/B/C. A **PROXY** run needs futures OHLCV, which does not exist. The only proxy possible uses Sahi *index* OHLCV from Jul 2025 (~1.4 years). That is spot, not futures, and index volume semantics are UNVERIFIED. |
| **2. ORB60** | **Yes** | 2021-11-17 → 2026-11-13 (~1,228 regular sessions) | Range high/low from minute **closes** (understated by ~4 pts per side) before Aug 2024. Sahi OHLC can be used from Aug 2024 as a robustness check. 60-minute closes are exact (= last minute close). Real ATM weekly option prices available. |
| **3. ORB15** | **Yes, with a bias warning** | 2021-11-17 → 2026-11-13 | Fixed 31/62-pt stop/target on spot: with closes only, **touches inside a minute are invisible** before Aug 2024, so stops/targets are detected late. Sahi 1m OHLC can be used from Aug 2024. Same-candle stop+target resolution: no finer data than 1 minute exists, so the stop is assumed first. |
| **4. ORB60 + CVD filter** | **No** (as order flow) | — | Same reason as Setup 1. Optional PROXY variant only Jul 2025 → (Sahi index volume). |
| VIX regime split | Only if India VIX daily is fetched from Sahi | 2021 → (UNVERIFIED depth) | Not stored yet. |
| Futures rollover | Not applicable | — | No futures. |

## 9. Open points before Step 2
1. **The VERDICT rule in your message is cut off** after "profit factor is at least 1.2, there are at…". Please send the rest.
2. Price levels: use dataset minute closes for all 5 years (labelled "close-based range"), plus a check with Sahi OHLC from Aug 2024?
3. Setups 1 and 4: skip them, or run the labelled PROXY on Sahi index OHLCV from Jul 2025 (spot, not futures)?
4. May I fetch from Sahi (read-only `marketdata.read` token, through the running server) **India VIX daily** and **NIFTY 1-minute OHLC from Aug 2024** into `backtest_cvd_orb/data/`? This reads market data only; no order endpoints.
