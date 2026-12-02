// The header theme switch, the saved theme, and following the OS setting.

const { test, expect, PAGE_URL } = require('./helpers');

const thumb = '.theme-toggle-thumb';
const DARK_OFFSET = 26; // px, translateX of the thumb in dark mode (css/styles.css)

// The thumb's horizontal offset in px (0 = light position). After a change,
// read it with reduced motion on, or it may be caught mid-transition.
function thumbOffset(page) {
  return page.locator(thumb).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
}

// Checks every part of the switch shows the given theme.
async function expectSwitch(page, theme) {
  const dark = theme === 'dark';
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', String(dark));
  expect(await thumbOffset(page)).toBe(dark ? DARK_OFFSET : 0);
  await expect(page.locator('.theme-toggle .icon-moon')).toBeVisible({ visible: dark });
  await expect(page.locator('.theme-toggle .icon-sun')).toBeVisible({ visible: !dark });
}

// Opens the page with js/app.js blocked, and checks it really didn't run
// (app.js is the only thing that fills in the footer year).
async function openWithoutAppJs(page) {
  await page.route('**/app.js', (route) => route.abort());
  await page.goto(PAGE_URL);
  await expect(page.locator('#year')).toBeEmpty();
}

// Switches the emulated OS theme and waits until the page has reacted.
// Browsers fire `change` on MediaQueryLists in the order they were created,
// so app.js's (made at load) runs before this one's; waiting one more task
// after it lets app.js's handler finish too.
async function setOsTheme(page, colorScheme) {
  const already = await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (already === (colorScheme === 'dark')) {
    throw new Error(`the OS theme is already ${colorScheme}, so no change event would fire`);
  }
  await page.evaluate(() => {
    window.__osChanged = new Promise((resolve) => {
      const query = window.matchMedia('(prefers-color-scheme: dark)');
      const done = () => setTimeout(resolve);
      if (query.addEventListener) query.addEventListener('change', done, { once: true });
      else query.addListener(done);
    });
  });
  await page.emulateMedia({ colorScheme });
  await page.evaluate(() => window.__osChanged);
}

// ---------- the switch ----------

test.describe('in a dark-mode OS', () => {
  test.use({ colorScheme: 'dark' });

  test('the switch shows and reports dark before js/app.js runs', async ({ page }) => {
    // The <head> script picks the theme before paint, and the inline script
    // after the switch sets aria-checked: neither waits for (or needs) the
    // deferred app.js.
    await openWithoutAppJs(page);
    await expectSwitch(page, 'dark');
  });
});

test('clicking the switch moves it to dark and back', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(PAGE_URL);
  const toggle = page.locator('.theme-toggle');

  await expectSwitch(page, 'light');
  await expect(toggle).toHaveAttribute('title', 'Switch to dark mode');
  await toggle.click();
  await expectSwitch(page, 'dark');
  await expect(toggle).toHaveAttribute('title', 'Switch to light mode');
  await toggle.click();
  await expectSwitch(page, 'light');
  await expect(toggle).toHaveAttribute('title', 'Switch to dark mode');
});

test('the footer shows the current year', async ({ page }) => {
  await page.goto(PAGE_URL);
  await expect(page.locator('#year')).toHaveText(String(new Date().getFullYear()));
});

// ---------- the saved choice ----------

test('a picked theme is saved and survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(PAGE_URL);
  await page.locator('.theme-toggle').click();
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');

  await page.reload();
  await expectSwitch(page, 'dark');
});

test('the <head> script applies a saved theme by itself, before app.js', async ({ page }) => {
  // So a returning visitor never sees a flash of the OS theme.
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await openWithoutAppJs(page);
  await expectSwitch(page, 'dark');
});

test('an invalid saved value is ignored: the page follows the OS', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('theme', 'blue'));
  await page.goto(PAGE_URL);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await setOsTheme(page, 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

// ---------- following the OS ----------

test('with nothing saved, the page follows OS theme changes live', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await setOsTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', 'true');
});

