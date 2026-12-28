// Compares the two copies of a date that appears in two rolling files (read-only). Usage: tsx check-duplicates.ts <dir> <date> [date...]
import fs from 'node:fs'; import path from 'node:path';
import { listTar, readJsonGz, istDate, istMinute, type RollingFile } from './tar.js';
const DIR = process.argv[2]; const ONLY = new Set(process.argv.slice(3)); const seen = new Map<string, Map<string, string>>();
for (const tar of fs.readdirSync(DIR).filter((f) => /^dhan_rolling_20\d\d\.tar$/.test(f)).sort()) for (const e of listTar(path.join(DIR, tar))) {
  if (!/^rolling\/NIFTY_/.test(e.name)) continue; const j = readJsonGz<RollingFile>(path.join(DIR, tar), e);
  const rows = new Map<string, Map<string, string>>();
  for (const [k, s] of Object.entries(j.series)) s.timestamp.forEach((t, i) => { const d = istDate(t); (rows.get(d) ?? rows.set(d, new Map()).get(d)!).set(`${k}@${istMinute(t)}`, [s.strike[i], s.open[i], s.high[i], s.low[i], s.close[i], s.volume[i], s.oi[i], s.spot[i]].join()); });
  for (const [d, m] of rows) { if (ONLY.size && !ONLY.has(d)) continue; const prev = seen.get(d); if (!prev) { seen.set(d, m); continue; }
    let same = 0, diff = 0, onlyA = 0; for (const [k, v] of prev) { const w = m.get(k); if (w == null) onlyA++; else if (w === v) same++; else diff++; }
    console.log(d, `${e.name}`, { same, diff, onlyFirst: onlyA, onlySecond: [...m.keys()].filter((k) => !prev.has(k)).length }); }
}
