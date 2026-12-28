# backtest_cvd_orb

Reproducible backtest of four NIFTY intraday setups: first-hour CVD, ORB60, ORB15 and ORB60 + CVD.
This is a backtest only. It makes no broker order calls. Raw data is read in place and never changed.

| File | What it is |
|---|---|
| `DATA_REPORT.md` | Step 1: what data exists, its quality, and which setups can be tested |
| `REPORT.md` | Steps 2–6: verdicts, results per period, baselines, robustness, costs, excluded dates |
| `ORDERFLOW_CAPTURE_PLAN.md` | Plan, not yet built: capture Sahi NIFTY futures ticks so CVD can be tested later |
| `config/market_rules.json` | Dated lot sizes, expiry weekday, STT, exchange charges and fees, each with its source |
| `data/` | Sahi read-only fetches: NIFTY 1m (from 2024-08-16), NIFTY daily and India VIX daily (from 2021) |
| `out/` | `raw_trades.json`, `trades_*.csv`, `equity_*.svg`, `inspection.json` |

```
# Step 1: inspect the data (read-only)
npx tsx backtest_cvd_orb/src/inspect.ts apps/server/data/external/dhan-github-nifty-sensex-1min/data-v1 [sahi5m.json]
npx tsx backtest_cvd_orb/src/inspect-summary.ts

# Refresh the Sahi data. Run this on the server; it calls only GET /v1/marketdata/candles,
# and the token comes from the SAHI_TOKEN env var (marketdata.read). It is never printed.
SAHI_TOKEN=... node backtest_cvd_orb/src/fetch-sahi.mjs backtest_cvd_orb/data

# Steps 2-5
npx tsx backtest_cvd_orb/src/run.ts apps/server/data/external/dhan-github-nifty-sensex-1min/data-v1
npx tsx backtest_cvd_orb/src/report.ts

# Tests and type-check
npx vitest run --root backtest_cvd_orb
npx tsc -p backtest_cvd_orb/tsconfig.json
```

This folder is not an npm workspace. It uses `tsx` and `vitest` from the root `node_modules`.
