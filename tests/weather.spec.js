// The walk weather card (js/weather.js): what it shows for each kind of
// weather, and that it stays hidden whenever there's nothing good to show.
// Open-Meteo is never reached: routeWeather() answers instead, and the shared
// `test` blocks the request when a test doesn't.

const { test, expect, routeWeather, PAGE_URL } = require('./helpers');

const card = '.weather';

// Init script: sets window.__weatherDone once the weather request has ended
// (loaded, failed or timed out) and its handlers have run, so a test can
// check the card stays hidden without waiting a fixed time.
function watchWeatherRequest() {
  window.__weatherDone = false;
  var send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    var request = this;
    request.addEventListener('loadend', function () {
      setTimeout(function () {
        window.__weatherDone = true;
      });
    });
    return send.apply(request, arguments);
  };
}

async function open(page) {
  await page.addInitScript(watchWeatherRequest);
  await page.goto(PAGE_URL);
  await page.waitForFunction(() => window.__weatherDone);
}

const current = (fields) => ({
  current: { time: '2026-12-05T15:45', temperature_2m: 72.6, weather_code: 2, is_day: 1, ...fields },
});

test('shows the temperature, conditions, walk advice and time', async ({ page }) => {
  await routeWeather(page, current());
  await open(page);
  await expect(page.locator(card)).toBeVisible();
  await expect(page.locator(card).getByRole('heading', { name: 'Walk weather in Austin' })).toBeVisible();
  await expect(page.locator('.weather-now')).toHaveText('73°F and partly cloudy');
  await expect(page.locator('.weather-advice')).toHaveText('Good walking weather.');
  await expect(page.locator('.weather-time')).toHaveText('As of 3:45 PM Austin time, from Open-Meteo.');
});

test("asks for Austin's fixed location in Fahrenheit, never the visitor's", async ({ page }) => {
  const requests = await routeWeather(page, current());
  await page.addInitScript(() => {
    window.__geolocationUsed = false;
    const mark = () => {
      window.__geolocationUsed = true;
    };
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition = mark;
      navigator.geolocation.watchPosition = mark;
    }
  });
  await open(page);
  expect(requests).toHaveLength(1);
  const url = new URL(requests[0]);
  expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
  expect(url.searchParams.get('latitude')).toBe('30.27');
  expect(url.searchParams.get('longitude')).toBe('-97.74');
  expect(url.searchParams.get('temperature_unit')).toBe('fahrenheit');
  expect(url.searchParams.get('timezone')).toBe('America/Chicago');
  expect(await page.evaluate(() => window.__geolocationUsed)).toBe(false);
});

const ADVICE = [
  ['a thunderstorm', { weather_code: 95, temperature_2m: 92 }, '92°F and stormy', "Thunderstorms: we'll wait"],
  ['heat', { weather_code: 0, temperature_2m: 90 }, '90°F and sunny', 'Hot pavement'],
  ['cold', { weather_code: 3, temperature_2m: 35 }, '35°F and cloudy', 'Cold out'],
  ['rain', { weather_code: 63, temperature_2m: 60 }, '60°F and rainy', 'Wet out'],
  ['heavy showers', { weather_code: 82, temperature_2m: 66 }, '66°F and rainy', 'Wet out'],
  ['drizzle', { weather_code: 53, temperature_2m: 58 }, '58°F and drizzly', 'Wet out'],
  ['a mild day', { weather_code: 1, temperature_2m: 89.4 }, '89°F and mostly sunny', 'Good walking weather.'],
  ['a mild night', { weather_code: 0, temperature_2m: 36, is_day: 0 }, '36°F and clear', 'Good walking weather.'],
  ['fog', { weather_code: 45, temperature_2m: 50 }, '50°F and foggy', 'Good walking weather.'],
  ['an unknown code', { weather_code: 42, temperature_2m: 70 }, '70°F', 'Good walking weather.'],
];

for (const [name, fields, now, advice] of ADVICE) {
  test(`advice for ${name}`, async ({ page }) => {
    await routeWeather(page, current(fields));
    await open(page);
    await expect(page.locator('.weather-now')).toHaveText(now);
    await expect(page.locator('.weather-advice')).toContainText(advice);
  });
}

for (const [time, shown] of [
  ['2026-12-05T00:05', 'As of 12:05 AM Austin time, from Open-Meteo.'],
  ['2026-12-05T12:30', 'As of 12:30 PM Austin time, from Open-Meteo.'],
  ['2026-12-05T09:00', 'As of 9:00 AM Austin time, from Open-Meteo.'],
  ['not a time', 'From Open-Meteo.'],
]) {
  test(`shows the time ${time} as "${shown}"`, async ({ page }) => {
    await routeWeather(page, current({ time }));
    await open(page);
    await expect(page.locator('.weather-time')).toHaveText(shown);
  });
}

// ---------- nothing good to show: the card stays hidden ----------

test('stays hidden when the request fails', async ({ page }) => {
  // The shared `test` blocks the request, as being offline would.
  await open(page);
  await expect(page.locator(card)).toBeHidden();
});

const BAD_ANSWERS = [
  ['a server error', current(), { status: 500 }],
  ['a reply that is not JSON', '<html>Too many requests</html>', {}],
  ['no current weather', { error: true, reason: 'Invalid' }, {}],
  ['a missing temperature', current({ temperature_2m: null }), {}],
  ['a temperature that is text', current({ temperature_2m: '72' }), {}],
  ['a missing weather code', current({ weather_code: undefined }), {}],
];

for (const [name, body, options] of BAD_ANSWERS) {
  test(`stays hidden on ${name}`, async ({ page }) => {
    await routeWeather(page, body, options);
    await open(page);
    await expect(page.locator(card)).toBeHidden();
  });
}

test('stays hidden with JavaScript off', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.route('https://api.open-meteo.com/**', (route) => route.abort());
  await page.goto(PAGE_URL);
  await expect(page.locator(card)).toBeHidden();
  await context.close();
});

// ---------- layout ----------

for (const theme of ['light', 'dark']) {
  test(`fits a phone-width screen without sideways scrolling (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: theme });
    await routeWeather(page, current({ weather_code: 95 }));
    await open(page);
    await expect(page.locator(card)).toBeVisible();
    const box = await page.locator(card).boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
