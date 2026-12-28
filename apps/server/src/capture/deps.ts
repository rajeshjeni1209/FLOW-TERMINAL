import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { istDayKey, istTimeOnDay } from '@flow/shared';
import { config } from '../config.js';
import { sqliteDb } from '../db/database.js';
import { mailConfigured, sendAlertMail } from '../auth/mailer.js';
import type { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import type { SahiInstrumentProvider } from '../infrastructure/SahiInstrumentProvider.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { OptionResolver, optionUniverse, underlyingSymbol } from '../strategy/options.js';
import { analyzeDay, renderDayReport } from './analysis.js';
import { backupDay } from './backup.js';
import { diskFreePct, OWNER, type CaptureDeps, type FutContract } from './service.js';

const toIso = (ddmmyyyy: string) => ddmmyyyy.split('-').reverse().join('-');
const RESOLVER_TTL_MS = 10 * 60_000;

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout).trim()));
  });
}

/** Clock state: NTP sync flag and offset from the OS (Linux: timedatectl / chronyc), plus the offset to Sahi's HTTP Date header (±0.5 s). */
export async function clockCheck(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { checkedAt: Date.now(), platform: process.platform };
  if (process.platform === 'linux') {
    out.ntpSynchronized = await run('timedatectl', ['show', '-p', 'NTPSynchronized', '--value']);
    const chrony = await run('chronyc', ['-n', 'tracking']);
    const m = chrony?.match(/System time\s*:\s*([\d.]+) seconds (fast|slow)/);
    out.chronyOffsetMs = m ? Number(m[1]) * 1000 * (m[2] === 'fast' ? 1 : -1) : null;
  } else if (process.platform === 'win32') {
    const w = await run('w32tm', ['/query', '/status']);
    out.w32tm = w ? w.split(/\r?\n/).filter(l => /Source|Last Successful Sync|Leap/i.test(l)).map(l => l.trim()) : null;
  }
  try {
    const sent = Date.now();
    const response = await fetch(config.SAHI_API_BASE_URL, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    const received = Date.now();
    const date = response.headers.get('date');
    // Positive = this machine is ahead of the server. HTTP Date has 1-second resolution.
    out.httpDateOffsetMs = date ? Math.round((sent + received) / 2 - Date.parse(date) - 500) : null;
    out.httpRoundTripMs = received - sent;
  } catch (error) { out.httpDateError = String(error); }
  return out;
}

/** Real dependencies: scrip master + Sahi market data only (token scope marketdata.read). No order, funds or account endpoint is reachable from here. */
export function captureDeps(opts: { rest: SahiRestMarketDataProvider; stream: SahiMarketDataProvider; auth: SahiAuthService; instruments: SahiInstrumentProvider; log: CaptureDeps['log']; warn: CaptureDeps['log'] }): CaptureDeps {
  const { rest, stream, auth } = opts;
  const resolvers = new Map<number, { at: number; resolver: OptionResolver }>();
  const resolverFor = async (underlyingId: number) => {
    const c = resolvers.get(underlyingId);
    if (c && Date.now() - c.at < RESOLVER_TTL_MS) return c.resolver;
    const symbol = await underlyingSymbol(underlyingId, rest);
    if (!symbol) return null;
    const resolver = new OptionResolver(optionUniverse(symbol));
    resolvers.set(underlyingId, { at: Date.now(), resolver });
    return resolver;
  };
  return {
    now: () => Date.now(),
    refreshMaster: async () => { const n = await opts.instruments.refreshIfStale(); if (n) { resolvers.clear(); opts.log('Scrip master refreshed for the order-flow capture', { count: n }); } },
    pin: (ids, mode) => stream.pin(ids, mode, OWNER),
    unpin: ids => stream.unpin(ids, OWNER),
    futures: async (underlyingId, at): Promise<FutContract[]> => {
      const symbol = await underlyingSymbol(underlyingId, rest);
      if (!symbol) return [];
      const day = istDayKey(at);
      return (sqliteDb.prepare(`SELECT id, symbol, expiry_date, lot_size FROM instruments WHERE underlying_symbol=? AND instrument_type='FUTIDX' AND expiry_date IS NOT NULL`)
        .all(symbol) as { id: number; symbol: string | null; expiry_date: string; lot_size: number | null }[])
        .map(r => ({ id: r.id, symbol: r.symbol, expiry: toIso(r.expiry_date), lotSize: r.lot_size }))
        .filter(f => f.expiry > day || (f.expiry === day && at < istTimeOnDay(at, '15:30')))
        .sort((a, b) => a.expiry.localeCompare(b.expiry));
    },
    prevDayVolume: async (id, at) => {
      const dayStart = istTimeOnDay(at, '00:00');
      const rows = ((await rest.getCandles(id, '1d', dayStart - 14 * 86_400_000, dayStart - 1)).candles as number[][])
        .filter(r => Array.isArray(r) && r.length >= 6 && r[0] < dayStart && (r[5] > 0 || r[2] > r[3]))
        .sort((a, b) => a[0] - b[0]);
      const last = rows.at(-1);
      return last ? { day: istDayKey(last[0]), volume: Number(last[5]) } : null;
    },
    optionBand: async (underlyingId, at, spot, n) => (await resolverFor(underlyingId))?.band(at, spot, n) ?? [],
    spotQuote: async id => (await rest.getQuotes([id]))[String(id)]?.lastTradePrice ?? null,
    tokenExpiresAt: () => auth.expiresAt(),
    streamStatus: () => stream.status(),
    diskFreePct,
    clockCheck,
    alert: (key, message) => {
      opts.warn(`Order-flow capture ALERT: ${message}`, { key });
      if (mailConfigured && config.APP_RECOVERY_EMAIL)
        void sendAlertMail(config.APP_RECOVERY_EMAIL, `FLOW TERMINAL capture alert: ${key}`, `${message}\n\nTime: ${new Date().toISOString()}\nThis is an automatic order-flow capture alert. No orders are involved.`)
          .catch(error => opts.warn('Capture alert mail failed', { err: String(error) }));
    },
    afterClose: async (dayDir, day) => {
      if (!fs.existsSync(dayDir)) return;
      const from = istTimeOnDay(Date.parse(`${day}T06:00:00Z`), '09:15'), to = istTimeOnDay(Date.parse(`${day}T06:00:00Z`), '15:30');
      let feed: string | null = null, setup1Valid: boolean | null = null;
      try {
        const analysis = await analyzeDay(dayDir, { candles: async id => (await rest.getCandles(id, '1m', from, to - 1)).candles as number[][] });
        await fs.promises.writeFile(path.join(dayDir, 'analysis.json'), JSON.stringify(analysis, null, 2));
        await fs.promises.writeFile(path.join(dayDir, 'CAPTURE_REPORT.md'), renderDayReport(analysis));
        feed = analysis.feed.answer; setup1Valid = analysis.setup1.valid;
      } catch (error) { opts.warn('Order-flow day analysis failed (raw files are safe)', { err: String(error) }); }
      const b = await backupDay(dayDir, config.ORDERFLOW_BACKUP_DIR);
      opts.log('Order-flow day closed', { day, feed, setup1Valid, backupCopied: b.copied, backupMismatched: b.mismatched.length });
      if (b.mismatched.length) opts.warn('Order-flow backup checksum mismatch', { files: b.mismatched });
    },
    log: opts.log
  };
}
