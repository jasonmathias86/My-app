// The test setup itself: what a failing test leaves behind to debug from,
// and that CI keeps it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, expect } = require('@playwright/test');

const root = path.join(__dirname, '..');

// Finds files under `dir` whose names match `pattern`.
function findFiles(dir, pattern) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).filter((file) => pattern.test(path.basename(String(file))));
}

test('a failing test leaves a screenshot; a passing one leaves none', async () => {
  test.setTimeout(60000);
  // Runs a tiny suite with the project's real config (only the test folder
  // and output folder moved to a temporary directory).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-config-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'playwright.config.js'),
      `
      const config = require(${JSON.stringify(path.join(root, 'playwright.config.js'))});
      module.exports = { ...config, testDir: '.', outputDir: './out', reporter: 'line' };
    `
    );
    fs.writeFileSync(
      path.join(dir, 'check.spec.js'),
      `
      const { test, expect } = require('@playwright/test');
      test('fails', async ({ page }) => {
        await page.setContent('<h1>Fails on purpose</h1>');
        expect(1).toBe(2);
      });
      test('passes', async ({ page }) => {
        await page.setContent('<h1>Passes</h1>');
      });
    `
    );
    let output = '';
    try {
      execFileSync(
        path.join(root, 'node_modules', '.bin', 'playwright'),
        ['test', '-c', path.join(dir, 'playwright.config.js')],
        {
          cwd: dir,
          env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') },
          encoding: 'utf8',
        }
      );
    } catch (error) {
      output = String(error.stdout) + String(error.stderr); // one test fails on purpose
    }
    expect(output, 'the inner run').toContain('1 failed');
    expect(output, 'the inner run').toContain('1 passed');

    const out = path.join(dir, 'out');
    const screenshots = findFiles(out, /\.png$/);
    expect(screenshots, 'screenshots kept').toHaveLength(1);
    expect(screenshots[0], 'the screenshot is from the failing test').toMatch(/fails/);
    expect(findFiles(out, /^trace\.zip$/), 'traces (off: they slow every test)').toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CI uploads the failed tests' results", () => {
  // Only on failure, so a green run doesn't store anything.
  const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'test.yml'), 'utf8');
  const steps = workflow.split(/\n\s+- /);
  const upload = steps.find((step) => step.includes('actions/upload-artifact@'));
  expect(upload, 'an upload-artifact step').toBeDefined();
  expect(upload).toMatch(/if: failure\(\)/);
  expect(upload).toMatch(/path: test-results\//);
  expect(workflow.indexOf('upload-artifact'), 'upload comes after npm test').toBeGreaterThan(
    workflow.indexOf('run: npm test')
  );
});
