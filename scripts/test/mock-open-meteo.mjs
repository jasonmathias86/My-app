// Loaded with `node --import` by weather.test.mjs: answers Open-Meteo's two
// URLs itself, so the tests need no network, and lets every other request
// (the stand-in Claude API) through. MOCK_OPEN_METEO is a JSON object:
//   geo:      'ok' (default), 'none' (no match) or an HTTP status
//   forecast: 'ok' (default), 'hang' (never answers) or an HTTP status
//   isDay:    1 (default) or 0
// Every Open-Meteo URL requested is appended to the file MOCK_LOG.

import { appendFileSync } from 'node:fs';

const options = JSON.parse(process.env.MOCK_OPEN_METEO || '{}');
const realFetch = globalThis.fetch;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const host = url.startsWith('https://') ? new URL(url).host : '';
  if (!host.endsWith('open-meteo.com')) return realFetch(input, init);
  if (process.env.MOCK_LOG) appendFileSync(process.env.MOCK_LOG, url + '\n');

  if (host === 'geocoding-api.open-meteo.com') {
    const geo = options.geo ?? 'ok';
    if (typeof geo === 'number') return json({ error: true }, geo);
    if (geo === 'none') return json({});
    const name = new URL(url).searchParams.get('name');
    return json({
      results: [{ name, latitude: 37.55, longitude: -77.46, admin1: 'Virginia', country: 'United States' }],
    });
  }

  const forecast = options.forecast ?? 'ok';
  if (typeof forecast === 'number') return json({ error: true }, forecast);
  if (forecast === 'hang') {
    // Like a server that never answers: only the caller's abort signal ends it.
    // The interval stands in for the open socket that keeps a real process
    // alive while it waits (AbortSignal.timeout's own timer doesn't).
    return new Promise((resolve, reject) => {
      const socket = setInterval(() => {}, 1000);
      init?.signal?.addEventListener('abort', () => {
        clearInterval(socket);
        reject(init.signal.reason);
      });
    });
  }
  return json({
    current: {
      time: '2026-12-03T23:00',
      temperature_2m: 12.5,
      precipitation: 0,
      wind_speed_10m: 9,
      is_day: options.isDay ?? 1,
    },
  });
};
