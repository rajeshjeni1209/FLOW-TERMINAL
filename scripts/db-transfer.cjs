// Copies the local SQLite database for moving to another computer (used by export-data.ps1 / import-data.ps1).
//   node scripts/db-transfer.cjs export <source.sqlite> <target.sqlite>   online backup (safe while the app runs),
//                                                                          cached Sahi tokens removed, compacted
//   node scripts/db-transfer.cjs check <file.sqlite>                      integrity check + row counts
// Never prints secrets.
const Database = require('better-sqlite3');
const fs = require('fs');

const [, , mode, a, b] = process.argv;

const counts = db => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  const pick = ['instruments', 'candles', 'paper_orders', 'paper_positions', 'practice_trades', 'autopaper_settings', 'autopaper_trades', 'watchlists', 'strategies'];
  return pick.filter(t => tables.includes(t)).map(t => `${t} ${db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n}`).join(', ');
};

(async () => {
  if (mode === 'export') {
    if (!fs.existsSync(a)) throw new Error(`Database not found: ${a}`);
    if (fs.existsSync(b)) fs.rmSync(b);
    const src = new Database(a, { readonly: true, fileMustExist: true });
    await src.backup(b);
    src.close();
    const dst = new Database(b);
    // Tokens are tied to this machine's session and expire at 06:00 IST; the new computer mints its own.
    const hasTokens = dst.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_tokens'").get();
    if (hasTokens) dst.prepare('DELETE FROM auth_tokens').run();
    dst.pragma('journal_mode = DELETE');
    dst.exec('VACUUM');
    console.log(`Copied (tokens removed): ${counts(dst)}`);
    dst.close();
  } else if (mode === 'check') {
    const db = new Database(a, { readonly: true, fileMustExist: true });
    const ok = db.pragma('integrity_check', { simple: true });
    console.log(`Integrity: ${ok}. ${counts(db)}`);
    db.close();
    if (ok !== 'ok') process.exit(1);
  } else {
    console.error('usage: node scripts/db-transfer.cjs export <source> <target> | check <file>');
    process.exit(2);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
