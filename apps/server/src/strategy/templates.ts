import fs from 'node:fs';
import path from 'node:path';
import { SERVER_ROOT } from '../config.js';

export const TEMPLATE_DIR = path.join(SERVER_ROOT, 'strategies', 'templates');

/** Templates omit instrument.underlyingId; the UI (or CLI --underlying) fills it from the scrip master. */
export function loadTemplates(): { file: string; config: Record<string, unknown> }[] {
  if (!fs.existsSync(TEMPLATE_DIR)) return [];
  return fs.readdirSync(TEMPLATE_DIR).filter(f => f.endsWith('.json')).sort()
    .map(file => ({ file, config: JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8')) as Record<string, unknown> }));
}
