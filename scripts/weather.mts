// Asks Claude whether now is a good time to walk a dog, giving it a
// get_weather tool backed by Open-Meteo (free, no key). Run from scripts/:
//
//   npm run weather -- Leeds
//
// An example of tool use: Claude asks for the weather, this script fetches
// it and sends the result back, until Claude answers. Credentials: as for
// review.mts.

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-opus-5-5';
const MAX_TURNS = 5; // stop rather than loop forever if Claude keeps calling tools

const city = process.argv.slice(2).join(' ').trim();
if (!city) {
  console.error('Name a city: npm run weather -- Leeds');
  process.exit(1);
}

const tools: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_weather',
    description: 'Get the current weather for a city. Use it before advising on a dog walk.',
    input_schema: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name, e.g. Leeds' } },
      required: ['city'],
      additionalProperties: false,
    },
    strict: true,
  },
];

// Returns one short line: the result goes back to Claude as input tokens.
async function getWeather(name: string): Promise<string> {
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(name)}`);
  const place = geo.results?.[0];
  if (!place) throw new Error(`Unknown city: ${name}`);
  const wx = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      '&current=temperature_2m,precipitation,wind_speed_10m'
  );
  const c = wx.current;
  return `${place.name}: ${c.temperature_2m}°C, rain ${c.precipitation} mm, wind ${c.wind_speed_10m} km/h`;
}

async function getJson(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Weather service returned ${response.status}`);
  return response.json();
}

const client = new Anthropic();
const messages: Anthropic.Beta.BetaMessageParam[] = [
  {
    role: 'user',
    content:
      'Is now a good time to walk my dog? Check the weather and answer in two or three sentences.\n\n' +
      `<city>${city}</city>`,
  },
];

for (let turn = 1; turn <= MAX_TURNS; turn++) {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low' }, // a simple task: keep thinking short
    // If Claude Opus 5.5 declines, retry on a fallback model in the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    tools,
    messages,
  });
  // The whole content goes back, thinking blocks included, unchanged.
  messages.push({ role: 'assistant', content: response.content });

  if (response.stop_reason === 'refusal') {
    console.error('Claude declined to answer.');
    process.exit(1);
  }
  if (response.stop_reason === 'max_tokens') {
    console.error('Claude ran out of tokens (thinking counts too). Raise max_tokens in weather.mts.');
    process.exit(1);
  }
  if (response.stop_reason !== 'tool_use') {
    const answer = response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();
    if (!answer) {
      console.error('Claude returned no answer.');
      process.exit(1);
    }
    console.log(answer);
    process.exit(0);
  }

  // Run every tool call in this turn, then send all the results in one message.
  const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
  for (const block of response.content) {
    if (block.type !== 'tool_use') continue;
    try {
      if (block.name !== 'get_weather') throw new Error(`Unknown tool: ${block.name}`);
      const { city: asked } = block.input as { city: string };
      results.push({ type: 'tool_result', tool_use_id: block.id, content: await getWeather(asked) });
    } catch (error) {
      results.push({ type: 'tool_result', tool_use_id: block.id, content: String(error), is_error: true });
    }
  }
  messages.push({ role: 'user', content: results });
}

console.error(`No answer after ${MAX_TURNS} turns.`);
process.exit(1);
