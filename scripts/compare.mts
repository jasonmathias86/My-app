// Sends one prompt to Opus, Sonnet and Haiku and prints time, tokens and
// cost for each. Run from scripts/:
//
//   npm run compare
//
// Every run is a real, billed request: 1 warm-up plus RUNS per model.
// Credentials: as for review.mts.

import Anthropic from '@anthropic-ai/sdk';

// $ per million input and output tokens. Cache writes cost 1.25x input (5-minute
// cache) and cache reads 0.1x.
const PRICES: Record<string, [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const PROMPT = 'Define prompt caching in two sentences.';
const RUNS = 3;

const client = new Anthropic();

// The same effort for every model, so the comparison isn't of their different
// defaults. Thinking counts toward max_tokens; only tokens used are billed.
// No refusal fallbacks: they would answer with another model.
const ask = (model: string) =>
  client.messages.create({
    model,
    max_tokens: 16000,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: PROMPT }],
  });

// Warm-up: the first request pays for setting up the connection.
await ask('claude-haiku-5-5');

for (const [model, [inPrice, outPrice]] of Object.entries(PRICES)) {
  for (let run = 1; run <= RUNS; run++) {
    const start = Date.now();
    const response = await ask(model);
    const ms = Date.now() - start;
    const u = response.usage;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cost = ((u.input_tokens + cacheWrite * 1.25 + cacheRead * 0.1) * inPrice + u.output_tokens * outPrice) / 1e6;
    console.log(
      `\n[${model} #${run}] ${ms}ms in=${u.input_tokens + cacheWrite + cacheRead} out=${u.output_tokens} ` +
        `$${cost.toFixed(5)} stop=${response.stop_reason}`
    );
    if (run === 1) {
      const text = response.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      console.log(text || '(no text)');
    }
  }
}
