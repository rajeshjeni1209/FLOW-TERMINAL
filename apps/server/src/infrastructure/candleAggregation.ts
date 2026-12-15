import { istTimeOnDay } from '@flow/shared';

const MINUTE = 60_000;

/**
 * Builds N-minute candles from real 1-minute rows ([ts, o, h, l, c, v(, oi)], ts = open time). Windows are aligned
 * to 09:15 IST like exchange charts; the session's last window may be shorter (375 minutes is not a multiple of N).
 * A window is emitted only when every expected minute is present — nothing is filled in or extrapolated —
 * except the newest window when `includePartial` is set (a forming candle, as on a live chart).
 */
export function aggregateMinutes(rows: number[][], minutes: number, includePartial = false): number[][] {
  const sorted = rows.filter(r => Array.isArray(r) && r.length >= 6).sort((a, b) => a[0] - b[0]);
  const groups = new Map<number, number[][]>();
  for (const r of sorted) {
    const sessionStart = istTimeOnDay(r[0], '09:15');
    const start = sessionStart + Math.floor((r[0] - sessionStart) / (minutes * MINUTE)) * minutes * MINUTE;
    const list = groups.get(start) ?? [];
    if (!list.some(x => x[0] === r[0])) list.push(r);
    groups.set(start, list);
  }
  const starts = [...groups.keys()].sort((a, b) => a - b);
  const out: number[][] = [];
  for (const start of starts) {
    const list = groups.get(start)!;
    const sessionEnd = istTimeOnDay(start, '15:30');
    const expected = Math.max(1, Math.min(minutes, Math.round((sessionEnd - start) / MINUTE)));
    const complete = list.length >= expected;
    if (!complete && !(includePartial && start === starts.at(-1))) continue;
    const row = [start, list[0][1], Math.max(...list.map(x => x[2])), Math.min(...list.map(x => x[3])), list.at(-1)![4], list.reduce((s, x) => s + x[5], 0)];
    const oi = list.at(-1)![6];
    out.push(oi == null ? row : [...row, oi]);
  }
  return out;
}
