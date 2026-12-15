import { expect, test } from '@playwright/test';
import { api, openView, requireMarketFlowData, watchErrors } from './helpers';

test('a failed load says so and recovers on its own (never "no data")', async ({ page }, testInfo) => {
  await requireMarketFlowData(testInfo);
  // Fail day requests for the first 3 s, as happens while the local server restarts; later requests reach the real server.
  // (A time window, not "first request only": React dev mode runs effects twice, so the first request is cancelled anyway.)
  const outageUntil = Date.now() + 3_000;
  await page.route('**/api/marketflow/day**', route => (Date.now() < outageUntil ? route.abort('connectionreset') : route.continue()));
  await openView(page, 'Market Flow');
  await expect(page.getByText(/Could not load Market Flow data/)).toBeVisible();
  await expect(page.getByText(/No Market Flow data for/)).toHaveCount(0);
  await expect(page.locator('.mf-tile').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Could not load Market Flow data/)).toHaveCount(0);
});

test.describe('Market Flow', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await requireMarketFlowData(testInfo);
    await openView(page, 'Market Flow');
    await expect(page.locator('.mf-tile').first()).toBeVisible();
  });

  test('shows the F&O universe from the scrip master with A/D counts and tiles', async ({ page }) => {
    const errors = watchErrors(page);
    const status = await api<{ universeSize: number }>('/api/marketflow/status');
    expect(status.universeSize).toBeGreaterThan(100);
    await expect(page.getByText(`Universe: ${status.universeSize} NSE F&O stocks`)).toBeVisible();

    const ad = page.locator('.mf-ad');
    const advances = Number(await ad.locator('.up b').textContent());
    const declines = Number(await ad.locator('.down b').textContent());
    expect(advances + declines).toBeGreaterThan(0);

    // Every tile has a symbol, a signed % change and an OI label (or "not available").
    const tiles = page.locator('.mf-tile');
    expect(await tiles.count()).toBeGreaterThan(10);
    for (const tile of (await tiles.all()).slice(0, 5)) {
      await expect(tile.locator('b')).not.toBeEmpty();
      await expect(tile.locator('.num')).toHaveText(/^[+-]\d+\.\d{2}%$/);
      await expect(tile.locator('.mf-oi')).toHaveAttribute('title', /build-up|covering|unwinding|No clear|not available/);
    }
    // Gainers are positive, losers negative.
    await expect(page.locator('.mf-tiles .mf-tile-grid').first().locator('.num').first()).toHaveText(/^\+/);
    await expect(page.locator('.mf-tiles .mf-tile-grid').last().locator('.num').first()).toHaveText(/^-/);
    expect(errors).toEqual([]);
  });

  test('flow chart canvas is drawn', async ({ page }) => {
    const canvas = page.locator('canvas.mf-canvas');
    await expect(canvas).toBeVisible();
    // Count non-transparent pixels: an empty canvas means the chart failed to draw.
    const painted = await canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext('2d')!;
      const { data } = ctx.getImageData(0, 0, c.width, c.height);
      let n = 0;
      for (let i = 3; i < data.length; i += 4 * 50) if (data[i] > 0) n++;
      return n;
    });
    expect(painted).toBeGreaterThan(1000);
  });

  test('sector filter keeps only that sector and recomputes A/D', async ({ page }) => {
    const sector = page.getByLabel('Sector');
    const options = await sector.locator('option').allTextContents();
    const pick = options.find(o => o !== 'All sectors' && !o.startsWith('Sector not available'));
    test.skip(!pick, 'No sectors loaded');
    const before = await page.locator('.mf-ad').textContent();
    await sector.selectOption({ label: pick! });
    const tiles = page.locator('.mf-tile');
    await expect(tiles.first()).toBeVisible();
    for (const title of await tiles.evaluateAll(els => els.map(e => e.getAttribute('title') ?? ''))) expect(title).toContain(`· ${pick}`);
    await expect(page.locator('.mf-ad')).not.toHaveText(before!);
  });

  test('symbol search highlights the matching tile', async ({ page }) => {
    const symbol = (await page.locator('.mf-tile b').first().textContent())!;
    await page.getByLabel('Find symbol').fill(symbol);
    await expect(page.locator('.mf-tile.hit b').first()).toHaveText(symbol);
  });

  test('time slider, play and Live control the replay', async ({ page }) => {
    const slider = page.getByLabel('Time');
    test.skip(await slider.isDisabled(), 'Fewer than 2 minutes stored');
    const time = page.locator('.mf-time');
    const liveTime = await time.textContent();

    await slider.fill('2');
    await expect(page.locator('.live-btn')).not.toHaveClass(/\bon\b/);
    const early = await time.textContent();
    expect(early).not.toBe(liveTime);

    await page.getByRole('button', { name: /Play/ }).click();
    await expect(time).not.toHaveText(early!, { timeout: 5_000 });
    await page.getByRole('button', { name: /Pause/ }).click();

    await page.locator('.live-btn').click();
    await expect(page.locator('.live-btn')).toHaveClass(/\bon\b/);
  });

  test('clicking a tile opens that stock on the Chart tab', async ({ page }) => {
    const tile = page.locator('.mf-tile').first();
    const symbol = (await tile.locator('b').textContent())!;
    await tile.click();
    await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Chart', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.workspace')).toContainText(symbol);
  });
});
