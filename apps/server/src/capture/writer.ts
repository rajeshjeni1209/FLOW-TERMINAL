import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { istDayKey, istMinutes } from '@flow/shared';

/** Minutes per file. A crash can only damage the file being written; every earlier slot is a closed, complete gzip. */
export const SLOT_MINUTES = 15;
/** Above this many bytes waiting for gzip/disk, new records are dropped (and counted) instead of growing memory. */
const MAX_PENDING_BYTES = 32 * 1024 * 1024;
const BATCH_BYTES = 64 * 1024;

const pad = (n: number) => String(n).padStart(2, '0');
/** "HHMM" (IST) of the 15-minute slot containing `ms`. */
export function slotLabel(ms: number): string {
  const m = Math.floor(istMinutes(ms) / SLOT_MINUTES) * SLOT_MINUTES;
  return `${pad(Math.floor(m / 60))}${pad(m % 60)}`;
}

export interface WriterStats { kind: string; records: number; dropped: number; files: string[]; errors: string[] }

/**
 * Append-only NDJSON → gzip writer that starts a new file every 15 minutes (IST slots) and on every restart.
 * File names never repeat (`<kind>_<HHMM>_<openedAtMs>.ndjson.gz`), so nothing is ever overwritten.
 * Writes are asynchronous (zlib + fs streams); `write` only serialises one line, so the event loop is never blocked.
 * Errors are recorded, never thrown: a capture failure must not affect the rest of the server.
 */
export class RollingGzipWriter {
  private gzip?: zlib.Gzip;
  private file?: fs.WriteStream;
  private slot = '';
  private day = '';
  /** Lines not yet handed to gzip: one compress call per batch, not per tick. */
  private lines: string[] = [];
  private lineBytes = 0;
  /** Every file still being finished, including earlier slots; `close` waits for all of them. */
  private open = new Map<fs.WriteStream, { gzip: zlib.Gzip; done: Promise<void> }>();
  readonly stats: WriterStats;

  constructor(private rootDir: string, readonly kind: string, private now: () => number = Date.now) {
    this.stats = { kind, records: 0, dropped: 0, files: [], errors: [] };
  }

  write(record: object): void {
    const at = this.now();
    try {
      this.rotateIfNeeded(at);
      if (!this.gzip) { this.stats.dropped++; return; }
      if (this.pendingBytes() > MAX_PENDING_BYTES) { this.stats.dropped++; return; }
      const line = JSON.stringify(record) + '\n';
      this.lines.push(line);
      this.lineBytes += line.length;
      if (this.lineBytes >= BATCH_BYTES) this.drainLines();
      this.stats.records++;
    } catch (error) {
      this.stats.dropped++;
      this.fail(error);
    }
  }

  /** Starts the next file when the 15-minute slot (or the IST day) changed. Also called by the capture timer. */
  rotateIfNeeded(at = this.now()): void {
    const day = istDayKey(at), slot = slotLabel(at);
    if (this.gzip && day === this.day && slot === this.slot) return;
    this.closeCurrent();
    try {
      const dir = path.join(this.rootDir, day);
      fs.mkdirSync(dir, { recursive: true });
      const name = path.join(dir, `${this.kind}_${slot}_${at}.ndjson.gz`);
      const file = fs.createWriteStream(name, { flags: 'wx' });
      const gzip = zlib.createGzip({ level: 6 });
      file.on('error', e => this.fail(e));
      gzip.on('error', e => this.fail(e));
      this.open.set(file, { gzip, done: new Promise<void>(resolve => file.once('close', () => { this.open.delete(file); resolve(); })) });
      gzip.pipe(file);
      this.gzip = gzip; this.file = file; this.day = day; this.slot = slot;
      this.stats.files.push(name);
    } catch (error) {
      this.gzip = undefined; this.file = undefined;
      this.fail(error);
    }
  }

  /** Pushes buffered data to disk without closing the gzip member (a crash then loses at most the last few seconds). */
  flush(): void {
    try { this.drainLines(); this.gzip?.flush(zlib.constants.Z_SYNC_FLUSH); } catch (error) { this.fail(error); }
  }

  /** Bytes still waiting to be compressed or written. */
  pendingBytes(): number {
    let n = this.lineBytes;
    for (const [file, { gzip }] of this.open) n += gzip.writableLength + file.writableLength;
    return n;
  }

  private drainLines(): void {
    if (!this.lines.length || !this.gzip) return;
    this.gzip.write(this.lines.join(''));
    this.lines = []; this.lineBytes = 0;
  }

  async close(): Promise<void> {
    this.closeCurrent();
    await Promise.all([...this.open.values()].map(o => o.done));
  }

  private closeCurrent(): void {
    const gzip = this.gzip;
    try { this.drainLines(); } catch (error) { this.fail(error); }
    this.gzip = undefined; this.file = undefined; this.slot = ''; this.day = '';
    try { gzip?.end(); } catch (error) { this.fail(error); }
  }

  private fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (this.stats.errors.length < 50) this.stats.errors.push(`${new Date(this.now()).toISOString()} ${message}`);
  }
}

async function gzipSize(file: string): Promise<number | null> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size < 20) return null;
    const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, size - 4);
    return buffer.readUInt32LE(0);
  } finally { await handle.close(); }
}

/** Reads every record of one gzip NDJSON file. A truncated tail (crash mid-write) is tolerated and reported. */
export async function readNdjsonGz(file: string, onRecord: (r: any) => void): Promise<{ records: number; truncated: boolean; badLines: number }> {
  const { createInterface } = await import('node:readline');
  const input = fs.createReadStream(file).pipe(zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }));
  let truncated = false, records = 0, badLines = 0, bytes = 0;
  input.on('error', () => { truncated = true; });
  input.on('data', (c: Buffer) => { bytes += c.length; });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line) continue;
      try { onRecord(JSON.parse(line)); records++; } catch { badLines++; }
    }
  } catch { truncated = true; }
  // The gzip trailer holds the uncompressed size; a file cut off by a crash has no matching trailer.
  if (!truncated) truncated = (await gzipSize(file)) !== bytes % 2 ** 32;
  return { records, truncated, badLines };
}

/** Capture files of one kind for a day folder, in time order (slot, then open time). */
export function dayFiles(dayDir: string, kind: string): string[] {
  if (!fs.existsSync(dayDir)) return [];
  return fs.readdirSync(dayDir)
    .filter(f => f.startsWith(`${kind}_`) && f.endsWith('.ndjson.gz'))
    .sort((a, b) => Number(a.split('_')[2]?.split('.')[0]) - Number(b.split('_')[2]?.split('.')[0]))
    .map(f => path.join(dayDir, f));
}
