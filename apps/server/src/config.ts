import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import dotenv from 'dotenv';

/** apps/server — relative paths in .env resolve against this, not the shell's cwd. */
export const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));

dotenv.config({ path: path.resolve(SERVER_ROOT, '../../.env'), quiet: true });

const optionalSecret = z.string().optional().transform(v => (v?.trim() ? v.trim() : undefined));

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  SAHI_KEY_ID: optionalSecret,
  SAHI_SECRET: optionalSecret,
  SAHI_TOTP_SECRET: optionalSecret,
  SAHI_AUTH_BASE_URL: z.string().url().default('https://apis.sahi.com'),
  SAHI_API_BASE_URL: z.string().url().default('https://direct.sahi.com'),
  SAHI_MARKETDATA_WS_URL: z.string().default('wss://direct.sahi.com/v1/stream/marketdata'),
  FLOW_DB_PATH: z.string().default('./data/flow.sqlite'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info')
});

const parsed = envSchema.parse(process.env);
export const config = {
  ...parsed,
  FLOW_DB_PATH: parsed.FLOW_DB_PATH === ':memory:' ? ':memory:' : path.resolve(SERVER_ROOT, parsed.FLOW_DB_PATH)
};
