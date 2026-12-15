import { expect, test } from '@playwright/test';
import { api, openView, watchErrors } from './helpers';

type Snapshot = { stocks: { symbol: string; tradedValue: number | null; sector: string | null }[] };

test.describe('Market heatmap', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const snap = await api<Snapshot>('/api/heatmap');
    testInfo.skip(!snap.stocks.some(s => s.tradedValue), 'No traded value yet (before the first trade of a session).');
    await openView(page, 'Heatmap');
    await expect(page.locator('.hm-tile').first()).toBeVisible();
  });

  test('draws every stock with traded value, grouped by sector, sizes proportional to traded value', async ({ page }) => {
    const errors = watchErrors(page);
    const snap = await api<Snapshot>('/api/heatmap');
    const expected = snap.stocks.filter(s => s.tradedValue && s.tradedValue > 0);
    await expect(page.locator('.hm-tile')).toHaveCount(expected.length);
    expect(await page.locator('.hm-sector').count()).toBeGreaterThan(5);

    // The largest tile belongs to one of the 3 largest traded values. (Not strictly #1: each sector loses a header
    // strip, so two near-equal leaders in different sectors can swap.)
    const leaders = [...expected].sort((a, b) => b.tradedValue! - a.tradedValue!).slice(0, 3).map(s => s.symbol);
    const areas = await page.locator('.hm-tile').evaluateAll(els => els.map(e => ({ label: e.getAttribute('aria-label') ?? '', a: e.clientWidth * e.clientHeight })));
    const top = areas.sort((a, b) => b.a - a.a)[0];
    expect(leaders).toContain(top.label.split(' ')[0]);

    // Tiles stay inside the box.
    const inside = await page.locator('.hm-box').evaluate(box => {
      const b = box.getBoundingClientRect();
      return [...box.querySelectorAll('.hm-tile')].every(t => { const r = t.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; });
    });
    expect(inside).toBe(true);
    await expect(page.getByText('market cap is not available from Sahi')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('colour toggle switches between % change, volume vs average and OI change', async ({ page }) => {
    const firstValue = () => page.locator('.hm-tile .num').first().textContent();
    await expect(page.locator('.hm-legend')).toContainText('%');
    expect(await firstValue()).toMatch(/^[+-]\d+\.\d{2}%$|^—$/);

    await page.getByRole('radio', { name: 'Volume vs avg' }).click();
    await expect(page.locator('.hm-legend')).toContainText('average day');
    expect(await firstValue()).toMatch(/^\d+\.\d{2}×$|^n\/a$/);

    await page.getByRole('radio', { name: 'OI change' }).click();
    await expect(page.locator('.hm-legend')).toContainText('OI');
    expect(await firstValue()).toMatch(/^OI [+-]\d+\.\d{2}%$|^n\/a$/);
  });

  test('sector filter shows only that sector', async ({ page }) => {
    const sector = page.getByLabel('Sector', { exact: true });
    const pick = (await sector.locator('option').allTextContents()).find(o => o !== 'All sectors' && o !== 'Sector not available');
    test.skip(!pick, 'No sectors loaded');
    await sector.selectOption({ label: pick! });
    await expect(page.locator('.hm-sector')).toHaveCount(1);
    for (const title of await page.locator('.hm-tile').evaluateAll(els => els.map(e => e.getAttribute('title') ?? ''))) expect(title).toContain(`· ${pick}`);
  });

  test('clicking a tile opens the chart', async ({ page }) => {
    const tile = page.locator('.hm-tile').first();
    const symbol = (await tile.getAttribute('aria-label'))!.split(' ')[0];
    await tile.click();
    await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Chart', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.workspace')).toContainText(symbol);
  });
});
