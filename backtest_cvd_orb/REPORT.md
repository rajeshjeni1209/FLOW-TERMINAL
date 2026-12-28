# REPORT — NIFTY first-hour CVD / ORB60 / ORB15 / ORB60+CVD

Generated 2026-12-27 from `out/raw_trades.json` (1217 regular sessions 2021-11-17 → 2026-11-13). Backtest only — no orders, no broker order APIs.
Re-run: `npx tsx backtest_cvd_orb/src/run.ts <data-v1 dir>` then `npx tsx backtest_cvd_orb/src/report.ts`. Tests: `npx vitest run --root backtest_cvd_orb`.

## Verdicts

| Setup | Verdict | Basis |
|---|---|---|
| 1. First-hour CVD | **NOT TESTABLE** | No aggressor volume, no ticks, no futures for any date (DATA_REPORT §7). PROXY not run, per instruction. |
| 2. ORB60 | **FAIL** | Primary period 2021-11-17 → 2024-12-25, rules fixed, close-based, 1 pt slippage/side |
| 3. ORB15 | **FAIL** | Primary period 2024-08-16 → 2026-09-27 on Sahi 1m OHLC, 1 pt slippage/side |
| 4. ORB60 + CVD filter | **NOT TESTABLE** | Same reason as Setup 1 |

**ORB60 verdict checks (primary period):**

| Check | Result | Value |
|---|---|---|
| expectancy > 0 after costs at 1 pt slippage | **no** | −₹103 |
| profit factor ≥ 1.2 | **no** | 0.88 |
| ≥ 100 trades | yes | 624 |
| beats ≥ 95 % of random-direction runs | **no** | 83.8 % |
| profitable without its best 5 trades | **no** | −₹1,30,515 |

**ORB15 verdict checks (primary period):**

| Check | Result | Value |
|---|---|---|
| expectancy > 0 after costs at 1 pt slippage | **no** | −₹255 |
| profit factor ≥ 1.2 | **no** | 0.72 |
| ≥ 100 trades | yes | 508 |
| beats ≥ 95 % of random-direction runs | **no** | 30.5 % |
| profitable without its best 5 trades | **no** | −₹1,51,442 |

Verdict rule: PASS only if, on the primary test period, expectancy > 0 after costs at 1 premium point slippage per side, profit factor ≥ 1.2, ≥ 100 trades, it beats 95 % of random-direction runs, and it stays profitable without its best 5 trades. INCONCLUSIVE if data or trade count is insufficient. Otherwise FAIL.

## How the test was run

