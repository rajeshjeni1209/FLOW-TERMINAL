import type { StrategyConfig, StrategyEvaluation } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

export interface StoredStrategy { id: number; name: string; config: StrategyConfig; createdAt: number; updatedAt: number }
type Row = { id: number; name: string; config_json: string; created_at: number; updated_at: number };

const toStored = (r: Row): StoredStrategy => ({ id: r.id, name: r.name, config: JSON.parse(r.config_json) as StrategyConfig, createdAt: r.created_at, updatedAt: r.updated_at });

/** Strategies are stored as validated JSON configs; evaluations are an append-only audit log. */
export class StrategyRepository {
  list(): StoredStrategy[] {
    return (sqliteDb.prepare(`SELECT * FROM strategies ORDER BY updated_at DESC`).all() as Row[]).map(toStored);
  }

  get(id: number): StoredStrategy | undefined {
    const row = sqliteDb.prepare(`SELECT * FROM strategies WHERE id=?`).get(id) as Row | undefined;
    return row && toStored(row);
  }

  create(config: StrategyConfig): StoredStrategy {
    const now = Date.now();
    const result = sqliteDb.prepare(`INSERT INTO strategies(name, config_json, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(config.name, JSON.stringify(config), now, now);
    return this.get(Number(result.lastInsertRowid))!;
  }

  update(id: number, config: StrategyConfig): StoredStrategy | undefined {
    sqliteDb.prepare(`UPDATE strategies SET name=?, config_json=?, updated_at=? WHERE id=?`).run(config.name, JSON.stringify(config), Date.now(), id);
    return this.get(id);
  }

  delete(id: number): boolean {
    return sqliteDb.prepare(`DELETE FROM strategies WHERE id=?`).run(id).changes > 0;
  }

  recordEvaluation(e: StrategyEvaluation): void {
    sqliteDb.prepare(`INSERT INTO strategy_evaluations(strategy_id, instrument_id, mode, signal, score, freshness, candle_time, evaluated_at, result_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(e.strategyId, e.instrumentId, e.mode, e.signal, e.score, e.freshness.status, e.candleTime, e.evaluatedAt, JSON.stringify(e));
  }

  evaluations(strategyId: number, limit = 50): StrategyEvaluation[] {
    return (sqliteDb.prepare(`SELECT result_json FROM strategy_evaluations WHERE strategy_id=? ORDER BY evaluated_at DESC LIMIT ?`).all(strategyId, limit) as { result_json: string }[])
      .map(r => JSON.parse(r.result_json) as StrategyEvaluation);
  }
}
