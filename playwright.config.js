// Playwright tests for the whole site: the booking form and photo upload,
// the theme switch, the colour palette, and the test helpers themselves.
// Chromium only, on purpose for now: Safari and Firefox are untested.
// The site is static, so tests open index.html straight from disk (file://);
// no server is needed.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    browserName: 'chromium',
    // A failing test keeps a screenshot (CI uploads them; see
    // .github/workflows/test.yml). Traces stay off: recording one slows every
    // test. To debug a failure, run it again with --trace on.
    screenshot: 'only-on-failure',
    trace: 'off',
  },
});
