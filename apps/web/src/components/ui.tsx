import type { ReactNode } from 'react';

export function Panel({ title, badge, actions, className = '', children }: { title?: ReactNode; badge?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`panel ${className}`}>
    {(title || actions) && <header className="panel-head">
      <h3>{title}{badge}</h3>
      {actions && <div className="panel-actions">{actions}</div>}
    </header>}
    <div className="panel-body">{children}</div>
  </section>;
}

export function Badge({ kind = 'neutral', title, children }: { kind?: 'neutral' | 'up' | 'down' | 'warn' | 'info'; title?: string; children: ReactNode }) {
  return <span className={`badge badge-${kind}`} title={title}>{children}</span>;
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) {
  return <div className="stat"><span>{label}</span><b className={tone}>{value}</b></div>;
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="empty"><p>{children}</p>{action}</div>;
}

export function Segmented<T extends string>({ options, value, onChange, disabled, label }: { options: readonly T[]; value: T; onChange: (v: T) => void; disabled?: (v: T) => boolean; label: string }) {
  return <div className="segmented" role="radiogroup" aria-label={label}>
    {options.map(o => <button key={o} type="button" role="radio" aria-checked={o === value} className={o === value ? 'on' : ''}
      disabled={disabled?.(o)} onClick={() => onChange(o)}>{o}</button>)}
  </div>;
}

export function Spinner() { return <span className="spinner" aria-label="Loading" />; }
