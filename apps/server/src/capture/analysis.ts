import fs from 'node:fs';
import path from 'node:path';
import { istTimeOnDay } from '@flow/shared';
import { Classifier, GAP_UNCLASSIFIED_MS, type SideVolumes } from './classify.js';
import { dayFiles, readNdjsonGz } from './writer.js';

/*
 * Feed-quality analysis of one captured day (ORDERFLOW plan §3, as changed by the user on 2026-12-28).
 * All CVD here is ESTIMATED: trades are classified from Sahi tick snapshots against the best bid/ask, never real aggressor data.
 * Broker depth is not the full exchange order book.
 */

export const CVD_LABEL = 'estimated (quote/tick-rule classified from Sahi snapshots; not real aggressor volume)';

/**
 * Pre-registered criteria for "is this feed good enough for estimated CVD?" — fixed on 2026-12-28, before any live data.
 * All must hold on the primary futures contract for the answer to be YES.
 */
export const FEED_CRITERIA = {
  /** |Σ captured Δvolume − Σ Sahi 1-minute candle volume| ÷ candle volume, over the compared minutes. */
  maxSessionVolumeDiffPct: 1,
  /** Share of compared minutes whose captured volume is within ±5 % of the candle's. */
  minMinutesWithin5PctShare: 90,
  /** Share of volume in ticks where Δvolume = last_trade_qty (ticks close to one trade each). */
  minSingleTradeVolumePct: 50,
  /** Share of volume not at the previous tick's bid or ask (tick rule, no quote, or traded during a feed gap). */
  maxTickRuleVolumePct: 30,
  /** Seconds with no futures tick between 09:15:00 and 10:14:59 (also the Setup 1 INVALID rule). */
  maxFirstHourMissingSec: 60,
  /** volume_today decreases + out-of-order last_trade_time, as a share of ticks. */
  maxAnomalyTickPct: 0.1
} as const;

type Book = [number, number, number][] | null;
interface FutRec { s: number; r: number; id: number; t: number | null; p: number; q: number | null; v: number | null; oi: number | null; b: Book; a: Book }

const top = (book: Book) => (book && book.length ? book[0][0] : null);
const sameContent = (x: FutRec, y: FutRec) => {
  const { s: _s1, r: _r1, ...a } = x as FutRec & Record<string, unknown>;
  const { s: _s2, r: _r2, ...b } = y as FutRec & Record<string, unknown>;
  return JSON.stringify(a) === JSON.stringify(b);
};

/** Streaming per-contract accumulator (memory: one previous tick, per-minute volumes, the gap list). */
export class ContractAnalyzer {
  ticks = 0;
  firstTick: { r: number; t: number | null; v: number | null } | null = null;
  lastTick: { r: number; v: number | null } | null = null;
  volume = 0;
  singleTradeVolume = 0;
  decreases = 0; duplicates = 0; outOfOrder = 0; zeroDeltaTicks = 0;
  gapsMs: number[] = [];
  minuteVolume = new Map<number, number>();
  prevQuote = new Classifier();
  sameQuote = new Classifier();
  firstHourSeconds = new Set<number>();
  private prev: FutRec | null = null;

  constructor(readonly id: number, private firstHourFrom: number, private firstHourTo: number) {}

  add(rec: FutRec): void {
    this.ticks++;
    if (!this.firstTick) this.firstTick = { r: rec.r, t: rec.t, v: rec.v };
    this.lastTick = { r: rec.r, v: rec.v };
    if (rec.r >= this.firstHourFrom && rec.r < this.firstHourTo) this.firstHourSeconds.add(Math.floor(rec.r / 1000));
    const prev = this.prev;
    this.prev = rec;
    if (!prev) { this.prevQuote.seed(rec.p); this.sameQuote.seed(rec.p); return; }
    this.gapsMs.push(rec.r - prev.r);
    if (sameContent(prev, rec)) this.duplicates++;
    if (rec.t != null && prev.t != null && rec.t < prev.t) this.outOfOrder++;
    if (rec.v == null || prev.v == null) return;
    if (rec.v < prev.v) { this.decreases++; return; }
    const dv = rec.v - prev.v;
    if (dv === 0) { this.zeroDeltaTicks++; return; }
    this.volume += dv;
    if (rec.q === dv) this.singleTradeVolume += dv;
    const tradeAt = rec.t ?? rec.r;
    const minute = Math.floor(tradeAt / 60_000) * 60_000;
    this.minuteVolume.set(minute, (this.minuteVolume.get(minute) ?? 0) + dv);
    if (rec.r - prev.r > GAP_UNCLASSIFIED_MS) { this.prevQuote.addGap(dv, rec.p); this.sameQuote.addGap(dv, rec.p); return; }
    const firstHour = tradeAt >= this.firstHourFrom && tradeAt < this.firstHourTo;
    this.prevQuote.add(dv, rec.p, top(prev.b), top(prev.a), firstHour);
    this.sameQuote.add(dv, rec.p, top(rec.b), top(rec.a), firstHour);
  }
}

