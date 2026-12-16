import type { LevelBar, PracticeContract, PracticeTradeInput } from '@flow/shared';

/*
 * Pure helpers for practice (paper) trading on a replayed day. Prices in paise, minutes = IST minute of the day.
 * Fill rule (no look-ahead, same as the research): a click at replay minute m — decided on what was visible at the
 * close of minute m — fills at the OPEN of the first recorded minute after m, with adverse slippage.
 */

export const PRACTICE_SLIPPAGE = 0.005;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** 5-minute candles (aligned to 09:15) from per-minute index prices; only complete windows of 5 recorded minutes. */
export function fiveMinuteBars(spot: [number, number][], dayStartMs: number): LevelBar[] {
  const by = new Map<number, number[]>();
  for (const [m, p] of spot) { const b = 555 + Math.floor((m - 555) / 5) * 5; (by.get(b) ?? by.set(b, []).get(b)!).push(p); }
  return [...by].filter(([, v]) => v.length === 5).sort((a, b) => a[0] - b[0])
    .map(([b, v]) => ({ timestamp: dayStartMs + b * 60_000, open: v[0], high: Math.max(...v), low: Math.min(...v), close: v[4] }));
}

export interface Fill { entryMinute: number; entryPrice: number; exitMinute: number; exitPrice: number }

/** Entry at the next recorded open after `entryClick`, exit at the next recorded open after `exitClick` (or the last close). */
export function practiceFill(contract: PracticeContract, entryClick: number, exitClick: number, slippage = PRACTICE_SLIPPAGE): Fill | { error: string } {
  if (exitClick < entryClick) return { error: 'Exit must not be before entry' };
  const bars = contract.bars;
  const e = bars.find(b => b[0] > entryClick);
  if (!e || !(e[1] > 0)) return { error: 'No recorded price for this option after the entry minute' };
  const x = bars.find(b => b[0] > exitClick && b[0] >= e[0]);
  const last = bars[bars.length - 1];
  const exitMinute = x ? x[0] : last[0], exitRaw = x ? x[1] : last[2];
  return { entryMinute: e[0], entryPrice: Math.round(e[1] * (1 + slippage)), exitMinute, exitPrice: Math.round(exitRaw * (1 - slippage)) };
}

/** Rules broken at entry — informational (the trade is still recorded): window, daily count, size. */
export function practiceFlags(input: Pick<PracticeTradeInput, 'entryClick' | 'lots'>, tradesAlreadyToday: number, window = { start: '09:30', end: '11:00', maxPerDay: 2 }, maxLots = 2): string[] {
  const flags: string[] = [];
  if (input.entryClick < hhmm(window.start) || input.entryClick > hhmm(window.end)) flags.push(`Outside ${window.start}–${window.end}`);
  if (tradesAlreadyToday >= window.maxPerDay) flags.push(`Trade #${tradesAlreadyToday + 1} — over ${window.maxPerDay} per day`);
  if (input.lots > maxLots) flags.push(`${input.lots} lots — over ${maxLots}`);
  return flags;
}

/** Strike step of a contract list (smallest positive gap), or null. */
export function strikeStep(strikes: number[]): number | null {
  const s = [...new Set(strikes)].sort((a, b) => a - b); const d = s.slice(1).map((k, i) => k - s[i]).filter(x => x > 0);
  return d.length ? Math.min(...d) : null;
}