- **Data:** Dhan NIFTY weekly-options dataset (1-minute, ATM±10, nearest weekly expiry; candle labels = OPEN time, `spot` = minute close) for price levels and option fills; Sahi NIFTY 1-minute OHLC from 2024-08-16 (first available Sahi date) for ORB15 primary and the ORB60 robustness check; Sahi India VIX daily (previous trading day's close, known at the open) for regimes; Sahi NIFTY daily as the trading calendar.
- **ORB60:** range = spot closes of rows 09:15–10:14. Signal checks at the 11:14, 12:14, 13:14 and 14:14 row closes (first close outside wins; the 14:14 check is the 13:15 hourly candle → 14:15 entry). Stop = opposite side of the range, triggered by the first minute CLOSE at/beyond it; the spot reference is that close (worse than the level when it closes through). Time exit at the 15:15 row (spot reference = 15:14 close).
- **ORB15:** range = rows 09:15–09:29. 2-minute candles aligned to 09:30 ([09:30,09:31], …); the last one closes at 14:44 (≤ 14:45). Stop 31 / target 62 index points from the signal close. Primary (Sahi OHLC): a candle opening beyond the stop fills at its open (gap, worse); a candle touching both stop and target counts as the stop (no finer data); a target fills at the level. Close-based secondary: a close at/beyond the level triggers.
- **Options:** buy the ATM strike (nearest 50 to spot at the signal close) of the nearest weekly expiry — CE for long, PE for short — at the OPEN of the next row; follow the same strike across the rolling series; exit at the OPEN of the row after the stop/target minute, or the 15:15 row. A zero-volume entry/exit row waits up to 5 minutes for a traded row (delays logged in the CSV). Option high/low is never used.
- **Rupees:** one lot, lot size of the traded contract by its expiry (config/market_rules.json). Net = (exit − slippage − (entry + slippage)) × lot − statutory charges. Charges: STT on the sell side, NSE transaction charge both sides, SEBI fee, stamp duty on the buy side, GST 18 % on brokerage + exchange + SEBI, brokerage ₹20/order (ASSUMPTION).
- **Random-direction baseline:** on the same days and entry times, direction by seeded coin flip, 1,000 runs. The opposite-direction trade uses the same stop **distance** mirrored (using "the opposite side of the range" for a counter-trend entry would stop it out at once, an unfairly weak baseline) and the same exit rule.
- **Exit flags:** 20 signal-trade exits had no traded row within 5 minutes and used the last traded price (flag LTP, listed in the CSVs); 0 exits were valued at intrinsic value (strike outside ATM±10) — so totals "with and without" them are identical. Skipped entries (no traded row within 5 minutes): 0.

## ORB60 (Setup 2)

### ORB60 primary

2021-11-17 → 2024-12-25 · rules fixed, no tuning; close-based

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 624 | 8.1 | 1.2 … 15.1 | 5043 | 52.6 % | 1.28 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 39.7 % | ₹1,984 | −₹1,407 | −₹60 | 0.93 | −₹37,202 | ₹24,461 | ₹34,203 | ₹27,460 | −₹74,803 | 9 | −₹1,03,599 |
| 1 | 38.8 % | ₹1,988 | −₹1,428 | −₹103 | 0.88 | −₹64,368 | ₹24,461 | ₹34,196 | ₹54,633 | −₹86,307 | 9 | −₹1,30,515 |
| 2 | 36.9 % | ₹1,999 | −₹1,467 | −₹190 | 0.80 | −₹1,18,257 | ₹24,461 | ₹34,183 | ₹1,08,535 | −₹1,28,972 | 9 | −₹1,83,904 |

Cost sensitivity (1 pt): net −₹64,368 with base exchange charges, −₹64,391 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹64,368 | beats 83.8 % of 1,000 random-direction runs |
| Random direction | median −₹1,13,040 | 95th percentile −₹29,069 |
| Always long (CE) | −₹1,30,937 | PF 0.76, expectancy −₹210 |
| Always short (PE) | −₹95,981 | PF 0.82, expectancy −₹154 |

![ORB60 primary equity and drawdown](out/equity_orb60.svg)

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2021 | 28 | 16.4 | 42.9 % | ₹51 | 1.05 | ₹1,431 |
| 2022 | 201 | 2.1 | 40.3 % | −₹228 | 0.79 | −₹45,901 |
| 2023 | 196 | 10.8 | 38.3 % | −₹55 | 0.93 | −₹10,763 |
| 2024 | 199 | 10.3 | 37.2 % | −₹46 | 0.94 | −₹9,135 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 330 | 5.0 | 40.3 % | −₹139 | 0.83 | −₹46,032 |
| Put (short) | 294 | 11.5 | 37.1 % | −₹62 | 0.93 | −₹18,335 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 119 | 12.3 | 42.9 % | ₹75 | 1.11 | ₹8,976 |
| 2 Tue | 122 | 2.3 | 35.2 % | −₹267 | 0.72 | −₹32,571 |
| 3 Wed | 129 | 5.5 | 39.5 % | −₹35 | 0.96 | −₹4,491 |
| 4 Thu | 129 | 8.1 | 34.1 % | −₹196 | 0.81 | −₹25,274 |
| 5 Fri | 125 | 12.3 | 42.4 % | −₹88 | 0.89 | −₹11,008 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 135 | 8.3 | 34.8 % | −₹183 | 0.82 | −₹24,707 |
| Non-expiry day | 489 | 8.0 | 39.9 % | −₹81 | 0.90 | −₹39,660 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 112 | 18.9 | 43.8 % | ₹61 | 1.10 | ₹6,881 |
| b) 12–15 | 227 | 9.4 | 38.8 % | ₹31 | 1.04 | ₹7,033 |
| c) 15–20 | 185 | 3.7 | 37.8 % | −₹201 | 0.77 | −₹37,203 |
| d) ≥ 20 | 100 | 1.0 | 35.0 % | −₹411 | 0.71 | −₹41,078 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 98 | −106.6 | 0.0 % | −₹2,209 | 0.00 | −₹2,16,453 |
| TIME | 526 | 29.5 | 46.0 % | ₹289 | 1.46 | ₹1,52,086 |

</details>

### ORB60 secondary (ALREADY SEEN)

2024-12-26 → 2026-11-13 · ALREADY SEEN — not used for the verdict

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 381 | 3.0 | −6.5 … 12.7 | 1161 | 54.3 % | 1.09 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 37.0 % | ₹3,145 | −₹2,232 | −₹242 | 0.83 | −₹92,355 | −₹42,381 | ₹23,885 | ₹26,089 | −₹1,16,911 | 11 | −₹1,76,773 |
| 1 | 36.2 % | ₹3,142 | −₹2,271 | −₹310 | 0.79 | −₹1,18,143 | −₹42,381 | ₹23,871 | ₹51,892 | −₹1,41,977 | 11 | −₹2,02,217 |
| 2 | 34.1 % | ₹3,190 | −₹2,327 | −₹445 | 0.71 | −₹1,69,367 | −₹42,381 | ₹23,844 | ₹1,03,142 | −₹1,91,756 | 11 | −₹2,52,751 |

