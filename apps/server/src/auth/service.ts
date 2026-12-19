import crypto from 'node:crypto';
import { sqliteDb } from '../db/database.js';

/*
 * App login (user, 2026-12-20): one local password for the whole terminal, kept only as a scrypt hash; sessions are random
 * tokens in an HttpOnly cookie (only their SHA-256 is stored); "Forgot password" mails a 6-digit one-time code to the
 * configured recovery address only. Nothing here relates to Sahi credentials or orders.
 */
sqliteDb.exec(`CREATE TABLE IF NOT EXISTS app_auth (id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS app_sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS app_otps (id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0);`);

export const SESSION_COOKIE = 'ft_session';
export const SESSION_MS = 7 * 86_400_000;
export const OTP_MS = 10 * 60_000;
const OTP_MAX_ATTEMPTS = 5, OTP_RESEND_MS = 60_000, OTP_PER_HOUR = 5;
const LOGIN_MAX_FAILS = 5, LOGIN_LOCK_MS = 5 * 60_000;
export const MIN_PASSWORD = 8;

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(actual, expected);
}

export function checkNewPassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`;
  if (password.length > 200) return 'Password is too long';
  return null;
}

/** "ra******1@gmail.com" — enough for the user to recognise the address without showing it whole. */
export const maskEmail = (email: string) => { const [u, d] = email.split('@'); return `${u.slice(0, 2)}${'*'.repeat(Math.max(1, u.length - 3))}${u.slice(-1)}@${d}`; };

export interface AuthDeps {
  defaultPassword?: string;
  recoveryEmail?: string;
  /** Sends the code; throws when mail is not configured or fails. */
  sendCode(to: string, code: string, minutes: number): Promise<void>;
  mailConfigured: boolean;
}

export class AuthError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export class AuthService {
  private fails: { count: number; until: number } = { count: 0, until: 0 };

  constructor(private deps: AuthDeps) {
    // First run: create the password from APP_DEFAULT_PASSWORD (only when none is stored yet).
    if (!this.storedHash() && deps.defaultPassword && !checkNewPassword(deps.defaultPassword)) this.setPassword(deps.defaultPassword);
  }

  private storedHash(): string | null {
    return (sqliteDb.prepare('SELECT password_hash FROM app_auth WHERE id = 1').get() as { password_hash: string } | undefined)?.password_hash ?? null;
  }

  private setPassword(password: string, now = Date.now()): void {
    sqliteDb.prepare('INSERT INTO app_auth (id, password_hash, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at')
      .run(hashPassword(password), now);
  }

  status(token: string | undefined, now = Date.now()) {
    return { authenticated: this.validSession(token, now), passwordSet: !!this.storedHash(),
      recovery: { configured: !!this.deps.recoveryEmail && this.deps.mailConfigured, email: this.deps.recoveryEmail ? maskEmail(this.deps.recoveryEmail) : null } };
  }

  validSession(token: string | undefined, now = Date.now()): boolean {
    if (!token) return false;
    const row = sqliteDb.prepare('SELECT expires_at FROM app_sessions WHERE token_hash = ?').get(sha256(token)) as { expires_at: number } | undefined;
    return !!row && row.expires_at > now;
  }

  /** Returns a new session token. Locks for 5 minutes after 5 wrong passwords in a row. */
  login(password: unknown, now = Date.now()): string {
    if (now < this.fails.until) throw new AuthError(`Too many wrong passwords — try again in ${Math.ceil((this.fails.until - now) / 60_000)} min`, 429);
    const stored = this.storedHash();
    if (!stored) throw new AuthError('No password is set yet: put APP_DEFAULT_PASSWORD in .env and restart the app', 409);
    if (typeof password !== 'string' || !verifyPassword(password, stored)) {
      this.fails.count++;
      if (this.fails.count >= LOGIN_MAX_FAILS) { this.fails = { count: 0, until: now + LOGIN_LOCK_MS }; }
      throw new AuthError('Wrong password', 401);
    }
    this.fails = { count: 0, until: 0 };
    const token = crypto.randomBytes(32).toString('base64url');
    sqliteDb.prepare('DELETE FROM app_sessions WHERE expires_at <= ?').run(now);
    sqliteDb.prepare('INSERT INTO app_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(token), now, now + SESSION_MS);
    return token;
  }

  logout(token: string | undefined): void { if (token) sqliteDb.prepare('DELETE FROM app_sessions WHERE token_hash = ?').run(sha256(token)); }

  /** Mails a 6-digit code to the configured recovery address (never to an address from the request). */
  async requestCode(now = Date.now()): Promise<{ sentTo: string; expiresInMin: number }> {
    const to = this.deps.recoveryEmail;
    if (!to || !this.deps.mailConfigured) throw new AuthError('Password reset by email is not set up: fill APP_RECOVERY_EMAIL, SMTP_USER and SMTP_PASS in .env', 409);
    const recent = sqliteDb.prepare('SELECT created_at FROM app_otps WHERE created_at > ? ORDER BY created_at DESC').all(now - 3_600_000) as { created_at: number }[];
    if (recent[0] && now - recent[0].created_at < OTP_RESEND_MS) throw new AuthError('A code was just sent — wait a minute before asking again', 429);
    if (recent.length >= OTP_PER_HOUR) throw new AuthError('Too many codes this hour — try again later', 429);
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await this.deps.sendCode(to, code, OTP_MS / 60_000);
    sqliteDb.prepare('UPDATE app_otps SET used = 1 WHERE used = 0').run();   // only the newest code is valid
    sqliteDb.prepare('INSERT INTO app_otps (code_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(code), now, now + OTP_MS);
    return { sentTo: maskEmail(to), expiresInMin: OTP_MS / 60_000 };
  }

  /** Checks the newest unused code (5 tries), sets the new password and signs every session out. */
  resetWithCode(code: unknown, newPassword: unknown, now = Date.now()): void {
    const otp = sqliteDb.prepare('SELECT id, code_hash, expires_at, attempts FROM app_otps WHERE used = 0 ORDER BY created_at DESC LIMIT 1').get() as
      { id: number; code_hash: string; expires_at: number; attempts: number } | undefined;
    if (!otp || otp.expires_at <= now) throw new AuthError('The code has expired — ask for a new one', 400);
    if (otp.attempts >= OTP_MAX_ATTEMPTS) throw new AuthError('Too many wrong codes — ask for a new one', 429);
    const ok = typeof code === 'string' && /^\d{6}$/.test(code.trim())
      && crypto.timingSafeEqual(Buffer.from(sha256(code.trim())), Buffer.from(otp.code_hash));
    if (!ok) { sqliteDb.prepare('UPDATE app_otps SET attempts = attempts + 1 WHERE id = ?').run(otp.id); throw new AuthError('Wrong code', 401); }
    const problem = checkNewPassword(newPassword);
    if (problem) throw new AuthError(problem, 400);
    sqliteDb.prepare('UPDATE app_otps SET used = 1 WHERE id = ?').run(otp.id);
    this.setPassword(newPassword as string, now);
    sqliteDb.prepare('DELETE FROM app_sessions').run();
    this.fails = { count: 0, until: 0 };
  }

  /** Change while signed in: needs the current password. Other sessions are signed out. */
  changePassword(current: unknown, next: unknown, keepToken: string | undefined, now = Date.now()): void {
    const stored = this.storedHash();
    if (!stored || typeof current !== 'string' || !verifyPassword(current, stored)) throw new AuthError('Current password is wrong', 401);
    const problem = checkNewPassword(next);
    if (problem) throw new AuthError(problem, 400);
    this.setPassword(next as string, now);
    sqliteDb.prepare('DELETE FROM app_sessions WHERE token_hash != ?').run(keepToken ? sha256(keepToken) : '');
  }
}

/** Reads one cookie from a raw Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export const sessionCookie = (token: string, maxAgeMs = SESSION_MS) =>
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
export const clearCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
