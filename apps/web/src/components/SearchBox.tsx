import { useEffect, useRef, useState } from 'react';
import type { InstrumentSummary } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel } from '../lib/format';

const describe = (i: InstrumentSummary) => [i.exchange, i.instrumentType, i.expiryDate, i.strikePrice ? inr(i.strikePrice) : null, i.optionType]
  .filter(Boolean).join(' · ');

/** Scrip-master search. Ctrl/⌘+K focuses, ↑/↓ move, Enter selects, Esc closes. */
export function SearchBox({ onSelect }: { onSelect: (i: InstrumentSummary) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<InstrumentSummary[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults([]); setError(null); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api<InstrumentSummary[]>(`/api/instruments?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then(rows => { setResults(rows); setActive(0); setError(null); setOpen(true); })
        .catch(e => { if (!isAbort(e)) setError((e as Error).message); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);

  const choose = (i: InstrumentSummary) => { onSelect(i); setQuery(''); setResults([]); setOpen(false); input.current?.blur(); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && results[active]) choose(results[active]);
    else if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
  };

  const showList = open && query.trim().length > 0;
  return <div className="search" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <div className="search-field">
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="m14 14 4 4" /></svg>
      <input ref={input} value={query} onChange={e => setQuery(e.target.value)} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
        placeholder="Search symbol, company or instrument ID" aria-label="Search instruments" role="combobox" aria-expanded={showList} aria-controls="search-results" />
      <kbd>Ctrl K</kbd>
    </div>
    {showList && <div className="search-results" id="search-results" role="listbox">
      {error && <div className="search-note error-text">{error}</div>}
      {!error && results.length === 0 && <div className="search-note">No match in the local scrip master.</div>}
      {results.map((i, idx) => <button key={i.id} role="option" aria-selected={idx === active} className={idx === active ? 'active' : ''}
        onMouseEnter={() => setActive(idx)} onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
        <span className="sym">{instrumentLabel(i)}</span>
        <span className="desc">{i.companyName && i.companyName !== i.symbol ? i.companyName : describe(i)}</span>
        <span className="meta">{describe(i) || i.segment} <em>#{i.id}</em></span>
      </button>)}
    </div>}
  </div>;
}
