import type { FastifyInstance } from 'fastify';
import { AuthError, SESSION_COOKIE, clearCookie, readCookie, sessionCookie, type AuthService } from '../../auth/service.js';
import { HttpError } from '../http.js';

/** Paths reachable without a session: the login API and the health check (used by scripts; it holds no account data). */
export const isPublicPath = (url: string) => url.startsWith('/api/auth/') || url === '/api/health' || url.startsWith('/api/health?');

const wrap = async <T>(fn: () => T | Promise<T>): Promise<T> => {
  try { return await fn(); } catch (e) { if (e instanceof AuthError) throw new HttpError(e.status, e.message); throw e; }
};

/** Login, logout, forgot password (emailed code) and change password. Every other /api route needs a session (index.ts hook). */
export function authRoutes(app: FastifyInstance, auth: AuthService): void {
  const token = (req: { headers: { cookie?: string } }) => readCookie(req.headers.cookie, SESSION_COOKIE);

  app.get('/api/auth/status', async (request) => auth.status(token(request)));

  app.post<{ Body: { password?: unknown } }>('/api/auth/login', async (request, reply) => {
    const t = await wrap(() => auth.login(request.body?.password));
    reply.header('set-cookie', sessionCookie(t));
    return { ok: true };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    auth.logout(token(request));
    reply.header('set-cookie', clearCookie());
    return { ok: true };
  });

  app.post('/api/auth/forgot', async () => wrap(() => auth.requestCode()));

  app.post<{ Body: { code?: unknown; newPassword?: unknown } }>('/api/auth/reset', async (request, reply) => {
    await wrap(() => auth.resetWithCode(request.body?.code, request.body?.newPassword));
    reply.header('set-cookie', clearCookie());
    return { ok: true };
  });

  app.post<{ Body: { current?: unknown; newPassword?: unknown } }>('/api/auth/change', async (request) => {
    const t = token(request);
    if (!auth.validSession(t)) throw new HttpError(401, 'Sign in first');
    await wrap(() => auth.changePassword(request.body?.current, request.body?.newPassword, t));
    return { ok: true };
  });
}
