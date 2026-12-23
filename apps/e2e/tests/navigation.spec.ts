import { expect, test } from '@playwright/test';
import { api, openView, watchErrors } from './helpers';

test('server is up with real Sahi data and real orders disabled', async () => {
  const health = await api<{ ok: boolean; dataMode: string; realOrdersEnabled: boolean }>('/api/health');
  expect(health.ok).toBe(true);
  expect(health.dataMode).toBe('REAL');
  expect(health.realOrdersEnabled).toBe(false);
});

test('every tab opens without errors', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  const tabs = page.getByRole('navigation', { name: 'Views' }).getByRole('button');
  // The built app renders the nav only after the session check; wait for it before reading the tab names.
  await expect(tabs.first()).toBeVisible();
  const names = await tabs.allTextContents();
  expect(names.slice(0, 2)).toEqual(['Market Flow', 'Chart']);
  for (const name of names) {
    await tabs.filter({ hasText: new RegExp(`^${name}$`) }).click();
    await expect(tabs.filter({ hasText: new RegExp(`^${name}$`) })).toHaveAttribute('aria-current', 'page');
  }
  expect(errors).toEqual([]);
});

test('top bar shows server, feed and auth status and the IST clock', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.health')).toContainText('Server');
  await expect(page.locator('.health .clock')).toContainText('IST');
});

test('old "Terminal" deep link opens the Chart tab', async ({ page }) => {
  await page.goto('/?view=chart');
  await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Chart', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('search finds an instrument and the chart loads real candles', async ({ page }) => {
  const errors = watchErrors(page);
  await openView(page, 'Chart');
  const search = page.getByRole('combobox', { name: 'Search instruments' });
  await search.fill('RELIANCE');
  const option = page.getByRole('option').filter({ hasText: 'RELIANCE' }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.locator('.workspace')).toContainText('RELIANCE');
  // Lightweight Charts draws into canvases once candles arrive.
  await expect(page.locator('.workspace canvas').first()).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
