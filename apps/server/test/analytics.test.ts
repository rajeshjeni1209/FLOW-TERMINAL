import { describe, expect, it } from 'vitest';
import { AnalyticsEngine } from '../src/application/AnalyticsEngine.js';

describe('analytics engine', () => {
  it('does not generate signals for stale data', () => {
    const result = new AnalyticsEngine().analyze(1, [{timestamp:1,open:100,high:101,low:99,close:100,volume:10}], true);
    expect(result.direction).toBe('NEUTRAL');
    expect(result.score).toBe(0);
  });

  it('calculates bullish alignment for rising closes', () => {
    const candles = Array.from({length:60}, (_, i) => ({ timestamp:i, open:100+i, high:102+i, low:99+i, close:100+i, volume:100 }));
    const result = new AnalyticsEngine().analyze(1,candles,false);
    expect(result.direction).toBe('BULLISH');
  });
});
