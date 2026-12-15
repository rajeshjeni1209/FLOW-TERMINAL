import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteDb } from './database.js';

const migrationDir = fileURLToPath(new URL('../../drizzle', import.meta.url));
for (const file of fs.readdirSync(migrationDir).filter(f => f.endsWith('.sql')).sort()) {
  sqliteDb.exec(fs.readFileSync(path.join(migrationDir, file), 'utf8'));
}
console.log('SQLite migrations applied');
sqliteDb.close();
