import { expect, test } from '@playwright/test';
import { api, watchErrors } from './helpers';

type Zone = { id: string; size: string; side: string; state: string; confirmedAt: number; obTime: number; bosTime: number; top: number; bottom: number };
type Response = { sizes: string[]; zones: Zone[]; breaks: unknown[]; note: string | null; lastClosed: Record<string, number | null> };

/** RELIANCE cash (any liquid stock works); looked up from the scrip master, not hardcoded as an ID. */
async function reliance(): Promise<number> {
  const hits = await api<{ id: number; symbol: string | null; exchange: string | null; instrumentType: string | null }[]>('/api/instruments?q=RELIANCE');
  const hit = hits.find(h => h.symbol === 'RELIANCE' && h.exchange === 'NSE' && h.instrumentType === 'STK');
  if (!hit) throw new Error('RELIANCE not in the scrip master');
  return hit.id;
}

test.describe('Order blocks', () => {
  test('API: chart timeframe plus higher ones, only confirmed zones, no look-ahead', async () => {
    const id = await reliance();
    const r5 = await api<Response>(`/api/analysis/orderblocks?instrument_id=${id}&size=5m`);
    expect(r5.sizes).toEqual(['5m', '15m', '1h']);
    const r1h = await api<Response>(`/api/analysis/orderblocks?instrument_id=${id}&size=1h`);
    expect(r1h.sizes).toEqual(['1h']);
    const r1d = await api<Response>(`/api/analysis/orderblocks?instrument_id=${id}&size=1d`);
    expect(r1d.sizes).toEqual([]);
    expect(r1d.note).toMatch(/5m, 15m and 1h/);

    const now = Date.now();
    for (const z of r5.zones) {
      expect(['5m', '15m', '1h']).toContain(z.size);
      expect(z.top).toBeGreaterThanOrEqual(z.bottom);
      expect(z.obTime).toBeLessThan(z.bosTime);          // the OB candle comes before the break
      expect(z.confirmedAt).toBeGreaterThan(z.bosTime);   // confirmed at the BOS candle's close
      expect(z.confirmedAt).toBeLessThanOrEqual(now);
      expect(['FRESH', 'TESTED', 'BROKEN']).toContain(z.state);
    }
  });

  test('API: a zone is never rewritten between two requests', async () => {
    const id = await reliance();
    const a = await api<Response>(`/api/analysis/orderblocks?instrument_id=${id}&size=15m`);
    const b = await api<Response>(`/api/analysis/orderblocks?instrument_id=${id}&size=15m`);
    for (const z of a.zones) {
      const same = b.zones.find(x => x.id === z.id);
      expect(same, `zone ${z.id} disappeared`).toBeDefined();
      expect({ top: same!.top, bottom: same!.bottom, confirmedAt: same!.confirmedAt }).toEqual({ top: z.top, bottom: z.bottom, confirmedAt: z.confirmedAt });
    }
  });

  test('chart shows zones, the side panel lists them, and the toggles work', async ({ page }) => {
    const errors = watchErrors(page);
    const id = await reliance();
    await page.goto('/');
    await page.evaluate(() => { localStorage.setItem('flow.size', '"15m"'); localStorage.setItem('flow.range', '"1M"'); localStorage.removeItem('flow.overlays'); });
    await page.goto(`/?view=chart&i=${id}`);
    const panel = page.locator('.panel').filter({ has: page.getByRole('heading', { name: /Order blocks/ }) });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(/Fresh|Tested|No fresh or tested/, { timeout: 30_000 });

    const toggles = page.getByRole('group', { name: 'Chart overlays' });
    const ob = toggles.getByRole('button', { name: 'Order blocks' });
    await expect(ob).toHaveAttribute('aria-pressed', 'true');
    await ob.click();
    await expect(ob).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.getByRole('group', { name: 'Chart overlays' }).getByRole('button', { name: 'Order blocks' })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('group', { name: 'Chart overlays' }).getByRole('button', { name: 'Order blocks' }).click();
    expect(errors).toEqual([]);
  });
});
