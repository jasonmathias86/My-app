// The colour tokens in css/styles.css: every palette defines them, they pass
// WCAG AA where they're used, nothing bypasses them, and README.md and the
// CSS comments record them correctly. No browser needed: these read files.

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

// ---------- reading the palettes ----------

// The three palette rules, found by their full selector (and, for the no-JS
// fallback, the media query around it), so a reordered or missing selector
// fails here instead of silently matching something else.
const PALETTES = {
  light: /(^|\n):root,\s*:root\[data-theme="light"\]\s*\{([^}]*)\}/,
  dark: /(^|\n):root\[data-theme="dark"\]\s*\{([^}]*)\}/,
  fallback: /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{([^}]*)\}\s*\}/,
};

// Every declaration in a rule body: { property: { value, comment } }, where
// comment is the /* ... */ text after it on the same line, if any.
function declarations(body) {
  const out = {};
  for (const [, property, value, comment] of body.matchAll(/([\w-]+)\s*:\s*([^;]+);[ \t]*(?:\/\*(.*?)\*\/)?/g)) {
    out[property] = { value: value.trim(), comment: comment ? comment.trim() : '' };
  }
  return out;
}

function palettes(css = read('css', 'styles.css')) {
  const result = {};
  for (const [name, pattern] of Object.entries(PALETTES)) {
    const match = css.match(pattern);
    if (!match) throw new Error(`css/styles.css has no ${name} palette rule matching ${pattern}`);
    result[name] = declarations(match[match.length - 1]);
  }
  return result;
}

// Just the --color-* tokens of a palette: { name: value }.
function colours(palette) {
  return Object.fromEntries(Object.entries(palette)
    .filter(([name]) => name.startsWith('--color-'))
    .map(([name, { value }]) => [name, value.toLowerCase()]));
}

// ---------- contrast ----------

