import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Browser session for every test (written here, read by playwright.config `use.storageState`). */
export const STATE_FILE = path.join(HERE, '..', '.auth', 'state.json');

/** E2E_PASSWORD, else APP_DEFAULT_PASSWORD from the repo's .env (only valid until the password is changed). */
export function password(): string {
  if (process.env.E2E_PASSWORD) return process.env.E2E_PASSWORD;
  try {
    const line = fs.readFileSync(path.join(HERE, '..', '..', '..', '.env'), 'utf8').split(/\r?\n/).find(l => l.startsWith('APP_DEFAULT_PASSWORD='));
    const value = line?.slice('APP_DEFAULT_PASSWORD='.length).trim();
    if (value) return value;
  } catch { /* no .env */ }
  throw new Error('Set E2E_PASSWORD to the app password (the tests sign in like a user).');
}

/**
 * Waits until the API server answers /api/health, then signs in once. `npm run dev` restarts the server on every source
 * change (tsx watch), so a run started right after an edit would otherwise fail with 502s from the Vite proxy.
 */
export default async function globalSetup(): Promise<void> {
  const api = process.env.E2E_API_URL ?? 'http://127.0.0.1:8787';
  const deadline = Date.now() + 120_000;
  let ok = 0;
  while (ok < 2) {
    if (Date.now() > deadline) throw new Error(`API server not healthy at ${api}/api/health after 2 minutes. Start it with \`npm run dev\`.`);
    try {
      const r = await fetch(`${api}/api/health`);
      // Two healthy answers in a row, 2 s apart, so a server that is about to restart is not mistaken for ready.
      ok = r.ok ? ok + 1 : 0;
    } catch { ok = 0; }
    if (ok < 2) await new Promise(r => setTimeout(r, 2000));
  }
  const login = await fetch(`${api}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: password() }) });
  if (!login.ok) throw new Error(`Sign-in for the browser tests failed (${login.status}): ${(await login.json().catch(() => ({}))).error ?? ''}. Set E2E_PASSWORD.`);
  const token = /ft_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error('Sign-in returned no session cookie');
  process.env.E2E_SESSION_COOKIE = `ft_session=${token}`;   // read by helpers.api() in the test workers
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const host = new URL(process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173').hostname;
  fs.writeFileSync(STATE_FILE, JSON.stringify({ cookies: [{ name: 'ft_session', value: decodeURIComponent(token), domain: host, path: '/',
    expires: Math.floor(Date.now() / 1000) + 86_400, httpOnly: true, secure: false, sameSite: 'Strict' }], origins: [] }));
}