Cost sensitivity (1 pt): net −₹1,18,143 with base exchange charges, −₹1,18,444 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹1,18,143 | beats 28.3 % of 1,000 random-direction runs |
| Random direction | median −₹79,931 | 95th percentile ₹24,944 |
| Always long (CE) | −₹56,316 | PF 0.89, expectancy −₹148 |
| Always short (PE) | −₹1,07,369 | PF 0.79, expectancy −₹282 |

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2024 | 3 | −54.0 | 33.3 % | −₹1,736 | 0.20 | −₹5,209 |
| 2025 | 201 | 4.2 | 38.3 % | −₹228 | 0.84 | −₹45,869 |
| 2026 | 177 | 2.7 | 33.9 % | −₹379 | 0.75 | −₹67,065 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 197 | 2.8 | 36.0 % | −₹284 | 0.80 | −₹55,941 |
| Put (short) | 184 | 3.3 | 36.4 % | −₹338 | 0.77 | −₹62,202 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 77 | 3.0 | 44.2 % | −₹261 | 0.80 | −₹20,099 |
| 2 Tue | 75 | −1.0 | 32.0 % | −₹670 | 0.61 | −₹50,274 |
| 3 Wed | 79 | −17.5 | 29.1 % | −₹1,055 | 0.36 | −₹83,366 |
| 4 Thu | 73 | 24.1 | 32.9 % | ₹735 | 1.53 | ₹53,637 |
| 5 Fri | 77 | 8.2 | 42.9 % | −₹234 | 0.81 | −₹18,042 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 79 | 12.6 | 30.4 % | ₹227 | 1.15 | ₹17,963 |
| Non-expiry day | 302 | 0.6 | 37.7 % | −₹451 | 0.68 | −₹1,36,106 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 123 | 6.0 | 39.0 % | −₹211 | 0.80 | −₹25,901 |
| b) 12–15 | 140 | 6.2 | 36.4 % | −₹243 | 0.82 | −₹34,042 |
| c) 15–20 | 98 | −8.1 | 30.6 % | −₹591 | 0.72 | −₹57,940 |
| d) ≥ 20 | 20 | 17.6 | 45.0 % | −₹13 | 0.99 | −₹260 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 56 | −125.0 | 0.0 % | −₹3,924 | 0.00 | −₹2,19,735 |
| TIME | 325 | 25.1 | 42.5 % | ₹313 | 1.31 | ₹1,01,592 |

</details>

### Side by side

| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |
|---|---|---|---|---|---|---|
| ORB60 primary | 624 | 8.1 | −₹103 | 0.88 | −₹64,368 | −₹86,307 |
| ORB60 secondary (ALREADY SEEN) | 381 | 3.0 | −₹310 | 0.79 | −₹1,18,143 | −₹1,41,977 |
| ORB60 mid-range stop, primary | 624 | 8.1 | −₹89 | 0.90 | −₹55,492 | −₹78,378 |
| ORB60 mid-range stop, secondary (ALREADY SEEN) | 381 | 7.5 | −₹218 | 0.84 | −₹82,890 | −₹1,08,648 |

### Extra variation: stop at the middle of the range (reported separately, not chosen as headline)

### ORB60 mid-range stop, primary

2021-11-17 → 2024-12-25 · the one extra variation; reported separately, not a headline

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 624 | 8.1 | 1.6 … 14.8 | 5025 | 48.2 % | 1.29 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 37.8 % | ₹2,049 | −₹1,318 | −₹45 | 0.95 | −₹28,069 | ₹33,736 | ₹34,214 | ₹27,591 | −₹64,170 | 9 | −₹94,466 |
| 1 | 37.0 % | ₹2,048 | −₹1,345 | −₹89 | 0.90 | −₹55,492 | ₹33,736 | ₹34,207 | ₹55,021 | −₹78,378 | 9 | −₹1,21,639 |
| 2 | 35.6 % | ₹2,040 | −₹1,400 | −₹176 | 0.80 | −₹1,09,948 | ₹33,736 | ₹34,193 | ₹1,09,491 | −₹1,22,523 | 9 | −₹1,75,595 |

Cost sensitivity (1 pt): net −₹55,492 with base exchange charges, −₹55,516 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹55,492 | beats 83.3 % of 1,000 random-direction runs |
| Random direction | median −₹1,00,081 | 95th percentile −₹20,751 |
| Always long (CE) | −₹1,05,848 | PF 0.79, expectancy −₹170 |
| Always short (PE) | −₹94,208 | PF 0.82, expectancy −₹151 |

