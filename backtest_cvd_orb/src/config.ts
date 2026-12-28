// Loads the dated rules (config/market_rules.json) and the Sahi trading calendar. Pure lookups after load.
import fs from 'node:fs';
import path from 'node:path';
import type { CostRates } from './rules.js';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
export const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'market_rules.json'), 'utf8'));
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const weekday = (d: string) => WD[new Date(d + 'T00:00:00Z').getUTCDay()];
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

export function lotSize(expiry: string): number {
  const row = rules.lotSize.rows.find((r: any) => expiry >= r.fromExpiry && expiry <= r.toExpiry);
  if (!row) throw new Error(`no lot size for expiry ${expiry}`);
  return row.lot;
}

/**
 * Regular trading days = Sahi NIFTY daily candles that traded (volume > 0 or high > low). Sahi also returns flat
 * zero-volume candles on some exchange holidays (seen 2022-2024), which are NOT trading days. Muhurat/short special
 * sessions listed in market_rules.json are not regular sessions either.
 */
export function loadTradingDays(): Set<string> {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sahi_nifty_1d.json'), 'utf8'));
  const nonRegular = new Set<string>(rules.nonRegularSessions.rows.map((r: any) => r.date));
  return new Set<string>(j.candles.filter((c: number[]) => c[5] > 0 || c[2] > c[3])
    .map((c: number[]) => new Date(c[0] + 19800000).toISOString().slice(0, 10)).filter((d: string) => !nonRegular.has(d)));
}

/** Nearest weekly expiry on/after `date`: the rule weekday of that week, moved back to the previous trading day if a holiday. */
export function weeklyExpiry(date: string, tradingDays: Set<string>): string {
  for (let k = 0; k < 14; k++) {
    const d = addDays(date, k);
    const row = rules.weeklyExpiry.rows.find((r: any) => d >= r.fromExpiry && d <= r.toExpiry);
    if (weekday(d) !== row.weekday) continue;
    let e = d;
    while (!tradingDays.has(e) || ['Sat', 'Sun'].includes(weekday(e))) e = addDays(e, -1);
    if (e >= date) return e;
  }
  throw new Error(`no expiry found for ${date}`);
}

function dated(table: any, date: string) {
  const row = table.rows.find((r: any) => date >= r.from && date <= r.to);
  if (!row) throw new Error(`no rate for ${date}`);
  return row;
}
/** scenario 'base' uses the primary value; 'alt' uses the second plausible value where one is recorded. */
export function costRates(date: string, scenario: 'base' | 'alt' = 'base'): CostRates {
  const txn = dated(rules.nseOptionTxnPctOfPremium, date);
  return {
    brokeragePerOrder: rules.brokeragePerOrder.value,
    sttSellPct: dated(rules.sttOptionSellPctOfPremium, date).pct,
    txnPct: scenario === 'alt' && txn.alt != null ? txn.alt : txn.pct,
    sebiPerCrore: rules.sebiFeePerCrore.value,
    stampBuyPct: rules.stampDutyBuyPct.value,
    gstPct: rules.gstPct.value,
  };
}

/** India VIX close of the last trading day BEFORE `date` (known at the open). */
export function loadVix(): (date: string) => number | null {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sahi_india_vix_1d.json'), 'utf8'));
  const rows: [string, number][] = j.candles.map((c: number[]) => [new Date(c[0] + 19800000).toISOString().slice(0, 10), c[4] / 100]);
  return (date: string) => { let v: number | null = null; for (const [d, c] of rows) { if (d >= date) break; v = c; } return v; };
}
