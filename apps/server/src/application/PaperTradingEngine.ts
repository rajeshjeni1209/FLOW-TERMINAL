import type { JournalEntry, PaperAccount, PaperOrder, PaperPosition } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

export class PaperOrderError extends Error {}

/** Simulated, local-only account. There is no broker order code anywhere in this project. */
export class PaperTradingEngine {
  constructor(private startingCashPaise = 1_000_000_00) {
    sqliteDb.prepare(`INSERT OR IGNORE INTO paper_accounts(id,cash_paise,starting_cash_paise) VALUES (1,?,?)`).run(startingCashPaise, startingCashPaise);
  }

  getAccount(): PaperAccount {
    const account = sqliteDb.prepare(`SELECT cash_paise, starting_cash_paise FROM paper_accounts WHERE id=1`).get() as { cash_paise: number; starting_cash_paise: number };
    const positions = sqliteDb.prepare(`SELECT p.instrument_id AS instrumentId, COALESCE(i.symbol, i.company_name) AS symbol, p.quantity, p.average_price_paise AS averagePricePaise, p.updated_at AS updatedAt
      FROM paper_positions p LEFT JOIN instruments i ON i.id=p.instrument_id ORDER BY p.updated_at DESC`).all() as PaperPosition[];
    const orders = sqliteDb.prepare(`SELECT o.id, o.instrument_id AS instrumentId, COALESCE(i.symbol, i.company_name) AS symbol, o.side, o.quantity, o.price_paise AS pricePaise, o.status, o.created_at AS createdAt
      FROM paper_orders o LEFT JOIN instruments i ON i.id=o.instrument_id ORDER BY o.created_at DESC LIMIT 100`).all() as PaperOrder[];
    return { cashPaise: account.cash_paise, startingCashPaise: account.starting_cash_paise, positions, orders };
  }

  /** Lot-size rule from the scrip master; returns an error message or null. */
  static validateLot(quantity: number, lotSize: number | null | undefined): string | null {
    if (lotSize && lotSize > 1 && quantity % lotSize !== 0) return `Quantity must be a multiple of the lot size (${lotSize})`;
    return null;
  }

  placePaperOrder(instrumentId: number, side: 'BUY' | 'SELL', quantity: number, pricePaise: number): PaperAccount {
    if (!Number.isSafeInteger(instrumentId) || !['BUY', 'SELL'].includes(side) || !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(pricePaise) || pricePaise <= 0) {
      throw new PaperOrderError('Invalid paper order');
    }
    const cost = quantity * pricePaise;
    const tx = sqliteDb.transaction(() => {
      const account = sqliteDb.prepare(`SELECT cash_paise FROM paper_accounts WHERE id=1`).get() as { cash_paise: number };
      const position = sqliteDb.prepare(`SELECT quantity, average_price_paise FROM paper_positions WHERE instrument_id=?`).get(instrumentId) as { quantity: number; average_price_paise: number } | undefined;
      if (side === 'BUY' && cost > account.cash_paise) throw new PaperOrderError('Insufficient simulated cash');
      if (side === 'SELL' && (!position || position.quantity < quantity)) throw new PaperOrderError('Insufficient simulated position (short selling is not simulated)');
      const now = Date.now();
      if (side === 'BUY') {
        const oldQty = position?.quantity ?? 0;
        const newQty = oldQty + quantity;
        const avg = Math.round((oldQty * (position?.average_price_paise ?? 0) + cost) / newQty);
        sqliteDb.prepare(`INSERT INTO paper_positions(instrument_id,quantity,average_price_paise,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(instrument_id) DO UPDATE SET quantity=excluded.quantity,average_price_paise=excluded.average_price_paise,updated_at=excluded.updated_at`).run(instrumentId, newQty, avg, now);
        sqliteDb.prepare(`UPDATE paper_accounts SET cash_paise=cash_paise-? WHERE id=1`).run(cost);
      } else {
        const newQty = position!.quantity - quantity;
        if (newQty === 0) sqliteDb.prepare(`DELETE FROM paper_positions WHERE instrument_id=?`).run(instrumentId);
        else sqliteDb.prepare(`UPDATE paper_positions SET quantity=?,updated_at=? WHERE instrument_id=?`).run(newQty, now, instrumentId);
        sqliteDb.prepare(`UPDATE paper_accounts SET cash_paise=cash_paise+? WHERE id=1`).run(cost);
      }
      sqliteDb.prepare(`INSERT INTO paper_orders(instrument_id,side,quantity,price_paise,status,created_at) VALUES(?,?,?,?,?,?)`).run(instrumentId, side, quantity, pricePaise, 'FILLED', now);
    });
    tx();
    return this.getAccount();
  }

  addJournal(instrumentId: number, thesis: string, action: string): void {
    sqliteDb.prepare(`INSERT INTO journal_entries(instrument_id,thesis,action,created_at) VALUES(?,?,?,?)`).run(instrumentId, thesis.trim(), action.trim(), Date.now());
  }

  getJournal(): JournalEntry[] {
    return sqliteDb.prepare(`SELECT j.id, j.instrument_id AS instrumentId, COALESCE(i.symbol, i.company_name) AS symbol, j.thesis, j.action, j.created_at AS createdAt
      FROM journal_entries j LEFT JOIN instruments i ON i.id=j.instrument_id ORDER BY j.created_at DESC LIMIT 200`).all() as JournalEntry[];
  }
}
