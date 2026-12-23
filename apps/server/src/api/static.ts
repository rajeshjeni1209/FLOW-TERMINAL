import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

/**
 * Serves the built web UI (apps/web/dist) from the API server, for a single-process deployment (e.g. the
 * Oracle VM). Only active when the folder exists; in development Vite serves the UI and proxies /api and /ws.
 * /api and /ws are never handled here, so the login check on /api stays in force. Unknown paths fall back to
 * index.html (single-page app). Paths are resolved inside the folder only (no traversal).
 */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json'
};

export function resolveStaticFile(root: string, urlPath: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath.split('?')[0]!.split('#')[0]!); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const base = path.resolve(root);
  const file = path.resolve(base, '.' + path.posix.normalize('/' + decoded));
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

/** Browser hardening headers on every response: no framing (clickjacking), no MIME sniffing, no referrer leaks, and
 *  no camera/microphone/location access. A full CSP is left out: the charts and inline styles would need auditing first. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()'
};
export function securityHeaders(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply, payload) => { reply.headers(SECURITY_HEADERS); return payload; });
}

export function webStaticRoutes(app: FastifyInstance, root: string): boolean {
  const index = path.join(root, 'index.html');
  if (!fs.existsSync(index)) return false;
  app.setNotFoundHandler((request, reply) => {
    const url = request.url;
    if ((request.method !== 'GET' && request.method !== 'HEAD') || url.startsWith('/api/') || url === '/api' || url.startsWith('/ws')) {
      return reply.code(404).send({ error: `Route ${request.method}:${url.split('?')[0]} not found` });
    }
    const file = resolveStaticFile(root, url) ?? index;
    const ext = path.extname(file).toLowerCase();
    // Vite puts content hashes in /assets file names, so those can be cached for long; index.html never.
    const cache = file !== index && url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    return reply.header('Content-Type', TYPES[ext] ?? 'application/octet-stream').header('Cache-Control', cache)
      .send(fs.createReadStream(file));
  });
  return true;
}
