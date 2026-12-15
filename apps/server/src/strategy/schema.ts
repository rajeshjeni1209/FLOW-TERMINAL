import { z } from 'zod';
import { CANDLE_SIZES, type StrategyConfig } from '@flow/shared';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24h, IST)');
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const period = (max = 500) => z.number().int().min(1).max(max);

const base = {
  id: z.string().trim().min(1).max(40).optional(),
  weight: z.number().positive().max(100).default(1),
  required: z.boolean().default(false)
};

export const ruleSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('PRICE_VS_VWAP'), condition: z.enum(['ABOVE', 'BELOW']), bufferPercent: z.number().min(0).max(10).default(0), lookback: period().default(20) }),
  z.object({ ...base, type: z.literal('EMA_RELATION'), relation: z.enum(['STACK_UP', 'STACK_DOWN', 'FAST_ABOVE_SLOW', 'FAST_BELOW_SLOW', 'CROSS_ABOVE', 'CROSS_BELOW']), fast: period(200).default(9), slow: period(300).default(20), long: period(500).default(50) })
    .refine(r => r.fast < r.slow && r.slow < r.long, { message: 'EMA periods must satisfy fast < slow < long' }),
  z.object({ ...base, type: z.literal('BREAKOUT'), direction: z.enum(['UP', 'DOWN']), lookback: period().default(20) }),
  z.object({ ...base, type: z.literal('VOLUME_EXPANSION'), lookback: period().default(20), multiplier: z.number().min(1).max(20).default(1.5) }),
  z.object({ ...base, type: z.literal('OI_CHANGE'), condition: z.enum(['INCREASE', 'DECREASE']), minPercent: z.number().min(0).max(1000).default(0), lookback: period().default(1), instrumentId: z.number().int().positive().optional() }),
  z.object({ ...base, type: z.literal('BID_ASK_IMBALANCE'), condition: z.enum(['BID_HEAVY', 'ASK_HEAVY']), threshold: z.number().min(0).max(1).default(0.2) }),
  z.object({ ...base, type: z.literal('CANDLE_PATTERN'), pattern: z.enum(['HAMMER', 'SHOOTING_STAR']), wickRatio: z.number().min(0.5).max(10).default(2),
    closePosition: z.number().min(0.5).max(1).default(0.66), minRangePct: z.number().min(0).max(5).default(0.03), trendLookback: z.number().int().min(0).max(200).default(10),
    source: z.enum(['SIGNAL', 'OPTION']).default('SIGNAL') }),
  z.object({ ...base, type: z.literal('PREMIUM_DIVERGENCE'), lookback: period(200).default(10), mode: z.enum(['DIVERGENCE', 'HOLDS']).default('DIVERGENCE'), recent: period(50).default(1) }),
  z.object({ ...base, type: z.literal('SWING_REJECTION'), pattern: z.enum(['HAMMER', 'SHOOTING_STAR']), swingLookback: period(500).default(60), minSwingAge: z.number().int().min(1).max(200).default(3),
    maxDistancePct: z.number().min(0).max(10).default(0.5), wickRatio: z.number().min(0.5).max(10).default(2), closePosition: z.number().min(0.5).max(1).default(0.6),
    minRangePct: z.number().min(0).max(5).default(0.02), confirmWithin: z.number().int().min(1).max(20).default(3) }),
  z.object({ ...base, type: z.literal('HTF_TREND'), direction: z.enum(['UP', 'DOWN']), fast: period(200).default(20), slow: period(300).default(50) })
    .refine(r => r.fast < r.slow, { message: 'fast must be < slow' }),
  z.object({ ...base, type: z.literal('ORDER_BLOCK'), side: z.enum(['BULLISH', 'BEARISH']), lookback: period(500).default(60), impulseAtr: z.number().min(0.5).max(10).default(1.5),
    impulseCandles: z.number().int().min(1).max(20).default(3), atrPeriod: period(100).default(14) }),
  z.object({ ...base, type: z.literal('SWEEP_OR_BOS'), side: z.enum(['BULLISH', 'BEARISH']), swingLookback: period(200).default(20), within: z.number().int().min(1).max(100).default(12) }),
  z.object({ ...base, type: z.literal('BREADTH'), side: z.enum(['BULLISH', 'BEARISH']), minMarketPct: z.number().min(0).max(100).default(55), minSectorPct: z.number().min(0).max(100).default(50),
    minSectorMembers: z.number().int().min(1).max(50).default(3) }),
  z.object({ ...base, type: z.literal('SPREAD'), maxSpreadPct: z.number().positive().max(5).default(0.05) }),
  z.object({ ...base, type: z.literal('VOLUME_BUILDUP'), recent: period(20).default(3), lookback: period().default(20), multiplier: z.number().min(1).max(20).default(1.5),
    source: z.enum(['SIGNAL', 'OPTION']).default('OPTION') }),
  z.object({ ...base, type: z.literal('RSI'), period: z.number().int().min(2).max(100).default(14), condition: z.enum(['BELOW', 'ABOVE']), value: z.number().gt(0).lt(100) }),
  z.object({ ...base, type: z.literal('PRICE_VS_MA'), ma: z.enum(['SMA', 'EMA']).default('SMA'), period: period(), condition: z.enum(['ABOVE', 'BELOW']) })
]);

