import { istDayKey, istMinutes, type BacktestSummary, type BucketStat, type SimTrade } from '@flow/shared';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Entry-time bucket: 09:15–10:00, then hourly. */
function timeBucket(ms: number): string {
  const m = istMinutes(ms);
  if (m < 600) return '09:15–10:00';
  const h = Math.floor(m / 60);
  return `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`;
}

function buckets(trades: SimTrade[], key: (t: SimTrade) => string): BucketStat[] {
  const map = new Map<string, BucketStat>();
  for (const t of trades) {
    const k = key(t);
    const b = map.get(k) ?? { key: k, trades: 0, wins: 0, netPnl: 0 };
    b.trades++; if (t.netPnl > 0) b.wins++; b.netPnl += t.netPnl;
    map.set(k, b);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function summarize(trades: SimTrade[]) {
  const wins = trades.filter(t => t.netPnl > 0);
  const losses = trades.filter(t => t.netPnl <= 0);
  const sum = (xs: SimTrade[], f: (t: SimTrade) => number) => xs.reduce((s, t) => s + f(t), 0);
  const grossWin = sum(wins, t => t.netPnl);
  const grossLoss = -sum(losses, t => t.netPnl);
  const rs = trades.map(t => t.rMultiple).filter((r): r is number => r != null);

  let equity = 0; let peak = 0; let maxDrawdown = 0; let streak = 0; let maxStreak = 0;
  const curve = [...trades].sort((a, b) => a.exitTime - b.exitTime).map(t => {
    equity += t.netPnl; peak = Math.max(peak, equity); maxDrawdown = Math.min(maxDrawdown, equity - peak);
    streak = t.netPnl <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak);
    return { time: t.exitTime, equity };
  });

  const summary: BacktestSummary = {
    trades: trades.length, wins: wins.length, losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : null,
    grossPnl: sum(trades, t => t.grossPnl), charges: sum(trades, t => t.charges), netPnl: sum(trades, t => t.netPnl),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avgWin: wins.length ? grossWin / wins.length : null,
    avgLoss: losses.length ? -grossLoss / losses.length : null,
    expectancy: trades.length ? sum(trades, t => t.netPnl) / trades.length : null,
    avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
    maxDrawdown, maxConsecutiveLosses: maxStreak
  };
  return {
    summary, trades, equity: curve,
    byDay: buckets(trades, t => istDayKey(t.entryTime)),
    byTimeOfDay: buckets(trades, t => timeBucket(t.entryTime)),
    byWeekday: buckets(trades, t => `${new Date(t.entryTime + 19_800_000).getUTCDay()}-${WEEKDAYS[new Date(t.entryTime + 19_800_000).getUTCDay()]}`),
    byMonth: buckets(trades, t => istDayKey(t.entryTime).slice(0, 7))
  };
}
