import { useEffect, useMemo, useRef, useState } from 'react';
import type { CandleFlow } from '@flow/shared';
import { compactQty, inr, istTime } from '../lib/format';
import { Segmented } from './ui';

const SHOW = ['Sell × Buy', 'Delta', 'Volume'] as const;
const ROWS = ['Auto', '×1', '×2', '×5', '×10', '×20', '×50'] as const;
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const MAX_AUTO_ROWS = 60, COL_W = 96, ROW_H = 18, MAX_CANDLES = 40;

type Cell = { price: number; buy: number; sell: number; volume: number };

/**
 * Footprint (cluster) chart: every candle split into price rows with the ESTIMATED sell × buy volume traded there.
 * Green = buyers dominated the row, red = sellers, amber = the candle's highest-volume row (POC). Built live from quotes:
 * the volume between two quotes sits at the last traded price, so rows are approximate — an estimate, not exchange trade data.
 */
export function Footprint({ candles, tickSize }: { candles: CandleFlow[]; tickSize: number | null }) {
  const [show, setShow] = useState<typeof SHOW[number]>('Sell × Buy');
  const [rows, setRows] = useState<typeof ROWS[number]>('Auto');
  const scroller = useRef<HTMLDivElement>(null);
  const list = useMemo(() => candles.slice(-MAX_CANDLES), [candles]);

  const model = useMemo(() => {
    if (!list.length) return null;
    const tick = tickSize && tickSize > 0 ? tickSize : 5;          // paise; 0.05 when the scrip master has no tick size
    const hi = Math.max(...list.map(c => c.high)), lo = Math.min(...list.map(c => c.low));
    let mult = rows === 'Auto' ? 1 : Number(rows.slice(1));
    if (rows === 'Auto') mult = STEPS.find(m => (hi - lo) / (tick * m) + 1 <= MAX_AUTO_ROWS) ?? STEPS.at(-1)!;
    const size = tick * mult;
    const top = Math.floor(hi / size) * size, bottom = Math.floor(lo / size) * size;
    const n = Math.round((top - bottom) / size) + 1;
    const cols = list.map(c => {
      const cells = new Map<number, Cell>();
      for (const l of c.levels) {
        const k = Math.floor(l.price / size) * size;
        const x = cells.get(k) ?? { price: k, buy: 0, sell: 0, volume: 0 };
        x.buy += l.buy; x.sell += l.sell; x.volume += l.volume; cells.set(k, x);
      }
      const poc = [...cells.values()].reduce<Cell | null>((a, b) => (!a || b.volume > a.volume ? b : a), null);
      return { c, cells, poc: poc?.volume ? poc.price : null, from: Math.floor(c.low / size) * size, to: Math.floor(c.high / size) * size };
    });
    return { size, mult, top, n, cols };
  }, [list, tickSize, rows]);

  // Keep the newest candle in view as candles arrive.
  const count = list.length;
  useEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth; }, [count]);

  if (!model) return null;
  const { size, mult, top, n, cols } = model;
  const last = list.at(-1)!.close, lastRow = Math.floor(last / size) * size;
  const label = (x: Cell) => show === 'Delta' ? `${x.buy - x.sell > 0 ? '+' : ''}${compactQty(x.buy - x.sell)}` : show === 'Volume' ? compactQty(x.volume) : `${compactQty(x.sell)} × ${compactQty(x.buy)}`;
  const shade = (x: Cell, poc: boolean) => {
    if (poc) return 'var(--fp-poc)';
    if (!x.volume) return 'transparent';
    const r = (x.buy - x.sell) / x.volume;
    const strength = Math.round(18 + Math.abs(r) * 62);
    return `color-mix(in srgb, ${r >= 0 ? 'var(--up)' : 'var(--down)'} ${strength}%, transparent)`;
  };

  return <div className="fp">
    <div className="fp-bar">
      <Segmented label="Show" options={SHOW} value={show} onChange={setShow} />
      <Segmented label="Row size" options={ROWS} value={rows} onChange={setRows} />
      <span className="dim">Row = {inr(size)}{rows === 'Auto' ? ` (auto ×${mult} tick)` : ''} · last {list.length} candles</span>
    </div>
    <div className="fp-scroll" ref={scroller}>
      <div className="fp-body" style={{ width: cols.length * COL_W + 76, height: n * ROW_H + 40 }}>
        {cols.map(({ c, cells, poc, from, to }, i) => {
          const up = c.close >= c.open;
          const bodyTop = (top - Math.floor(Math.max(c.open, c.close) / size) * size) / size, bodyEnd = (top - Math.floor(Math.min(c.open, c.close) / size) * size) / size;
          const rowsOf: number[] = []; for (let p = to; p >= from; p -= size) rowsOf.push(p);
          return <div key={c.time} className="fp-col" style={{ left: i * COL_W, width: COL_W - 6 }}>
            <i className={`fp-body-line ${up ? 'up' : 'down'}`} style={{ top: bodyTop * ROW_H, height: (bodyEnd - bodyTop + 1) * ROW_H }} />
            {rowsOf.map(p => {
              const x = cells.get(p) ?? { price: p, buy: 0, sell: 0, volume: 0 };
              return <div key={p} className={`fp-cell ${poc === p ? 'poc' : ''}`} style={{ top: (top - p) / size * ROW_H, background: shade(x, poc === p) }}
                title={`${inr(p)}${size > (tickSize ?? 0) ? ` – ${inr(p + size)}` : ''} · sell ${x.sell} · buy ${x.buy} · volume ${x.volume} (ESTIMATED)`}>{x.volume ? label(x) : ''}</div>;
            })}
            <div className="fp-foot" style={{ top: n * ROW_H + 4 }}>
              <span>{istTime(c.time).slice(0, 5)}</span>
              <span className={c.delta >= 0 ? 'up' : 'down'}>Δ {c.delta >= 0 ? '+' : ''}{compactQty(c.delta)}</span>
            </div>
          </div>;
        })}
        <div className="fp-axis" style={{ left: cols.length * COL_W }}>
          {Array.from({ length: n }, (_, r) => top - r * size).map(p =>
            <span key={p} className={p === lastRow ? 'last' : ''} style={{ top: (top - p) / size * ROW_H }}>{p === lastRow ? inr(last) : inr(p)}</span>)}
        </div>
      </div>
    </div>
  </div>;
}
