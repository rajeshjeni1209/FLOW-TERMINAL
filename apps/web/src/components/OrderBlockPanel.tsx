import type { OrderBlockResponse, OrderBlockZone } from '@flow/shared';
import { inr, istDateTime } from '../lib/format';
import { Badge, Panel } from './ui';

const SIZE_RANK = { '1h': 0, '15m': 1, '5m': 2 } as const;

/** Active (not broken) order blocks, nearest to the current price first. Read-only — no trade instructions. */
export function OrderBlockPanel({ structure, lastPrice, error }: { structure: OrderBlockResponse | null; lastPrice: number | null; error: string | null }) {
  const active = (structure?.zones ?? []).filter(z => z.state !== 'BROKEN');
  const distance = (z: OrderBlockZone) => (lastPrice == null ? 0 : lastPrice > z.top ? lastPrice - z.top : lastPrice < z.bottom ? z.bottom - lastPrice : 0);
  const rows = [...active].sort((a, b) => distance(a) - distance(b) || SIZE_RANK[a.size] - SIZE_RANK[b.size]).slice(0, 8);
  const broken = (structure?.zones ?? []).length - active.length;
  return <Panel title="Order blocks" badge={<span className="panel-sub">{structure?.sizes.length ? structure.sizes.join(' · ') : '5m · 15m · 1h'}</span>}>
    {error ? <p className="error-text">{error}</p>
      : !structure ? <p className="dim">Loading…</p>
      : structure.note ? <p className="dim">{structure.note}</p>
      : !rows.length ? <p className="dim">No fresh or tested order blocks in the loaded history{broken ? ` (${broken} broken)` : ''}.</p>
      : <table className="grid-table ob-table">
        <thead><tr><th>TF</th><th>Zone</th><th>State</th><th>Confirmed</th></tr></thead>
        <tbody>{rows.map(z => <tr key={z.id} title={`${z.side === 'BULLISH' ? 'Bullish' : 'Bearish'} order block · BOS of swing ${inr(z.swingPrice)} · move ${z.moveAtr.toFixed(1)}× ATR`}>
          <td>{z.size}</td>
          <td className={`num ${z.side === 'BULLISH' ? 'up' : 'down'}`} aria-label={`${z.side === 'BULLISH' ? 'Bullish' : 'Bearish'} ${inr(z.bottom)} to ${inr(z.top)}`}>{z.side === 'BULLISH' ? '▲' : '▼'} {inr(z.bottom)}–{inr(z.top)}</td>
          <td><Badge kind={z.state === 'FRESH' ? 'info' : 'warn'}>{z.state === 'FRESH' ? 'Fresh' : 'Tested'}</Badge></td>
          <td className="num">{istDateTime(z.confirmedAt)}</td>
        </tr>)}</tbody>
      </table>}
    <p className="fine">Zone = last opposite candle before a break of structure (close beyond a confirmed 3-candle swing) with a move ≥ 1.5× ATR(14). Appears only after the break candle closes; never redrawn. {broken > 0 && `${broken} broken zone(s) hidden — use “Broken zones” on the chart.`}</p>
  </Panel>;
}
