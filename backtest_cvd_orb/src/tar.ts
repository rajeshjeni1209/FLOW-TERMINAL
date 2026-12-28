// Read-only access to the raw dataset tars. Nothing is extracted to disk and the tars are never written.
import fs from 'node:fs';
import zlib from 'node:zlib';

export interface TarEntry { name: string; offset: number; size: number }

export function listTar(file: string): TarEntry[] {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const h = Buffer.alloc(512);
    const out: TarEntry[] = [];
    let pos = 0;
    while (pos + 512 <= total) {
      fs.readSync(fd, h, 0, 512, pos);
      if (h.every((b) => b === 0)) break;
      const str = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0[\s\S]*$/, '');
      const size = parseInt(str(124, 136).trim() || '0', 8);
      const type = String.fromCharCode(h[156] || 48);
      const prefix = str(257, 263).startsWith('ustar') ? str(345, 500) : '';
      const name = (prefix ? prefix + '/' : '') + str(0, 100);
      if (type === '0' || type === '\0') out.push({ name, offset: pos + 512, size });
      pos += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

export function readJsonGz<T = unknown>(file: string, e: TarEntry): T {
  const fd = fs.openSync(file, 'r');
  try {
    const raw = Buffer.alloc(e.size);
    fs.readSync(fd, raw, 0, e.size, e.offset);
    return JSON.parse(zlib.gunzipSync(raw).toString('utf8')) as T;
  } finally {
    fs.closeSync(fd);
  }
}

export interface RollingSeries {
  open: number[]; high: number[]; low: number[]; close: number[]; volume: number[];
  iv: (number | null)[]; oi: (number | null)[]; strike: number[]; spot: (number | null)[]; timestamp: number[];
}
export interface RollingFile { index: string; from: string; to: string; errors?: Record<string, unknown>; series: Record<string, RollingSeries> }

export const IST_MS = 19_800_000;
export const istDate = (sec: number) => new Date(sec * 1000 + IST_MS).toISOString().slice(0, 10);
export const istMinute = (sec: number) => { const d = new Date(sec * 1000 + IST_MS); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
