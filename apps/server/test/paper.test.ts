import { describe, expect, it } from 'vitest';
import { PaperTradingEngine } from '../src/application/PaperTradingEngine.js';
import { currentMasterDayStart } from '../src/infrastructure/SahiInstrumentProvider.js';

describe('paper trading (in-memory DB)', () => {
  it('enforces scrip-master lot sizes', () => {
    expect(PaperTradingEngine.validateLot(75, 75)).toBeNull();
    expect(PaperTradingEngine.validateLot(50, 75)).toContain('lot size (75)');
    expect(PaperTradingEngine.validateLot(3, null)).toBeNull();
  });

  it('buys and sells against simulated cash only', () => {
    const paper = new PaperTradingEngine(10_000);
    paper.placePaperOrder(1, 'BUY', 2, 2_000);
    expect(paper.getAccount().cashPaise).toBe(6_000);
    expect(() => paper.placePaperOrder(1, 'BUY', 10, 2_000)).toThrow('Insufficient simulated cash');
    expect(() => paper.placePaperOrder(1, 'SELL', 3, 2_000)).toThrow('Insufficient simulated position');
    const account = paper.placePaperOrder(1, 'SELL', 2, 2_500);
    expect(account.cashPaise).toBe(11_000);
    expect(account.positions).toEqual([]);
    expect(account.orders.map(o => o.side)).toEqual(expect.arrayContaining(['BUY', 'SELL']));
  });
});

describe('scrip-master day boundary', () => {
  it('rolls over at 06:00 IST (00:30 UTC)', () => {
    expect(currentMasterDayStart(Date.UTC(2026, 0, 10, 0, 29))).toBe(Date.UTC(2026, 0, 9, 0, 30));
    expect(currentMasterDayStart(Date.UTC(2026, 0, 10, 0, 30))).toBe(Date.UTC(2026, 0, 10, 0, 30));
  });
});
