import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { SERVER_ROOT } from '../config.js';

/*
 * Read-only access to the validated third-party 1-minute NIFTY/SENSEX options dataset kept unmodified under
 * data/external/ (see docs/options-research/HISTORICAL_DATA_SOURCE_MATRIX.md). Each tar holds gzip JSON files
 * "rolling/<SYMBOL>_<from>.json.gz" covering a few days of ATM±10 nearest-weekly CE/PE series with the spot.
 * The tar is parsed in Node (no external tar binary); only the entry for the requested day is read.
 */

const gunzip = promisify(zlib.gunzip);
export const DATASET_DIR = path.join(SERVER_ROOT, 'data', 'external', 'dhan-github-nifty-sensex-1min', 'data-v1');

interface Entry { tar: string; name: string; offset: number; size: number; symbol: string; from: string }

/** Lists the regular files of a (ustar / v7) tar: name, data offset and size, by walking the 512-byte headers. */
export function listTar(file: string): { name: string; offset: number; size: number }[] {
  const fd = fs.openSync(file, 'r'); const out: { name: string; offset: number; size: number }[] = [];
  try {
    const total = fs.fstatSync(fd).size; const h = Buffer.alloc(512); let pos = 0;
    while (pos + 512 <= total) {
      fs.readSync(fd, h, 0, 512, pos);
      if (h.every(b => b === 0)) break;
      const str = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0[\s\S]*$/, '');
      const size = parseInt(str(124, 136).trim() || '0', 8); const type = String.fromCharCode(h[156] || 48);
      const prefix = str(257, 263).startsWith('ustar') ? str(345, 500) : '';
      const name = (prefix ? prefix + '/' : '') + str(0, 100);
      if (type === '0' || type === '\0') out.push({ name, offset: pos + 512, size });
      pos += 512 + Math.ceil(size / 512) * 512;
    }
  } finally { fs.closeSync(fd); }
  return out;
}

export interface DatasetDay {
  symbol: string; date: string;
  /** [IST minute, spot rupees] */
  spot: [number, number][];
  /** "strike|CE" → [IST minute, open, close] rupees */
  legs: Map<string, [number, number, number][]>;
}

const IST = 19_800_000;
const day = (s: number) => new Date(s * 1000 + IST).toISOString().slice(0, 10);
const mod = (s: number) => { const d = new Date(s * 1000 + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

export class DatasetStore {
  private entries: Entry[] | null = null;
  private cache = new Map<string, DatasetDay | null>();

  available(): boolean { return fs.existsSync(DATASET_DIR); }

  private index(): Entry[] {
    if (this.entries) return this.entries;
    const list: Entry[] = [];
    if (this.available()) for (const tar of fs.readdirSync(DATASET_DIR).filter(f => /^dhan_rolling_20\d\d\.tar$/.test(f)).sort()) {
      for (const e of listTar(path.join(DATASET_DIR, tar))) {
        const m = /^rolling\/([A-Z]+)_(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(e.name);
        if (m) list.push({ tar: path.join(DATASET_DIR, tar), ...e, symbol: m[1], from: m[2] });
      }
    }
    this.entries = list.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.from.localeCompare(b.from));
    return this.entries;
  }

  /** Coverage per symbol (first and last file start dates; the last file may run a day or two further). */
  coverage(): { symbol: string; from: string; to: string }[] {
    const by = new Map<string, string[]>(); for (const e of this.index()) (by.get(e.symbol) ?? by.set(e.symbol, []).get(e.symbol)!).push(e.from);
    return [...by].map(([symbol, d]) => ({ symbol, from: d[0], to: d[d.length - 1] }));
  }

  async day(symbol: string, date: string): Promise<DatasetDay | null> {
    const key = `${symbol}|${date}`; if (this.cache.has(key)) return this.cache.get(key)!;
    const cands = this.index().filter(e => e.symbol === symbol && e.from <= date).slice(-2).reverse();
    let result: DatasetDay | null = null;
    for (const e of cands) {
      const fd = await fs.promises.open(e.tar, 'r');
      let raw: Buffer;
      try { raw = Buffer.alloc(e.size); await fd.read(raw, 0, e.size, e.offset); } finally { await fd.close(); }
      const j = JSON.parse((await gunzip(raw)).toString('utf8'));
      const spot = new Map<number, number>(); const legs = new Map<string, Map<number, [number, number, number]>>();
      for (const [name, s] of Object.entries(j.series as Record<string, { timestamp: number[]; spot: number[]; strike: number[]; open: number[]; close: number[] }>)) {
        const type = name.endsWith('CALL') ? 'CE' : 'PE';
        s.timestamp.forEach((t, i) => {
          if (day(t) !== date) return; const m = mod(t); if (m < 555 || m > 929) return;
          if (!spot.has(m)) spot.set(m, s.spot[i]);
          const k = `${s.strike[i]}|${type}`; const L = legs.get(k) ?? legs.set(k, new Map()).get(k)!;
          if (!L.has(m)) L.set(m, [m, s.open[i], s.close[i]]);
        });
      }
      if (spot.size) { result = { symbol, date, spot: [...spot].sort((a, b) => a[0] - b[0]), legs: new Map([...legs].map(([k, L]) => [k, [...L.values()].sort((a, b) => a[0] - b[0])])) }; break; }
    }
    if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, result);
    return result;
  }
}
