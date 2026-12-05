# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## README.md

See @README.md for the project overview.

## What this is

Pawsome: a one-page dog-walking site in plain HTML, CSS and JavaScript.

- **No build step and no backend.** `index.html` opens straight from disk. Don't
  add a bundler, framework or transpiler. Scripts are ES5-style IIFEs loaded
  with `defer`; keep new code in that style so it runs as-is.
- **npm is only for the tests.** Nothing the site loads comes from
  `node_modules`. Add no runtime dependencies.
- **`scripts/` is separate.** It has its own `package.json` (the Anthropic
  SDK) for helper scripts run by hand, such as `draft-reply.mjs`. Never
  import from it in the site or the tests, and never put an API key in it.
  `agent.py`, `road_trip.py`, `upload_skill.py` and `status_report.py` are
  Python (pinned in `scripts/requirements.txt`, installed in
  `scripts/.venv`). Its tests
  (`npm test --prefix scripts` for the Node scripts,
  `python -m unittest discover -s scripts/test` for the Python ones) use a
  stand-in API and run in CI; they must never need the network or a real
  key.

## Commands

```sh
npm install                                       # first time
npx playwright install chromium                   # first time, outside the cloud container
npm test                                          # all Playwright tests in Chromium, ~15 s
npx playwright test -g "email"                    # tests whose name matches
npx playwright test tests/photo-upload.spec.js:15 # one test, by file and line
```

Tests open `index.html` over `file://`; no server is needed. CI
(`.github/workflows/test.yml`) runs `npm test` on every pull request and on
pushes to `main`, and must be green before merging.
A second workflow (`.github/workflows/prompt-eval.yml`) runs the status
report's smoke eval against the real API on pull requests that touch it;
it's billed and is skipped unless the repository has its two secrets.

Formatting is Prettier (pinned in `package.json`, settings in
`.prettierrc.json`): `npm run format` rewrites files, `npm run format:check`
checks them, and CI runs the check. `README.md` is left out: the palette
tests read its table row by row. There is no linter.

In Claude Code, one hook (`.claude/hooks/after-edit.sh`, wired in
`.claude/settings.json`) runs after each file Claude edits in the repo: it
formats the file, then runs the specs that cover it (the whole suite for
`tests/helpers.js`, config files and new files under `js/` or `css/`). It's
silent when they pass; failures, a timeout (140 s by default,
`HOOK_GLOBAL_TIMEOUT_MS`) and Prettier errors are reported back to Claude
straight away, with the summary kept when long output is shortened. Each run
uses its own temporary folder, so it never empties your `test-results/`; a
failed run's folder (screenshots and full log) is kept and removed after an
hour. One run at a time per repo: another edit waits up to 30 s
(`HOOK_LOCK_WAIT_S`) and a lock left by a killed run is taken over.
`HOOK_DRY_RUN=1` prints what it would test; add a line to its mapping when a
new site file or spec appears. It needs `jq`, `node` and `npm install`, and
says so if one is missing.

To look at the site in a real browser, use the Playwright MCP server from
`.mcp.json` (pinned, headless, uses the installed Chrome). It blocks `file://`
pages, and that stays on: allowing them would open every file on the machine
to it. Serve the folder instead (`python3 -m http.server 8000`) and open
`http://localhost:8000`. Its snapshots go to `.playwright-mcp/` (ignored).

A failing test keeps a screenshot in `test-results/`, and a failed CI run
uploads that folder as the `test-results` artifact. Traces are off (they slow
every test); to debug a failure, run it again with `--trace on`.

## Code style

- Prettier decides the layout: single quotes in JS and HTML (double in CSS),
  120-character lines, and trailing commas only where ES5 allows them.
- Indent with 2 spaces, never tabs, in every file type (HTML, CSS, JS, YAML,
  Markdown). Continuation lines inside comments may line up with the text
  above instead.

## Architecture

### Theme (`index.html` `<head>`, `js/app.js`, `css/styles.css`)

An inline script in `<head>` sets `data-theme` on `<html>` before the page
paints: the saved choice from `localStorage`, or else the OS setting.
`js/app.js` wires up the header switch (`.theme-toggle`) and keeps following OS
changes until the user picks a theme. The CSS has three palettes: light
(`:root`), dark (`:root[data-theme="dark"]`), and a dark fallback under
`@media (prefers-color-scheme: dark)` scoped to `:root:not([data-theme])`, which
only applies when JavaScript is off. The switch is hidden then, since it
can't work without `js/app.js`.

### Photo pipeline (`js/photo-upload.js`, one IIFE)

On the file input's `change`:

1. `isAcceptedFile` checks the type (plus JPEG aliases; for an empty or generic
   type, the extension), then the size limit (`MAX_INPUT_BYTES`) is checked.
2. `convertToWebP` runs `canvasReadbackWorks` once per page: if the browser
   blocks reading canvas pixels, the photo is rejected.
3. `readDimensions` reads width and height via `<img>` without decoding pixels,
   and enforces `MAX_PIXELS`.
4. `decodeImage` decodes with EXIF rotation (`createImageBitmap`, falling back
   to `decodeWithImgElement`).
5. The image is drawn to a canvas at most `MAX_DIMENSION` px on its longest
   side, then `toBlob` encodes WebP, or JPEG on white if WebP isn't supported
   (Safari).
6. If the photo wasn't resized and didn't get smaller, the original is kept
   only when `isMetadataFreeWebP` passes; otherwise the re-encode is used.

