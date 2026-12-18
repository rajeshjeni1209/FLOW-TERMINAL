# NIFTY & SENSEX options, 1-minute candles (Nov 2021 - Nov 2026)

1-minute option candles for NIFTY and SENSEX collected through the DhanHQ Data API ("expired options data" and live capture), shared for free to help other students and researchers backtest. Collected by a student for personal research.

**No warranty. Not financial advice. Data may contain gaps and errors; verify before relying on it.** The underlying prices originate from NSE/BSE; this repo makes no claim over exchange data. If you are the rights holder and want something removed, open an issue and it will be taken down.

## Where is the data?
Files are in this repo's **Releases** (too big for git): see the `data-v1` release. Check files against `SHA256SUMS.txt`.

| Asset | What it holds |
|---|---|
| `dhan_rolling_2021..2026.tar` | one gzip-JSON per index per day (`NIFTY_YYYY-MM-DD.json.gz`, `SENSEX_...`) with "rolling" ATM-relative series |
| `dhan_rolling_alt_M1.tar` | alternate rolling series, file names contain `M1` (Jul-Nov 2025) |
| `dhan_live_expiry_contracts.tar` | per-contract candles for named strikes of one expiry (`live/`, `live_partial/`, `rolling_fwd/`), Nov 2026 |

## Format
`rolling/<INDEX>_<date>.json.gz` -> `{index, from, to, series: {ATM_CALL, ATM_PUT, ATM+1_CALL, ATM-1_PUT, ... : {open, high, low, close, volume, iv, oi, strike, spot, timestamp}}}`; each field is a list with one value per minute (about 750 per day). Timestamps are in the file; check the first rows in `load_example.py`.
`live/*.json.gz` -> `{index, expiry, from, to, contracts: {"NIFTY-Nov2026-17350-CE": {strike, type, data: {open, high, low, close, volume, timestamp, open_interest}}}}`.

```
python load_example.py rolling/NIFTY_2023-03-02.json.gz
```

## Known limits
- Some days/minutes are missing; a few downloads failed (not included).
- Prices are as served by Dhan, not independently verified against the exchange.
- Not adjusted or cleaned.

Code: MIT. Data: provided as-is, see note above.

