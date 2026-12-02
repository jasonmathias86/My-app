// The header theme switch.

const { test, expect } = require('@playwright/test');
const { PAGE_URL } = require('./helpers');

const thumb = '.theme-toggle-thumb';

// The thumb's horizontal offset in px (0 = light position).
function thumbOffset(page) {
  return page.locator(thumb).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
}

test.describe('in a dark-mode OS', () => {
  test.use({ colorScheme: 'dark' });

  test('the switch shows dark before js/app.js runs', async ({ page }) => {
    // The <head> script picks the theme before paint; the switch must match
    // it without waiting for (or even getting) the deferred app.js.
    await page.route('**/app.js', (route) => route.abort());
    await page.goto(PAGE_URL);

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await thumbOffset(page)).toBeGreaterThan(0);
    await expect(page.locator('.theme-toggle .icon-moon')).toBeVisible();
    await expect(page.locator('.theme-toggle .icon-sun')).toBeHidden();
  });
});

test('clicking the switch moves it to dark and back', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(PAGE_URL);
  const toggle = page.locator('.theme-toggle');

  expect(await thumbOffset(page)).toBe(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await thumbOffset(page)).toBeGreaterThan(0);
  await expect(page.locator('.theme-toggle .icon-moon')).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(await thumbOffset(page)).toBe(0);
  await expect(page.locator('.theme-toggle .icon-sun')).toBeVisible();
});
