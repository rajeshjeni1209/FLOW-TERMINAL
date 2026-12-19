import { useMemo, useState } from 'react';
import { BIG_PICTURE, GLOSSARY, METHOD, NEXT_STEPS, OWN_RECORD, STRADDLE_YEARS, TESTS, VERDICT_LABEL, type Verdict } from '../lib/research';
import { Badge, Panel } from './ui';

const KIND: Record<Verdict, 'up' | 'warn' | 'down' | 'neutral'> = { WORKS: 'up', WEAK: 'warn', FAILED: 'down', VOID: 'neutral' };
const FILTERS = ['All', 'WORKS', 'WEAK', 'FAILED', 'VOID'] as const;

/**
 * Every research test run so far, explained in plain words (static content from lib/research.ts).
 * Read-only page: no data is fetched and nothing here can trade.
 */
export function ResearchView() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('All');
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(f => [f, f === 'All' ? TESTS.length : TESTS.filter(t => t.verdict === f).length])), []);
  const shown = TESTS.filter(t => filter === 'All' || t.verdict === filter);

  return <div className="rs-page">
    <Panel title="What we tested — every result on one page" badge={<Badge kind="info">Research · no trading</Badge>}>
      <p className="rs-lead">Since 15-12-2026 we have tested ideas on real past data with real costs. This page shows what worked, what failed and why, in plain words.
        Each test has a one-line <b>"Simple-aa"</b> summary.</p>
      <div className="rs-big">
        {BIG_PICTURE.map(b => <div key={b.label} className={`rs-card ${b.tone}`}>
          <span className="rs-card-label">{b.label}</span>
          <span className="rs-card-value">{b.value}</span>
          <span className="rs-card-note">{b.note}</span>
        </div>)}
      </div>
      <p className="rs-takeaway"><b>Short story:</b> buying options with chart rules did not beat costs in any honest test. Selling the ATM straddle <b>only on expiry day</b>, with a stop on each leg,
        is the only idea that made money in every year on both NIFTY and SENSEX. It is now being tested in PAPER with live prices — that is the real exam.</p>
    </Panel>

    <Panel title="How to read the numbers">
      <dl className="rs-gloss">{GLOSSARY.map(g => <div key={g.term}><dt>{g.term}</dt><dd>{g.plain}</dd></div>)}</dl>
    </Panel>

    <Panel title="The one that works: expiry-day short straddle" badge={<Badge kind="up">In PAPER now</Badge>}>
      <div className="rs-two">
        <div>
          <h4 className="lv-sub">How it works</h4>
          <ol className="rs-steps">
            <li>Only on the instrument's <b>expiry day</b> (NIFTY: Tuesday, SENSEX: Thursday — real dates from the scrip master).</li>
            <li>At <b>09:20</b> sell the ATM CE and the ATM PE (same strike). Option time value melts fastest on expiry day — that melting is the profit.</li>
            <li>Each leg has its own <b>30 % stop</b>: if a leg's price rises 30 %, buy only that leg back.</li>
            <li>Whatever is left is closed at <b>15:15</b>. Nothing is held overnight.</li>
            <li><b>Hedged version (paper default):</b> also buy a CE 8 strikes above and a PE 8 strikes below. When a leg stops, sell its wing too.</li>
          </ol>
          <h4 className="lv-sub">Example (SENSEX, 1 lot = 20 qty, rough)</h4>
          <p className="rs-text">ATM 84,000: sell CE ₹200 + PE ₹210 → credit ₹8,200. Stops: CE ₹260, PE ₹273.</p>
          <div className="table-scroll rs-scroll"><table className="grid-table rs-table"><thead><tr><th>Day type</th><th>What happens</th><th className="num">Result</th></tr></thead><tbody>
            <tr><td>Quiet / range</td><td>Both legs melt</td><td className="num up">+₹3k … +₹15k</td></tr>
            <tr><td>Trend one way</td><td>One leg stops (−₹1.2k), the other goes to ~0</td><td className="num up">Profit</td></tr>
            <tr><td>Whipsaw</td><td>Both legs stop</td><td className="num down">−₹2.5k … −₹3.5k</td></tr>
            <tr><td>Gap / spike</td><td>Stop fills far beyond the level</td><td className="num down">−₹7k or worse</td></tr>
          </tbody></table></div>
        </div>
        <div>
          <h4 className="lv-sub">Profit factor by year (1 lot, after costs)</h4>
          <div className="table-scroll rs-scroll"><table className="grid-table rs-table"><thead><tr><th>Year</th><th className="num">NIFTY</th><th className="num">NIFTY ±8</th><th className="num">SENSEX</th><th className="num">SENSEX ±8</th></tr></thead>
            <tbody>{STRADDLE_YEARS.map(y => <tr key={y.year}><td>{y.year}</td><td className="num">{y.nifty}</td><td className="num">{y.niftyHedged}</td><td className="num">{y.sensex}</td><td className="num">{y.sensexHedged}</td></tr>)}</tbody></table></div>
          <p className="fine">SENSEX weekly options data starts in 2023. Every number above 1.00 = a profitable year.</p>
          <h4 className="lv-sub">Unhedged vs hedged (±8 wings)</h4>
          <div className="table-scroll rs-scroll"><table className="grid-table rs-table"><thead><tr><th></th><th className="num">Per trade</th><th className="num">Max DD</th><th className="num">Capital / lot*</th></tr></thead><tbody>
            <tr><td>SENSEX unhedged</td><td className="num">₹921</td><td className="num">₹18.0k</td><td className="num">₹3 – 3.5 L</td></tr>
            <tr><td>SENSEX ±8</td><td className="num">₹546</td><td className="num">₹18.4k</td><td className="num">₹1 – 1.5 L</td></tr>
            <tr><td>NIFTY unhedged</td><td className="num">₹639</td><td className="num">₹12.9k</td><td className="num">₹3 – 3.5 L</td></tr>
            <tr><td>NIFTY ±8</td><td className="num">₹408</td><td className="num">₹15.4k</td><td className="num">₹1 – 1.5 L</td></tr>
          </tbody></table></div>
          <p className="fine">*Margin + a loss buffer. Margin is a rough estimate (UNVERIFIED) — check the broker's margin calculator. NIFTY and SENSEX expire on different days,
            so one capital can serve both. ~50 expiries a year per index.</p>
        </div>
      </div>
      <h4 className="lv-sub">Risks you must know</h4>
      <ul className="rs-list">
        <li><b>Unhedged = no loss limit.</b> A big gap (news, policy) can jump past the stop. The study never saw one inside a minute, but it can happen.</li>
        <li>The study used minute open/close only, so stops are checked on minute closes; real stop orders can slip more.</li>
        <li>Expiry days in the study were estimated; the paper engine uses the real dates.</li>
        <li>All of this data has now been looked at. Only fresh PAPER results count from here.</li>
      </ul>
    </Panel>

    <Panel title="Every test, one by one" badge={<Badge>{TESTS.length}</Badge>}
      actions={<div className="segmented" role="group" aria-label="Filter by result">{FILTERS.map(f =>
        <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'All' ? 'All' : VERDICT_LABEL[f]} ({counts[f]})</button>)}</div>}>
      <div className="rs-tests">
        {shown.map(t => <details key={t.title} className={`rs-test ${t.verdict.toLowerCase()}`}>
          <summary>
            <span className="rs-date">{t.date}</span>
            <Badge kind={KIND[t.verdict]}>{VERDICT_LABEL[t.verdict]}</Badge>
            <span className="rs-title">{t.title}</span>
            <span className="rs-simple">Simple-aa: {t.simple}</span>
          </summary>
          <div className="rs-body">
            <p><b>What we tested:</b> {t.what}</p>
            <p><b>Result:</b></p>
            <ul className="rs-list">{t.result.map(r => <li key={r}>{r}</li>)}</ul>
            <p><b>What it means:</b> {t.meaning}</p>
          </div>
        </details>)}
      </div>
      <p className="fine">Click a row to open it. Numbers are copied from DEVELOPMENT_STATUS.md, the project's research log.</p>
    </Panel>

    <div className="rs-two">
      <Panel title="Your own trading">
        <p className="rs-text"><b>{OWN_RECORD.title}</b></p>
        <p className="rs-simple-block">Simple-aa: {OWN_RECORD.simple}</p>
        <ul className="rs-list">{OWN_RECORD.facts.map(f => <li key={f}>{f}</li>)}</ul>
      </Panel>
      <Panel title="How every test is done">
        <ul className="rs-list">{METHOD.map(m => <li key={m}>{m}</li>)}</ul>
      </Panel>
    </div>

    <Panel title="What happens next">
      <ol className="rs-steps">{NEXT_STEPS.map(n => <li key={n}>{n}</li>)}</ol>
      <p className="fine">Signals and backtests are analysis, not a promise of profit. Nothing on this page places or can place an order.</p>
    </Panel>
  </div>;
}
