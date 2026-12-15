import { sqliteDb } from '../../db/database.js';
import { SUMMARY_COLUMNS } from '../../infrastructure/SahiInstrumentProvider.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

const itemColumns = SUMMARY_COLUMNS.split(',').map(c => `i.${c.trim()}`).join(', ');

export const watchlistRoutes: RouteModule = (app) => {
  app.get('/api/watchlists', async () => {
    const watchlists = sqliteDb.prepare(`SELECT id, name FROM watchlists ORDER BY name`).all() as { id: number; name: string }[];
    const items = sqliteDb.prepare(`SELECT ${itemColumns} FROM watchlist_items wi JOIN instruments i ON i.id=wi.instrument_id
      WHERE wi.watchlist_id=? ORDER BY wi.added_at`);
    return watchlists.map(w => ({ ...w, instruments: items.all(w.id) }));
  });

  app.post<{ Body: { name?: string } }>('/api/watchlists', async (request, reply) => {
    const name = request.body?.name?.trim();
    if (!name) throw new HttpError(400, 'Watchlist name is required');
    if (name.length > 40) throw new HttpError(400, 'Watchlist name must be 40 characters or fewer');
    try {
      const result = sqliteDb.prepare(`INSERT INTO watchlists(name, created_at) VALUES (?, ?)`).run(name, Date.now());
      return reply.code(201).send({ id: Number(result.lastInsertRowid), name });
    } catch { throw new HttpError(409, 'Watchlist already exists'); }
  });

  app.delete('/api/watchlists/:id', async (request) => {
    sqliteDb.prepare(`DELETE FROM watchlists WHERE id=?`).run(parseId((request.params as { id: string }).id));
    return { ok: true };
  });

  app.post<{ Body: { instrumentId?: unknown } }>('/api/watchlists/:id/items', async (request) => {
    const watchlistId = parseId((request.params as { id: string }).id);
    const instrumentId = parseId(request.body?.instrumentId, 'instrumentId');
    if (!sqliteDb.prepare(`SELECT 1 FROM watchlists WHERE id=?`).get(watchlistId)) throw new HttpError(404, 'Watchlist not found');
    sqliteDb.prepare(`INSERT OR IGNORE INTO watchlist_items(watchlist_id, instrument_id, added_at) VALUES (?, ?, ?)`).run(watchlistId, instrumentId, Date.now());
    return { ok: true };
  });

  app.delete('/api/watchlists/:id/items/:instrumentId', async (request) => {
    const params = request.params as { id: string; instrumentId: string };
    sqliteDb.prepare(`DELETE FROM watchlist_items WHERE watchlist_id=? AND instrument_id=?`).run(parseId(params.id), parseId(params.instrumentId, 'instrumentId'));
    return { ok: true };
  });
};