![ORB60 mid-range stop, primary equity and drawdown](out/equity_orb60_midstop.svg)

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2021 | 28 | 18.8 | 42.9 % | ₹162 | 1.19 | ₹4,530 |
| 2022 | 201 | 2.9 | 37.3 % | −₹196 | 0.81 | −₹39,473 |
| 2023 | 196 | 9.4 | 37.2 % | −₹46 | 0.94 | −₹8,927 |
| 2024 | 199 | 10.5 | 35.7 % | −₹58 | 0.92 | −₹11,622 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 330 | 6.4 | 38.5 % | −₹103 | 0.86 | −₹34,120 |
| Put (short) | 294 | 9.9 | 35.4 % | −₹73 | 0.92 | −₹21,372 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 119 | 10.9 | 41.2 % | ₹60 | 1.08 | ₹7,161 |
| 2 Tue | 122 | −0.0 | 32.0 % | −₹313 | 0.68 | −₹38,170 |
| 3 Wed | 129 | 8.1 | 39.5 % | ₹35 | 1.04 | ₹4,472 |
| 4 Thu | 129 | 10.1 | 33.3 % | −₹149 | 0.85 | −₹19,205 |
| 5 Fri | 125 | 11.1 | 39.2 % | −₹78 | 0.90 | −₹9,750 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 135 | 10.4 | 34.1 % | −₹134 | 0.86 | −₹18,039 |
| Non-expiry day | 489 | 7.4 | 37.8 % | −₹77 | 0.91 | −₹37,453 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 112 | 16.7 | 42.0 % | ₹39 | 1.06 | ₹4,391 |
| b) 12–15 | 227 | 9.1 | 37.0 % | ₹30 | 1.04 | ₹6,910 |
| c) 15–20 | 185 | 3.3 | 36.2 % | −₹205 | 0.77 | −₹38,001 |
| d) ≥ 20 | 100 | 4.9 | 33.0 % | −₹288 | 0.77 | −₹28,792 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 205 | −68.4 | 0.0 % | −₹1,665 | 0.00 | −₹3,41,275 |
| TIME | 419 | 45.4 | 55.1 % | ₹682 | 2.53 | ₹2,85,783 |

</details>

### ORB60 mid-range stop, secondary (ALREADY SEEN)

2024-12-26 → 2026-11-13 · ALREADY SEEN

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 381 | 7.5 | −1.2 … 16.6 | 2842 | 52.5 % | 1.27 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 36.0 % | ₹3,207 | −₹2,034 | −₹149 | 0.89 | −₹56,938 | −₹6,803 | ₹23,941 | ₹26,194 | −₹88,390 | 11 | −₹1,41,357 |
| 1 | 35.4 % | ₹3,183 | −₹2,084 | −₹218 | 0.84 | −₹82,890 | −₹6,803 | ₹23,927 | ₹52,161 | −₹1,08,648 | 11 | −₹1,66,964 |
| 2 | 33.3 % | ₹3,239 | −₹2,150 | −₹354 | 0.75 | −₹1,34,698 | −₹6,803 | ₹23,899 | ₹1,03,996 | −₹1,58,244 | 11 | −₹2,18,082 |

Cost sensitivity (1 pt): net −₹82,890 with base exchange charges, −₹83,193 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹82,890 | beats 31.9 % of 1,000 random-direction runs |
| Random direction | median −₹53,418 | 95th percentile ₹44,342 |
| Always long (CE) | −₹30,706 | PF 0.94, expectancy −₹81 |
| Always short (PE) | −₹79,782 | PF 0.84, expectancy −₹209 |

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2024 | 3 | −37.1 | 33.3 % | −₹1,351 | 0.24 | −₹4,052 |
| 2025 | 201 | 9.5 | 38.3 % | −₹118 | 0.91 | −₹23,798 |
| 2026 | 177 | 5.8 | 32.2 % | −₹311 | 0.78 | −₹55,041 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 197 | 7.5 | 35.0 % | −₹189 | 0.86 | −₹37,251 |
| Put (short) | 184 | 7.4 | 35.9 % | −₹248 | 0.82 | −₹45,640 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 77 | 6.7 | 42.9 % | −₹155 | 0.87 | −₹11,931 |
| 2 Tue | 75 | 8.9 | 32.0 % | −₹459 | 0.70 | −₹34,411 |
| 3 Wed | 79 | −14.0 | 26.6 % | −₹1,001 | 0.35 | −₹79,046 |
| 4 Thu | 73 | 25.1 | 32.9 % | ₹749 | 1.55 | ₹54,677 |
| 5 Fri | 77 | 12.0 | 42.9 % | −₹158 | 0.86 | −₹12,180 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 79 | 19.3 | 30.4 % | ₹316 | 1.22 | ₹24,988 |
| Non-expiry day | 302 | 4.4 | 36.8 % | −₹357 | 0.73 | −₹1,07,878 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 123 | 8.4 | 39.0 % | −₹180 | 0.82 | −₹22,171 |
| b) 12–15 | 140 | 12.3 | 36.4 % | −₹90 | 0.92 | −₹12,546 |
| c) 15–20 | 98 | −0.3 | 28.6 % | −₹405 | 0.78 | −₹39,734 |
| d) ≥ 20 | 20 | 6.0 | 40.0 % | −₹422 | 0.79 | −₹8,440 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 95 | −77.8 | 0.0 % | −₹2,807 | 0.00 | −₹2,66,682 |
| TIME | 286 | 35.8 | 47.2 % | ₹643 | 1.75 | ₹1,83,792 |

</details>

### Robustness

