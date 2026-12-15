import { istDayKey, type ForwardEvent, type ForwardEventType, type ForwardOutcome, type ForwardSignal, type ForwardSignalSnapshot, type StrategyDirection } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

type SignalRow = {
  id: number; strategy_id: number; instrument_id: number; trade_date: string; candle_time: number; signal_time: number; evaluated_at: number;
  latency_ms: number; direction: StrategyDirection; score: number; overlap: number; signal_json: string; outcome_json: string | null; status: 'OPEN' | 'CLOSED';
};

const toSignal = (r: SignalRow): ForwardSignal => ({
  id: r.id, strategyId: r.strategy_id, instrumentId: r.instrument_id, tradeDate: r.trade_date, candleTime: r.candle_time, signalTime: r.signal_time,
  evaluatedAt: r.evaluated_at, latencyMs: r.latency_ms, direction: r.direction, score: r.score, overlap: !!r.overlap,
  snapshot: JSON.parse(r.signal_json) as ForwardSignalSnapshot, outcome: r.outcome_json ? JSON.parse(r.outcome_json) as ForwardOutcome : null, status: r.status
});

/** Forward-test persistence: which strategies run, every live signal with its later outcome, and data-quality events. */
export class ForwardRepository {
  tests(): { strategyId: number; enabled: boolean }[] {
    return (sqliteDb.prepare(`SELECT strategy_id, enabled FROM forward_tests`).all() as { strategy_id: number; enabled: number }[])
      .map(r => ({ strategyId: r.strategy_id, enabled: !!r.enabled }));
  }

  setEnabled(strategyId: number, enabled: boolean): void {
    const now = Date.now();
    sqliteDb.prepare(`INSERT INTO forward_tests(strategy_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(strategy_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`).run(strategyId, enabled ? 1 : 0, now, now);
  }

  /** Inserts a signal; returns null if this strategy already has a signal for that candle (duplicate). */
  insertSignal(s: Omit<ForwardSignal, 'id' | 'outcome' | 'status'>): number | null {
    try {
      const r = sqliteDb.prepare(`INSERT INTO forward_signals(strategy_id, instrument_id, trade_date, candle_time, signal_time, evaluated_at, latency_ms,
        direction, score, overlap, signal_json, outcome_json, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'OPEN', ?)`)
        .run(s.strategyId, s.instrumentId, s.tradeDate, s.candleTime, s.signalTime, s.evaluatedAt, s.latencyMs, s.direction, s.score, s.overlap ? 1 : 0, JSON.stringify(s.snapshot), Date.now());
      return Number(r.lastInsertRowid);
    } catch (error) {
      if (String(error).includes('UNIQUE')) return null;
      throw error;
    }
  }

  updateOutcome(id: number, outcome: ForwardOutcome): void {
    sqliteDb.prepare(`UPDATE forward_signals SET outcome_json=?, status=?, updated_at=? WHERE id=?`).run(JSON.stringify(outcome), outcome.final ? 'CLOSED' : 'OPEN', Date.now(), id);
  }

  signals(date: string, strategyId?: number): ForwardSignal[] {
    const rows = strategyId != null
      ? sqliteDb.prepare(`SELECT * FROM forward_signals WHERE trade_date=? AND strategy_id=? ORDER BY candle_time`).all(date, strategyId)
      : sqliteDb.prepare(`SELECT * FROM forward_signals WHERE trade_date=? ORDER BY candle_time`).all(date);
    return (rows as SignalRow[]).map(toSignal);
  }

  openSignals(): ForwardSignal[] {
    return (sqliteDb.prepare(`SELECT * FROM forward_signals WHERE status='OPEN' ORDER BY candle_time`).all() as SignalRow[]).map(toSignal);
  }

  event(type: ForwardEventType, details: Record<string, unknown>, strategyId: number | null = null, time = Date.now()): void {
    sqliteDb.prepare(`INSERT INTO forward_events(time, trade_date, type, strategy_id, details_json) VALUES (?, ?, ?, ?, ?)`)
      .run(time, istDayKey(time), type, strategyId, JSON.stringify(details));
  }

  /** Events of a day: the strategy's own plus global ones (WebSocket). */
  events(date: string, strategyId?: number, types?: ForwardEventType[]): ForwardEvent[] {
    const rows = sqliteDb.prepare(`SELECT * FROM forward_events WHERE trade_date=? ${strategyId != null ? 'AND (strategy_id=? OR strategy_id IS NULL)' : ''} ORDER BY time`)
      .all(...(strategyId != null ? [date, strategyId] : [date])) as { id: number; time: number; trade_date: string; type: ForwardEventType; strategy_id: number | null; details_json: string }[];
    return rows.filter(r => !types || types.includes(r.type))
      .map(r => ({ id: r.id, time: r.time, tradeDate: r.trade_date, type: r.type, strategyId: r.strategy_id, details: JSON.parse(r.details_json) as Record<string, unknown> }));
  }
}
