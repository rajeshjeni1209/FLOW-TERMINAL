import { useState } from 'react';
import type { InstrumentSummary } from '@flow/shared';
import { StraddlePanel } from './StraddlePanel';

const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

/** Option selling on paper: the expiry-day straddle (with wings) run by the server on live Sahi data. */
export function OptionSellingView({ instrument, notify }: { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void }) {
  const [day, setDay] = useState(today);
  return <div className="autotrade">
    <div className="os-day"><label className="dim">Log date <input type="date" value={day} max={today()} onChange={e => setDay(e.target.value || today())} /></label></div>
    <StraddlePanel instrument={instrument} notify={notify} day={day} />
    <p className="fine">Straddle: paper only, option selling. Not a profit guarantee — short options can lose much more than one stop in a fast move, and margin is not checked.</p>
  </div>;
}