**Close-based vs Sahi OHLC (2024-08-16 → 2026-11-13, 456 sessions with a signal in either):** OHLC range = Sahi high/low of 09:15–10:14; OHLC stop = first Sahi low/high touch (gap opens fill at the open).

| Measure | Value |
|---|---|
| Days where a signal appears in only one version | 46 (close-only 46, OHLC-only 0) |
| Days with a signal in both | 410 |
| … signal at a different hour | 51 |
| … opposite direction | 5 |
| … same direction, different exit (reason or minute) | 34 |
| Mean absolute change in index points (same-direction days) | 8.3 |
| Total index-point change (OHLC − close) | −1852 |

| Same dates (2024-08-16 → 2026-11-13) | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L |
|---|---|---|---|---|---|
| Close-based | 456 | 2.5 | −₹287 | 0.78 | −₹1,30,670 |
| Sahi OHLC | 410 | 5.3 | −₹223 | 0.82 | −₹91,544 |

**Range widened by 4 points on each side (full re-run, same periods):**

| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |
|---|---|---|---|---|---|---|
| Primary 2021-11-17 → 2024-12-25 | 603 | 7.5 | −₹116 | 0.87 | −₹69,815 | −₹85,969 |
| Secondary (ALREADY SEEN) 2024-12-26 → 2026-11-13 | 362 | 4.3 | −₹270 | 0.81 | −₹97,592 | −₹1,21,426 |

## ORB15 (Setup 3)

### ORB15 primary (Sahi 1m OHLC)

2024-08-16 → 2026-09-27 · stop/target touches from Sahi 1m high/low

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 508 | 0.5 | −3.2 … 4.0 | 236 | 34.6 % | 1.02 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 32.1 % | ₹2,110 | −₹1,280 | −₹192 | 0.78 | −₹97,747 | −₹34,959 | ₹31,181 | ₹31,608 | −₹1,02,207 | 13 | −₹1,20,242 |
| 1 | 32.1 % | ₹2,047 | −₹1,342 | −₹255 | 0.72 | −₹1,29,322 | −₹34,959 | ₹31,164 | ₹63,200 | −₹1,33,033 | 13 | −₹1,51,442 |
| 2 | 32.1 % | ₹1,921 | −₹1,465 | −₹379 | 0.62 | −₹1,92,455 | −₹34,959 | ₹31,130 | ₹1,26,366 | −₹1,94,666 | 13 | −₹2,13,825 |

Cost sensitivity (1 pt): net −₹1,29,322 with base exchange charges, −₹1,29,719 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹1,29,322 | beats 30.5 % of 1,000 random-direction runs |
| Random direction | median −₹1,13,932 | 95th percentile −₹61,391 |
| Always long (CE) | −₹1,06,273 | PF 0.76, expectancy −₹209 |
| Always short (PE) | −₹1,19,947 | PF 0.72, expectancy −₹236 |

![ORB15 primary (Sahi 1m OHLC) equity and drawdown](out/equity_orb15.svg)

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2024 | 92 | −2.8 | 29.3 % | −₹223 | 0.53 | −₹20,534 |
| 2025 | 240 | 3.2 | 35.0 % | −₹226 | 0.79 | −₹54,233 |
| 2026 | 176 | −1.5 | 29.5 % | −₹310 | 0.67 | −₹54,555 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 244 | −1.2 | 31.1 % | −₹263 | 0.72 | −₹64,143 |
| Put (short) | 264 | 2.0 | 33.0 % | −₹247 | 0.72 | −₹65,179 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 103 | −3.1 | 28.2 % | −₹389 | 0.58 | −₹40,033 |
| 2 Tue | 101 | 4.2 | 35.6 % | −₹246 | 0.73 | −₹24,850 |
| 3 Wed | 103 | −0.5 | 32.0 % | −₹307 | 0.67 | −₹31,658 |
| 4 Thu | 102 | −0.9 | 29.4 % | −₹256 | 0.73 | −₹26,077 |
| 5 Fri | 99 | 2.8 | 35.4 % | −₹68 | 0.92 | −₹6,703 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 108 | 5.4 | 34.3 % | −₹190 | 0.80 | −₹20,519 |
| Non-expiry day | 400 | −0.9 | 31.5 % | −₹272 | 0.70 | −₹1,08,803 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 144 | 0.1 | 31.3 % | −₹253 | 0.74 | −₹36,434 |
| b) 12–15 | 228 | 1.7 | 33.3 % | −₹191 | 0.77 | −₹43,652 |
| c) 15–20 | 114 | −0.3 | 31.6 % | −₹373 | 0.62 | −₹42,510 |
| d) ≥ 20 | 22 | −5.6 | 27.3 % | −₹306 | 0.70 | −₹6,727 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 326 | −31.0 | 0.0 % | −₹1,374 | 0.00 | −₹4,47,944 |
| TARGET | 163 | 62.0 | 97.5 % | ₹2,028 | 475.24 | ₹3,30,508 |
| TIME | 19 | 12.7 | 21.1 % | −₹626 | 0.17 | −₹11,886 |

