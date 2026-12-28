# SETUP1_PREREGISTRATION: first-hour CVD, NIFTY

Frozen on 2026-12-29, before any order-flow data was captured. **Paper only.** No rule here may change during the test.
A later idea is a new test with its own file and its own data.

## Rules given by the user

| Item | Rule |
|---|---|
| Signal | Estimated CVD of the main NIFTY future, trades from 09:15:00 to 10:14:59 IST |
| Direction | CVD positive = buy CE; negative = buy PE |
| Entry | 10:15, ATM weekly option, at the **ask** |
| Stop | Opposite side of the first-hour spot range, triggered by a 1-minute spot **close** |
| Time exit | 15:15 |
| Exit price | Always the **bid** |
| Size | One lot |
| Costs | All statutory costs, by date, from `config/market_rules.json` |
| Filters | None |
| Main future | The contract with the higher total volume on the previous trading day |
| Invalid session | More than 60 seconds in total without futures ticks between 09:15 and 10:15 |
| Verdict | Not calculated before 100 valid trades |

**PASS** needs all of: expectancy above 0 after costs; profit factor at least 1.2; at least 100 trades; better than 95% of
random-direction runs; still profitable without the best 5 trades. Real bid/ask replaces assumed slippage.
Positive but statistically weak = **INCONCLUSIVE**. Otherwise **FAIL**.

## Details the rules left open

Claude filled these in so that nothing is decided after seeing results. The user can change them only before the first captured session.

| Item | Choice |
|---|---|
| Which CVD decides | The one classified against the **previous** tick's quote. The same-tick version is reported beside it, never traded. |
| Classification | At or above the ask = buy, at or below the bid = sell, in between = tick rule |
| Volume after a feed gap over 5 s | Left out of CVD, because one price cannot say who traded it |
| CVD exactly 0 | No trade; logged |
| ATM | The listed strike nearest to spot at the 10:15:00 snapshot, nearest expiry. The same strike is followed to the exit. |
| First-hour range | High and low of spot ticks from 09:15:00 to 10:14:59. CE stop = the low; PE stop = the high. |
| Stop check | Last spot tick of each minute, from the 10:15 minute on, at or beyond the stop. Exit at the next minute's snapshot bid. |
| Entry quote missing, or last option tick over 60 s old | No trade; logged |
| Exit bid missing | Use the next snapshot with a bid; if none by 15:30, the last bid seen. Never skipped, always flagged. |
| Stop and time exit | Stop checks end with the 15:14 minute; the time exit uses the 15:15:00 snapshot |
| Lot size | From the scrip master on that day |
| Random baseline | Same days, entry time and exit rules with random direction, using the captured CE and PE quotes; 1,000 seeded runs |
| "Statistically weak" | The 95% bootstrap interval of the average net result per trade includes 0 |

## When the test starts

The first valid session after `CAPTURE_DAY1.md` answers **YES**. If the answer is NO, the test does not start.
Thresholds for that answer are fixed in `FEED_CRITERIA` in `apps/server/src/capture/analysis.ts`.

CVD here is always **estimated**. Sahi sends snapshots, not every trade, and no aggressor side.
