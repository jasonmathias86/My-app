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

test.describe('with JavaScript off', () => {
  // The switch needs js/app.js to work, and without the <head> script it
  // can't know which theme the no-JS fallback picked, so it's hidden.
  for (const colorScheme of ['light', 'dark']) {
    test(`the switch is hidden in a ${colorScheme}-mode OS`, async ({ browser }) => {
      const context = await browser.newContext({ javaScriptEnabled: false, colorScheme });
      const page = await context.newPage();
      await page.goto(PAGE_URL);
      await expect(page.locator('.theme-toggle')).toBeHidden();
      await context.close();
    });
  }
});

test('changing theme fades every themed part together', async ({ page }) => {
  // Parts that change colour instantly while their neighbours fade look
  // uneven, e.g. the switch track snapping under its fading thumb.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(PAGE_URL);
  const selectors = ['body', '.site-header', '.card', '.section-alt', 'input[name=name]', 'textarea', '.btn',
    '.theme-toggle-track', '.nav a', '.brand-mark', '.eyebrow', '.photo-preview'];
  for (const selector of selectors) {
    const property = await page.locator(selector).first().evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(`${selector}: ${property}`).toContain('background-color');
  }
  const fileButton = await page.locator('input[name=photo]').evaluate((el) =>
    getComputedStyle(el, '::file-selector-button').transitionProperty);
  expect(`::file-selector-button: ${fileButton}`).toContain('background-color');
});

// ---------- following the OS, and the user's choice ----------

// Switches the emulated OS theme and waits until the page has handled the
// change event (app.js's listener was added first, so it has run by then).
async function setOsTheme(page, colorScheme) {
  await page.evaluate(() => {
    window.__osChanged = new Promise((resolve) => {
      window.matchMedia('(prefers-color-scheme: dark)')
        .addEventListener('change', () => resolve(), { once: true });
    });
  });
  await page.emulateMedia({ colorScheme });
  await page.evaluate(() => window.__osChanged);
}

test('with nothing saved, the page follows OS theme changes live', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await setOsTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', 'true');
});

test('once the user picks a theme, OS changes no longer override it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await page.locator('.theme-toggle').click();
  await setOsTheme(page, 'dark');
  await setOsTheme(page, 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('with storage blocked, OS changes still do not override the user\'s pick', async ({ page }) => {
  // Private modes and blocked site data make localStorage throw, so the pick
  // can't be saved; it must still hold for this page view.
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const blocked = () => { throw new DOMException('blocked', 'SecurityError'); };
    Storage.prototype.getItem = blocked;
    Storage.prototype.setItem = blocked;
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await setOsTheme(page, 'dark');
  await setOsTheme(page, 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('without matchMedia, the page still works in the light theme', async ({ page }) => {
  // Very old browsers and some embedded webviews have no matchMedia.
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => { window.matchMedia = undefined; });
  await page.goto(PAGE_URL);

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#year')).toHaveText(String(new Date().getFullYear()));
  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});

test.describe('screen readers in a dark-mode OS', () => {
  test.use({ colorScheme: 'dark' });

  test('the switch reports "on" before js/app.js runs', async ({ page }) => {
    // The switch looks on from the first paint, so it must say so too,
    // even if the deferred app.js is slow or never loads.
    await page.route('**/app.js', (route) => route.abort());
    await page.goto(PAGE_URL);
    await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', 'true');
  });
});
