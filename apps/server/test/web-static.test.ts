import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveStaticFile, securityHeaders, webStaticRoutes } from '../src/api/static.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-web-'));
fs.mkdirSync(path.join(root, 'assets'));
fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>app</title>');
fs.writeFileSync(path.join(root, 'assets', 'app-abc123.js'), 'console.log(1)');
const outside = path.join(path.dirname(root), `secret-${path.basename(root)}.txt`);
fs.writeFileSync(outside, 'secret');
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { force: true }); });

describe('built web UI serving', () => {
  it('resolves files inside the folder only', () => {
    expect(resolveStaticFile(root, '/assets/app-abc123.js')).toBe(path.join(root, 'assets', 'app-abc123.js'));
    expect(resolveStaticFile(root, '/missing.js')).toBeNull();
    expect(resolveStaticFile(root, `/../${path.basename(outside)}`)).toBeNull();
    expect(resolveStaticFile(root, `/..%2f${path.basename(outside)}`)).toBeNull();
    expect(resolveStaticFile(root, '/%E0%A4%A')).toBeNull();
  });

  it('serves assets, falls back to index.html, and never answers /api or /ws', async () => {
    const app = Fastify();
    expect(webStaticRoutes(app, root)).toBe(true);
    app.get('/api/health', async () => ({ ok: true }));
    const asset = await app.inject('/assets/app-abc123.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('text/javascript');
    expect(asset.headers['cache-control']).toContain('immutable');
    const page = await app.inject('/trading/anything');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>app</title>');
    expect(page.headers['cache-control']).toBe('no-cache');
    expect((await app.inject(`/../${path.basename(outside)}`)).body).not.toContain('secret');
    expect((await app.inject('/api/unknown')).statusCode).toBe(404);
    expect((await app.inject('/api/health')).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: '/anything' })).statusCode).toBe(404);
    await app.close();
  });

  it('stays off when there is no built UI', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-empty-'));
    expect(webStaticRoutes(Fastify(), empty)).toBe(false);
    fs.rmSync(empty, { recursive: true, force: true });
  });

  it('adds the browser hardening headers to API and page responses', async () => {
    const app = Fastify();
    securityHeaders(app);
    webStaticRoutes(app, root);
    app.get('/api/health', async () => ({ ok: true }));
    for (const url of ['/api/health', '/', '/assets/app-abc123.js']) {
      const res = await app.inject(url);
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }
    await app.close();
  });
});