</details>

### ORB15 secondary — BIASED: touches inside a minute are invisible

2021-11-17 → 2024-08-15 · close-based; BIASED

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 671 | 0.3 | −3.2 … 3.8 | 230 | 38.6 % | 1.02 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 36.8 % | ₹1,509 | −₹1,000 | −₹77 | 0.88 | −₹51,376 | ₹17,566 | ₹37,242 | ₹31,700 | −₹58,434 | 10 | −₹68,005 |
| 1 | 36.5 % | ₹1,474 | −₹1,043 | −₹124 | 0.81 | −₹83,068 | ₹17,566 | ₹37,234 | ₹63,400 | −₹88,726 | 10 | −₹99,446 |
| 2 | 36.1 % | ₹1,397 | −₹1,130 | −₹218 | 0.70 | −₹1,46,441 | ₹17,566 | ₹37,217 | ₹1,26,790 | −₹1,49,300 | 10 | −₹1,62,320 |

Cost sensitivity (1 pt): net −₹83,068 with base exchange charges, −₹83,068 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹83,068 | beats 87.7 % of 1,000 random-direction runs |
| Random direction | median −₹1,12,909 | 95th percentile −₹69,849 |
| Always long (CE) | −₹1,06,982 | PF 0.76, expectancy −₹159 |
| Always short (PE) | −₹1,24,154 | PF 0.73, expectancy −₹185 |

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2021 | 32 | 7.5 | 43.8 % | ₹78 | 1.12 | ₹2,487 |
| 2022 | 245 | 2.2 | 38.4 % | −₹86 | 0.87 | −₹21,104 |
| 2023 | 243 | −2.2 | 32.9 % | −₹209 | 0.71 | −₹50,824 |
| 2024 | 151 | −0.1 | 37.7 % | −₹90 | 0.84 | −₹13,626 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 324 | 1.6 | 38.3 % | −₹67 | 0.89 | −₹21,639 |
| Put (short) | 347 | −0.8 | 34.9 % | −₹177 | 0.74 | −₹61,428 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 133 | 3.2 | 39.8 % | −₹78 | 0.88 | −₹10,428 |
| 2 Tue | 133 | −6.9 | 30.8 % | −₹325 | 0.57 | −₹43,172 |
| 3 Wed | 135 | 0.3 | 34.8 % | −₹87 | 0.86 | −₹11,738 |
| 4 Thu | 136 | 4.3 | 40.4 % | −₹33 | 0.95 | −₹4,433 |
| 5 Fri | 134 | 0.8 | 36.6 % | −₹99 | 0.85 | −₹13,295 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 142 | 4.0 | 40.1 % | −₹28 | 0.96 | −₹3,935 |
| Non-expiry day | 529 | −0.7 | 35.5 % | −₹150 | 0.77 | −₹79,132 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| a) < 12 | 137 | −6.2 | 28.5 % | −₹319 | 0.56 | −₹43,671 |
| b) 12–15 | 208 | 7.3 | 43.3 % | ₹103 | 1.19 | ₹21,492 |
| c) 15–20 | 214 | −3.7 | 32.7 % | −₹284 | 0.62 | −₹60,737 |
| d) ≥ 20 | 112 | 3.2 | 41.1 % | −₹1 | 1.00 | −₹151 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 405 | −35.9 | 0.0 % | −₹1,065 | 0.00 | −₹4,31,210 |
| TARGET | 227 | 62.0 | 99.6 % | ₹1,558 | 12206.63 | ₹3,53,712 |
| TIME | 39 | 17.5 | 48.7 % | −₹143 | 0.57 | −₹5,569 |

</details>

### ORB15 secondary (ALREADY SEEN)

2026-09-28 → 2026-11-13 · ALREADY SEEN

**Index points (spot reference, no costs):**

| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |
|---|---|---|---|---|---|
| 30 | 3.1 | −12.4 … 21.7 | 93 | 36.7 % | 1.16 |

**Option P&L, one lot (real option prices):**

| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.5 | 36.7 % | ₹1,781 | −₹1,237 | −₹130 | 0.83 | −₹3,907 | ₹59 | ₹2,016 | ₹1,950 | −₹10,285 | 5 | −₹15,287 |
| 1 | 36.7 % | ₹1,716 | −₹1,302 | −₹195 | 0.76 | −₹5,856 | ₹59 | ₹2,014 | ₹3,900 | −₹10,999 | 5 | −₹16,911 |
| 2 | 36.7 % | ₹1,587 | −₹1,432 | −₹325 | 0.64 | −₹9,753 | ₹59 | ₹2,011 | ₹7,800 | −₹12,428 | 5 | −₹20,159 |

Cost sensitivity (1 pt): net −₹5,856 with base exchange charges, −₹5,859 with the alternative plausible rates (see Costs).

