# CLAUDE.md

Guidance for Claude Code (and anyone else) working in this repo. The README
covers how things work; this file covers how to change them.

## README.md

See @README.md for the project overview.

## What this is

Pawsome: a one-page dog-walking site in plain HTML, CSS and JavaScript.

- **No build step and no backend.** `index.html` opens straight from disk. Don't
  add a bundler, framework or transpiler. Scripts are ES5-style IIFEs loaded
  with `defer`; keep new code in that style so it runs as-is.
- **npm is only for the tests.** Nothing the site loads comes from
  `node_modules`. Add no runtime dependencies.
- `js/app.js` is the theme toggle; `js/photo-upload.js` is the booking form's
  dog photo field and submit handling.

## Commands

```sh
npm install                        # first time
npx playwright install chromium    # first time, outside the cloud container
npm test                           # Playwright tests in Chromium, ~15 s
npx playwright test -g "email"     # run tests whose name matches
```

Tests open `index.html` over `file://`; no server is needed. CI
(`.github/workflows/test.yml`) runs `npm test` on every pull request and on
pushes to `main`, and must be green before merging.

## Code style

- Indent with 2 spaces, never tabs, in every file type (HTML, CSS, JS, YAML,
  Markdown). Continuation lines inside comments may line up with the text
  above instead.

## Rules that matter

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
- A submit waits for any photo still converting (`waitForPhoto`) and ignores
  repeat clicks while pending. If the photo fails during that wait, the
  booking is not sent.

### Styling and accessibility

- Colours come only from the `--color-*` tokens in `css/styles.css`. A new
  token needs a value in all three palettes: light (`:root`), dark
  (`:root[data-theme="dark"]`) and the no-JS dark fallback under
  `@media (prefers-color-scheme: dark)`.
- Text must meet WCAG AA (4.5:1) and UI parts 3:1 in both themes. Update the
  contrast table in the README when you add or change a token.
- Don't hide a live region (`role="status"`/`role="alert"`) with
  `display: none` or `hidden` while it waits for a message; screen readers may
  not announce text that appears in it. Keep it in the page, empty, and set
  its text to announce something (see `.photo-status`, `.form-note`,
  `.form-error`; the CSS takes empty ones out of the layout).
- Check layouts at phone width (no horizontal scroll) and in dark mode.

## Tests

- Add or update a test in `tests/` for every behaviour change, and check it
  fails without the change.
- Make test images in the test (`makeImage`, `bigPng`, `withExifOrientation`,
  `addWebPChunk` in `tests/helpers.js`); don't commit binary fixtures.
- Use `pickFile` rather than `setInputFiles` when the MIME type matters;
  Playwright fills in a type from the file name.
- Use `slowDecoding` to act while a photo is still converting.
- Never skip or delete a test to get green.

## Git and pull requests

- Work on a branch and open a pull request into `main`; don't push to `main`.
- Explain what changed and why in the PR, and how it was tested, including
  what was not tested (so far, only Chromium has been tested; Safari and
  Firefox haven't).
