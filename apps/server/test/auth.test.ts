import { describe, expect, it } from 'vitest';
import { SahiAuthenticationError } from '../src/infrastructure/SahiAuthService.js';

describe('Sahi auth errors', () => {
  it('provides a clear approval message through the error type', () => {
    const error = new SahiAuthenticationError('Regular Sahi key is not approved for the current trading day.', 'Forbidden');
    expect(error.message).toContain('not approved');
    expect(error.code).toBe('Forbidden');
  });
});

describe('Sahi token persistence (in-memory DB)', () => {
  it('reuses a stored unexpired token without minting, and drops it on invalidate', async () => {
    const { sqliteDb } = await import('../src/db/database.js');
    const { SahiAuthService } = await import('../src/infrastructure/SahiAuthService.js');
    sqliteDb.prepare(`INSERT OR REPLACE INTO auth_tokens(provider, access_token, expires_at, scope) VALUES ('sahi', 'stored-token', ?, 'marketdata.read')`).run(Date.now() + 3_600_000);
    const auth = new SahiAuthService();
    expect((await auth.getToken()).accessToken).toBe('stored-token');
    auth.invalidate();
    // No stored token and no credentials in the test env → must refuse rather than invent one.
    await expect(new SahiAuthService().getToken()).rejects.toThrow('SAHI_KEY_ID and SAHI_SECRET are required');
  });
});