| Baseline (1 pt) | Net P&L | Note |
|---|---|---|
| This setup | −₹5,856 | beats 68.0 % of 1,000 random-direction runs |
| Random direction | median −₹9,377 | 95th percentile ₹2,072 |
| Always long (CE) | −₹2,883 | PF 0.88, expectancy −₹96 |
| Always short (PE) | −₹16,666 | PF 0.45, expectancy −₹556 |

<details><summary>Breakdowns (1 pt slippage)</summary>

| Year | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 2026 | 30 | 3.1 | 36.7 % | −₹195 | 0.76 | −₹5,856 |

| Side | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Call (long) | 19 | 3.3 | 36.8 % | −₹169 | 0.80 | −₹3,205 |
| Put (short) | 11 | 2.8 | 36.4 % | −₹241 | 0.71 | −₹2,650 |

| Weekday | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| 1 Mon | 7 | 35.4 | 71.4 % | ₹731 | 2.50 | ₹5,115 |
| 2 Tue | 5 | 24.8 | 60.0 % | ₹275 | 1.51 | ₹1,374 |
| 3 Wed | 6 | −31.0 | 0.0 % | −₹1,453 | 0.00 | −₹8,716 |
| 4 Thu | 6 | 0.0 | 33.3 % | −₹210 | 0.74 | −₹1,258 |
| 5 Fri | 6 | −15.5 | 16.7 % | −₹395 | 0.53 | −₹2,370 |

| Expiry | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| Expiry day | 7 | 22.1 | 57.1 % | ₹98 | 1.14 | ₹683 |
| Non-expiry day | 23 | −2.7 | 30.4 % | −₹284 | 0.67 | −₹6,539 |

| India VIX (prev close) | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| b) 12–15 | 14 | 8.9 | 42.9 % | −₹20 | 0.97 | −₹285 |
| c) 15–20 | 16 | −1.9 | 31.3 % | −₹348 | 0.62 | −₹5,571 |

| Exit reason | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |
|---|---|---|---|---|---|---|
| STOP | 19 | −31.0 | 0.0 % | −₹1,302 | 0.00 | −₹24,737 |
| TARGET | 11 | 62.0 | 100.0 % | ₹1,716 | ∞ | ₹18,881 |

</details>

### Side by side

| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |
|---|---|---|---|---|---|---|
| ORB15 primary (Sahi 1m OHLC) | 508 | 0.5 | −₹255 | 0.72 | −₹1,29,322 | −₹1,33,033 |
| ORB15 secondary — BIASED: touches inside a minute are invisible | 671 | 0.3 | −₹124 | 0.81 | −₹83,068 | −₹88,726 |
| ORB15 secondary (ALREADY SEEN) | 30 | 3.1 | −₹195 | 0.76 | −₹5,856 | −₹10,999 |

Close-based vs Sahi OHLC on the same ORB15 dates (2024-08-16 →): same-direction days with a different exit 287 of 538; total index-point change (OHLC − close) −563. This is the size of the bias in the close-based secondary run.

## Setups 1 and 4 — NOT TESTABLE

There is no aggressor buy/sell volume, no trade-tick data and no futures data for any date (order-flow level D only, and not even on futures). Per instruction, the PROXY was not run. See `ORDERFLOW_CAPTURE_PLAN.md` for collecting real data going forward.

## Reference check — 24 Dec 2026 (Sahi spot only; the options dataset ends 2026-11-13)

- ORB60 (close-based): range 25362.85–25472.35; signal SHORT at the 11:14 row close 25350.70; stop 25472.35; exit TIME at 15:14 (25271.90) → +78.80 index pts.
- ORB60 (Sahi OHLC): range 25356.35–25496.10; signal SHORT at the 11:14 row close 25350.70; stop 25496.10; exit TIME at 15:14 (25271.90) → +78.80 index pts.
- ORB15 (close-based): range 25420.65–25468.70; signal SHORT at the 09:45 row close 25400.75; exit TARGET at 10:15 (25338.75) → 62.00 index pts.
- ORB15 (Sahi OHLC): range 25418.25–25496.10; signal SHORT at the 09:45 row close 25400.75; exit TARGET at 10:15 (25338.75) → 62.00 index pts.

## Costs and dated rules

All values with effective dates and source URLs are in `config/market_rules.json`. Summary:

