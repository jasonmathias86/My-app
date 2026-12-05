// The test setup itself: what a failing test leaves behind to debug from,
// and that CI keeps it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn, spawnSync } = require('child_process');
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

// ---------- the Claude Code after-edit hook ----------

// The hook's command exactly as .claude/settings.json gives it.
function hookCommand() {
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
  const entries = settings.hooks.PostToolUse.filter((hook) => hook.matcher === 'Edit|Write');
  expect(entries, 'one Edit|Write hook group').toHaveLength(1);
  expect(entries[0].hooks, 'one hook: format, then test, in order').toHaveLength(1);
  return entries[0].hooks[0];
}

// Runs the hook as Claude Code would: the command through bash, the tool
// call as JSON on stdin. Returns { status, stdout, stderr }.
function runHook(file, { projectDir = root, env = {}, cwd = os.tmpdir() } = {}) {
  const fullEnv = { ...process.env, ...env };
  if (projectDir === null) delete fullEnv.CLAUDE_PROJECT_DIR;
  else fullEnv.CLAUDE_PROJECT_DIR = projectDir;
  const result = spawnSync('bash', ['-c', hookCommand().command], {
    cwd,
    env: fullEnv,
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } }),
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
}

const planFor = (file, options = {}) =>
  runHook(file, { ...options, env: { HOOK_DRY_RUN: '1', ...options.env } }).stdout;

// A throwaway project: this repo's node_modules, a minimal config, and the
// files given ({ 'tests/x.spec.js': '...' }). The hook script is copied in.
function makeProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-project-'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, '.claude', 'hooks'), { recursive: true });
  fs.copyFileSync(
    path.join(root, '.claude', 'hooks', 'after-edit.sh'),
    path.join(dir, '.claude', 'hooks', 'after-edit.sh')
  );
  fs.writeFileSync(path.join(dir, 'playwright.config.js'), "module.exports = { testDir: 'tests' };\n");
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('the hook formats an edited file in the repo, and nothing outside it', () => {
  const unformatted = 'var  a = {b:1}\n';
  const inside = path.join(root, 'tests', `.hook-check-${process.pid}.js`);
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-hook-')), 'other.js');
  try {
    fs.writeFileSync(inside, unformatted);
    fs.writeFileSync(outside, unformatted);

    // Without CLAUDE_PROJECT_DIR it can't tell what's in the repo: it must do nothing.
    runHook(inside, { projectDir: null, cwd: root });
    runHook(outside, { projectDir: null, cwd: root });
    expect(fs.readFileSync(inside, 'utf8'), 'repo file, variable unset').toBe(unformatted);
    expect(fs.readFileSync(outside, 'utf8'), 'outside file, variable unset').toBe(unformatted);

    expect(runHook(inside).status).toBe(0); // a hidden file in tests/: formatted, nothing to test
    runHook(outside);
    expect(fs.readFileSync(inside, 'utf8'), 'repo file').toBe('var a = { b: 1 };\n');
    expect(fs.readFileSync(outside, 'utf8'), 'outside file').toBe(unformatted);
  } finally {
    fs.rmSync(inside, { force: true });
    fs.rmSync(path.dirname(outside), { recursive: true, force: true });
  }
});

