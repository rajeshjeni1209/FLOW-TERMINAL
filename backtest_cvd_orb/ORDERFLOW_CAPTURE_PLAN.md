# ORDERFLOW_CAPTURE_PLAN — collecting NIFTY futures order flow so CVD can be tested later

Status: **built, tested and deployed on 2026-12-29.** The user's approval changed parts of this plan; where they differ, `docs/ORDERFLOW_CAPTURE.md` and
`SETUP1_PREREGISTRATION.md` win. In particular the "Completeness" check in §4 is wrong (summed differences always equal last minus first) and was replaced.
Sources: Sahi market-data reference https://docs.sahi.com/api/v1/reference/market-data/ (Markdown source `…/market-data.md`) and
the SDK streams page https://docs.sahi.com/sdk/python/streams/, both read 2026-12-27. Live observations are from this project's
earlier probes (DEVELOPMENT_STATUS.md, 2026-12-15).

## 1. Short answer

| Needed for CVD | Does the Sahi live feed give it for the NIFTY front-month future? |
|---|---|
| Trade price | **Yes**: `last_trade_price` (paise) in every tick mode |
| Trade quantity | **Yes, for the last trade only**: `last_trade_qty` (QUOTE and DEPTH modes) |
| Trade timestamp | **Yes**: `last_trade_time`, epoch ms |
| Best bid / ask | **Yes**: `best_buys` / `best_sells` (DEPTH mode), up to 5 or 20 levels per side |
| Every trade, one by one | **No, not promised.** Each tick is a *snapshot* of the instrument, not a trade print. Trades between two snapshots are only visible through the rise in `volume_today`. |
| Aggressor side (buy/sell initiated) | **No.** There is no side field. It must be inferred from price vs bid/ask. |

So Sahi can support a **classified, estimated** CVD (level B-like: trades classified against the quote). It cannot give level A (true
aggressor volume). Whether it is close to trade-by-trade is **UNVERIFIED** and must be measured (§4).

## 2. What the documentation says (quotes)

Stream semantics, *WSS /v1/stream/marketdata — Tick stream*:
> "There is nothing to reconcile on this stream. Every tick is a complete snapshot for its instrument at the currently-effective mode, so the newest one you hold is the answer and a duplicate costs nothing — no REST snapshot, no per-key merge."

> "Subscription state is **connection-local** and is not persisted across disconnects. After any reconnect (`4401`, `4408`, or otherwise) the client must re-send its `Subscribe` messages"

Fields per mode:
> "Every tick variant carries the same identity fields (`instrument_id`, `exchange_segment`, `instrument_type`, `last_trade_price`, `last_trade_time`). Higher modes add more."

> "`QuoteTick` | `QUOTE` | `last_trade_qty`, `volume_today`, `average_price`, `open_price`, `high_price`, `low_price`, `prev_close_price`, `dpr_upper`, `dpr_lower`, `yearly_high`, `yearly_low`, `prev_open_interest`, `open_interest`, `total_buy_qty`, `total_sell_qty`"

> "`DepthTick` | `DEPTH` | `QuoteTick` fields **plus** repeated `best_buys` and `best_sells`. Each `DepthLevel` array carries only price levels holding orders, up to 5 or 20 depending on the instrument's feed type (L2 vs L3) — never zero-padded."

Units:
> "Price fields (`last_trade_price`, … `DepthLevel.price`) are integer **paise**. Quantities (`last_trade_qty`, `volume_today`, … `DepthLevel.qty`, `DepthLevel.num_orders`, `total_buy_qty`, `total_sell_qty`) are integer counts. `last_trade_time` is integer epoch milliseconds."

> "`volume_today` is `0` before the first trade of the day and after the start-of-day reset, then accumulates through the session."

From the quotes endpoint (same fields as `depth_tick`):
> "`last_trade_qty` | integer | Quantity of the last trade."

