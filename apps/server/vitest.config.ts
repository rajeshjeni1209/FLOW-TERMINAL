import { defineConfig } from 'vitest/config';

// Tests run against an in-memory SQLite database, never the local data/flow.sqlite.
export default defineConfig({ test: { env: { FLOW_DB_PATH: ':memory:', SAHI_KEY_ID: '', SAHI_SECRET: '' } } });