test('the hook picks the specs that cover each edited file', () => {
  const inRepo = (rel) => path.join(root, rel);
  expect(planFor(inRepo('js/photo-upload.js'))).toBe(
    'tests/photo-upload.spec.js tests/booking-form.spec.js tests/helpers.spec.js'
  );
  expect(planFor(inRepo('js/app.js'))).toBe('tests/theme.spec.js');
  expect(planFor(inRepo('js/weather.js'))).toBe('tests/weather.spec.js tests/helpers.spec.js');
  expect(planFor(inRepo('css/styles.css'))).toBe(
    'tests/palette.spec.js tests/theme.spec.js tests/booking-form.spec.js tests/photo-upload.spec.js tests/weather.spec.js'
  );
  expect(planFor(inRepo('index.html'))).toBe(
    'tests/booking-form.spec.js tests/theme.spec.js tests/photo-upload.spec.js tests/helpers.spec.js tests/weather.spec.js'
  );
  expect(planFor(inRepo('README.md')), 'the palette tests read its table').toBe('tests/palette.spec.js');
  expect(planFor(inRepo('tests/theme.spec.js'))).toBe('tests/theme.spec.js');
  for (const rel of [
    '.claude/settings.json',
    '.claude/hooks/after-edit.sh',
    '.github/workflows/test.yml',
    '.prettierrc.json',
    '.prettierignore',
  ]) {
    expect(planFor(inRepo(rel)), rel).toBe('tests/config.spec.js');
  }
  // What every page or test depends on, and new site files: the whole suite.
  for (const rel of ['tests/helpers.js', 'playwright.config.js', 'package.json', 'js/new.js', 'css/print.css']) {
    expect(planFor(inRepo(rel)), rel).toBe('all');
  }
  // Every spec it names exists.
  for (const spec of planFor(inRepo('css/styles.css')).split(' ')) expect(fs.existsSync(inRepo(spec)), spec).toBe(true);
  // Nothing for other files, files outside the repo, or without CLAUDE_PROJECT_DIR.
  expect(planFor(inRepo('.gitignore'))).toBe('');
  expect(planFor(path.join(os.tmpdir(), 'elsewhere.js'))).toBe('');
  expect(planFor(inRepo('js/app.js'), { projectDir: '' })).toBe('');
});

test('the hook matches files when the project path has a trailing slash or goes through a symlink', () => {
  expect(planFor(path.join(root, 'js/app.js'), { projectDir: root + '/' })).toBe('tests/theme.spec.js');
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-link-')), 'repo');
  try {
    fs.symlinkSync(root, link);
    expect(planFor(path.join(link, 'js/app.js')), 'file via symlink').toBe('tests/theme.spec.js');
    expect(planFor(path.join(root, 'js/app.js'), { projectDir: link }), 'project via symlink').toBe(
      'tests/theme.spec.js'
    );
  } finally {
    fs.rmSync(path.dirname(link), { recursive: true, force: true });
  }
});

