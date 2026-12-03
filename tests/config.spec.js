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

test('the Claude Code hook formats an edited file in the repo, and nothing outside it', () => {
  // Runs the hook's command exactly as .claude/settings.json gives it, with
  // the JSON Claude Code sends it on stdin.
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
  const entry = settings.hooks.PostToolUse.find((hook) => hook.matcher === 'Edit|Write');
  const command = entry.hooks[0].command;
  // projectDir null runs it without CLAUDE_PROJECT_DIR, from the repo
  // (where Prettier is installed), as a misconfigured or by-hand run would.
  const runHook = (file, projectDir = root) => {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: projectDir };
    if (projectDir === null) delete env.CLAUDE_PROJECT_DIR;
    execFileSync('bash', ['-c', command], {
      cwd: projectDir === null ? root : os.tmpdir(),
      env,
      input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } }),
    });
  };
  const unformatted = 'var  a = {b:1}\n';

  const inside = path.join(root, 'tests', `.hook-check-${process.pid}.js`);
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-hook-')), 'other.js');
  try {
    fs.writeFileSync(inside, unformatted);
    fs.writeFileSync(outside, unformatted);
    // Without CLAUDE_PROJECT_DIR it can't tell what's in the repo: it must do nothing.
    runHook(inside, null);
    runHook(outside, null);
    expect(fs.readFileSync(inside, 'utf8'), 'repo file, variable unset').toBe(unformatted);
    expect(fs.readFileSync(outside, 'utf8'), 'outside file, variable unset').toBe(unformatted);

    runHook(inside);
    runHook(outside);
    expect(fs.readFileSync(inside, 'utf8'), 'repo file').toBe('var a = { b: 1 };\n');
    expect(fs.readFileSync(outside, 'utf8'), 'outside file').toBe(unformatted);
  } finally {
    fs.rmSync(inside, { force: true });
    fs.rmSync(path.dirname(outside), { recursive: true, force: true });
  }
});

test('the test-after-edit hook picks the specs that cover each edited file', () => {
  // Runs the hook's command from .claude/settings.json in dry-run mode, which
  // prints the specs it would run (the real run was checked by hand: silent
  // when they pass, exit 2 with the failure when they don't).
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
  const entry = settings.hooks.PostToolUse.find((hook) => hook.matcher === 'Edit|Write');
  const command = entry.hooks.find((hook) => hook.command.includes('test-after-edit.sh')).command;
  const specsFor = (file, projectDir = root) =>
    execFileSync('bash', ['-c', command], {
      cwd: os.tmpdir(),
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, HOOK_DRY_RUN: '1' },
      input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } }),
      encoding: 'utf8',
    }).trim();
  const inRepo = (rel) => path.join(root, rel);

  expect(specsFor(inRepo('js/photo-upload.js'))).toBe('tests/photo-upload.spec.js tests/booking-form.spec.js');
  expect(specsFor(inRepo('js/app.js'))).toBe('tests/theme.spec.js');
  expect(specsFor(inRepo('css/styles.css'))).toBe('tests/palette.spec.js tests/theme.spec.js');
  expect(specsFor(inRepo('index.html'))).toBe(
    'tests/booking-form.spec.js tests/theme.spec.js tests/photo-upload.spec.js'
  );
  expect(specsFor(inRepo('tests/helpers.js'))).toBe('tests/helpers.spec.js');
  expect(specsFor(inRepo('tests/theme.spec.js'))).toBe('tests/theme.spec.js');
  // Every spec it names exists.
  for (const spec of specsFor(inRepo('index.html')).split(' ')) expect(fs.existsSync(inRepo(spec)), spec).toBe(true);
  // Nothing to run for other files, files outside the repo, or without CLAUDE_PROJECT_DIR.
  expect(specsFor(inRepo('README.md'))).toBe('');
  expect(specsFor(path.join(os.tmpdir(), 'elsewhere.js'))).toBe('');
  expect(specsFor(inRepo('js/app.js'), '')).toBe('');
});
