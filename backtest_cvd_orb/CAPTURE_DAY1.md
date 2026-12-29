# CAPTURE_DAY1: முதல் live session, 29 டிசம்பர் 2026

## இந்த feed estimated CVD-க்கு போதுமா? **இல்லை (NO)**

- **நல்லது:** data எதுவும் விடுபடவில்லை. ஒவ்வொரு நிமிட volume-உம் Sahi candle-உடன் 99.7% நிமிடங்களில் துல்லியமாகப் பொருந்தியது. முதல் மணி நேரத்தில் ஒரு வினாடி கூட விடுபடவில்லை. இணைப்பும் துண்டிக்கப்படவில்லை.
- **பிரச்சனை:** Sahi ஒவ்வொரு trade-ஐயும் தனியாக அனுப்புவதில்லை. பல trades-ஐ சேர்த்து, வினாடிக்கு சுமார் 1–2 tick மட்டுமே அனுப்புகிறது. Volume-ல் 10.7% மட்டுமே ஒரே trade ஆக வந்தது (தேவை 50%).
- **விளைவு:** ஒரு tick-க்குள் வாங்கியதும் விற்றதும் கலந்திருக்கும். மொத்தமும் ஒரே பக்கம் எண்ணப்படுவதால் CVD நம்பகமாக இருக்காது. இரண்டு கணக்கு முறைகளும் ஒரே திசையைக் காட்டின, ஆனால் அளவு மூன்று மடங்கு வேறுபட்டது (1,08,225 / 35,555).
- **Expiry நாள் காரணமா?** அப்படித் தெரியவில்லை. ஜனவரி contract-லும் இதே அளவுதான் (10.0%).
- **முடிவு:** முன்பே எழுதிய விதிப்படி Setup 1 சோதனை தொடங்காது. வரம்புகளை மாற்றவில்லை.

09:15 alert பொய்யானது: 09:08-க்கும் 09:15-க்கும் இடையே, சந்தை திறக்கும் முன் இருந்த இடைவெளியை எண்ணிவிட்டது.

---

# Order-flow capture report — 2026-12-29

CVD below is **estimated (quote/tick-rule classified from Sahi snapshots; not real aggressor volume)**. Broker depth is not the full exchange order book.

## Answer: is this feed good enough for estimated CVD? **NO**

Pre-registered criteria (fixed 2026-12-28, before any live data), primary futures contract:

| Check | Value | Limit | Pass |
|---|---|---|---|
| session volume vs Sahi 1-min candles, absolute difference % | 0.04 | ≤ 1 | yes |
| minutes within ±5 % of the candle, % | 99.73 | ≥ 90 | yes |
| volume with Δvolume = last_trade_qty, % | 10.68 | ≥ 50 | **no** |
| volume not at the previous tick's bid/ask (tick rule or feed gap), % | 15.13 | ≤ 30 | yes |
| seconds missing 09:15–10:15 | 0.00 | ≤ 60 | yes |
| volume decreases + out-of-order, % of ticks | 0.00 | ≤ 0.1 | yes |

**Setup 1 session:** valid: 0 s missing between 09:15 and 10:15.

## Futures

### NIFTY29DEC26F (expiry 2026-12-29) — PRIMARY (rollover rule)

| Metric | Value |
|---|---|
| ticks received | 35,956 |
| first tick (IST) | 09:00:00.351 |
| volume_today on the first tick (traded before capture began) | 0 |
| volume captured (Σ positive Δvolume_today) | 33,04,730 |
| last volume_today | 33,04,730 |
| volume with Δvolume = last_trade_qty | 10.68 % |
| volume_today decreases | 0 |
| duplicate ticks (same content as the previous tick) | 6,264 |
| out-of-order ticks (last_trade_time went back) | 0 |
| ticks with no volume change | 26,710 |
| seconds without a tick, 09:15–10:15 | 0 |

Gaps between ticks (receive time): p50 742 ms, p90 952 ms, p99 959 ms, max 4,09,732 ms.

| gap ≤ | 50 ms | 100 ms | 250 ms | 500 ms | 1000 ms | 2000 ms | 5000 ms | 10000 ms | 60000 ms | > 60 s |
|---|---|---|---|---|---|---|---|---|---|---|
| ticks | 1,278 | 1,229 | 3,783 | 6,179 | 23,370 | 60 | 43 | 11 | 1 | 1 |

Per-minute volume vs the Sahi 1-minute candle (375 minutes, 09:15–15:29, first partial minute excluded): captured 33,03,560, candles 33,04,730, difference -0.04 %; exact 99.73 %, within ±1 % 99.73 %, within ±5 % 99.73 % of minutes.

| worst minute (IST) | captured | candle |
|---|---|---|
| 09:15 | 19,045 | 20,215 |
| 09:16 | 9,815 | 9,815 |
| 09:17 | 18,200 | 18,200 |
| 09:18 | 13,260 | 13,260 |
| 09:19 | 8,190 | 8,190 |

