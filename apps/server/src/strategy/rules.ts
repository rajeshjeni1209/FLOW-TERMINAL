import type { Candle, CandleSize, MarketQuote, OptionLegRef, OrderFlowSnapshot, RuleConfig, RuleResult, RuleStatus } from '@flow/shared';
import { averageBefore, ema, highestBefore, lowestBefore, rollingVwap, rsi, sessionVwap, sma } from './indicators.js';

/** Everything a rule may look at. `candles` are CLOSED candles only, ascending; the last one is "now". */
export interface RuleContext {
  candles: Candle[];
  timeframe: CandleSize;
  mode: 'LIVE' | 'HISTORICAL';
  /** Closed candles of other instruments (e.g. a future for OI), already cut at the evaluation time. */
  aux: Map<number, Candle[]>;
  orderFlow: OrderFlowSnapshot | null;
  /** Option being bought (OPTIONS strategies): its closed premium candles up to the same time, ascending. */
  option?: { ref: OptionLegRef; candles: Candle[] } | null;
  /** CLOSED 15-minute candles of the same instrument up to now (HTF_TREND). */
  htf?: Candle[];
  /** Breadth at this moment: universe and same-sector stocks up vs their previous close (BREADTH). */
  breadth?: BreadthSnapshot | null;
  /** Latest live quote with depth (SPREAD; LIVE only). */
  quote?: MarketQuote | null;
}

export interface BreadthSnapshot { up: number; down: number; total: number; sector: string | null; sectorUp: number; sectorDown: number; sectorTotal: number }

type Outcome = Pick<RuleResult, 'status' | 'reason' | 'value' | 'threshold' | 'label'> & { invalidation?: string; level?: number; levelOn?: 'SIGNAL' | 'OPTION' };

// Formatters are created once: toLocaleString() builds a new formatter per call, which dominated backtest time.
const RUPEES = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INT = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const rs = (paise: number) => `₹${RUPEES.format(paise / 100)}`;
const n = (v: number) => INT.format(v);
const out = (label: string, status: RuleStatus, reason: string, value: number | null = null, threshold: number | null = null, invalidation?: string): Outcome =>
  ({ label, status, reason, value, threshold, invalidation });

/** Closed candles a rule needs before it can produce PASS/FAIL. */
export function candlesRequired(rule: RuleConfig, timeframe: CandleSize): number {
  switch (rule.type) {
    case 'PRICE_VS_VWAP': return timeframe === '1d' ? rule.lookback : 1;
    case 'EMA_RELATION': return rule.relation.startsWith('STACK') ? rule.long : rule.relation.startsWith('CROSS') ? rule.slow + 1 : rule.slow;
    case 'BREAKOUT': return rule.lookback + 1;
    case 'VOLUME_EXPANSION': return rule.lookback + 1;
    case 'OI_CHANGE': return rule.instrumentId ? 1 : rule.lookback + 1;
    case 'BID_ASK_IMBALANCE': return 1;
    case 'CANDLE_PATTERN': return rule.source === 'SIGNAL' ? rule.trendLookback + 1 : 1;
    case 'PREMIUM_DIVERGENCE': return rule.lookback + 1;
    case 'SWING_REJECTION': return rule.swingLookback + rule.confirmWithin + 1;
    case 'HTF_TREND': return 1;
    case 'ORDER_BLOCK': return rule.atrPeriod + rule.impulseCandles + 2;
    case 'SWEEP_OR_BOS': return rule.swingLookback + rule.within;
    case 'BREADTH': return 1;
    case 'SPREAD': return 1;
    case 'VOLUME_BUILDUP': return rule.source === 'SIGNAL' ? rule.recent + rule.lookback : 1;
    // Wilder smoothing depends on its seed; 10 × period candles make the seed's weight negligible (≈ e^-10), so live and
    // backtest windows of different lengths give the same value.
    case 'RSI': return rule.period * 10 + 1;
    case 'PRICE_VS_MA': return rule.period;
  }
}

