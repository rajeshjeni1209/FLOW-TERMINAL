import { storedTheme, switchTheme } from '../lib/theme';
import type { ReactNode } from 'react';
import type { GatewayStatus } from '@flow/shared';
import type { ServerLink } from '../hooks/useGateway';
import { signOut } from '../lib/auth';
import { istTime } from '../lib/format';
import { marketSession } from '../lib/market';

export const VIEWS = ['Market Flow', 'Chart', 'Order Flow', 'Heatmap', 'Options', 'Strategy', 'Auto Trade', 'Option Selling', 'Live Paper', 'Replay Practice', 'Test Results'] as const;
export type View = typeof VIEWS[number];

/** Small glyph per tab (text, no icon font). */
const GLYPH: Record<View, string> = { 'Market Flow': '≋', Chart: '◩', 'Order Flow': '⇅', Heatmap: '▦', Options: '⊞', Strategy: '◇', 'Auto Trade': '⚙', 'Option Selling': '⇵', 'Live Paper': '●', 'Replay Practice': '↺', 'Test Results': '✓' };
const GROUPS: { label: string; views: View[] }[] = [
  { label: 'Market', views: ['Market Flow', 'Chart', 'Order Flow', 'Heatmap', 'Options'] },
  { label: 'Research', views: ['Strategy', 'Test Results'] },
  { label: 'Paper trading', views: ['Auto Trade', 'Option Selling', 'Live Paper', 'Replay Practice'] }
];

function Dot({ state, label, title }: { state: 'ok' | 'warn' | 'bad'; label: string; title: string }) {
  return <span className={`dot dot-${state}`} title={title}><i />{label}</span>;
}

/** Left-hand navigation: brand on top, every view as a vertical tab (Alt+1…9). */
export function SideNav({ view, onView }: { view: View; onView: (v: View) => void }) {
  return <aside className="sidenav">
    <div className="brand"><img className="brand-mark" src="/brand/mark-192.png" alt="" aria-hidden="true" />
      <span className="brand-name"><strong>RJ Support</strong><small>TRADER</small></span></div>
    <nav className="views" aria-label="Views">
      {GROUPS.map(g => <div className="views-group" key={g.label}>
        <span className="views-label">{g.label}</span>
        {g.views.map(v => <button key={v} className={v === view ? 'on' : ''} aria-current={v === view ? 'page' : undefined} onClick={() => onView(v)}
          data-glyph={GLYPH[v]} title={VIEWS.indexOf(v) < 9 ? `Alt+${VIEWS.indexOf(v) + 1}` : undefined}>{v}</button>)}
      </div>)}
    </nav>
  </aside>;
}

export function TopBar({ search, link, status, now }: { search: ReactNode; link: ServerLink; status: GatewayStatus | null; now: number }) {
  const session = marketSession(now);
  const dark = storedTheme() === 'dark';
  const feed = !status ? 'bad' : status.connected ? 'ok' : status.subscribedInstrumentIds.length ? 'warn' : 'bad';
  return <header className="topbar">
    {search}
    <div className="health">
      <Dot state={link === 'open' ? 'ok' : link === 'connecting' ? 'warn' : 'bad'} label="Server" title={`Local server: ${link}`} />
      <Dot state={feed} label="Feed" title={status?.connected ? 'Sahi tick stream connected' : 'Sahi tick stream disconnected'} />
      <Dot state={status?.authenticated ? 'ok' : 'bad'} label="Auth" title={status?.authenticated ? 'Sahi token valid' : 'Not authenticated with Sahi'} />
      <span className={`session ${session.open ? 'open' : ''}`} title="09:15–15:30 IST, Mon–Fri. Exchange holidays are not checked.">{session.label}</span>
      <span className="clock"><b>{istTime(now)}</b> IST</span>
      <button className="theme-toggle icon-btn" title={dark ? 'Light theme' : 'Dark theme'} aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        onClick={() => switchTheme(dark ? 'light' : 'dark')}>{dark ? '☀' : '☾'}</button>
      <button className="signout" title="Sign out" onClick={() => void signOut()}>Sign out</button>
    </div>
  </header>;
}