const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
const quantile = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] : null);
const GAP_BUCKETS_MS = [50, 100, 250, 500, 1000, 2000, 5000, 10_000, 60_000];

export interface MinuteCompare {
  minutes: number; capturedVolume: number; candleVolume: number; diffPct: number | null;
  within1PctShare: number | null; within5PctShare: number | null; exactShare: number | null;
  worst: { minute: number; captured: number; candle: number }[];
}

export function compareMinutes(captured: Map<number, number>, candles: number[][], from: number, to: number, skipMinute: number | null): MinuteCompare {
  const rows = candles.filter(c => Array.isArray(c) && c.length >= 6 && c[0] >= from && c[0] < to && c[0] !== skipMinute);
  let cap = 0, can = 0, w1 = 0, w5 = 0, exact = 0;
  const diffs: { minute: number; captured: number; candle: number }[] = [];
  for (const c of rows) {
    const got = captured.get(c[0]) ?? 0, want = Number(c[5]);
    cap += got; can += want;
    const d = Math.abs(got - want);
    if (d === 0) exact++;
    if (want > 0 ? d / want <= 0.01 : d === 0) w1++;
    if (want > 0 ? d / want <= 0.05 : d === 0) w5++;
    diffs.push({ minute: c[0], captured: got, candle: want });
  }
  diffs.sort((x, y) => Math.abs(y.captured - y.candle) - Math.abs(x.captured - x.candle));
  const n = rows.length;
  return {
    minutes: n, capturedVolume: cap, candleVolume: can, diffPct: can > 0 ? ((cap - can) / can) * 100 : null,
    within1PctShare: n ? (w1 / n) * 100 : null, within5PctShare: n ? (w5 / n) * 100 : null, exactShare: n ? (exact / n) * 100 : null,
    worst: diffs.slice(0, 5)
  };
}

type SideReport = SideVolumes & { tickRulePct: number | null; atAskPct: number | null; atBidPct: number | null };
export interface ContractReport {
  id: number; symbol: string | null; expiry: string | null; primary: boolean; ticks: number;
  firstTickAt: number | null; volumeTodayAtFirstTick: number | null; lastVolumeToday: number | null; capturedVolume: number;
  gaps: { p50: number | null; p90: number | null; p99: number | null; max: number | null; buckets: { leMs: number | null; count: number }[] };
  singleTradeVolumePct: number | null;
  classification: { prevQuote: SideReport; sameQuote: SideReport };
  cvd: { label: string; firstHourPrevQuote: number; firstHourSameQuote: number; dayPrevQuote: number; daySameQuote: number; firstHourSignDiffers: boolean };
  anomalies: { volumeDecreases: number; duplicates: number; outOfOrder: number; zeroDeltaTicks: number; anomalyTickPct: number | null };
  firstHourMissingSec: number;
  minutes: MinuteCompare | null;
}

export interface DayAnalysis {
  day: string; generatedAt: number; simulated: boolean; files: Record<string, number>; truncatedFiles: string[];
  rollover: unknown; clock: unknown[]; alerts: unknown[]; disconnects: { at: number; code: unknown; reconnectAt: number | null }[];
  contracts: ContractReport[];
  spot: { ticks: number; maxGapMs: number | null }; vix: { ticks: number; maxGapMs: number | null };
  options: { snapshots: number; minutes: number; contracts: number; missingQuoteShare: number | null; medianAgeMs: number | null; followedStrike: unknown; exactSnapshots: { label: string; at: number; lateMs: number }[] };
  setup1: { primaryId: number | null; firstHourMissingSec: number | null; valid: boolean | null; reason: string };
  feed: { answer: 'YES' | 'NO' | 'NOT ENOUGH DATA'; checks: { name: string; value: number | null; limit: string; pass: boolean | null }[] };
}

