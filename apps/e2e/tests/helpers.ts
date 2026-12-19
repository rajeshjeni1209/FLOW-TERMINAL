import { expect, type Page, type TestInfo } from '@playwright/test';

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8787';

/** Read-only call to the local server (to decide whether real data exists before asserting on it). */
export async function api<T>(path: string): Promise<T> {
  // The dev server restarts on every source edit (tsx watch); ride out a restart instead of failing.
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(5_000), headers: { cookie: process.env.E2E_SESSION_COOKIE ?? '' } });
      if (!response.ok) throw new Error(`${path} → ${response.status}`);
      return await response.json() as T;
    } catch (error) {
      if (attempt >= 10) throw error;
      await new Promise(r => setTimeout(r, 2_000));
    }
  }
}

/** Fails the test on any uncaught page error or console error (ignores noise from the dev server's websocket reconnects). */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  // Requests the app aborts on purpose (view change, new instrument) are not errors.
  page.on('requestfailed', r => {
    const reason = r.failure()?.errorText ?? '';
    if (reason !== 'net::ERR_ABORTED') errors.push(`requestfailed: ${r.method()} ${r.url()} — ${reason}`);
  });
  page.on('response', r => { if (r.status() >= 500) errors.push(`HTTP ${r.status()}: ${r.request().method()} ${r.url()}`); });
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // "Failed to load resource" is reported with its URL by the requestfailed / response listeners instead.
    if (/WebSocket|ERR_CONNECTION_REFUSED|\[vite\]|Failed to load resource/i.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

export async function openView(page: Page, view: string): Promise<void> {
  await page.goto(`/?view=${encodeURIComponent(view)}`);
  await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view, exact: true })).toHaveAttribute('aria-current', 'page');
}

/** Market Flow needs stored minutes for today or an earlier day. Skip (with a reason) when there are none, e.g. a fresh install. */
export async function requireMarketFlowData(testInfo: TestInfo): Promise<void> {
  const days = await api<string[]>('/api/marketflow/days');
  testInfo.skip(days.length === 0, 'No Market Flow data stored yet (start the app during market hours once).');
}

/** No element may stick out past the right edge (no sideways page scroll). */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    // Content inside its own horizontal scroll box (wide tables, tab strips) is fine — only the page must not scroll sideways.
    const insideScroller = (el: HTMLElement) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(p).overflowX)) return p.getBoundingClientRect().right <= vw + 1;
      }
      return false;
    };
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(el => { const b = el.getBoundingClientRect(); return b.width > 0 && b.right > vw + 1 && getComputedStyle(el).position !== 'fixed' && !insideScroller(el); })
      .slice(0, 5).map(el => `${el.tagName.toLowerCase()}.${el.className}`);
    return { vw, scrollWidth: document.documentElement.scrollWidth, wide };
  });
  expect(result.wide, `elements wider than the ${result.vw}px viewport`).toEqual([]);
  expect(result.scrollWidth).toBeLessThanOrEqual(result.vw);
}
