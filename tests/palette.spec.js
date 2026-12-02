// The colour tokens in css/styles.css and the record of them in README.md.
// No browser needed: these read the files.

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'css', 'styles.css'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

// The --color-* values declared in the first rule whose selector matches.
function tokens(selector) {
  const start = css.indexOf(selector + ' {');
  expect(start, selector).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--color-[\w-]+):\s*(#[0-9a-f]{3,8})/gi)]
    .map(([, name, value]) => [name, value.toLowerCase()]));
}

const light = tokens(':root[data-theme="light"]');
const dark = tokens(':root[data-theme="dark"]');
const fallback = tokens(':root:not([data-theme])');

test('every token has a value in all three palettes', () => {
  expect(Object.keys(light).length).toBeGreaterThan(0);
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
  expect(Object.keys(fallback).sort()).toEqual(Object.keys(light).sort());
});

test('the no-JS dark fallback matches the dark palette', () => {
  expect(fallback).toEqual(dark);
});

test('the README palette table lists every token with its current values', () => {
  for (const name of Object.keys(light)) {
    const row = readme.split('\n').find((line) => line.startsWith('| `' + name + '` |'));
    expect(row, `README row for ${name}`).toBeDefined();
    const [, lightCell, darkCell] = row.split('|').slice(1).map((cell) => cell.toLowerCase());
    expect(lightCell, `${name} light`).toContain(light[name]);
    expect(darkCell, `${name} dark`).toContain(dark[name]);
  }
});