const sideReport = (s: SideVolumes) => {
  const total = s.atAsk + s.atBid + s.tickRuleUp + s.tickRuleDown + s.unclassified + s.gap;
  return { ...s, tickRulePct: pct(s.tickRuleUp + s.tickRuleDown + s.unclassified + s.gap, total), atAskPct: pct(s.atAsk, total), atBidPct: pct(s.atBid, total) };
};

/** Reads one day folder of capture files and computes every §3 metric. `candles(id)` returns Sahi 1-minute candles for that day. */
export async function analyzeDay(dayDir: string, opts: { candles?: (id: number) => Promise<number[][]>; simulated?: boolean } = {}): Promise<DayAnalysis> {
  const day = path.basename(dayDir);
  const at = (hhmm: string) => istTimeOnDay(Date.parse(`${day}T06:00:00Z`), hhmm);
  const from = at('09:15'), firstHourTo = at('10:15'), close = at('15:30');
  const truncatedFiles: string[] = [];
  const files: Record<string, number> = {};
  const read = async (kind: string, fn: (r: any) => void) => {
    const list = dayFiles(dayDir, kind);
    files[kind] = list.length;
    for (const f of list) { const res = await readNdjsonGz(f, fn); if (res.truncated || res.badLines) truncatedFiles.push(path.basename(f)); }
  };

  const events: any[] = [];
  await read('events', r => events.push(r));
  const roll = events.find(e => e.type === 'ROLLOVER_CHOICE');
  const meta = new Map<number, { symbol: string | null; expiry: string | null }>((roll?.contracts ?? []).map((c: any) => [c.id, { symbol: c.symbol, expiry: c.expiry }]));
  const primaryId: number | null = roll?.primaryId ?? null;
  const start = events.find(e => e.type === 'START');

  const analyzers = new Map<number, ContractAnalyzer>();
  await read('fut', (r: FutRec) => {
    let a = analyzers.get(r.id);
    if (!a) { a = new ContractAnalyzer(r.id, from, firstHourTo); analyzers.set(r.id, a); }
    a.add(r);
  });

  const idx = new Map<number, { ticks: number; last: number | null; maxGap: number }>();
  await read('idx', r => {
    const s = idx.get(r.id) ?? { ticks: 0, last: null, maxGap: 0 };
    s.ticks++;
    if (s.last != null) s.maxGap = Math.max(s.maxGap, r.r - s.last);
    s.last = r.r;
    idx.set(r.id, s);
  });

  let snaps = 0, missingQuote = 0;
  const ages: number[] = [], minutesSeen = new Set<number>(), contractsSeen = new Set<number>(), exact: { label: string; at: number; lateMs: number }[] = [];
  await read('opt', r => {
    if (r.k === 'spot') { if (r.label !== 'minute') exact.push({ label: r.label, at: r.at, lateMs: r.at - r.slot }); return; }
    snaps++; minutesSeen.add(r.slot); contractsSeen.add(r.id);
    if (r.bp == null || r.ap == null) missingQuote++;
    if (r.ageMs != null) ages.push(r.ageMs);
  });
  ages.sort((a, b) => a - b);

  const disconnects: DayAnalysis['disconnects'] = [];
  for (const e of events) {
    if (e.type === 'WS_DISCONNECTED') disconnects.push({ at: e.r, code: e.code, reconnectAt: null });
    if (e.type === 'WS_CONNECTED') { const open = disconnects.find(d => d.reconnectAt == null); if (open) open.reconnectAt = e.r; }
  }

  const contracts: ContractReport[] = [];
  for (const a of analyzers.values()) {
    const gaps = [...a.gapsMs].sort((x, y) => x - y);
    const buckets = GAP_BUCKETS_MS.map((le, i) => ({ leMs: le as number | null, count: gaps.filter(g => g <= le && (i === 0 || g > GAP_BUCKETS_MS[i - 1])).length }));
    buckets.push({ leMs: null, count: gaps.filter(g => g > GAP_BUCKETS_MS.at(-1)!).length });
    let minutes: MinuteCompare | null = null;
    if (opts.candles) {
      const rows = await opts.candles(a.id).catch(() => null);
      const firstMinute = a.firstTick ? Math.floor((a.firstTick.t ?? a.firstTick.r) / 60_000) * 60_000 : null;
      // The first captured minute is partial when capture began mid-minute; it is excluded from the comparison.
      if (rows) minutes = compareMinutes(a.minuteVolume, rows, from, close, firstMinute != null && firstMinute >= from ? firstMinute : null);
    }
    const p = sideReport(a.prevQuote.sides), s = sideReport(a.sameQuote.sides);
    const fhSign = (x: number) => Math.sign(x);
    contracts.push({
      id: a.id, symbol: meta.get(a.id)?.symbol ?? null, expiry: meta.get(a.id)?.expiry ?? null, primary: a.id === primaryId, ticks: a.ticks,
      firstTickAt: a.firstTick?.r ?? null, volumeTodayAtFirstTick: a.firstTick?.v ?? null, lastVolumeToday: a.lastTick?.v ?? null, capturedVolume: a.volume,
      gaps: { p50: quantile(gaps, 0.5), p90: quantile(gaps, 0.9), p99: quantile(gaps, 0.99), max: gaps.at(-1) ?? null, buckets },
      singleTradeVolumePct: pct(a.singleTradeVolume, a.volume),
      classification: { prevQuote: p, sameQuote: s },
      cvd: { label: CVD_LABEL, firstHourPrevQuote: a.prevQuote.cvdFirstHour, firstHourSameQuote: a.sameQuote.cvdFirstHour, dayPrevQuote: a.prevQuote.cvdDay, daySameQuote: a.sameQuote.cvdDay,
        firstHourSignDiffers: fhSign(a.prevQuote.cvdFirstHour) !== fhSign(a.sameQuote.cvdFirstHour) },
      anomalies: { volumeDecreases: a.decreases, duplicates: a.duplicates, outOfOrder: a.outOfOrder, zeroDeltaTicks: a.zeroDeltaTicks, anomalyTickPct: pct(a.decreases + a.outOfOrder, a.ticks) },
      firstHourMissingSec: 3600 - a.firstHourSeconds.size,
      minutes
    });
  }
  contracts.sort((x, y) => Number(y.primary) - Number(x.primary));

  const primary = contracts.find(c => c.primary) ?? null;
  const startedLate = start ? start.r > from : true;
  const setup1 = !primary
    ? { primaryId, firstHourMissingSec: null, valid: null, reason: 'no primary futures contract captured' }
    : primary.firstHourMissingSec > FEED_CRITERIA.maxFirstHourMissingSec
      ? { primaryId, firstHourMissingSec: primary.firstHourMissingSec, valid: false, reason: `INVALID: ${primary.firstHourMissingSec} s without futures ticks between 09:15 and 10:15 (limit ${FEED_CRITERIA.maxFirstHourMissingSec} s)${startedLate ? '; capture started after 09:15' : ''}` }
      : { primaryId, firstHourMissingSec: primary.firstHourMissingSec, valid: true, reason: `valid: ${primary.firstHourMissingSec} s missing between 09:15 and 10:15` };

  const checks: DayAnalysis['feed']['checks'] = [];
  if (primary) {
    const m = primary.minutes;
    const add = (name: string, value: number | null, limit: string, ok: (v: number) => boolean) => checks.push({ name, value, limit, pass: value == null ? null : ok(value) });
    add('session volume vs Sahi 1-min candles, absolute difference %', m?.diffPct == null ? null : Math.abs(m.diffPct), `≤ ${FEED_CRITERIA.maxSessionVolumeDiffPct}`, v => v <= FEED_CRITERIA.maxSessionVolumeDiffPct);
    add('minutes within ±5 % of the candle, %', m?.within5PctShare ?? null, `≥ ${FEED_CRITERIA.minMinutesWithin5PctShare}`, v => v >= FEED_CRITERIA.minMinutesWithin5PctShare);
    add('volume with Δvolume = last_trade_qty, %', primary.singleTradeVolumePct, `≥ ${FEED_CRITERIA.minSingleTradeVolumePct}`, v => v >= FEED_CRITERIA.minSingleTradeVolumePct);
    add('volume not at the previous tick\'s bid/ask (tick rule or feed gap), %', primary.classification.prevQuote.tickRulePct, `≤ ${FEED_CRITERIA.maxTickRuleVolumePct}`, v => v <= FEED_CRITERIA.maxTickRuleVolumePct);
    add('seconds missing 09:15–10:15', primary.firstHourMissingSec, `≤ ${FEED_CRITERIA.maxFirstHourMissingSec}`, v => v <= FEED_CRITERIA.maxFirstHourMissingSec);
    add('volume decreases + out-of-order, % of ticks', primary.anomalies.anomalyTickPct, `≤ ${FEED_CRITERIA.maxAnomalyTickPct}`, v => v <= FEED_CRITERIA.maxAnomalyTickPct);
  }
  const answer: DayAnalysis['feed']['answer'] = !checks.length || checks.some(c => c.pass == null) ? 'NOT ENOUGH DATA' : checks.every(c => c.pass) ? 'YES' : 'NO';
  const spotId = start?.underlyingId, vixId = start?.vixId;

  return {
    day, generatedAt: Date.now(), simulated: !!opts.simulated || start?.source === 'SIMULATED', files, truncatedFiles,
    rollover: roll ?? null, clock: events.filter(e => e.type === 'CLOCK'), alerts: events.filter(e => e.type === 'ALERT'), disconnects,
    contracts,
    spot: { ticks: idx.get(spotId)?.ticks ?? 0, maxGapMs: idx.get(spotId)?.maxGap ?? null },
    vix: { ticks: idx.get(vixId)?.ticks ?? 0, maxGapMs: idx.get(vixId)?.maxGap ?? null },
    options: { snapshots: snaps, minutes: minutesSeen.size, contracts: contractsSeen.size, missingQuoteShare: snaps ? (missingQuote / snaps) * 100 : null,
      medianAgeMs: quantile(ages, 0.5), followedStrike: events.find(e => e.type === 'FOLLOW_STRIKE') ?? null, exactSnapshots: exact },
    setup1,
    feed: { answer, checks }
  };
}