Volume classification (estimated):

| Method | at/above ask | at/below bid | between: tick rule up | between: tick rule down | after a feed gap > 5 s (left out of CVD) | no quote | not at bid/ask |
|---|---|---|---|---|---|---|---|
| previous tick's quote | 13,35,945 (40.43 %) | 14,68,935 (44.45 %) | 2,54,020 | 2,45,830 | 0 | 0 | 15.13 % |
| same tick's quote | 9,52,185 (28.81 %) | 15,63,120 (47.30 %) | 4,02,870 | 3,86,555 | 0 | 0 | 23.89 % |

Estimated CVD 09:15:00–10:14:59: previous-tick quote **1,08,225**, same-tick quote **35,555** — sign agrees. Whole day: -1,24,800 / -5,94,620.

### NIFTY25JAN27F (expiry 2027-01-25)

| Metric | Value |
|---|---|
| ticks received | 39,602 |
| first tick (IST) | 09:00:00.442 |
| volume_today on the first tick (traded before capture began) | 0 |
| volume captured (Σ positive Δvolume_today) | 44,01,475 |
| last volume_today | 44,01,475 |
| volume with Δvolume = last_trade_qty | 10.00 % |
| volume_today decreases | 0 |
| duplicate ticks (same content as the previous tick) | 7,554 |
| out-of-order ticks (last_trade_time went back) | 0 |
| ticks with no volume change | 27,161 |
| seconds without a tick, 09:15–10:15 | 0 |

Gaps between ticks (receive time): p50 605 ms, p90 929 ms, p99 957 ms, max 4,09,582 ms.

| gap ≤ | 50 ms | 100 ms | 250 ms | 500 ms | 1000 ms | 2000 ms | 5000 ms | 10000 ms | 60000 ms | > 60 s |
|---|---|---|---|---|---|---|---|---|---|---|
| ticks | 1,714 | 1,631 | 5,112 | 7,964 | 23,055 | 56 | 57 | 10 | 1 | 1 |

Per-minute volume vs the Sahi 1-minute candle (375 minutes, 09:15–15:29, first partial minute excluded): captured 43,53,895, candles 43,54,740, difference -0.02 %; exact 99.73 %, within ±1 % 99.73 %, within ±5 % 100.00 % of minutes.

| worst minute (IST) | captured | candle |
|---|---|---|
| 09:15 | 16,965 | 17,810 |
| 09:16 | 15,925 | 15,925 |
| 09:17 | 16,965 | 16,965 |
| 09:18 | 19,825 | 19,825 |
| 09:19 | 9,360 | 9,360 |

Volume classification (estimated):

| Method | at/above ask | at/below bid | between: tick rule up | between: tick rule down | after a feed gap > 5 s (left out of CVD) | no quote | not at bid/ask |
|---|---|---|---|---|---|---|---|
| previous tick's quote | 17,36,930 (39.46 %) | 20,48,540 (46.54 %) | 3,27,275 | 2,88,600 | 130 | 0 | 14.00 % |
| same tick's quote | 14,34,355 (32.59 %) | 16,75,635 (38.07 %) | 6,33,360 | 6,57,995 | 130 | 0 | 29.34 % |

Estimated CVD 09:15:00–10:14:59: previous-tick quote **27,170**, same-tick quote **80,340** — sign agrees. Whole day: -2,72,935 / -2,65,915.

## Spot, VIX, options

Spot ticks 2,53,191 (max gap 699 ms); VIX ticks 46,920 (max gap 786 ms).
Option snapshots 17,274 over 376 minutes, 52 contracts; missing bid or ask 0.65 %; median tick age at snapshot 320 ms.
- 10:15:00 snapshot taken 3 ms after the second.
- 15:15:00 snapshot taken 1 ms after the second.

## Feed events

Disconnects: 0
Alerts: 09:15:00.006 No futures ticks for 409 s during market hours.
Clock: `{"k":"event","r":1798515000555,"type":"CLOCK","checkedAt":1798515000010,"platform":"linux","ntpSynchronized":"yes","chronyOffsetMs":null,"httpDateOffsetMs":-2,"httpRoundTripMs":115}`
Rollover choice: `{"k":"event","r":1798515001375,"type":"ROLLOVER_CHOICE","rule":"contract with the higher total volume on the previous trading day; tie or unknown → front month","volumeUnknown":false,"contracts":[{"id":2026361,"symbol":"NIFTY29DEC26F","expiry":"2026-12-29","lotSize":65,"prevDay":"2026-12-28","prevDayVolume":3623685},{"id":2080305,"symbol":"NIFTY25JAN27F","expiry":"2027-01-25","lotSize":65,"prevDay":"2026-12-28","prevDayVolume":3486015}],"primaryId":2026361}`
Files: events 27, fut 27, idx 27, opt 27
