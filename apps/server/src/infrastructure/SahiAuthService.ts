import { config } from '../config.js';
import { sqliteDb } from '../db/database.js';

export class SahiAuthenticationError extends Error {
  constructor(message: string, public readonly code?: string) { super(message); this.name = 'SahiAuthenticationError'; }
}

export interface SahiToken { accessToken: string; expiresAt: Date; scope: string }

const EXPIRY_MARGIN_MS = 60_000;

/**
 * Mints and caches the marketdata.read token. The token is also kept in the local (gitignored) SQLite DB
 * so `tsx watch` restarts reuse it until 06:00 IST instead of spending Sahi's daily mint quota.
 */
export class SahiAuthService {
  private token?: SahiToken;

  private load(): SahiToken | undefined {
    const row = sqliteDb.prepare(`SELECT access_token, expires_at, scope FROM auth_tokens WHERE provider='sahi'`).get() as { access_token: string; expires_at: number; scope: string } | undefined;
    return row ? { accessToken: row.access_token, expiresAt: new Date(row.expires_at), scope: row.scope } : undefined;
  }

  private save(token: SahiToken): void {
    sqliteDb.prepare(`INSERT INTO auth_tokens(provider, access_token, expires_at, scope) VALUES ('sahi', ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET access_token=excluded.access_token, expires_at=excluded.expires_at, scope=excluded.scope`)
      .run(token.accessToken, token.expiresAt.getTime(), token.scope);
  }

  async getToken(): Promise<SahiToken> {
    this.token ??= this.load();
    if (this.token && this.token.expiresAt.getTime() > Date.now() + EXPIRY_MARGIN_MS) return this.token;
    if (!config.SAHI_KEY_ID || !config.SAHI_SECRET) {
      throw new SahiAuthenticationError('SAHI_KEY_ID and SAHI_SECRET are required. Add them to .env; no credentials are hardcoded.');
    }

    const body: Record<string, unknown> = { key_id: config.SAHI_KEY_ID, secret: config.SAHI_SECRET, scopes: ['marketdata.read'] };
    if (config.SAHI_TOTP_SECRET) {
      const { TOTP } = await import('otpauth');
      body.totp = new TOTP({ secret: config.SAHI_TOTP_SECRET }).generate();
    }

    const response = await fetch(`${config.SAHI_AUTH_BASE_URL}/api/v1/apikeys/token`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({})) as { access_token?: string; expires_at?: string; scope?: string; code?: string; message?: string };

    if (!response.ok) {
      if (response.status === 403) throw new SahiAuthenticationError('Regular Sahi key is not approved for the current trading day. Approve it in the Sahi dashboard, or use a TOTP key.', payload.code);
      if (response.status === 429) throw new SahiAuthenticationError(payload.code === 'MintLimitReached' ? 'Sahi mint limit reached for this trading day. Reuse the existing token until 06:00 IST.' : 'Sahi token mint rate limited. Wait 60 seconds before retrying.', payload.code);
      throw new SahiAuthenticationError(payload.message ?? `Sahi authentication failed (${response.status})`, payload.code);
    }
    if (!payload.access_token || !payload.expires_at) throw new SahiAuthenticationError('Sahi authentication response omitted access_token or expires_at');

    this.token = { accessToken: payload.access_token, expiresAt: new Date(payload.expires_at), scope: payload.scope ?? 'marketdata.read' };
    this.save(this.token);
    return this.token;
  }

  /** Expiry of the cached token (epoch ms), or null when none is cached. Never exposes the token itself. */
  expiresAt(): number | null {
    this.token ??= this.load();
    return this.token ? this.token.expiresAt.getTime() : null;
  }

  invalidate(): void {
    this.token = undefined;
    sqliteDb.prepare(`DELETE FROM auth_tokens WHERE provider='sahi'`).run();
  }
}
