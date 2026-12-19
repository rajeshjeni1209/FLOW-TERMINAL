import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, openView, requireMarketFlowData } from './helpers';

// Runs in every project (desktop 1600×1000, laptop 1280×800, phone Pixel 7) via the @layout tag.
test.describe('layout @layout', () => {
  for (const view of ['Market Flow', 'Chart', 'Order Flow', 'Heatmap', 'Options', 'Strategy', 'Auto Trade', 'Option Selling', 'Live Paper', 'Replay Practice', 'Test Results']) {
    test(`${view}: no sideways scrolling`, async ({ page }) => {
      await openView(page, view);
      await page.waitForTimeout(1500);
      await expectNoHorizontalOverflow(page);
    });
  }

  test('Market Flow: all gainer and loser tiles fit on screen (desktop and laptop)', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'On phones the tiles are listed below the chart and scroll with the page');
    await requireMarketFlowData(testInfo);
    await openView(page, 'Market Flow');
    const panel = page.locator('.mf-tiles');
    await expect(panel.locator('.mf-tile').first()).toBeVisible();
    const { scrollHeight, clientHeight } = await panel.evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
    expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 2);
  });
});
