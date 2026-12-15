import { describe, expect, it } from 'vitest';
import { orderCharges, CHARGE_PRESETS } from '../src/backtest/charges.js';
import { sizePosition } from '../src/trading/sizing.js';
import { applyClosedTrade, applyEntry, canEnter, checkStopUpdate, initialState, riskAmount, RiskStore, rollDay } from '../src/trading/riskEngine.js';
import { DEFAULT_RISK_SETTINGS, loadRiskSettings, saveRiskSettings, validateRiskSettings } from '../src/trading/settings.js';
import type { RiskSettings } from '../src/trading/types.js';

const S: RiskSettings = DEFAULT_RISK_SETTINGS;
const NOW = Date.UTC(2026, 0, 12, 5, 0); // Mon 10:30 IST
const DAY = '2026-01-12';

describe('charges (equity intraday, "₹20 or 0.03% whichever lower")', () => {
  it('uses 0.03% of turnover for small orders and ₹20 for large ones', () => {
    const small = orderCharges(CHARGE_PRESETS.EQUITY_INTRADAY, 'BUY', 50_000, 10);       // ₹5,000 turnover → brokerage ₹1.50
    const large = orderCharges(CHARGE_PRESETS.EQUITY_INTRADAY, 'BUY', 50_000, 1_000);    // ₹5,00,000 → brokerage capped at ₹20
    const statutory = (t: number) => t * 0.00297 / 100 + t * 10 / 1e7 + t * 0.003 / 100;
    expect(small).toBeCloseTo(1.5 + statutory(5_000) + (1.5 + 5_000 * 0.00297 / 100 + 5_000 * 10 / 1e7) * 0.18, 6);
    expect(large).toBeCloseTo(20 + statutory(500_000) + (20 + 500_000 * 0.00297 / 100 + 500_000 * 10 / 1e7) * 0.18, 6);
  });
});

describe('position sizing', () => {
  // ₹5,000 capital, 2% risk = ₹100. Stock ₹500, stop ₹495, target ₹515; 0.05% slippage per side.
  const base = { direction: 'BUY' as const, entry: 50_000, stop: 49_500, target: 51_500, lotSize: 1, riskAmount: 100, availableFunds: 5_000 };

  it('applies qty = floor((risk − charges) / (stop distance + slippage)) and caps by funds', () => {
    const r = sizePosition(base, S);
    expect(r.riskPerUnit).toBeCloseTo(500 + 25 + 24.75, 9);            // paise
    expect(r.limits.byRisk).toBe(16);                                    // (₹100 − ~₹9 charges) / ₹5.4975
    expect(r.limits.byFunds).toBe(9);                                    // ₹5,000 cash ÷ ₹500.25
    expect(r.qty).toBe(9);
    expect(r.skipped).toBe(false);
    expect(r.rewardRisk!).toBeGreaterThanOrEqual(2);
    expect(r.netRisk).toBeLessThanOrEqual(100);
  });

  it('never risks more than the budget: risk + charges stays within riskAmount when funds are ample', () => {
    const r = sizePosition({ ...base, availableFunds: 1e6 }, S);
    expect(r.qty).toBe(r.limits.byRisk);
    expect(r.netRisk).toBeLessThanOrEqual(100);
  });

  it('rounds DOWN to the lot size from the scrip master', () => {
    const r = sizePosition({ ...base, lotSize: 5, availableFunds: 1e6 }, S);
    expect(r.qty % 5).toBe(0);
    expect(r.qty).toBe(15);
  });

  it('skips (never raises risk) when one lot does not fit', () => {
    const r = sizePosition({ ...base, entry: 10_000, stop: 8_000, target: 15_000, lotSize: 75, availableFunds: 1e6 }, S);
    expect(r.skipped).toBe(true);
    expect(r.qty).toBe(0);
    expect(r.reason).toContain('cannot cover one lot of 75');
  });

  it('caps by the broker margin check', () => {
    const r = sizePosition({ ...base, availableFunds: 1e6, maxQtyByMargin: 4 }, S);
    expect(r.qty).toBe(4);
  });

  it('skips when reward:risk after charges is below the minimum', () => {
    const r = sizePosition({ ...base, target: 50_900 }, S);              // ₹9 target vs ~₹5.50 risk per share
    expect(r.skipped).toBe(true);
    expect(r.reason).toContain('Reward:risk after charges');
  });

  it('rejects stops/targets on the wrong side and works for shorts', () => {
    expect(sizePosition({ ...base, stop: 50_100 }, S).reason).toContain('below the entry');
    const short = sizePosition({ ...base, direction: 'SELL', stop: 50_500, target: 48_500, availableFunds: 1e6 }, S);
    expect(short.skipped).toBe(false);
    expect(short.qty).toBeGreaterThan(0);
  });
});

