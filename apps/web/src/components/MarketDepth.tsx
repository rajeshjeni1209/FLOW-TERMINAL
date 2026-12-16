import type { DepthLevel, LiveTick, OrderFlowSnapshot, StreamMode } from '@flow/shared';
import { compactQty, inr, qty } from '../lib/format';
import { Badge, Empty, Panel, Stat } from './ui';

/** Index of the level with the largest quantity on a side (the biggest visible order), or −1. */
const biggest = (levels: DepthLevel[]) => levels.reduce((k, l, i) => (k < 0 || l.qty > levels[k].qty ? i : k), -1);

function Side({ levels, side, max }: { levels: DepthLevel[]; side: 'bid' | 'ask'; max: number }) {
  const big = biggest(levels);
  return <div className={`ladder ladder-${side}`}>
    {levels.map((l, i) => <div className={`ladder-row${i === big && l.qty > 0 ? ' big' : ''}`} title={i === big ? 'Largest quantity on this side (broker snapshot)' : undefined} key={i} style={{ ['--w' as string]: `${max ? (l.qty / max) * 100 : 0}%` }}>
      <span className="o">{l.numOrders || ''}</span><span className="q">{qty(l.qty)}</span><span className="p">{inr(l.price)}</span>
    </div>)}
  </div>;
}

export function DepthPanel({ tick, mode, onDepthMode }: { tick: LiveTick | undefined; mode: StreamMode; onDepthMode: () => void }) {
  const bids = tick?.quote?.bestBuys ?? [];
  const asks = tick?.quote?.bestSells ?? [];
  const max = Math.max(0, ...bids.map(l => l.qty), ...asks.map(l => l.qty));
  const spread = bids[0] && asks[0] ? asks[0].price - bids[0].price : null;
  return <Panel title="Market depth" badge={<Badge title="Levels supplied by the broker feed — not the full exchange order book">Broker snapshot</Badge>}>
    {bids.length || asks.length ? <>
      <div className="ladder-head"><span>Orders</span><span>Bid qty</span><span>Bid</span><span>Ask</span><span>Ask qty</span><span>Orders</span></div>
      <div className="ladder-grid"><Side levels={bids} side="bid" max={max} /><Side levels={asks} side="ask" max={max} /></div>
      <div className="ladder-foot"><span>{bids.length}/{asks.length} levels</span><span>Spread {inr(spread)}</span></div>
      {(() => { const b = bids[biggest(bids)], a = asks[biggest(asks)]; if (!b || !a) return null;
        const heavier = b.qty === a.qty ? 'balanced' : b.qty > a.qty ? 'bid side' : 'ask side';
        return <div className="ladder-foot"><span>Biggest bid {qty(b.qty)} @ {inr(b.price)}</span><span>Biggest ask {qty(a.qty)} @ {inr(a.price)}</span><span>Larger: <b className={heavier === 'bid side' ? 'up' : heavier === 'ask side' ? 'down' : ''}>{heavier}</b></span></div>; })()}
      <p className="fine">Visible levels only — orders can be withdrawn before they trade.</p>
    </> : <Empty action={mode !== 'DEPTH' ? <button onClick={onDepthMode}>Switch stream to DEPTH</button> : undefined}>
      {mode === 'DEPTH' ? 'Waiting for a depth tick…' : 'Depth needs the DEPTH stream mode.'}
    </Empty>}
  </Panel>;
}

export function OrderFlowPanel({ snapshot, mode }: { snapshot: OrderFlowSnapshot | undefined; mode: StreamMode }) {
  if (!snapshot) return <Panel title="Order flow"><Empty>{mode === 'LTP' ? 'Order flow needs QUOTE or DEPTH stream mode.' : 'Waiting for quote ticks…'}</Empty></Panel>;
  const imb = snapshot.bidAskImbalance;
  const bidShare = imb == null ? 50 : ((imb + 1) / 2) * 100;
  return <Panel title="Order flow" badge={snapshot.stale ? <Badge kind="warn">Stale</Badge> : undefined}>
    <div className="imbalance" aria-label={`Bid share ${bidShare.toFixed(0)}%`}>
      <div className="imbalance-bar"><i style={{ width: `${bidShare}%` }} /></div>
      <div className="imbalance-legend"><span className="up">Bid {qty(snapshot.bidQty)}</span><b>{imb == null ? '—' : `${imb >= 0 ? '+' : ''}${(imb * 100).toFixed(1)}%`}</b><span className="down">{qty(snapshot.askQty)} Ask</span></div>
    </div>
    <div className="stat-grid">
      <Stat label="Est. CVD" value={<>{qty(snapshot.estimatedCvd)} <Badge kind="info" title="Tick-rule estimate from quote volume deltas; not exchange trade-side data">EST</Badge></>} tone={snapshot.estimatedCvd > 0 ? 'up' : snapshot.estimatedCvd < 0 ? 'down' : undefined} />
      <Stat label="Volume" value={compactQty(snapshot.totalVolumeToday)} />
      <Stat label="Top bid qty" value={qty(snapshot.topBidQty)} />
      <Stat label="Top ask qty" value={qty(snapshot.topAskQty)} />
      <Stat label="Last trade qty" value={qty(snapshot.lastTradeQty)} />
      <Stat label="Footprint" value={<span className="dim">Unavailable</span>} />
    </div>
    <p className="fine">CVD is estimated with the tick rule. Footprint needs an exchange trade-by-price feed, which this provider does not supply.</p>
  </Panel>;
}