> "`total_buy_qty`, `total_sell_qty` | … Total pending buy / sell quantity in the full order book, as the exchange reports it. It includes all price levels, not only the levels in `best_buys` / `best_sells`"

Limits (already in CLAUDE.md / DEVELOPMENT_STATUS.md): max 1000 instruments per connection, 5 connections per token; scope `marketdata.read`.
Observed live (2026-12-15): **5 depth levels per side** on a RELIANCE future; reconnects after close code 4408 within ~30 s.

What the docs do **not** say: how often ticks are sent, whether every exchange trade produces a tick, and whether `last_trade_qty`
on a tick is one trade or an aggregate. These are the UNVERIFIED points.

## 3. Proposed capture (after approval)

Runs inside the existing server on the Oracle VM (one app instance per Sahi key), on the existing market-data connection, with a
`marketdata.read` token only. No order, funds or account endpoints.

1. **Instrument:** each morning pick the NIFTY front-month future from the scrip master (FUTIDX, underlying NIFTY, nearest
   expiry, never hardcoded). From 3 trading days before its expiry also capture the next-month contract, so either rollover rule
   can be tested later. Subscribe both in **DEPTH** mode (a pinned instrument, like Market Flow's pins).
2. **Record per tick** (only when something changed): `recv_ms`, `instrument_id`, `last_trade_time`, `last_trade_price`,
   `last_trade_qty`, `volume_today`, `open_interest`, best bid price/qty/orders, best ask price/qty/orders, `total_buy_qty`,
   `total_sell_qty`. Store levels 2–5 as well (small) so book-imbalance ideas can be tested too.
3. **Storage:** one gzip NDJSON file per instrument per day, e.g. `data/orderflow/2027-01-05/NIFTY27JANF.ndjson.gz`, written by
   a buffered stream and flushed every few seconds (hard rule 5: batched, never blocking the event loop). Files, not SQLite,
   so the main DB does not grow. Expected size UNVERIFIED; at ~5 ticks/s × 6.25 h ≈ 110k ticks ≈ 10–15 MB raw, ~2–3 MB
   gzipped per contract-day (to be measured on day 1). A daily summary row (tick count, gaps, reconnects, Σ volume check) goes to
   a small SQLite table for monitoring.
4. **Gaps:** log every reconnect (code, time, duration) next to the data. A minute with a reconnect is flagged; the backtest must
   skip or label those minutes, never fill them.
5. **Retention / backup:** keep everything (a year is roughly 0.5–1 GB gzipped); copy to the laptop weekly with the existing
   deploy/SSH tooling.

## 4. Verification before any CVD test

The first full session decides which data level we really have:
- **Completeness:** Σ(Δ`volume_today` between consecutive ticks) must equal the final `volume_today` (no lost volume), and
  must match the Sahi 1-minute candle volume for the same contract.
- **Trade granularity:** share of ticks where Δ`volume_today` = `last_trade_qty`. Near 100 % → ticks are close to one trade
  each (level B). Much lower → ticks bundle several trades, and CVD must be labelled a coarser estimate.
- **Quote timing:** check that `best_buys`/`best_sells` on a tick are the book *after* the trade (needed for the classification).

## 5. How CVD would be computed later (labelled "estimated")

For each tick with Δv = Δ`volume_today` > 0: compare `last_trade_price` with the bid/ask of the **previous** tick. At or above
the ask → buy volume; at or below the bid → sell volume; strictly between → tick rule (up-tick buy, down-tick sell, unchanged =
previous side). CVD = Σ(buy − sell) from 09:15. It is always labelled **"estimated (quote/tick classified from Sahi snapshots)"**,
never "real aggressor volume", and broker depth is not the full exchange order book (hard rule 4).

Setups 1 and 4 could then be tested forward, on captured days only, after at least ~100 trades' worth of sessions exist
(roughly 6+ months for Setup 4, ~5 months for Setup 1).

## 6. Cost

₹0. It uses the existing Sahi connection and the Oracle Always Free VM's disk. No paid service.