test('older Safari (addListener only) still follows OS changes', async ({ page }) => {
  // addEventListener is inherited from EventTarget, so hide it, don't delete it.
  await page.addInitScript(() => {
    MediaQueryList.prototype.addEventListener = undefined;
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await setOsTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('once the user picks a theme, OS changes no longer override it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(PAGE_URL);
  await page.locator('.theme-toggle').click();
  await setOsTheme(page, 'dark');
  await setOsTheme(page, 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test.describe('with storage blocked', () => {
  // Private modes and blocked site data make localStorage throw.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const blocked = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
      Storage.prototype.getItem = blocked;
      Storage.prototype.setItem = blocked;
    });
  });

  test('the page follows a dark-mode OS', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(PAGE_URL);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test("OS changes still do not override the user's pick", async ({ page }) => {
    // The pick can't be saved, but must still hold for this page view.
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(PAGE_URL);
    await page.locator('.theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await setOsTheme(page, 'dark');
    await setOsTheme(page, 'light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-checked', 'true');
  });
});

test('without matchMedia, the page still works in the light theme', async ({ page }) => {
  // Very old browsers and some embedded webviews have no matchMedia.
  await page.addInitScript(() => {
    window.matchMedia = undefined;
  });
  await page.goto(PAGE_URL);

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#year')).toHaveText(String(new Date().getFullYear()));
  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

// ---------- with JavaScript off ----------

// The switch needs js/app.js to work, and without the <head> script it can't
// know which theme the no-JS fallback picked, so it's hidden. The CSS
// fallback must still give dark-mode users the dark palette.
for (const [colorScheme, background] of [
  ['light', 'rgb(248, 250, 252)'],
  ['dark', 'rgb(11, 17, 32)'],
]) {
  test.describe(`with JavaScript off in a ${colorScheme}-mode OS`, () => {
    test.use({ javaScriptEnabled: false, colorScheme });

    test(`the switch is hidden and the ${colorScheme} palette applies`, async ({ page }) => {
      await page.goto(PAGE_URL);
      await expect(page.locator('.theme-toggle')).toBeHidden();
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(background);
    });
  });
}

// ---------- the colour fade ----------

test('changing theme fades every part whose colours change', async ({ page }) => {
  // Parts that change colour instantly while their neighbours fade look
  // uneven. Rather than a list, this finds every element whose text,
  // background or border colour differs between the themes, and checks each
  // one fades that property (text that only inherits its parent's colour
  // follows the parent's fade).
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(PAGE_URL);
  const snapshot = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('body, body *')].map((el) => {
        const style = getComputedStyle(el);
        return {
          color: style.color,
          background: style.backgroundColor,
          border: style.borderTopWidth === '0px' ? null : style.borderTopColor,
        };
      })
    );
  const light = await snapshot();
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const dark = await snapshot();
  expect(light.length).toBeGreaterThan(50);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const snaps = await page.evaluate(
    ([light, dark]) => {
      const elements = [...document.querySelectorAll('body, body *')];
      const problems = [];
      elements.forEach((el, i) => {
        const style = getComputedStyle(el);
        const properties = style.transitionProperty.split(', ');
        const durations = style.transitionDuration.split(', ');
        const fades = (name) =>
          properties.some((p, j) => (p === name || p === 'all') && durations[j % durations.length] !== '0s');
        const parent = elements.indexOf(el.parentElement);
        const inheritsColor =
          parent >= 0 && light[parent].color === light[i].color && dark[parent].color === dark[i].color;
        const missing = [];
        if (light[i].color !== dark[i].color && !inheritsColor && !fades('color')) missing.push('color');
        if (light[i].background !== dark[i].background && !fades('background-color')) missing.push('background-color');
        if (
          light[i].border &&
          light[i].border !== dark[i].border &&
          !fades('border-color') &&
          !fades('border-top-color')
        ) {
          missing.push('border-color');
        }
        if (missing.length) {
          const name = el.tagName.toLowerCase() + [...el.classList].map((c) => '.' + c).join('');
          problems.push(`${name} snaps its ${missing.join(' and ')}`);
        }
      });
      return [...new Set(problems)];
    },
    [light, dark]
  );
  expect(snaps).toEqual([]);

  const fileButton = await page
    .locator('input[name=photo]')
    .evaluate((el) => getComputedStyle(el, '::file-selector-button').transitionProperty);
  expect(fileButton, '::file-selector-button').toContain('background-color');
});
