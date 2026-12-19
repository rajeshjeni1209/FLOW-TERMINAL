import { describe, expect, it } from 'vitest';
import { sqliteDb } from '../src/db/database.js';
import { AuthService, OTP_MS, SESSION_MS, checkNewPassword, hashPassword, maskEmail, readCookie, verifyPassword } from '../src/auth/service.js';

// In-memory test DB (vitest.config). The real app password and mail settings are never touched.
const reset = () => sqliteDb.exec('DELETE FROM app_auth; DELETE FROM app_sessions; DELETE FROM app_otps;');
function service(opts: { mail?: boolean; email?: string } = {}) {
  const sent: { to: string; code: string }[] = [];
  const s = new AuthService({ defaultPassword: 'Default@123', recoveryEmail: opts.email ?? 'someone@example.com', mailConfigured: opts.mail ?? true,
    sendCode: async (to, code) => { sent.push({ to, code }); } });
  return { s, sent };
}

describe('app login', () => {
  it('hashes passwords with scrypt and verifies them', () => {
    const h = hashPassword('secret-pass');
    expect(h).toMatch(/^scrypt\$/);
    expect(h).not.toContain('secret-pass');
    expect(verifyPassword('secret-pass', h)).toBe(true);
    expect(verifyPassword('secret-Pass', h)).toBe(false);
    expect(checkNewPassword('short')).toMatch(/at least 8/);
    expect(checkNewPassword('long enough')).toBeNull();
  });

  it('creates the first password from the default, logs in with a session and logs out', () => {
    reset();
    const { s } = service();
    expect(s.status(undefined)).toMatchObject({ authenticated: false, passwordSet: true });
    expect(() => s.login('wrong-password')).toThrow(/Wrong password/);
    const t = s.login('Default@123', 1_000);
    expect(s.validSession(t, 2_000)).toBe(true);
    expect(s.validSession(t, 1_000 + SESSION_MS + 1)).toBe(false);   // expires
    s.logout(t);
    expect(s.validSession(t, 2_000)).toBe(false);
  });

  it('locks login for 5 minutes after 5 wrong passwords', () => {
    reset();
    const { s } = service();
    for (let i = 0; i < 5; i++) expect(() => s.login('nope-nope', 10_000)).toThrow(/Wrong password/);
    expect(() => s.login('Default@123', 10_000)).toThrow(/Too many/);
    expect(s.login('Default@123', 10_000 + 5 * 60_000 + 1)).toBeTruthy();
  });

  it('mails a one-time code only to the configured address and resets the password with it', async () => {
    reset();
    const { s, sent } = service();
    const old = s.login('Default@123', 1_000);
    const r = await s.requestCode(1_000);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('someone@example.com');
    expect(sent[0].code).toMatch(/^\d{6}$/);
    expect(r.sentTo).toBe(maskEmail('someone@example.com'));
    await expect(s.requestCode(30_000)).rejects.toThrow(/wait a minute/);
    expect(() => s.resetWithCode('000000' === sent[0].code ? '111111' : '000000', 'NewPassword1', 2_000)).toThrow(/Wrong code/);
    expect(() => s.resetWithCode(sent[0].code, 'short', 2_000)).toThrow(/at least 8/);
    s.resetWithCode(sent[0].code, 'NewPassword1', 2_000);
    expect(s.validSession(old, 2_000)).toBe(false);                    // every session signed out
    expect(() => s.login('Default@123', 3_000)).toThrow(/Wrong password/);
    expect(s.login('NewPassword1', 3_000)).toBeTruthy();
    expect(() => s.resetWithCode(sent[0].code, 'Another12345', 3_000)).toThrow(/expired|ask for a new one/);   // used once
  });

  it('expires codes, limits wrong tries and refuses when mail is not set up', async () => {
    reset();
    const { s, sent } = service();
    await s.requestCode(0);
    expect(() => s.resetWithCode(sent[0].code, 'NewPassword1', OTP_MS + 1)).toThrow(/expired/);
    await s.requestCode(OTP_MS + 120_000);
    const code = sent[1].code, wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) expect(() => s.resetWithCode(wrong, 'NewPassword1', OTP_MS + 130_000)).toThrow(/Wrong code/);
    expect(() => s.resetWithCode(code, 'NewPassword1', OTP_MS + 130_000)).toThrow(/Too many/);
    reset();
    await expect(service({ mail: false }).s.requestCode()).rejects.toThrow(/not set up/);
  });

  it('keeps the stored password on restart and changes it with the current one', () => {
    reset();
    const first = service().s;
    const t = first.login('Default@123');
    first.changePassword('Default@123', 'Changed12345', t);
    const restarted = service().s;                                       // default no longer applies
    expect(() => restarted.login('Default@123')).toThrow(/Wrong password/);
    expect(restarted.login('Changed12345')).toBeTruthy();
    expect(() => restarted.changePassword('bad-current', 'Whatever123', t)).toThrow(/Current password/);
  });

  it('reads the session cookie from a Cookie header', () => {
    expect(readCookie('a=1; ft_session=abc%2Bd; b=2', 'ft_session')).toBe('abc+d');
    expect(readCookie(undefined, 'ft_session')).toBeUndefined();
  });
});
