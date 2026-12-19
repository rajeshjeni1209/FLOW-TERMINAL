import { expect, test } from '@playwright/test';
import { password } from './global-setup';

// Starts signed out (no stored session). Only signs in and out — never touches the password itself.
test.use({ storageState: { cookies: [], origins: [] } });

test('the app asks for the password, rejects a wrong one and opens with the right one', async ({ page }) => {
  await page.goto('/');
  const field = page.getByLabel('Password');
  await expect(field).toBeVisible();
  await expect(page.locator('.topbar')).toHaveCount(0);                 // nothing of the terminal before sign-in
  await field.fill('definitely-wrong-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Wrong password');
  await field.fill(password());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.topbar')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Password')).toBeVisible();
});