export function evaluateRule(rule: RuleConfig, ctx: RuleContext): Outcome {
  const { candles } = ctx;
  const i = candles.length - 1;
  const last = candles[i];
  if (!last) return out(rule.type, 'NO_DATA', 'No closed candles');
  const closes = candles.map(c => c.close);

  switch (rule.type) {
    case 'PRICE_VS_VWAP': {
      const daily = ctx.timeframe === '1d';
      const label = `Close ${rule.condition.toLowerCase()} ${daily ? `${rule.lookback}-day` : 'session'} VWAP${rule.bufferPercent ? ` by ${rule.bufferPercent}%` : ''}`;
      const vwap = (daily ? rollingVwap(candles, rule.lookback) : sessionVwap(candles))[i];
      if (vwap == null) return out(label, 'NO_DATA', daily ? `Need ${rule.lookback} daily candles with volume` : 'No volume yet in this session (VWAP undefined)');
      const buffer = vwap * rule.bufferPercent / 100;
      const level = rule.condition === 'ABOVE' ? vwap + buffer : vwap - buffer;
      const pass = rule.condition === 'ABOVE' ? last.close > level : last.close < level;
      return out(label, pass ? 'PASS' : 'FAIL', `Close ${rs(last.close)} vs VWAP ${rs(vwap)} (candle-computed, approximate)`, last.close, level,
        `Close ${rule.condition === 'ABOVE' ? 'below' : 'above'} VWAP ${rs(vwap)}`);
    }

    case 'EMA_RELATION': {
      const f = ema(closes, rule.fast); const s = ema(closes, rule.slow); const l = ema(closes, rule.long);
      const F = `EMA ${rule.fast}`; const S = `EMA ${rule.slow}`; const L = `EMA ${rule.long}`;
      const need = candlesRequired(rule, ctx.timeframe);
      const labels = { STACK_UP: `${F} > ${S} > ${L}`, STACK_DOWN: `${F} < ${S} < ${L}`, FAST_ABOVE_SLOW: `${F} above ${S}`, FAST_BELOW_SLOW: `${F} below ${S}`, CROSS_ABOVE: `${F} crosses above ${S}`, CROSS_BELOW: `${F} crosses below ${S}` };
      const label = labels[rule.relation];
      if (candles.length < need) return out(label, 'NO_DATA', `Need ${need} closed candles, have ${candles.length}`);
      const fi = f[i]!; const si = s[i]!;
      switch (rule.relation) {
        case 'STACK_UP': case 'STACK_DOWN': {
          const li = l[i]!;
          const pass = rule.relation === 'STACK_UP' ? fi > si && si > li : fi < si && si < li;
          return out(label, pass ? 'PASS' : 'FAIL', `${F} ${rs(fi)}, ${S} ${rs(si)}, ${L} ${rs(li)}`, fi - si, 0,
            `${F} closes ${rule.relation === 'STACK_UP' ? 'below' : 'above'} ${S}`);
        }
        case 'FAST_ABOVE_SLOW': case 'FAST_BELOW_SLOW': {
          const pass = rule.relation === 'FAST_ABOVE_SLOW' ? fi > si : fi < si;
          return out(label, pass ? 'PASS' : 'FAIL', `${F} ${rs(fi)} vs ${S} ${rs(si)}`, fi - si, 0, `${F} crosses ${rule.relation === 'FAST_ABOVE_SLOW' ? 'below' : 'above'} ${S}`);
        }
        case 'CROSS_ABOVE': case 'CROSS_BELOW': {
          const fp = f[i - 1]!; const sp = s[i - 1]!;
          const pass = rule.relation === 'CROSS_ABOVE' ? fp <= sp && fi > si : fp >= sp && fi < si;
          return out(label, pass ? 'PASS' : 'FAIL', pass ? `Crossed on this candle (${F} ${rs(fi)}, ${S} ${rs(si)})` : `No cross on this candle (${F} ${rs(fi)}, ${S} ${rs(si)})`, fi - si, 0,
            `${F} crosses back ${rule.relation === 'CROSS_ABOVE' ? 'below' : 'above'} ${S}`);
        }
      }
      break;
    }

    case 'BREAKOUT': {
      const up = rule.direction === 'UP';
      const label = up ? `Close above ${rule.lookback}-candle high` : `Close below ${rule.lookback}-candle low`;
      const level = up ? highestBefore(candles.map(c => c.high), i, rule.lookback) : lowestBefore(candles.map(c => c.low), i, rule.lookback);
      if (level == null) return out(label, 'NO_DATA', `Need ${rule.lookback + 1} closed candles, have ${candles.length}`);
      const pass = up ? last.close > level : last.close < level;
      return out(label, pass ? 'PASS' : 'FAIL', `Close ${rs(last.close)} vs ${up ? 'prior high' : 'prior low'} ${rs(level)}`, last.close, level,
        `Close back ${up ? 'below' : 'above'} ${rs(level)}`);
    }

    case 'VOLUME_EXPANSION': {
      const label = `Volume ≥ ${rule.multiplier}× ${rule.lookback}-candle average`;
      const avg = averageBefore(candles.map(c => c.volume), i, rule.lookback);
      if (avg == null) return out(label, 'NO_DATA', `Need ${rule.lookback + 1} closed candles, have ${candles.length}`);
      if (avg === 0) return out(label, 'NO_DATA', 'Average volume is 0 (no traded volume in the lookback)');
      const ratio = last.volume / avg;
      return out(label, ratio >= rule.multiplier ? 'PASS' : 'FAIL', `Volume ${n(last.volume)} = ${ratio.toFixed(2)}× average ${n(avg)}`, ratio, rule.multiplier);
    }

    case 'OI_CHANGE': {
      const label = `OI ${rule.condition === 'INCREASE' ? 'up' : 'down'} ≥ ${rule.minPercent}% over ${rule.lookback} candle(s)${rule.instrumentId ? ` (#${rule.instrumentId})` : ''}`;
      const series = rule.instrumentId ? ctx.aux.get(rule.instrumentId) ?? [] : candles;
      const j = series.length - 1;
      const now = series[j]?.openInterest; const before = series[j - rule.lookback]?.openInterest;
      // Sahi returns OI 0 for non-derivatives — 0 is "no OI", not a real reading.
      if (!now || !before) return out(label, 'NO_DATA', series.length <= rule.lookback ? `Need ${rule.lookback + 1} candles with OI` : 'OI not available (non-derivative instrument, or candles fetched without oi=true)');
      const change = (now - before) / before * 100;
      const pass = rule.condition === 'INCREASE' ? change >= rule.minPercent : change <= -rule.minPercent;
      return out(label, pass ? 'PASS' : 'FAIL', `OI ${n(before)} → ${n(now)} (${change >= 0 ? '+' : ''}${change.toFixed(2)}%)`, change, rule.condition === 'INCREASE' ? rule.minPercent : -rule.minPercent);
    }

    case 'BID_ASK_IMBALANCE': {
      const heavy = rule.condition === 'BID_HEAVY';
      const label = `Bid/ask imbalance ${heavy ? '≥' : '≤'} ${heavy ? '' : '−'}${rule.threshold}`;
      if (ctx.mode === 'HISTORICAL') return out(label, 'NO_DATA', 'Live-only rule: Sahi provides no historical order-book data');
      const snap = ctx.orderFlow;
      if (!snap) return out(label, 'NO_DATA', 'No order-flow snapshot — stream must be in QUOTE or DEPTH mode');
      if (snap.stale) return out(label, 'NO_DATA', 'Order-flow snapshot is stale');
      if (snap.bidAskImbalance == null) return out(label, 'NO_DATA', 'Bid and ask quantities are both zero');
      const v = snap.bidAskImbalance;
      const pass = heavy ? v >= rule.threshold : v <= -rule.threshold;
      return out(label, pass ? 'PASS' : 'FAIL', `Imbalance ${(v * 100).toFixed(1)}% (bid ${n(snap.bidQty)} / ask ${n(snap.askQty)}; from the broker feed snapshot)`, v, heavy ? rule.threshold : -rule.threshold,
        `Imbalance falls ${heavy ? 'below' : 'above'} ${heavy ? '' : '−'}${rule.threshold}`);
    }

    case 'CANDLE_PATTERN': {
      const hammer = rule.pattern === 'HAMMER';
      const onOption = rule.source === 'OPTION';
      const label = `${hammer ? 'Hammer at a fresh low' : 'Shooting star at a fresh high'}${onOption ? ' (premium)' : ''}`;
      const series = onOption ? alignedOption(ctx) : candles;
      if (!series) return out(label, 'NO_DATA', optionMissing(ctx));
      const k = series.length - 1;
      if (k < rule.trendLookback) return out(label, 'NO_DATA', `Need ${rule.trendLookback + 1} candles, have ${series.length}`);
      const c = series[k];
      const range = c.high - c.low;
      if (range <= 0) return out(label, 'FAIL', 'Flat candle (high = low)');
      const rangePct = range / c.close * 100;
      if (rangePct < rule.minRangePct) return out(label, 'FAIL', `Candle range ${rangePct.toFixed(3)}% < ${rule.minRangePct}% (too small to read)`);
      const body = Math.abs(c.close - c.open);
      const wick = hammer ? Math.min(c.open, c.close) - c.low : c.high - Math.max(c.open, c.close);
      const closePos = hammer ? (c.close - c.low) / range : (c.high - c.close) / range;
      const wickOk = body === 0 ? wick > 0 : wick >= rule.wickRatio * body;
      const extreme = rule.trendLookback === 0 ? null : hammer ? lowestBefore(series.map(x => x.low), k, rule.trendLookback) : highestBefore(series.map(x => x.high), k, rule.trendLookback);
      const fresh = extreme == null || (hammer ? c.low <= extreme : c.high >= extreme);
      const ratio = body === 0 ? Infinity : wick / body;
      const detail = `${hammer ? 'lower' : 'upper'} wick ${ratio === Infinity ? '∞' : ratio.toFixed(1)}× body, close at ${(closePos * 100).toFixed(0)}% ${hammer ? 'up' : 'down'} the range`
        + (extreme == null ? '' : `, ${hammer ? 'low' : 'high'} ${rs(hammer ? c.low : c.high)} vs prior ${rule.trendLookback}-candle ${hammer ? 'low' : 'high'} ${rs(extreme)}`);
      const pass = wickOk && closePos >= rule.closePosition && fresh;
      const why = !wickOk ? `wick < ${rule.wickRatio}× body` : closePos < rule.closePosition ? `close not in the ${hammer ? 'top' : 'bottom'} ${Math.round((1 - rule.closePosition) * 100)}%` : !fresh ? `not at a fresh ${hammer ? 'low' : 'high'}` : '';
      return { ...out(label, pass ? 'PASS' : 'FAIL', pass ? `Pattern: ${detail}` : `No pattern (${why}): ${detail}`, ratio === Infinity ? null : ratio, rule.wickRatio,
        `Close ${hammer ? 'below the hammer low' : 'above the shooting-star high'} ${rs(hammer ? c.low : c.high)}`),
        ...(pass ? { level: hammer ? c.low : c.high, levelOn: onOption ? 'OPTION' as const : 'SIGNAL' as const } : {}) };
    }

    case 'PREMIUM_DIVERGENCE': {
      const ce = ctx.option?.ref.optionType !== 'PE';
      const leg = ce ? 'CE' : 'PE';
      if (rule.mode === 'HOLDS') {
        const label = `${leg} premium holds above its prior ${rule.lookback}-candle low (last ${rule.recent})`;
        const opt = alignedOption(ctx);
        if (!opt) return out(label, 'NO_DATA', optionMissing(ctx));
        const start = opt.length - rule.recent;
        const prior = lowestBefore(opt.map(c => c.low), start, rule.lookback);
        if (prior == null) return out(label, 'NO_DATA', `Need ${rule.lookback + rule.recent} premium candles, have ${opt.length}`);
        const recentLow = Math.min(...opt.slice(start).map(c => c.low));
        const pass = recentLow > prior;
        return { ...out(label, pass ? 'PASS' : 'FAIL', `Premium low of last ${rule.recent} ${rs(recentLow)} vs prior ${rule.lookback}-candle low ${rs(prior)}${pass ? ' — premium confirms' : ' — premium broke its low'}`,
          recentLow - prior, 0, `Premium breaks below ${rs(prior)}`), ...(pass ? { level: recentLow, levelOn: 'OPTION' as const } : {}) };
      }
      const label = ce ? `Index new ${rule.lookback}-candle low, CE premium holds` : `Index new ${rule.lookback}-candle high, PE premium holds`;
      const opt = alignedOption(ctx);
      if (!opt) return out(label, 'NO_DATA', optionMissing(ctx));
      if (candles.length <= rule.lookback || opt.length <= rule.lookback) return out(label, 'NO_DATA', `Need ${rule.lookback + 1} index and premium candles (have ${candles.length} / ${opt.length})`);
      const idxPrior = ce ? lowestBefore(candles.map(c => c.low), i, rule.lookback)! : highestBefore(candles.map(c => c.high), i, rule.lookback)!;
      const idxNow = ce ? last.low : last.high;
      const indexExtreme = ce ? idxNow < idxPrior : idxNow > idxPrior;
      const j = opt.length - 1;
      const premPrior = lowestBefore(opt.map(c => c.low), j, rule.lookback)!;
      const premHolds = opt[j].low > premPrior;
      const detail = `index ${ce ? 'low' : 'high'} ${rs(idxNow)} vs prior ${rs(idxPrior)}; premium low ${rs(opt[j].low)} vs prior ${rs(premPrior)}`;
      const pass = indexExtreme && premHolds;
      const why = !indexExtreme ? `index made no new ${ce ? 'low' : 'high'}` : 'premium also made a new low (no divergence)';
      return out(label, pass ? 'PASS' : 'FAIL', pass ? `Divergence: ${detail}` : `No divergence (${why}): ${detail}`, opt[j].low - premPrior, 0,
        `Premium breaks below ${rs(premPrior)}`);
    }

    case 'SWING_REJECTION': {
      const up = rule.pattern === 'HAMMER';
      const label = up ? 'Higher-low hammer, confirmed by a close above its high' : 'Lower-high shooting star, confirmed by a close below its low';
      const need = rule.swingLookback + rule.confirmWithin + 1;
      if (candles.length < need) return out(label, 'NO_DATA', `Need ${need} closed candles, have ${candles.length}`);
      let pending: string | null = null;
      for (let k = 1; k <= rule.confirmWithin; k++) {
        const h = i - k;
        const c = candles[h];
        const range = c.high - c.low;
        if (range <= 0 || range / c.close * 100 < rule.minRangePct) continue;
        const body = Math.abs(c.close - c.open);
        const wick = up ? Math.min(c.open, c.close) - c.low : c.high - Math.max(c.open, c.close);
        const closePos = up ? (c.close - c.low) / range : (c.high - c.close) / range;
        if (!(body === 0 ? wick > 0 : wick >= rule.wickRatio * body) || closePos < rule.closePosition) continue;
        // Swing extreme of the window before the candidate, and how old it is.
        let s = h - rule.swingLookback;
        for (let j = s; j < h; j++) if (up ? candles[j].low < candles[s].low : candles[j].high > candles[s].high) s = j;
        const swing = up ? candles[s].low : candles[s].high;
        const extreme = up ? c.low : c.high;
        const distancePct = Math.abs(extreme - swing) / swing * 100;
        const holds = up ? extreme > swing : extreme < swing;
        if (!holds || h - s < rule.minSwingAge || distancePct > rule.maxDistancePct) continue;
        // Not broken since, and this candle is the FIRST close beyond the trigger.
        const between = candles.slice(h + 1, i);
        if (between.some(b => (up ? b.low < c.low : b.high > c.high))) continue;
        if (between.some(b => (up ? b.close > c.high : b.close < c.low))) continue;
        const trigger = up ? c.high : c.low;
        const detail = `${up ? 'hammer' : 'shooting star'} ${k} candle(s) ago: ${up ? 'low' : 'high'} ${rs(extreme)} vs swing ${up ? 'low' : 'high'} ${rs(swing)} (${distancePct.toFixed(2)}% ${up ? 'above' : 'below'}, ${h - s} candles later)`;
        if (up ? last.close > trigger : last.close < trigger) {
          return { ...out(label, 'PASS', `Confirmed: close ${rs(last.close)} ${up ? 'above' : 'below'} ${rs(trigger)}; ${detail}`, distancePct, rule.maxDistancePct,
            `Close ${up ? 'below the hammer low' : 'above the shooting-star high'} ${rs(extreme)}`), level: extreme, levelOn: 'SIGNAL' };
        }
        pending ??= `Setup waiting for a close ${up ? 'above' : 'below'} ${rs(trigger)}; ${detail}`;
      }
      return out(label, 'FAIL', pending ?? `No ${up ? 'higher-low hammer' : 'lower-high shooting star'} in the last ${rule.confirmWithin} candles`);
    }

    case 'HTF_TREND': {
      const up = rule.direction === 'UP';
      const label = `15m trend ${up ? 'up' : 'down'} (EMA ${rule.fast} ${up ? '>' : '<'} EMA ${rule.slow}, close ${up ? 'above' : 'below'} EMA ${rule.fast})`;
      const htf = ctx.htf ?? [];
      if (htf.length < rule.slow) return out(label, 'NO_DATA', `Need ${rule.slow} closed 15m candles, have ${htf.length}`);
      const closes = htf.map(c => c.close);
      const f = ema(closes, rule.fast).at(-1)!; const s = ema(closes, rule.slow).at(-1)!; const c = closes.at(-1)!;
      const pass = up ? f > s && c > f : f < s && c < f;
      return out(label, pass ? 'PASS' : 'FAIL', `15m close ${rs(c)}, EMA ${rule.fast} ${rs(f)}, EMA ${rule.slow} ${rs(s)}`, f - s, 0,
        `15m EMA ${rule.fast} crosses ${up ? 'below' : 'above'} EMA ${rule.slow}`);
    }

    case 'ORDER_BLOCK': {
      const bull = rule.side === 'BULLISH';
      const label = `Returns to a fresh ${bull ? 'bullish' : 'bearish'} order block`;
      if (candles.length < candlesRequired(rule, ctx.timeframe)) return out(label, 'NO_DATA', `Need ${candlesRequired(rule, ctx.timeframe)} closed candles, have ${candles.length}`);
      const atrAt = (j: number) => {
        let sum = 0; let n = 0;
        for (let k = Math.max(1, j - rule.atrPeriod + 1); k <= j; k++) { const c = candles[k]; const p = candles[k - 1].close; sum += Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p)); n++; }
        return n ? sum / n : 0;
      };
      for (let j = i - rule.impulseCandles - 1; j >= Math.max(rule.atrPeriod, i - rule.lookback); j--) {
        const ob = candles[j];
        if (bull ? ob.close >= ob.open : ob.close <= ob.open) continue;          // OB = last opposite-colour candle
        const impulse = candles.slice(j + 1, j + 1 + rule.impulseCandles);
        const atr = atrAt(j);
        const displacement = bull ? Math.max(...impulse.map(c => c.high)) - ob.high : ob.low - Math.min(...impulse.map(c => c.low));
        if (atr <= 0 || displacement < rule.impulseAtr * atr) continue;
        // Fresh: nothing after the impulse has traded back into the zone before this candle.
        const after = candles.slice(j + 1 + rule.impulseCandles, i);
        if (after.some(c => (bull ? c.low <= ob.high : c.high >= ob.low))) continue;
        const touches = bull ? last.low <= ob.high : last.high >= ob.low;
        const holds = bull ? last.close > ob.low : last.close < ob.high;
        const zone = `${rs(ob.low)}–${rs(ob.high)} (${i - j} candles ago, impulse ${(displacement / atr).toFixed(1)}× ATR)`;
        if (touches && holds) {
          return { ...out(label, 'PASS', `First return to zone ${zone}; close ${rs(last.close)} holds`, displacement / atr, rule.impulseAtr,
            `Close ${bull ? 'below' : 'above'} the order block ${rs(bull ? ob.low : ob.high)}`), level: bull ? ob.low : ob.high, levelOn: 'SIGNAL' };
        }
        return out(label, 'FAIL', touches ? `Zone ${zone} touched but the close broke through` : `Nearest fresh zone ${zone} not reached yet`);
      }
      return out(label, 'FAIL', `No fresh ${bull ? 'bullish' : 'bearish'} order block in the last ${rule.lookback} candles`);
    }

    case 'SWEEP_OR_BOS': {
      const bull = rule.side === 'BULLISH';
      const label = `${bull ? 'Bullish' : 'Bearish'} liquidity sweep or break of structure (last ${rule.within} candles)`;
      if (candles.length < rule.swingLookback + rule.within) return out(label, 'NO_DATA', `Need ${rule.swingLookback + rule.within} closed candles, have ${candles.length}`);
      for (let m = i; m > i - rule.within; m--) {
        const c = candles[m];
        const lows = candles.slice(m - rule.swingLookback, m).map(x => x.low);
        const highs = candles.slice(m - rule.swingLookback, m).map(x => x.high);
        const swingLow = Math.min(...lows); const swingHigh = Math.max(...highs);
        const ago = i - m;
        if (bull && c.low < swingLow && c.close > swingLow) return out(label, 'PASS', `Sweep ${ago} candle(s) ago: low ${rs(c.low)} under swing low ${rs(swingLow)}, closed back above`);
        if (!bull && c.high > swingHigh && c.close < swingHigh) return out(label, 'PASS', `Sweep ${ago} candle(s) ago: high ${rs(c.high)} over swing high ${rs(swingHigh)}, closed back below`);
        if (bull && c.close > swingHigh) return out(label, 'PASS', `Break of structure ${ago} candle(s) ago: close ${rs(c.close)} above swing high ${rs(swingHigh)}`);
        if (!bull && c.close < swingLow) return out(label, 'PASS', `Break of structure ${ago} candle(s) ago: close ${rs(c.close)} below swing low ${rs(swingLow)}`);
      }
      return out(label, 'FAIL', `No sweep or break of structure in the last ${rule.within} candles`);
    }

    case 'BREADTH': {
      const bull = rule.side === 'BULLISH';
      const label = `Market & sector breadth ${bull ? 'positive' : 'negative'}`;
      const b = ctx.breadth;
      if (!b || !b.total) return out(label, 'NO_DATA', 'No breadth data for this moment');
      if (b.sectorTotal < rule.minSectorMembers) return out(label, 'NO_DATA', `Sector "${b.sector ?? '?'}" has ${b.sectorTotal} stock(s) in the universe (< ${rule.minSectorMembers}) — sector breadth not measurable`);
      const marketPct = (bull ? b.up : b.down) / b.total * 100;
      const sectorPct = (bull ? b.sectorUp : b.sectorDown) / b.sectorTotal * 100;
      const pass = marketPct >= rule.minMarketPct && sectorPct >= rule.minSectorPct;
      return out(label, pass ? 'PASS' : 'FAIL', `Market ${b.up} up / ${b.down} down of ${b.total} (${marketPct.toFixed(0)}% ${bull ? 'up' : 'down'}); ${b.sector}: ${b.sectorUp} up / ${b.sectorDown} down of ${b.sectorTotal} (${sectorPct.toFixed(0)}%)`,
        marketPct, rule.minMarketPct);
    }

    case 'SPREAD': {
      const label = `Spread ≤ ${rule.maxSpreadPct}%`;
      // Honest limitation: no historical order book exists, so the backtest cannot apply this filter; it is enforced live.
      if (ctx.mode === 'HISTORICAL') return out(label, 'PASS', 'Not checkable in a backtest (no historical order book) — enforced in PAPER/APPROVAL/LIVE; slippage setting models the cost');
      const bid = ctx.quote?.bestBuys?.[0]?.price; const ask = ctx.quote?.bestSells?.[0]?.price;
      if (!bid || !ask) return out(label, 'NO_DATA', 'No best bid/ask — stream must be in DEPTH mode');
      const pct = (ask - bid) / ((ask + bid) / 2) * 100;
      return out(label, pct <= rule.maxSpreadPct ? 'PASS' : 'FAIL', `Bid ${rs(bid)} / ask ${rs(ask)} = ${pct.toFixed(3)}%`, pct, rule.maxSpreadPct);
    }

    case 'VOLUME_BUILDUP': {
      const onOption = rule.source === 'OPTION';
      const label = `${onOption ? 'Premium' : 'Volume'} build-up: last ${rule.recent} ≥ ${rule.multiplier}× prior ${rule.lookback}-candle avg`;
      const series = onOption ? alignedOption(ctx) : candles;
      if (!series) return out(label, 'NO_DATA', optionMissing(ctx));
      const vols = series.map(c => c.volume);
      const start = vols.length - rule.recent;
      const base = averageBefore(vols, start, rule.lookback);
      if (base == null) return out(label, 'NO_DATA', `Need ${rule.recent + rule.lookback} candles, have ${vols.length}`);
      if (base === 0) return out(label, 'NO_DATA', 'No traded volume in the base period');
      const recent = vols.slice(start).reduce((a, b) => a + b, 0) / rule.recent;
      const ratio = recent / base;
      return out(label, ratio >= rule.multiplier ? 'PASS' : 'FAIL', `Recent avg ${n(recent)} = ${ratio.toFixed(2)}× base avg ${n(base)}${onOption ? ' (option traded volume)' : ''}`, ratio, rule.multiplier);
    }

    case 'RSI': {
      const below = rule.condition === 'BELOW';
      const label = `RSI(${rule.period}) ${below ? '<' : '>'} ${rule.value}`;
      const need = candlesRequired(rule, ctx.timeframe);
      if (candles.length < need) return out(label, 'NO_DATA', `Need ${need} closed candles, have ${candles.length}`);
      const r = rsi(closes, rule.period)[i]!;
      const pass = below ? r < rule.value : r > rule.value;
      return out(label, pass ? 'PASS' : 'FAIL', `RSI(${rule.period}) ${r.toFixed(1)}`, r, rule.value, `RSI(${rule.period}) ${below ? 'rises to' : 'falls to'} ${rule.value}`);
    }

    case 'PRICE_VS_MA': {
      const label = `Close ${rule.condition.toLowerCase()} ${rule.ma} ${rule.period}`;
      const m = (rule.ma === 'SMA' ? sma : ema)(closes, rule.period)[i];
      if (m == null) return out(label, 'NO_DATA', `Need ${rule.period} closed candles, have ${candles.length}`);
      const pass = rule.condition === 'ABOVE' ? last.close > m : last.close < m;
      return out(label, pass ? 'PASS' : 'FAIL', `Close ${rs(last.close)} vs ${rule.ma} ${rule.period} ${rs(m)}`, last.close, m,
        `Close ${rule.condition === 'ABOVE' ? 'below' : 'above'} ${rule.ma} ${rule.period} ${rs(m)}`);
    }
  }
  return out('unknown', 'NO_DATA', 'Unknown rule');
}

/** Option candles only if the latest one is for the same window as the signal candle (no stale or future premium). */
function alignedOption(ctx: RuleContext): Candle[] | null {
  const opt = ctx.option?.candles;
  const last = ctx.candles.at(-1);
  if (!opt?.length || !last || opt.at(-1)!.timestamp !== last.timestamp) return null;
  return opt;
}

function optionMissing(ctx: RuleContext): string {
  if (!ctx.option) return 'No option contract for this evaluation (OPTIONS strategy needed, contract not listed, or no option history)';
  if (!ctx.option.candles.length) return `No premium candles for ${ctx.option.ref.symbol ?? `#${ctx.option.ref.instrumentId}`}`;
  return `Premium candle for this window is missing (${ctx.option.ref.symbol ?? `#${ctx.option.ref.instrumentId}`})`;
}
