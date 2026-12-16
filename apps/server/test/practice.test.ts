import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PracticeContract } from '@flow/shared';
import { fiveMinuteBars, practiceFill, practiceFlags, strikeStep } from '../src/practice/practice.js';
import { listTar } from '../src/practice/dataset.js';

// Synthetic values test pure logic only (allowed by CLAUDE.md); they never feed the running app.
const DAY0 = Date.UTC(2026, 0, 11, 18, 30); // 2026-01-12 00:00 IST

describe('fiveMinuteBars', () => {
  it('builds 09:15-aligned candles from complete 5-minute windows only', () => {
    const spot: [number, number][] = [[555, 100], [556, 103], [557, 99], [558, 101], [559, 102], [560, 102], [561, 104]];
    const b = fiveMinuteBars(spot, DAY0);
    expect(b).toEqual([{ timestamp: DAY0 + 555 * 60_000, open: 100, high: 103, low: 99, close: 102 }]); // 09:20 window incomplete → dropped
  });
});

describe('practiceFill (no look-ahead)', () => {
  const c: PracticeContract = { strike: 2_500_000, type: 'CE', bars: [[600, 10_000, 10_100], [601, 10_200, 10_300], [602, 10_400, 10_500], [604, 10_600, 10_700]] };
  it('fills a click at minute m at the next recorded open, with adverse slippage', () => {
    const f = practiceFill(c, 600, 602, 0.005);
    expect(f).toEqual({ entryMinute: 601, entryPrice: Math.round(10_200 * 1.005), exitMinute: 604, exitPrice: Math.round(10_600 * 0.995) });
  });
  it('exits at the last recorded close when the exit click is at the end of the data', () => {
    const f = practiceFill(c, 600, 604, 0);
    expect(f).toMatchObject({ exitMinute: 604, exitPrice: 10_700 });
  });
  it('rejects an exit before the entry and a click after the last recorded minute', () => {
    expect(practiceFill(c, 602, 601)).toHaveProperty('error');
    expect(practiceFill(c, 604, 604)).toHaveProperty('error');
  });
});

describe('practiceFlags', () => {
  it('flags entries outside 09:30–11:00, beyond 2 trades a day, and above 2 lots', () => {
    expect(practiceFlags({ entryClick: 600, lots: 2 }, 0)).toEqual([]);
    expect(practiceFlags({ entryClick: 560, lots: 2 }, 0)[0]).toMatch(/Outside/);
    expect(practiceFlags({ entryClick: 600, lots: 2 }, 2)[0]).toMatch(/#3/);
    expect(practiceFlags({ entryClick: 600, lots: 5 }, 0)[0]).toMatch(/5 lots/);
  });
});

describe('strikeStep', () => {
  it('returns the smallest positive gap', () => {
    expect(strikeStep([8_300_000, 8_310_000, 8_320_000, 8_310_000])).toBe(10_000);
    expect(strikeStep([100])).toBeNull();
  });
});

describe('listTar', () => {
  it('reads names, offsets and sizes of regular files from a ustar archive', () => {
    const header = (name: string, size: number) => { const h = Buffer.alloc(512); h.write(name, 0); h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write('0', 156); h.write('ustar\0', 257); return h; };
    const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
    const a = Buffer.from('hello'), b = Buffer.from('x'.repeat(600));
    const tar = Buffer.concat([header('rolling/NIFTY_2026-01-12.json.gz', a.length), pad(a), header('rolling/SENSEX_2026-01-12.json.gz', b.length), pad(b), Buffer.alloc(1024)]);
    const file = path.join(os.tmpdir(), `flow-test-${process.pid}.tar`); fs.writeFileSync(file, tar);
    try {
      const list = listTar(file);
      expect(list.map(e => e.name)).toEqual(['rolling/NIFTY_2026-01-12.json.gz', 'rolling/SENSEX_2026-01-12.json.gz']);
      expect(tar.subarray(list[0].offset, list[0].offset + list[0].size).toString()).toBe('hello');
      expect(list[1].size).toBe(600);
    } finally { fs.rmSync(file, { force: true }); }
  });
});
