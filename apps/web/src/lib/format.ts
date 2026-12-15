const IST = 'Asia/Kolkata';
const price2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateTimeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

const DASH = '—';
const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/** Paise → "1,23,456.78" (Indian grouping). */
export const inr = (paise: number | null | undefined) => (ok(paise) ? price2.format(paise / 100) : DASH);
export const qty = (v: number | null | undefined) => (ok(v) ? integer.format(v) : DASH);
export const compactQty = (v: number | null | undefined) => (ok(v) ? compact.format(v) : DASH);
export const pct = (ratio: number | null | undefined, digits = 2) => (ok(ratio) ? `${ratio >= 0 ? '+' : ''}${(ratio * 100).toFixed(digits)}%` : DASH);
export const signedInr = (paise: number | null | undefined) => (ok(paise) ? `${paise >= 0 ? '+' : '−'}${price2.format(Math.abs(paise) / 100)}` : DASH);
export const istTime = (ms: number | null | undefined) => (ok(ms) ? timeFmt.format(ms) : DASH);
export const istDateTime = (ms: number | null | undefined) => (ok(ms) ? dateTimeFmt.format(ms) : DASH);

/** CSS tone for a signed value. */
export const tone = (v: number | null | undefined) => (!ok(v) || v === 0 ? 'flat' : v > 0 ? 'up' : 'down');

export const instrumentLabel = (i: { symbol: string | null; companyName: string | null; id: number }) => i.symbol ?? i.companyName ?? `#${i.id}`;
