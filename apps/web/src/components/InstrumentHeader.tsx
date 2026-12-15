import { STREAM_MODES, type InstrumentSummary, type LiveTick, type StreamMode } from '@flow/shared';
import { compactQty, inr, istTime, pct, signedInr, tone } from '../lib/format';
import { Badge, Segmented, Stat } from './ui';

export function InstrumentHeader({ instrument, tick, stale, mode, onMode }: { instrument: InstrumentSummary; tick: LiveTick | undefined; stale: boolean; mode: StreamMode; onMode: (m: StreamMode) => void }) {
  const q = tick?.quote;
  const prev = q?.prevClosePrice || null;
  const change = tick && prev ? tick.lastTradePricePaise - prev : null;
  const meta = [instrument.exchange, instrument.segment, instrument.instrumentType, instrument.expiryDate && `Exp ${instrument.expiryDate}`,
    instrument.strikePrice ? `Strike ${inr(instrument.strikePrice)}` : null, instrument.optionType, instrument.lotSize && `Lot ${instrument.lotSize}`].filter(Boolean);

  return <section className="quote-head">
    <div className="quote-id">
      <div className="quote-title">
        <h1>{instrument.symbol ?? instrument.companyName ?? `#${instrument.id}`}</h1>
        {stale
          ? <Badge kind="warn" title="No live tick in the last 15 s. Signals and paper fills are disabled.">{tick ? 'STALE' : 'WAITING'} · signals off</Badge>
          : <Badge kind="up" title="Live tick received within 15 s">LIVE</Badge>}
      </div>
      <p>{instrument.companyName && instrument.companyName !== instrument.symbol && <>{instrument.companyName} · </>}{meta.join(' · ')} · <span className="dim">#{instrument.id}</span></p>
    </div>
    <div className="quote-price">
      <strong className={tone(change)}>{tick ? inr(tick.lastTradePricePaise) : '—'}</strong>
      <span className={tone(change)}>{signedInr(change)} ({pct(change != null && prev ? change / prev : null)})</span>
      <small>{tick?.lastTradeTime ? `Last trade ${istTime(tick.lastTradeTime)} IST` : tick ? `Received ${istTime(tick.receivedAt)} IST` : "No data yet"}</small>
    </div>
    <div className="quote-stats">
      <Stat label="Open" value={inr(q?.openPrice)} />
      <Stat label="High" value={inr(q?.highPrice)} />
      <Stat label="Low" value={inr(q?.lowPrice)} />
      <Stat label="Prev close" value={inr(prev)} />
      <Stat label="ATP" value={q?.averagePrice ? inr(q.averagePrice) : "—"} />
      <Stat label="Volume" value={compactQty(q?.volumeToday)} />
      {q?.openInterest != null && <Stat label="OI" value={compactQty(q.openInterest)} tone={tone(q.prevOpenInterest != null ? q.openInterest - q.prevOpenInterest : null)} />}
    </div>
    <div className="quote-mode">
      <span>Stream</span>
      <Segmented label="Stream mode" options={STREAM_MODES} value={mode} onChange={onMode} />
    </div>
  </section>;
}
