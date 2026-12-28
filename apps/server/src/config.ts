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
  // App login. The default password is only used to create the first password hash (when none is stored yet).
  APP_DEFAULT_PASSWORD: optionalSecret,
  /** Where "Forgot password" sends the one-time code. Codes are only ever sent here, never to an address typed on screen. */
  APP_RECOVERY_EMAIL: z.string().optional().transform(v => (v?.trim() ? v.trim() : undefined)).pipe(z.string().email().optional()),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  /** true = TLS from the start (port 465); false = STARTTLS upgrade (port 587). Empty → true only for port 465. */
  SMTP_SECURE: z.enum(['true', 'false']).optional().or(z.literal('').transform(() => undefined)),
  SMTP_USER: optionalSecret,
  SMTP_PASS: optionalSecret,
  /** Sender shown in the mail, e.g. "RJ trader <name@gmail.com>". Empty → FLOW TERMINAL <SMTP_USER>. */
  SMTP_FROM: z.string().optional().transform(v => (v?.trim() ? v.trim() : undefined)),
  /** Built web UI served by this server (single-process deployment). Ignored when the folder has no index.html (dev: Vite serves the UI). */
  WEB_DIST_DIR: z.string().default('../web/dist'),
  /** Order-flow capture (raw futures/options/index ticks to gzip files). Off unless exactly "true". Market data only. */
  ORDERFLOW_CAPTURE: z.enum(['true', 'false', '']).default('false').transform(v => v === 'true'),
  /** Index whose futures, options and spot are captured, and India VIX — Sahi scrip-master instrument IDs (never hardcoded). */
  ORDERFLOW_CAPTURE_UNDERLYING_ID: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  ORDERFLOW_CAPTURE_VIX_ID: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  /** Empty → `orderflow` next to the database, so files never sit inside a release folder (old releases are deleted on deploy). */
  ORDERFLOW_CAPTURE_DIR: z.string().default(''),
  /** Daily post-close backup copy with SHA-256 checksums. Raw files are never deleted automatically. */
  ORDERFLOW_BACKUP_DIR: z.string().default(''),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info')
});

const parsed = envSchema.parse(process.env);
const dataDir = parsed.FLOW_DB_PATH === ':memory:' ? path.resolve(SERVER_ROOT, 'data') : path.dirname(path.resolve(SERVER_ROOT, parsed.FLOW_DB_PATH));
export const config = {
  ...parsed,
  FLOW_DB_PATH: parsed.FLOW_DB_PATH === ':memory:' ? ':memory:' : path.resolve(SERVER_ROOT, parsed.FLOW_DB_PATH),
  WEB_DIST_DIR: path.resolve(SERVER_ROOT, parsed.WEB_DIST_DIR),
  ORDERFLOW_CAPTURE_DIR: parsed.ORDERFLOW_CAPTURE_DIR ? path.resolve(SERVER_ROOT, parsed.ORDERFLOW_CAPTURE_DIR) : path.join(dataDir, 'orderflow'),
  ORDERFLOW_BACKUP_DIR: parsed.ORDERFLOW_BACKUP_DIR ? path.resolve(SERVER_ROOT, parsed.ORDERFLOW_BACKUP_DIR) : path.join(dataDir, 'orderflow-backup')
};