export const strategySchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).optional(),
  instrument: z.object({
    underlyingId: z.number().int().positive(),
    trade: z.object({
      segment: z.enum(['EQUITY', 'FUTURES', 'OPTIONS']),
      optionType: z.enum(['CE', 'PE']).optional(),
      strike: z.enum(['ATM', 'ITM', 'OTM']).optional(),
      strikeOffset: z.number().int().min(0).max(20).optional()
    })
  }),
  timeframe: z.enum(CANDLE_SIZES),
  direction: z.enum(['BULLISH', 'BEARISH']),
  entry: z.object({ logic: z.enum(['ALL', 'SCORE']), minScore: z.number().min(0).max(100).default(100), rules: z.array(ruleSchema).min(1).max(20) }),
  exit: z.object({ rules: z.array(ruleSchema).max(20).default([]) }).default({ rules: [] }),
  stopLoss: z.object({ type: z.enum(['PERCENT', 'POINTS', 'STRUCTURE']), value: z.number().min(0).max(100) })
    .refine(s => s.type === 'STRUCTURE' || s.value > 0, { message: 'stop value must be > 0 (0 is only allowed as the STRUCTURE buffer)' }),
  target: z.object({ type: z.enum(['PERCENT', 'POINTS', 'R_MULTIPLE']), value: z.number().positive() }),
  management: z.object({ breakevenAtR: z.number().positive().max(50).optional(), trailAfterR: z.number().positive().max(50).optional(), trailR: z.number().positive().max(50).optional() })
    .refine(m => (m.trailAfterR == null) === (m.trailR == null), { message: 'trailAfterR and trailR must be set together' }).optional(),
  maxTradesPerDay: z.number().int().min(1).max(50),
  timeWindow: z.object({ start: hhmm, end: hhmm, squareOff: hhmm }),
  risk: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('AMOUNT'), value: z.number().positive() }),
    z.object({ mode: z.literal('PERCENT_OF_CAPITAL'), value: z.number().positive().max(100), capital: z.number().positive() })
  ])
}).superRefine((s, ctx) => {
  const t = s.instrument.trade;
  if (t.segment === 'OPTIONS') {
    if (!t.optionType) ctx.addIssue({ code: 'custom', path: ['instrument', 'trade', 'optionType'], message: 'optionType (CE or PE) is required for OPTIONS' });
    // Only option BUYING is modelled: bullish → CE, bearish → PE.
    else if ((s.direction === 'BULLISH') !== (t.optionType === 'CE')) ctx.addIssue({ code: 'custom', path: ['instrument', 'trade', 'optionType'], message: `${s.direction} with option buying requires ${s.direction === 'BULLISH' ? 'CE' : 'PE'}` });
  } else if (t.optionType || t.strike) ctx.addIssue({ code: 'custom', path: ['instrument', 'trade'], message: 'optionType/strike only apply to OPTIONS' });
  const usesOption = [...s.entry.rules, ...s.exit.rules].some(r => r.type === 'PREMIUM_DIVERGENCE' || ('source' in r && r.source === 'OPTION'));
  if (usesOption && t.segment !== 'OPTIONS') ctx.addIssue({ code: 'custom', path: ['instrument', 'trade', 'segment'], message: 'option-premium rules (PREMIUM_DIVERGENCE, source OPTION) need segment OPTIONS' });
  const { start, end, squareOff } = s.timeWindow;
  if (minutes(start) < 9 * 60 + 15) ctx.addIssue({ code: 'custom', path: ['timeWindow', 'start'], message: 'start must be at or after 09:15 IST' });
  if (minutes(start) >= minutes(end)) ctx.addIssue({ code: 'custom', path: ['timeWindow', 'end'], message: 'end must be after start' });
  if (minutes(end) > minutes(squareOff)) ctx.addIssue({ code: 'custom', path: ['timeWindow', 'squareOff'], message: 'squareOff must be at or after end' });
  if (minutes(squareOff) > 15 * 60 + 30) ctx.addIssue({ code: 'custom', path: ['timeWindow', 'squareOff'], message: 'squareOff must be at or before 15:30 IST' });
  if (s.entry.logic === 'ALL' && s.entry.minScore !== 100) ctx.addIssue({ code: 'custom', path: ['entry', 'minScore'], message: 'minScore applies only to logic SCORE (omit it or use 100 with ALL)' });
});

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// Compile-time guard: the zod output type must match the shared StrategyConfig used by the UI.
const _schemaMatchesSharedType: Mutual<z.infer<typeof strategySchema>, StrategyConfig> = true;
void _schemaMatchesSharedType;

export type ValidationResult = { ok: true; config: StrategyConfig } | { ok: false; errors: string[] };

export function validateStrategy(input: unknown): ValidationResult {
  const parsed = strategySchema.safeParse(input);
  if (parsed.success) return { ok: true, config: parsed.data as StrategyConfig };
  return { ok: false, errors: parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}
