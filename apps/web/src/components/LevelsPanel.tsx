import type { LevelSignal, LevelsResponse, PriceLevel } from '@flow/shared';
import { inr, istDateTime, istTime } from '../lib/format';
import { levelName } from '../lib/levels';
import { Badge, Empty, Panel } from './ui';

const KIND_TITLE: Record<string, string> = {
  PDH: 'Previous day high', PDL: 'Previous day low', PDC: 'Previous day close', ORH: 'Opening range high (09:15–09:30)',
  ORL: 'Opening range low (09:15–09:30)', P: 'Floor pivot', R1: 'Pivot R1', S1: 'Pivot S1', R2: 'Pivot R2', S2: 'Pivot S2', ROUND: 'Round number (10 × strike step)',
  ZONE: 'Price-action zone: swing highs/lows of earlier sessions at this price (15-minute and daily)'
};

function distance(level: PriceLevel, last: number | null) {
  if (last == null) return '—';
  const d = level.price - last;
  return `${d >= 0 ? '+' : '−'}${inr(Math.abs(d))} (${(Math.abs(d) / last * 100).toFixed(2)}%)`;
}

function SignalRow({ s }: { s: LevelSignal }) {
  const status = !s.inWindow ? 'outside 09:30–11:00' : s.overLimit ? `#${s.seq} — over your daily limit` : `#${s.seq} of the day`;
  const cls = !s.inWindow || s.overLimit ? 'sig dim' : `sig ${s.side === 'BULLISH' ? 'up' : 'down'}`;
  return <li className={cls}>
    <span className="sig-time">{istTime(s.time).slice(0, 5)}</span>
    <span className="sig-side">{s.side === 'BULLISH' ? '▲ CE side' : '▼ PE side'}</span>
    <span>{s.type === 'BREAKOUT' ? 'Breakout' : 'Rejection'} {s.level} {inr(s.levelPrice)}</span>
    <span className="sig-status">{status}</span>
  </li>;
}

/** Support / resistance and level events for the selected instrument. Analytical context only — never an order. */
export function LevelsPanel({ levels, lastPrice, error }: { levels: LevelsResponse | null; lastPrice: number | null; error: string | null }) {
  if (error) return <Panel title="Levels & signals"><Empty>{error}</Empty></Panel>;
  if (!levels) return <Panel title="Levels & signals"><Empty>Loading levels…</Empty></Panel>;
  const sorted = [...levels.levels].sort((a, b) => b.price - a.price);
  // Nearest support / resistance: swing zones first (real price-action levels), any level when there is no zone on that side.
  const zones = levels.levels.filter(l => l.kind === 'ZONE');
  const pool = (pick: (l: PriceLevel) => boolean) => { const z = zones.filter(pick); return z.length ? z : levels.levels.filter(pick); };
  const above = lastPrice == null ? [] : pool(l => l.price > lastPrice);
  const below = lastPrice == null ? [] : pool(l => l.price < lastPrice);
  const resistance = above[0] ?? null, support = below.at(-1) ?? null;
  const signals = [...levels.signals].reverse();
  return <Panel title="Levels & signals"
    badge={levels.fresh ? <Badge kind="info" title="Closed 5-minute candles of today">Live session</Badge> : <Badge kind="warn" title={levels.warnings.join(' ')}>No new signals</Badge>}>
    {!levels.levels.length ? <Empty>{levels.warnings.join(' ') || 'No levels.'}</Empty> : <>
      <div className="lv-near">
        <div className="lv-near-item down"><small>Nearest resistance</small><b>{resistance ? `${levelName(resistance, lastPrice)} ${inr(resistance.price)}` : '—'}</b><span>{resistance ? distance(resistance, lastPrice) : ''}</span></div>
        <div className="lv-near-item up"><small>Nearest support</small><b>{support ? `${levelName(support, lastPrice)} ${inr(support.price)}` : '—'}</b><span>{support ? distance(support, lastPrice) : ''}</span></div>
      </div>
      <table className="lv-table">
        <tbody>{sorted.map(l => <tr key={`${l.kind}${l.price}`} className={`${lastPrice != null && l.price > lastPrice ? 'res' : 'sup'}${l.kind === 'ZONE' ? ' zone' : ''}`}
          title={l.zone ? `${l.label}: ${inr(l.zone.low)}–${inr(l.zone.high)}, last swing ${istDateTime(l.zone.lastTouch)}` : KIND_TITLE[l.kind]}>
          <td>{levelName(l, lastPrice)}</td><td className="num">{inr(l.price)}</td><td className="num dim">{distance(l, lastPrice)}</td>
        </tr>)}</tbody>
      </table>
      <h4 className="lv-sub">Signals today {levels.tradeDate ? <span className="dim">({levels.tradeDate})</span> : null}</h4>
      {signals.length ? <ul className="sig-list">{signals.map(s => <SignalRow key={`${s.candleTime}${s.level}`} s={s} />)}</ul> : <p className="dim">No breakout or rejection at a level yet.</p>}
    </>}
    <p className="fine">S ×n / R ×n = support / resistance zone where earlier sessions made n swing highs/lows (15-minute + daily, D = includes a daily swing); known at the open, today is not used. Tested on 547 days (SENSEX, NIFTY 2024-10 → 2026-12): zones held on the first touch 67–69 % of the time — the same as random levels at the same distance (68 %), so a zone alone is not an edge. Analytical events on closed 5-minute candles — not orders and not a guarantee. Backtest (2025 H2 / 2026): these events alone lost money for option buying (PF 0.67–0.79); use them with your own judgement. Your limits: {levels.window.maxPerDay} trades, {levels.window.start}–{levels.window.end}.</p>
  </Panel>;
}