function luminance(hex) {
  const full = hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Where each colour is actually used (css/styles.css), and the minimum it
// needs there: 4.5:1 for text, 3:1 for UI parts like borders and the focus
// ring. The booking form sits on surface-alt; cards, inputs and the header on
// surface.
const TEXT = 4.5;
const UI = 3;
const PAIRS = [
  ['--color-text', ['--color-bg', '--color-surface', '--color-surface-alt'], TEXT],
  ['--color-text-muted', ['--color-bg', '--color-surface', '--color-surface-alt'], TEXT],
  ['--color-primary', ['--color-bg', '--color-surface', '--color-surface-alt'], TEXT],       // links
  ['--color-primary-hover', ['--color-bg', '--color-surface', '--color-surface-alt'], TEXT], // hovered links
  ['--color-on-primary', ['--color-primary', '--color-primary-hover'], TEXT],                // button text
  ['--color-on-primary-soft', ['--color-primary-soft'], TEXT],                               // eyebrow badge
  ['--color-error', ['--color-bg', '--color-surface-alt'], TEXT],
  ['--color-border-strong', ['--color-bg', '--color-surface', '--color-surface-alt'], UI],   // inputs, switch track
  ['--color-focus', ['--color-bg', '--color-surface', '--color-surface-alt'], UI],
];

// What README.md's "Contrast measured against" column says each ratio is
// measured against (the lowest ratio when it names several).
const MEASURED_AGAINST = {
  '--color-border': ['--color-surface'],
  '--color-border-strong': ['--color-bg', '--color-surface', '--color-surface-alt'],
  '--color-text': ['--color-bg'],
  '--color-text-muted': ['--color-bg'],
  '--color-primary': ['--color-bg'],
  '--color-primary-hover': ['--color-on-primary'],
  '--color-on-primary': ['--color-primary'],
  '--color-on-primary-soft': ['--color-primary-soft'],
  '--color-focus': ['--color-bg', '--color-surface-alt'],
  '--color-error': ['--color-bg'],
};

const lowest = (theme, token, against) => Math.min(...against.map((other) => contrast(theme[token], theme[other])));
const round = (ratio) => Math.round(ratio * 10) / 10;
const ratioIn = (text) => { const m = /([\d.]+):1/.exec(text); return m ? Number(m[1]) : null; };

// The README table rows for --color-* tokens: { name: [lightCell, darkCell] }.
function readmeRows(readme = read('README.md')) {
  const rows = {};
  for (const line of readme.split('\n')) {
    const match = /^\| `(--color-[\w-]+)` \|([^|]*)\|([^|]*)\|/.exec(line);
    if (match) rows[match[1]] = [match[2].trim(), match[3].trim()];
  }
  return rows;
}

// ---------- the palettes themselves ----------

test('every colour token is a hex value in all three palettes', () => {
  const { light, dark, fallback } = palettes();
  const names = Object.keys(colours(light));
  expect(names.length).toBeGreaterThan(10);
  // Listed separately from the full comparison below for a clearer message.
  expect(Object.keys(colours(dark)).sort(), 'dark palette tokens').toEqual(names.slice().sort());
  expect(Object.keys(colours(fallback)).sort(), 'no-JS fallback tokens').toEqual(names.slice().sort());
  for (const [palette, values] of Object.entries({ light, dark, fallback })) {
    for (const [name, value] of Object.entries(colours(values))) {
      expect(value, `${palette} ${name}`).toMatch(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    }
  }
});

test('the no-JS dark fallback declares exactly what the dark palette does', () => {
  // Every custom property (colours and the shadow) and color-scheme.
  const { dark, fallback } = palettes();
  const values = (palette) => Object.fromEntries(Object.entries(palette).map(([name, { value }]) => [name, value]));
  expect(values(fallback)).toEqual(values(dark));
});

test('every colour token used in the CSS is defined', () => {
  const css = read('css', 'styles.css');
  const defined = Object.keys(colours(palettes(css).light));
  const used = new Set([...css.matchAll(/var\((--color-[\w-]+)/g)].map((m) => m[1]));
  for (const name of used) expect(defined, `${name} is used but not defined`).toContain(name);
});

test('outside the palettes, colours come only from the tokens', () => {
  // A hard-coded colour ignores the themes and the contrast checks below.
  let css = read('css', 'styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const pattern of Object.values(PALETTES)) css = css.replace(pattern, '');
  const named = /\b(white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink|brown|navy|teal|maroon|olive|lime|aqua|cyan|magenta|fuchsia)\b/i;
  for (const [, property, value] of css.matchAll(/([\w-]+)\s*:\s*([^;{}]+);/g)) {
    if (!/color|background|border|outline|fill|stroke|shadow/.test(property)) continue;
    expect(value, `${property}: ${value}`).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i);
    expect(value, `${property}: ${value}`).not.toMatch(named);
  }
});

// ---------- contrast ----------

for (const theme of ['light', 'dark']) {
  test(`every ${theme} colour meets WCAG AA where it is used`, () => {
    const values = colours(palettes()[theme]);
    const failures = [];
    for (const [token, backgrounds, minimum] of PAIRS) {
      for (const background of backgrounds) {
        const ratio = contrast(values[token], values[background]);
        if (ratio < minimum) failures.push(`${token} on ${background}: ${ratio.toFixed(2)}:1, needs ${minimum}:1`);
      }
    }
    expect(failures).toEqual([]);
  });
}

// ---------- the record in README.md and the CSS comments ----------

test('the README palette table lists exactly the tokens, with their values and ratios', () => {
  const { light, dark } = palettes();
  const themes = { light: colours(light), dark: colours(dark) };
  const rows = readmeRows();
  expect(Object.keys(rows).sort(), 'README rows').toEqual(Object.keys(themes.light).sort());

  for (const [name, cells] of Object.entries(rows)) {
    ['light', 'dark'].forEach((theme, i) => {
      const values = themes[theme];
      expect(cells[i], `${name} ${theme} value`).toContain('`' + values[name] + '`');
      const documented = ratioIn(cells[i]);
      if (MEASURED_AGAINST[name]) {
        expect(documented, `${name} ${theme}: README gives no ratio`).not.toBeNull();
        expect(documented, `${name} ${theme} ratio`).toBe(round(lowest(values, name, MEASURED_AGAINST[name])));
      } else {
        expect(documented, `${name} ${theme}: unexpected ratio`).toBeNull();
      }
    });
  }
});

test('the README note on error text matches its contrast on the booking form', () => {
  const { light, dark } = palettes();
  const note = /measures ([\d.]+):1 \(light\) and ([\d.]+):1 \(dark\)/.exec(read('README.md'));
  expect(note, 'README note on error text').not.toBeNull();
  for (const [i, values] of [colours(light), colours(dark)].entries()) {
    expect(Number(note[i + 1])).toBe(round(contrast(values['--color-error'], values['--color-surface-alt'])));
  }
});

test('the CSS comment beside each token gives the same ratio as the README', () => {
  const { light, dark } = palettes();
  const rows = readmeRows();
  for (const [i, [theme, palette]] of Object.entries({ light, dark }).entries()) {
    for (const [name, cells] of Object.entries(rows)) {
      const documented = ratioIn(cells[i]);
      if (documented === null) continue;
      expect(ratioIn(palette[name].comment), `${theme} ${name} comment`).toBe(documented);
    }
  }
});
