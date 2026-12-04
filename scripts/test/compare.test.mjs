// Tests for compare.mts. Run from scripts/ with `npm test`; CI runs them too.
// They need no network and no API key: a stand-in Claude API in this process
// answers each request from a function of the request body.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', 'compare.mts');
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

// reply(body, n) returns { stop, content, usage } for request number n (1-based).
async function startClaude(reply) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      requests.push({ headers: req.headers, body: parsed });
      const { stop = 'end_turn', content, usage } = reply(parsed, requests.length);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `msg_${requests.length}`,
          type: 'message',
          role: 'assistant',
          model: parsed.model,
          content: content ?? [{ type: 'text', text: `Answer from ${parsed.model}.` }],
          stop_reason: stop,
          stop_sequence: null,
          usage: usage ?? { input_tokens: 10, output_tokens: 20 },
        })
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() };
}

async function runCompare(reply = () => ({})) {
  const claude = await startClaude(reply);
  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: claude.url,
    ANTHROPIC_API_KEY: 'test-key',
    NO_PROXY: '127.0.0.1',
  };
  delete env.ANTHROPIC_AUTH_TOKEN;
  const child = spawn(process.execPath, [SCRIPT], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const killer = setTimeout(() => {
    stderr += '\n[killed by the test: still running after 10 s]';
    child.kill();
  }, 10_000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(killer);
  claude.close();
  return { code, stdout, stderr, requests: claude.requests };
}

// The line printed for one timed run, e.g. "[claude-opus-5-5 #1] 12ms in=10 out=20 $0.00044 stop=end_turn".
function runLine(stdout, model, run) {
  const line = stdout.split('\n').find((l) => l.startsWith(`[${model} #${run}]`));
  assert.ok(line, `no line for ${model} #${run} in:\n${stdout}`);
  return line;
}

test('warms up once, then times three runs of each model in turn', async () => {
  const { code, stderr, requests } = await runCompare();
  assert.equal(code, 0, stderr);
  assert.deepEqual(
    requests.map((r) => r.body.model),
    ['claude-haiku-5-5', ...MODELS.flatMap((m) => [m, m, m])]
  );
});

test('every model gets the same request: same prompt, effort low, room to think, no fallbacks', async () => {
  const { requests } = await runCompare();
  for (const { headers, body } of requests) {
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Define prompt caching in two sentences.' }]);
    assert.deepEqual(body.output_config, { effort: 'low' });
    assert.equal(body.max_tokens, 16000);
    // A fallback would answer with another model and spoil the comparison.
    assert.equal(body.fallbacks, undefined);
    assert.equal(headers['anthropic-beta'], undefined);
  }
});

test('prices each run with its own model, and prints the answer once per model', async () => {
  const usage = {
    'claude-opus-5-5': { input_tokens: 1000, output_tokens: 200 }, // 1000*4 + 200*20 = $0.008
    'claude-sonnet-5-5': { input_tokens: 1000, output_tokens: 200 }, // 1000*2 + 200*10 = $0.004
    'claude-haiku-5-5': { input_tokens: 1000, output_tokens: 200 }, // 1000*0.1 + 200*0.5 = $0.0002
  };
  const { stdout } = await runCompare((body) => ({ usage: usage[body.model] }));
  assert.match(runLine(stdout, 'claude-opus-5-5', 1), / in=1000 out=200 \$0\.00800 stop=end_turn$/);
  assert.match(runLine(stdout, 'claude-sonnet-5-5', 2), / \$0\.00400 /);
  assert.match(runLine(stdout, 'claude-haiku-5-5', 3), / \$0\.00020 /);
  for (const model of MODELS) {
    assert.equal(stdout.split(`Answer from ${model}.`).length - 1, 1, `${model}'s answer should print once`);
  }
});

test('counts cache writes at 1.25x and cache reads at 0.1x the input price', async () => {
  const { stdout } = await runCompare((body) => ({
    usage:
      body.model === 'claude-sonnet-5-5'
        ? { input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 100 }
        : { input_tokens: 10, output_tokens: 20 },
  }));
  // in = 100 + 1000 + 2000; cost = ((100 + 1250 + 200) * 2 + 100 * 10) / 1e6 = $0.0041
  assert.match(runLine(stdout, 'claude-sonnet-5-5', 1), / in=3100 out=100 \$0\.00410 /);
});

test('shows how a run stopped, and says so when there is no answer text', async () => {
  const { code, stdout } = await runCompare((body) =>
    body.model === 'claude-opus-5-5'
      ? { stop: 'refusal', content: [] }
      : body.model === 'claude-sonnet-5-5'
        ? { stop: 'max_tokens', content: [{ type: 'thinking', thinking: '', signature: 'sig' }] }
        : {}
  );
  assert.equal(code, 0);
  assert.match(runLine(stdout, 'claude-opus-5-5', 1), / stop=refusal$/);
  assert.match(runLine(stdout, 'claude-sonnet-5-5', 1), / stop=max_tokens$/);
  assert.equal(stdout.split('(no text)').length - 1, 2);
});