const n0 = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString('en-IN'));
const n2 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));
const ist = (ms: number | null | undefined) => (ms == null ? '—' : new Date(ms + 5.5 * 3600_000).toISOString().slice(11, 23));

/** Markdown report for one day (CAPTURE_DAY1.md uses this for the first live session). */
export function renderDayReport(a: DayAnalysis): string {
  const L: string[] = [];
  const sim = a.simulated ? ' — SIMULATED TICKS, NOT MARKET DATA' : '';
  L.push(`# Order-flow capture report — ${a.day}${sim}`, '');
  if (a.simulated) L.push('> **SIMULATED.** Every tick in this report was generated by `capture:simulate` to test the code path. None of it is market data, and no conclusion about the Sahi feed can be drawn from it.', '');
  L.push(`CVD below is **${CVD_LABEL}**. Broker depth is not the full exchange order book.`, '');
  L.push(`## Answer: is this feed good enough for estimated CVD? **${a.feed.answer}**`, '');
  L.push('Pre-registered criteria (fixed 2026-12-28, before any live data), primary futures contract:', '', '| Check | Value | Limit | Pass |', '|---|---|---|---|');
  for (const c of a.feed.checks) L.push(`| ${c.name} | ${n2(c.value)} | ${c.limit} | ${c.pass == null ? 'no data' : c.pass ? 'yes' : '**no**'} |`);
  L.push('', `**Setup 1 session:** ${a.setup1.reason}.`, '');

  L.push('## Futures', '');
  for (const c of a.contracts) {
    L.push(`### ${c.symbol ?? '#' + c.id} (expiry ${c.expiry ?? '?'})${c.primary ? ' — PRIMARY (rollover rule)' : ''}`, '');
    L.push('| Metric | Value |', '|---|---|');
    L.push(`| ticks received | ${n0(c.ticks)} |`);
    L.push(`| first tick (IST) | ${ist(c.firstTickAt)} |`);
    L.push(`| volume_today on the first tick (traded before capture began) | ${n0(c.volumeTodayAtFirstTick)} |`);
    L.push(`| volume captured (Σ positive Δvolume_today) | ${n0(c.capturedVolume)} |`);
    L.push(`| last volume_today | ${n0(c.lastVolumeToday)} |`);
    L.push(`| volume with Δvolume = last_trade_qty | ${n2(c.singleTradeVolumePct)} % |`);
    L.push(`| volume_today decreases | ${n0(c.anomalies.volumeDecreases)} |`);
    L.push(`| duplicate ticks (same content as the previous tick) | ${n0(c.anomalies.duplicates)} |`);
    L.push(`| out-of-order ticks (last_trade_time went back) | ${n0(c.anomalies.outOfOrder)} |`);
    L.push(`| ticks with no volume change | ${n0(c.anomalies.zeroDeltaTicks)} |`);
    L.push(`| seconds without a tick, 09:15–10:15 | ${n0(c.firstHourMissingSec)} |`);
    L.push('', `Gaps between ticks (receive time): p50 ${n0(c.gaps.p50)} ms, p90 ${n0(c.gaps.p90)} ms, p99 ${n0(c.gaps.p99)} ms, max ${n0(c.gaps.max)} ms.`, '');
    L.push('| gap ≤ | ' + c.gaps.buckets.map(b => (b.leMs == null ? '> 60 s' : `${b.leMs} ms`)).join(' | ') + ' |', '|---|' + c.gaps.buckets.map(() => '---').join('|') + '|',
      '| ticks | ' + c.gaps.buckets.map(b => n0(b.count)).join(' | ') + ' |', '');
    if (c.minutes) {
      const m = c.minutes;
      L.push(`Per-minute volume vs the Sahi 1-minute candle (${m.minutes} minutes, 09:15–15:29, first partial minute excluded): captured ${n0(m.capturedVolume)}, candles ${n0(m.candleVolume)}, difference ${n2(m.diffPct)} %; exact ${n2(m.exactShare)} %, within ±1 % ${n2(m.within1PctShare)} %, within ±5 % ${n2(m.within5PctShare)} % of minutes.`, '');
      if (m.worst.length) { L.push('| worst minute (IST) | captured | candle |', '|---|---|---|'); for (const w of m.worst) L.push(`| ${ist(w.minute).slice(0, 5)} | ${n0(w.captured)} | ${n0(w.candle)} |`); L.push(''); }
    } else L.push('Per-minute comparison with Sahi 1-minute candles: not run (no candles supplied).', '');
    L.push('Volume classification (estimated):', '', '| Method | at/above ask | at/below bid | between: tick rule up | between: tick rule down | after a feed gap > 5 s (left out of CVD) | no quote | not at bid/ask |', '|---|---|---|---|---|---|---|---|');
    for (const [name, s] of [['previous tick\'s quote', c.classification.prevQuote], ['same tick\'s quote', c.classification.sameQuote]] as const)
      L.push(`| ${name} | ${n0(s.atAsk)} (${n2(s.atAskPct)} %) | ${n0(s.atBid)} (${n2(s.atBidPct)} %) | ${n0(s.tickRuleUp)} | ${n0(s.tickRuleDown)} | ${n0(s.gap)} | ${n0(s.noQuote)} | ${n2(s.tickRulePct)} % |`);
    L.push('', `Estimated CVD 09:15:00–10:14:59: previous-tick quote **${n0(c.cvd.firstHourPrevQuote)}**, same-tick quote **${n0(c.cvd.firstHourSameQuote)}** — sign ${c.cvd.firstHourSignDiffers ? '**differs**' : 'agrees'}. Whole day: ${n0(c.cvd.dayPrevQuote)} / ${n0(c.cvd.daySameQuote)}.`, '');
  }

  L.push('## Spot, VIX, options', '');
  L.push(`Spot ticks ${n0(a.spot.ticks)} (max gap ${n0(a.spot.maxGapMs)} ms); VIX ticks ${n0(a.vix.ticks)} (max gap ${n0(a.vix.maxGapMs)} ms).`);
  L.push(`Option snapshots ${n0(a.options.snapshots)} over ${a.options.minutes} minutes, ${a.options.contracts} contracts; missing bid or ask ${n2(a.options.missingQuoteShare)} %; median tick age at snapshot ${n0(a.options.medianAgeMs)} ms.`);
  for (const e of a.options.exactSnapshots) L.push(`- ${e.label} snapshot taken ${e.lateMs} ms after the second.`);
  L.push('', '## Feed events', '');
  L.push(`Disconnects: ${a.disconnects.length}${a.disconnects.map(d => ` · ${ist(d.at)} code ${String(d.code)} → back ${ist(d.reconnectAt)}`).join('')}`);
  L.push(`Alerts: ${a.alerts.length ? a.alerts.map((x: any) => `${ist(x.r)} ${x.message}`).join(' · ') : 'none'}`);
  L.push(`Clock: ${a.clock.length ? a.clock.map(c => '`' + JSON.stringify(c) + '`').join(' ') : 'not checked'}`);
  L.push(`Rollover choice: \`${JSON.stringify(a.rollover)}\``);
  L.push(`Files: ${Object.entries(a.files).map(([k, v]) => `${k} ${v}`).join(', ')}${a.truncatedFiles.length ? `; truncated/unreadable: ${a.truncatedFiles.join(', ')}` : ''}`, '');
  return L.join('\n');
}

