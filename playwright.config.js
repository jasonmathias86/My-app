// Browser tests for the booking form. The site is static, so tests open
// index.html straight from disk (file://); no server is needed.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    browserName: 'chromium',
    trace: 'off',
  },
});