describe('risk limits', () => {
  const fresh = () => initialState('PAPER', S, DAY);
  const ctx = { openPositions: 0, hasPositionInInstrument: false, openPnl: 0, now: NOW };

  it('allows an entry on a clean day and reports every rule', () => {
    const d = canEnter(fresh(), S, ctx);
    expect(d.allowed).toBe(true);
    expect(d.checks.length).toBe(8);
    expect(riskAmount(fresh(), S)).toBe(100);
  });

  it('stops the day at 4% daily loss (₹200 on ₹5,000)', () => {
    let s = fresh();
    s = applyClosedTrade(s, S, -100);
    expect(s.dayStopped).toBeNull();
    s = applyClosedTrade(s, S, 30); s = applyClosedTrade(s, S, -130);
    expect(s.dayStopped).toContain('Daily loss');
    expect(canEnter(s, S, ctx).allowed).toBe(false);
  });

  it('counts open losses toward the daily limit', () => {
    const s = applyClosedTrade(fresh(), S, -150);
    expect(canEnter(s, S, { ...ctx, openPnl: -60 }).checks.find(c => c.rule === 'Daily loss limit')?.ok).toBe(false);
  });

  it('stops after 2 losses in a row; a win resets the streak', () => {
    let s = applyClosedTrade(fresh(), S, -40);
    s = applyClosedTrade(s, S, 50);
    expect(s.consecutiveLosses).toBe(0);
    s = applyClosedTrade(applyClosedTrade(s, S, -20), S, -20);
    expect(s.dayStopped).toContain('2 losing trades in a row');
  });

  it('limits trades per day, open positions and refuses averaging', () => {
    const s = applyEntry(applyEntry(applyEntry(fresh())));
    expect(canEnter(s, S, ctx).checks.find(c => c.rule === 'Trades per day')?.ok).toBe(false);
    expect(canEnter(fresh(), S, { ...ctx, openPositions: 1 }).allowed).toBe(false);
    expect(canEnter(fresh(), S, { ...ctx, hasPositionInInstrument: true }).checks.find(c => c.rule === 'No averaging / adding')?.ok).toBe(false);
  });

  it('locks back to PAPER at 15% drawdown from peak until reset', () => {
    let s: ReturnType<typeof fresh> = { ...initialState('LIVE', S, DAY) };
    s = applyClosedTrade(s, S, 1_000);                 // peak 6,000
    s = rollDay(s, '2026-01-13');
    s = applyClosedTrade(s, S, -500);                  // 5,500 → 8.3%
    expect(s.locked).toBeNull();
    s = rollDay(s, '2026-01-14');
    s = applyClosedTrade(s, S, -400);                  // 5,100 → 15%
    expect(s.locked).toContain('Drawdown 15.0%');
    expect(s.mode).toBe('PAPER');
    expect(canEnter(s, S, { ...ctx, now: Date.UTC(2026, 0, 14, 5) }).allowed).toBe(false);
  });

  it('rolls daily counters at a new date but keeps equity, streak and lock', () => {
    const s = rollDay({ ...applyClosedTrade(fresh(), S, -60), tradesToday: 3 }, '2026-01-13');
    expect(s).toMatchObject({ tradesToday: 0, realizedToday: 0, startOfDayEquity: 4_940, equity: 4_940, consecutiveLosses: 1, dayStopped: null });
  });

  it('never widens a stop', () => {
    expect(checkStopUpdate('BUY', 49_500, 49_400).ok).toBe(false);
    expect(checkStopUpdate('BUY', 49_500, 49_800).ok).toBe(true);
    expect(checkStopUpdate('SELL', 50_500, 50_700).ok).toBe(false);
  });
});

describe('settings & persistence (in-memory DB)', () => {
  it('uses the user defaults and rejects unsafe values', () => {
    expect(loadRiskSettings()).toMatchObject({ capital: 5000, riskPerTradePct: 2, minRewardRisk: 2, maxDailyLossPct: 4, maxTradesPerDay: 3, maxOpenPositions: 1, maxConsecutiveLosses: 2, maxDrawdownPct: 15, optionsEnabled: false });
    const bad = validateRiskSettings({ ...S, riskPerTradePct: 10 });
    expect(bad.ok).toBe(false);
    expect(validateRiskSettings({ ...S, maxDailyLossPct: 1 }).ok).toBe(false);
  });
  it('saves validated changes', () => {
    expect(saveRiskSettings({ maxTradesPerDay: 2 }).ok).toBe(true);
    expect(loadRiskSettings().maxTradesPerDay).toBe(2);
    expect(saveRiskSettings({ maxTradesPerDay: 0 }).ok).toBe(false);
    saveRiskSettings({ maxTradesPerDay: 3 });
  });
  it('persists ledgers per mode and only a reset clears the lock', () => {
    const store = new RiskStore();
    store.save({ ...initialState('PAPER', S, DAY), locked: 'test lock', equity: 4_000 });
    expect(store.load('PAPER', S, NOW).locked).toBe('test lock');
    const reset = store.resetLock('PAPER', S, 'test');
    expect(reset.locked).toBeNull();
    expect(reset.peakEquity).toBe(4_000);
    expect(store.load('LIVE', S, NOW).equity).toBe(5_000);
  });
});