export interface DhanRow { date: string; contract: string; dhanCvd: number }

/** Reads the hand-filled Dhan CSV: `date,contract,dhan_first_hour_cvd,notes`. Rows without a number are skipped. */
export function readDhanCsv(file: string): DhanRow[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(1).map(l => l.split(','))
    .filter(c => c.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(c[0].trim()) && c[2].trim() !== '' && Number.isFinite(Number(c[2])))
    .map(c => ({ date: c[0].trim(), contract: c[1].trim(), dhanCvd: Number(c[2]) }));
}

export function pearson(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n < 2) return null;
  const mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

export const DHAN_MIN_SESSIONS = 20;

/** Multi-day view: how often the two classification methods disagree on the first-hour sign, and the Dhan consistency check. */
export function summarizeDays(days: DayAnalysis[], dhan: DhanRow[]) {
  const live = days.filter(d => !d.simulated);
  const primaries = live.map(d => ({ day: d.day, valid: d.setup1.valid, c: d.contracts.find(c => c.primary) })).filter(x => x.c);
  const signDiff = primaries.filter(x => x.c!.cvd.firstHourSignDiffers).length;
  const matched = dhan.map(r => {
    const p = primaries.find(x => x.day === r.date && (x.c!.symbol ?? '').toUpperCase() === r.contract.toUpperCase());
    return p ? { day: r.date, ours: p.c!.cvd.firstHourPrevQuote, oursSame: p.c!.cvd.firstHourSameQuote, dhan: r.dhanCvd } : null;
  }).filter((x): x is NonNullable<typeof x> => !!x);
  const agree = (k: 'ours' | 'oursSame') => matched.filter(m => Math.sign(m[k]) === Math.sign(m.dhan)).length;
  const ready = matched.length >= DHAN_MIN_SESSIONS;
  return {
    sessions: live.length, validSetup1Sessions: primaries.filter(x => x.valid).length,
    firstHourSignDiffers: { count: signDiff, of: primaries.length },
    dhan: {
      matched: matched.length, needed: DHAN_MIN_SESSIONS, ready,
      note: 'Dhan\'s own CVD method is also unverified: this is a consistency check, not the truth.',
      signAgreementPrevQuote: ready ? (agree('ours') / matched.length) * 100 : null,
      signAgreementSameQuote: ready ? (agree('oursSame') / matched.length) * 100 : null,
      correlationPrevQuote: ready ? pearson(matched.map(m => m.ours), matched.map(m => m.dhan)) : null,
      correlationSameQuote: ready ? pearson(matched.map(m => m.oursSame), matched.map(m => m.dhan)) : null
    }
  };
}
