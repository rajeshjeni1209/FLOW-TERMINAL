import type { ReactNode } from 'react';
import type { GatewayStatus } from '@flow/shared';
import type { ServerLink } from '../hooks/useGateway';
import { istTime } from '../lib/format';
import { marketSession } from '../lib/market';

export const VIEWS = ['Market Flow', 'Chart', 'Heatmap', 'Options', 'Strategy', 'Paper'] as const;
export type View = typeof VIEWS[number];

function Dot({ state, label, title }: { state: 'ok' | 'warn' | 'bad'; label: string; title: string }) {
  return <span className={`dot dot-${state}`} title={title}><i />{label}</span>;
}

export function TopBar({ view, onView, search, link, status, now }: { view: View; onView: (v: View) => void; search: ReactNode; link: ServerLink; status: GatewayStatus | null; now: number }) {
  const session = marketSession(now);
  const feed = !status ? 'bad' : status.connected ? 'ok' : status.subscribedInstrumentIds.length ? 'warn' : 'bad';
  return <header className="topbar">
    <div className="brand"><img className="brand-mark" src="/logo.svg" alt="" aria-hidden="true" /><strong>RJ</strong><small>TERMINAL</small></div>
    <nav className="tabs" aria-label="Views">
      {VIEWS.map((v, i) => <button key={v} className={v === view ? 'on' : ''} aria-current={v === view ? 'page' : undefined} onClick={() => onView(v)} title={`Alt+${i + 1}`}>{v}</button>)}
    </nav>
    {search}
    <div className="health">
      <Dot state={link === 'open' ? 'ok' : link === 'connecting' ? 'warn' : 'bad'} label="Server" title={`Local server: ${link}`} />
      <Dot state={feed} label="Feed" title={status?.connected ? 'Sahi tick stream connected' : 'Sahi tick stream disconnected'} />
      <Dot state={status?.authenticated ? 'ok' : 'bad'} label="Auth" title={status?.authenticated ? 'Sahi token valid' : 'Not authenticated with Sahi'} />
      <span className={`session ${session.open ? 'open' : ''}`} title="09:15–15:30 IST, Mon–Fri. Exchange holidays are not checked.">{session.label}</span>
      <span className="clock"><b>{istTime(now)}</b> IST</span>
    </div>
  </header>;
}