State lives in the IIFE: `conversion` (the promise in flight), `convertedFile`,
`photoFailed` and `submitting`. Picking a new photo replaces `conversion`, and
an older promise ignores its own result when `conversion !== thisConversion`.

### Submit

The inline `onsubmit` on the form always calls `preventDefault()` first; if the
script never set `data-ready`, it shows the `.form-error`'s `data-message`
("your booking wasn't sent") itself. The script's handler
then ignores repeat submits, waits on `waitForPhoto()` (which re-waits if the
photo changes meanwhile), stops if `photoFailed`, builds `FormData` with the
converted file in place of the original, and calls `sendBooking(data)`.
Messages are shown by setting the text of `.photo-status`, `.form-note` or
`.form-error`.

### Walk weather (`js/weather.js`, one IIFE)

One `XMLHttpRequest` to Open-Meteo for Austin's fixed coordinates (°F, Austin
time). The `.weather` card in the hero starts `hidden` and is shown only once
the reply has a numeric temperature and weather code; on an error, a non-2xx
status, bad JSON, a timeout or JavaScript off, it stays hidden. It's not a live
region, so nothing is announced when it fills in.

## Rules that matter

### Walk weather privacy

- Ask only for Austin's fixed coordinates. Never use the Geolocation API or
  send anything about the visitor: Open-Meteo already sees their IP address.
- No key and no Claude: it runs in every visitor's browser, so it must stay
  free to call.

### Photo upload privacy

The help text promises customers that location data is removed before a photo
is sent. Every change must keep that true:

- A photo is uploaded only after it has been re-encoded through `<canvas>`,
  which strips EXIF/GPS. Never fall back to uploading the original file.
- The single exception is a WebP that `isMetadataFreeWebP` has verified
  contains only image chunks (`VP8 `, `VP8L`, `VP8X`, `ALPH`, `ICCP`) and
  nothing after the RIFF data. Don't loosen that allowlist.
- If the canvas can't be read back (privacy-blocked browsers), the photo is
  rejected, not uploaded.

The browser checks are a convenience, not security. When a backend is added,
it must check type, size and dimensions again (suggested: `sharp` in Node).

### Booking form behaviour

- Connect the form by filling in `sendBooking(data)` in `js/photo-upload.js`.
  Its comment shows the `fetch` call; resolve for success, reject (including
  for non-2xx responses) for failure. Don't put the request anywhere else.
- Keep the inline `onsubmit` and `method="post"` on the form, and keep
  `form.dataset.ready = 'true'` as the script's last line. Together they stop a
  native submit from putting the customer's details in the URL when the script
  fails, and keep the button responsive.
- Don't add `enctype="multipart/form-data"` to the form: with JavaScript off, a
  native submit would then upload the original photo, location data and all.

### Limits and messages are pinned in several places

The limits and user-facing messages appear in more than one file. Change one
copy and you must update the others:

- `js/photo-upload.js`: the constants and messages.
- `index.html`: the help text (20 MB).
- `README.md`: 20 MB, 1600 px, the quality settings.
- `tests/`: exact message strings, 1600×1200 and 50 MP.

### Styling and accessibility

- Colours come only from the `--color-*` tokens in `css/styles.css`. A new
  token needs a value in all three palettes, and its contrast in the README
  table and the comment beside it.
- Text must meet WCAG AA (4.5:1) and UI parts 3:1 in both themes, on the
  background it actually sits on (the booking form is on
  `--color-surface-alt`).
- `tests/palette.spec.js` enforces these rules: it computes each token's
  contrast on the backgrounds it's used on (its `PAIRS` table; add a row
  when a colour is used somewhere new), and checks the README table and the
  CSS comments give the same ratios.
- Don't hide a live region (`role="status"`/`role="alert"`) with
  `display: none` or `hidden` while it waits for a message; screen readers may
  not announce text that appears in it. Keep it in the page, empty, and set
  its text to announce something (the CSS takes empty ones out of the layout).
- Check layouts at phone width (no horizontal scroll) and in dark mode.

## Tests

- Tests check what the form would upload, not network traffic:
  `recordUploads` in `tests/helpers.js` keeps every `FormData` built from the
  booking form or given a photo, and `uploads()` / `lastUpload()` read the
  photo each one finally holds (or `null` for none; more than one is an
  error).
- Import `test` and `expect` from `./helpers`, not `@playwright/test`: that
  `test` fails any test whose page throws an uncaught error, and blocks the
  weather request so no test reaches Open-Meteo. A test that opens the page
  with Playwright's own `test` must call `blockWeather(page)` first; to show
  the card, answer the request with `routeWeather(page, body)`.
- Use `submit()` for a submit that should go through: it fails if the form
  didn't actually submit.
- Make test images in the test (`makeImage`, `bigPng`, `withExifOrientation`,
  `addWebPChunk`); don't commit binary fixtures.
- Use `pickFile` rather than `setInputFiles` when the MIME type matters;
  Playwright fills in a type from the file name.
- To act while a photo is still converting, open the page with the
  `holdDecoding` init script and call `releaseDecoding(page)` when the test is
  ready for decoding to finish. Don't use fixed delays.
- `tests/helpers.spec.js` tests the helpers themselves. When you change a
  helper, keep it able to catch the mistake it guards against.
- Check that a new test fails without the change it covers. Never skip or
  delete a test to get CI green.

## Pull requests

- Work on a branch and merge into `main` through a pull request.
- Say what wasn't tested. So far only Chromium has been tested, not Safari,
  Firefox or a real screen reader.