test('the hook says so when jq, node or node_modules is missing, instead of passing or failing', () => {
  // Without jq: a PATH holding only what the script needs before it checks.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-bin-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-empty-'));
  try {
    for (const tool of ['bash', 'dirname', 'basename']) {
      fs.symlinkSync(
        execFileSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(),
        path.join(bin, tool)
      );
    }
    const noJq = runHook(path.join(root, 'js/app.js'), { env: { PATH: bin } });
    expect(noJq.status).toBe(1);
    expect(noJq.stderr).toContain('jq is not installed');

    // jq but no node: the hook can't run Prettier or Playwright.
    fs.symlinkSync(execFileSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).trim(), path.join(bin, 'jq'));
    const noNode = runHook(path.join(root, 'js/app.js'), { env: { PATH: bin } });
    expect(noNode.status).toBe(1);
    expect(noNode.stderr).toContain("node is not on the hook's PATH");

    // Without node_modules: a project with a mapped file but nothing installed.
    fs.mkdirSync(path.join(project, '.claude', 'hooks'), { recursive: true });
    fs.copyFileSync(
      path.join(root, '.claude', 'hooks', 'after-edit.sh'),
      path.join(project, '.claude', 'hooks', 'after-edit.sh')
    );
    fs.mkdirSync(path.join(project, 'js'));
    fs.writeFileSync(path.join(project, 'js', 'app.js'), '');
    const noModules = runHook(path.join(project, 'js', 'app.js'), { projectDir: project });
    expect(noModules.status).toBe(1);
    expect(noModules.stderr).toContain('run npm install');
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('a failing run reports every failure, keeps its own output, and leaves test-results alone', () => {
  test.setTimeout(90000);
  // README.md maps to tests/palette.spec.js; this one fails six times with
  // long messages, so the report has to be shortened.
  const failing = Array.from(
    { length: 6 },
    (_, i) =>
      `test('failure number ${i + 1}', () => { expect(${JSON.stringify(('x'.repeat(60) + '\n').repeat(30))}).toBe('y'); });`
  ).join('\n');
  const project = makeProject({
    'README.md': '# Readme\n',
    'tests/palette.spec.js': `const { test, expect } = require('@playwright/test');\n${failing}\n`,
    'test-results/keep.txt': 'from an earlier run\n',
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  try {
    const run = runHook(path.join(project, 'README.md'), { projectDir: project, env: { TMPDIR: tmp } });
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain('Tests failed after editing README.md (ran: tests/palette.spec.js)');
    expect(run.stderr, 'the first failure is shown').toContain('failure number 1');
    expect(run.stderr).not.toMatch(/^\[\d+\/\d+\] /m);
    expect(run.stderr).toMatch(/Output shortened from \d+ lines; the summary follows\./);
    // The summary survives the shortening: the count and every failed test.
    expect(run.stderr).toMatch(/^ *6 failed$/m);
    expect(run.stderr, 'the last failure is listed').toContain('failure number 6');
    expect(run.stderr).toMatch(/Screenshots and full log: .*pawsome-hook\./);
    expect(run.stderr.match(/log\.txt/g), 'the log is named once, as part of the folder').toBeNull();
    const kept = fs.readdirSync(tmp).filter((name) => name.startsWith('pawsome-hook.'));
    expect(kept, 'one output folder, kept for the failure').toHaveLength(1);
    expect(fs.readFileSync(path.join(tmp, kept[0], 'log.txt'), 'utf8')).toContain('failure number 6');
    expect(fs.readdirSync(path.join(tmp, kept[0], 'results')).length, 'failure artifacts').toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(project, 'test-results', 'keep.txt'), 'utf8')).toBe('from an earlier run\n');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a passing run is silent and removes its output folder', () => {
  test.setTimeout(60000);
  const project = makeProject({
    'README.md': '# Readme\n',
    'tests/palette.spec.js': "const { test } = require('@playwright/test');\ntest('passes', () => {});\n",
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  try {
    const run = runHook(path.join(project, 'README.md'), { projectDir: project, env: { TMPDIR: tmp } });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe('');
    expect(fs.readdirSync(tmp).filter((name) => name.startsWith('pawsome-hook.'))).toEqual([]);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a hung run stops before the hook timeout and is reported', () => {
  test.setTimeout(60000);
  // The default limit (150 s) sits below the hook's 180 s timeout; a short
  // one here shows Playwright stops and the hook still reports.
  expect(hookCommand().timeout).toBe(180);
  expect(fs.readFileSync(path.join(root, '.claude', 'hooks', 'after-edit.sh'), 'utf8')).toContain(
    'HOOK_GLOBAL_TIMEOUT_MS:-140000'
  );
  const project = makeProject({
    'README.md': '# Readme\n',
    'tests/palette.spec.js':
      "const { test } = require('@playwright/test');\ntest('hangs', async () => { await new Promise((r) => setTimeout(r, 20000)); });\n",
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  try {
    const started = Date.now();
    const run = runHook(path.join(project, 'README.md'), {
      projectDir: project,
      env: { TMPDIR: tmp, HOOK_GLOBAL_TIMEOUT_MS: '3000' },
    });
    expect(Date.now() - started).toBeLessThan(15000);
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain(
      'Tests timed out (limit 3000 ms) after editing README.md (ran: tests/palette.spec.js)'
    );
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the hook can run a spec whose name has a space or regex characters in it', () => {
  test.setTimeout(60000);
  const project = makeProject({
    'tests/my dog.spec.js': "const { test } = require('@playwright/test');\ntest('only this one', () => {});\n",
    'tests/dog(2).spec.js': "const { test } = require('@playwright/test');\ntest('this one too', () => {});\n",
    'tests/dog.spec.js':
      "const { test } = require('@playwright/test');\ntest('not this one', () => { throw new Error('ran the wrong spec'); });\n",
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  try {
    expect(planFor(path.join(project, 'tests', 'my dog.spec.js'), { projectDir: project })).toBe(
      'tests/my dog.spec.js'
    );
    const run = runHook(path.join(project, 'tests', 'my dog.spec.js'), { projectDir: project, env: { TMPDIR: tmp } });
    expect(run.status, run.stderr).toBe(0);
    // Unescaped, "dog(2)" is a regex group that matches "dog2", not "dog(2)".
    const parens = runHook(path.join(project, 'tests', 'dog(2).spec.js'), {
      projectDir: project,
      env: { TMPDIR: tmp },
    });
    expect(parens.status, parens.stderr).toBe(0);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a Prettier error is reported, even for a file with no tests', () => {
  test.setTimeout(30000);
  // An invalid .prettierrc.json makes Prettier fail on every file.
  const project = makeProject({ 'notes.js': 'var  a = 1\n', '.prettierrc.json': '{ not json' });
  try {
    expect(planFor(path.join(project, 'notes.js'), { projectDir: project })).toBe('');
    const run = runHook(path.join(project, 'notes.js'), { projectDir: project });
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain('Prettier could not format notes.js');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('the hook removes output folders over an hour old', () => {
  test.setTimeout(60000);
  const project = makeProject({
    'README.md': '# Readme\n',
    'tests/palette.spec.js': "const { test } = require('@playwright/test');\ntest('passes', () => {});\n",
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  try {
    const old = path.join(tmp, 'pawsome-hook.old');
    const recent = path.join(tmp, 'pawsome-hook.recent');
    fs.mkdirSync(old);
    fs.mkdirSync(recent);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(old, twoHoursAgo, twoHoursAgo);
    const run = runHook(path.join(project, 'README.md'), { projectDir: project, env: { TMPDIR: tmp } });
    expect(run.status, run.stderr).toBe(0);
    expect(fs.existsSync(old), 'old folder removed').toBe(false);
    expect(fs.existsSync(recent), 'recent folder kept').toBe(true);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('one run at a time: the hook waits for a running one, and takes over a dead one', () => {
  test.setTimeout(60000);
  const project = makeProject({
    'README.md': '# Readme\n',
    'tests/palette.spec.js': "const { test } = require('@playwright/test');\ntest('passes', () => {});\n",
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pawsome-tmp-'));
  const holder = spawn('sleep', ['30']);
  try {
    const realRoot = fs.realpathSync(project);
    const sum = execFileSync('bash', ['-c', 'printf %s "$1" | cksum | cut -d " " -f 1', '_', realRoot], {
      encoding: 'utf8',
    }).trim();
    const lock = path.join(tmp, `pawsome-hook-lock-${sum}`);

    // A live run holds the lock: this one waits, then says it didn't run.
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), `${holder.pid}\n`);
    const started = Date.now();
    const busy = runHook(path.join(project, 'README.md'), {
      projectDir: project,
      env: { TMPDIR: tmp, HOOK_LOCK_WAIT_S: '2' },
    });
    expect(busy.status, busy.stderr).toBe(2);
    expect(busy.stderr).toContain('another after-edit run was still going');
    expect(Date.now() - started).toBeGreaterThanOrEqual(2000);

    // The holder is gone (killed, say): its lock is taken over and the run goes ahead.
    fs.writeFileSync(path.join(lock, 'pid'), '999999\n');
    const stale = runHook(path.join(project, 'README.md'), { projectDir: project, env: { TMPDIR: tmp } });
    expect(stale.status, stale.stderr).toBe(0);
    expect(fs.existsSync(lock), 'lock released after the run').toBe(false);
  } finally {
    holder.kill();
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