| Item | Values by date | Status |
|---|---|---|
| Lot size (by contract expiry) | 2021-07-01…2024-04-25: 50; 2024-04-26…2024-12-26: 25; 2025-01-02…2025-01-23: 75; 2025-01-30…2025-01-30: 25; 2025-02-06…2025-12-30: 75; 2026-01-06…2099-12-31: 65 | NSE/FAOP/64625 and 70616 VERIFIED; the 50→25 change SECONDARY |
| Weekly expiry | Thursday to 2025-08-31, Tuesday from 2025-09-01; previous trading day if a holiday | VERIFIED (NSE/FAOP/68747) |
| STT, sell side, % of premium | 2016-06-01: 0.05; 2023-04-01: 0.0625; 2024-10-01: 0.1; 2026-04-01: 0.15 | SECONDARY (exchange/tax circulars via search) |
| NSE transaction charge, % of premium | 2021-01-01: 0.053; 2023-04-01: 0.0505; 2024-10-01: 0.03503 (alt 0.0418); 2026-03-01: 0.03503 (alt 0.03553) | to 2024-09-30 VERIFIED (NSE/FA/56129); 2024-10-01 SECONDARY; 2026-03-01 **UNVERIFIED** — results shown at both values |
| SEBI fee | ₹10 per crore, both sides | SECONDARY |
| Stamp duty | 0.003 % buy side | SECONDARY (PIB) |
| GST | 18 % on brokerage + exchange + SEBI | SECONDARY |
| Brokerage | ₹20 per order | ASSUMPTION |

Trading calendar: Sahi NIFTY daily candles that traded (volume > 0 or high > low). Sahi also returns flat zero-volume candles on some holidays (2022–2024); those are not trading days. Expiry calendar vs data: the rule and the option-premium roll agree on every session except these (both are next to an excluded session, so the data test has no next-day straddle):

- 2024-10-31 Thu: rule=expiry data=no (ratio null, tv 0.017 %)
- 2025-10-20 Mon: rule=expiry data=no (ratio null, tv 0.027 %)

## Excluded sessions

| Date | Reason |
|---|---|
| 2022-07-13 | MISSING DATA: exchange trading day (Sahi daily candle exists) but no dataset session |
| 2022-07-14 | MISSING DATA: exchange trading day (Sahi daily candle exists) but no dataset session |
| 2022-10-24 | SPECIAL: short/odd session (0 regular rows) |
| 2023-03-08 | INCOMPLETE: source file has 25 download errors (missing series) |
| 2023-03-09 | INCOMPLETE: source file has 25 download errors (missing series) |
| 2023-11-12 | SPECIAL: weekend session (Sun) |
| 2024-01-20 | SPECIAL: weekend session (Sat) |
| 2024-03-02 | SPECIAL: weekend session (Sat) |
| 2024-05-18 | SPECIAL: weekend session (Sat) |
| 2024-06-28 | MISSING DATA: exchange trading day (Sahi daily candle exists) but no dataset session |
| 2024-11-01 | SPECIAL: short/odd session (0 regular rows) |
| 2025-02-01 | SPECIAL: weekend session (Sat) |
| 2025-02-21 | INCOMPLETE: source file has 23 download errors (missing series) |
| 2025-04-28 | INCOMPLETE: source file has 2 download errors (missing series) |
| 2025-04-29 | INCOMPLETE: source file has 2 download errors (missing series) |
| 2025-10-21 | SPECIAL: short/odd session (105 regular rows) |
| 2026-02-01 | SPECIAL: weekend session (Sun) |
| 2026-03-27 | INCOMPLETE: 4 spot rows missing (09:15, 09:16, 09:17, 09:18) |
| 2026-04-28 | INCOMPLETE: 1 spot rows missing (11:58) |
| 2026-07-20 | INCOMPLETE: 2 spot rows missing (09:15, 09:16) |
| 2026-11-05 | INCOMPLETE: 3 spot rows missing (09:15, 09:16, 09:17) |
| 2026-11-08 | SPECIAL: weekend session (Sun) |

Weekday exchange holidays (no Sahi trading candle, no dataset session) are not listed.

## Variations log

| # | Setup | Variation | Period used | Chosen? | Outcome |
|---|---|---|---|---|---|
| 1 | ORB60 | rules as written (opposite-side stop, 15:15 exit) | primary | headline | PF 0.88, net −₹64,368, 624 trades |
| 2 | ORB60 | stop at middle of range | primary (+ seen) | no — reported separately by instruction | PF 0.90, net −₹55,492, 624 trades |
| 3 | ORB60 | range ±4 pts (robustness) | primary (+ seen) | no | see Robustness |
| 4 | ORB60 | Sahi OHLC range/stops (robustness) | 2024-08-16 → | no | see Robustness |
| 5 | ORB15 | rules as written on Sahi OHLC | primary | headline | PF 0.72, net −₹1,29,322, 508 trades |
| 6 | ORB15 | close-based (BIASED) | 2021-11-17 → 2024-08-15 | no | PF 0.81, net −₹83,068, 671 trades |
| – | ORB60 | 14:45 exit | – | dropped by instruction | not run |

## Files

- `out/trades_orb60.csv` (headline rules, all periods), `out/trades_orb60_midstop.csv`, `out/trades_orb15.csv` (primary, BIASED and ALREADY SEEN periods labelled in the `period` column). The `cvd` column is NOT AVAILABLE for every row.
- `out/equity_orb60.svg`, `out/equity_orb60_midstop.svg`, `out/equity_orb15.svg` — equity curve and drawdown.
- `out/raw_trades.json` — every simulated trade (signal and mirror directions, all variants) before costs.
