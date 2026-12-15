/*
 * Strategy CLI (no server, no Sahi calls).
 *   npm run strategy -- validate <file.json> [--underlying <instrumentId>]
 *   npm run strategy -- templates
 */
import fs from 'node:fs';
import path from 'node:path';
import { validateStrategy } from '../strategy/schema.js';
import { loadTemplates } from '../strategy/templates.js';

const [command, file, ...rest] = process.argv.slice(2);

function fail(message: string): never { console.error(message); process.exit(1); }

if (command === 'templates') {
  for (const t of loadTemplates()) console.log(`${t.file}\t${String(t.config.name)}`);
} else if (command === 'validate') {
  if (!file) fail('Usage: npm run strategy -- validate <file.json> [--underlying <instrumentId>]');
  const config = JSON.parse(fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), file), 'utf8')) as Record<string, any>;
  const underlying = rest.indexOf('--underlying');
  if (underlying >= 0) config.instrument = { ...config.instrument, underlyingId: Number(rest[underlying + 1]) };
  const result = validateStrategy(config);
  if (!result.ok) fail(`INVALID ${file}\n  - ${result.errors.join('\n  - ')}`);
  console.log(`VALID ${file}: ${result.config.name} (${result.config.timeframe}, ${result.config.direction}, ${result.config.entry.rules.length} entry rules)`);
} else {
  fail('Commands: validate <file.json> [--underlying <id>] | templates');
}
