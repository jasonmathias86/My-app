# My-app

A plain HTML/CSS/JS starter with a light theme, a matching dark theme, and a
dark-mode toggle switch in the header.

## Run it

No build step. Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8000   # then visit http://localhost:8000
```

## How theming works

- **Colors** are CSS variables at the top of `css/styles.css`. The light palette
  is on `:root`; the dark palette on `:root[data-theme="dark"]`. Components only
  use `var(--color-*)`, so new UI picks up both themes automatically.
- **Toggle**: the header switch (`.theme-toggle`, `role="switch"`) flips
  `data-theme` on `<html>` and saves the choice to `localStorage`.
- **First visit** follows the operating system's light/dark setting, and keeps
  following it live until the user picks a theme.
- **No flash**: a tiny inline script in `<head>` sets the theme before the page
  paints.

## Fonts

Headings use **Merriweather** (serif) and body text uses **Inter**, both loaded
from Google Fonts in `index.html`. They're set as `--font-heading` and
`--font-body` in `css/styles.css`; if the fonts can't load, the page falls back
to Georgia and the system font.

## Walk weather

The hero shows the current weather in Austin (`js/weather.js`): the
temperature, the conditions, a line on what that means for a walk (storms,
heat at 90°F or more, cold at 35°F or less, rain, or good walking weather) and
the time of the reading. It comes straight from
[Open-Meteo](https://open-meteo.com/), which is free and needs no key, so
visitors cost nothing and Claude isn't involved.

The request names Austin's fixed coordinates, never the visitor's location,
but Open-Meteo does see each visitor's IP address, as Google Fonts already
does. The card stays hidden until a usable answer arrives, so with JavaScript
off, offline, or on any error, the page just has no weather card.

## Palette and contrast (WCAG 2.1)

| Token | Light | Dark | Contrast measured against |
|---|---|---|---|
| `--color-bg` | `#f8fafc` | `#0b1120` | (page background) |
| `--color-surface` | `#ffffff` | `#151e2f` | (cards, header, inputs) |
| `--color-surface-alt` | `#f1f5f9` | `#111a2b` | (alternate sections, booking form, toggle track) |
| `--color-border` | `#e2e8f0` (1.2:1) | `#26334a` (1.3:1) | surface; decorative card, header and footer borders only |
| `--color-border-strong` | `#64748b` (4.3:1+) | `#64748b` (3.5:1+) | the lowest of bg, surface and surface-alt |
| `--color-text` | `#0f172a` (17.1:1) | `#e2e8f0` (15.3:1) | bg |
| `--color-text-muted` | `#475569` (7.2:1) | `#94a3b8` (7.3:1) | bg |
| `--color-primary` | `#0f766e` teal (5.2:1) | `#2dd4bf` (10.1:1) | bg |
| `--color-primary-hover` | `#115e59` (7.6:1) | `#5eead4` (12.7:1) | on-primary text on it |
| `--color-on-primary` | `#ffffff` (5.5:1) | `#0b1120` (10.1:1) | primary |
| `--color-primary-soft` | `#ccfbf1` | `#0f3a3a` | (eyebrow badge background) |
| `--color-on-primary-soft` | `#115e59` (6.7:1) | `#5eead4` (8.4:1) | primary-soft |
| `--color-focus` | `#0f766e` (5.0:1+) | `#5eead4` (11.8:1+) | bg and surface-alt |
| `--color-error` | `#b91c1c` red (6.2:1) | `#fca5a5` (9.9:1) | bg |

Error text appears in the booking section, on `--color-surface-alt`, where it
measures 5.9:1 (light) and 9.2:1 (dark). All text meets WCAG AA (4.5:1). Input
and toggle-track borders (`--color-border-strong`) and the focus ring meet the
3:1 UI-component minimum; `--color-border` is only for decorative edges, which
have no contrast requirement.

## Dog photo upload (WebP)

The booking form has an optional dog photo field (`js/photo-upload.js`). When a
customer picks a photo, the browser converts it before upload. No libraries or
build step are needed; it uses `<canvas>`.

1. Accepts JPEG, PNG or WebP up to 20 MB.
2. Decodes it with the phone's rotation applied (EXIF orientation).
3. Scales it so the longest side is at most 1600 px.
4. Re-encodes it as **WebP** (quality 0.82), keeping any transparency. A
   browser that can't encode WebP falls back to JPEG (quality 0.85) on a white
   background. That includes Safari, which every iPhone browser uses, so
   expect a share of uploads to be JPEG.

Re-encoding also strips all metadata, including GPS location. A typical 7 MB
phone photo comes out at about 200 KB. The converted file replaces the
original in the form data, so only the converted photo is uploaded.

One exception: if the photo is already a WebP that wasn't resized and that
re-encoding wouldn't make smaller, the original may be uploaded unchanged. That
happens only if the file holds nothing but image data: its chunks must all be
`VP8 `, `VP8L`, `VP8X`, `ALPH` (transparency) or `ICCP` (colour profile), with
nothing after the end of its RIFF data. Any EXIF, XMP, animation or unknown
chunk, or extra bytes at the end, and it's re-encoded. A small JPEG or PNG is
always re-encoded, even if that makes it a little larger, because that's what
strips its metadata.

The form is still a demo and sends nothing. To connect it, fill in
`sendBooking` in `js/photo-upload.js`; its comment shows the `fetch` call. The
server must still check the type and size of uploads, because browser checks
can be bypassed. For server-side conversion, use
[`sharp`](https://sharp.pixelplumbing.com/) in Node.

## Tests

The booking form has browser tests in `tests/`, run with
[Playwright](https://playwright.dev/) in Chromium. They open `index.html`
straight from disk, so no server is needed, and they make their test images on
the fly. The site itself still has no build step; npm is only used for the
tests.

```sh
npm install
npx playwright install chromium   # first time only
npm test
```

GitHub Actions runs them on every pull request and on pushes to `main`.

## Scripts

`scripts/` holds helper scripts you run by hand. It has its own
`package.json`, so the site still has no dependencies.

`draft-reply.mjs` drafts a reply to a customer enquiry with Claude (Claude
Haiku 5.5), following `scripts/reply-guidelines.md`. Check every draft
before sending it.

```sh
cd scripts
npm install
ant auth login                     # or set ANTHROPIC_API_KEY
npm run draft-reply -- enquiry.txt # or pipe the enquiry in
```

`review.mts` asks Claude (Claude Sonnet 5) for a one-paragraph review of a
file: `npm run review -- path/to/file.js`. `compare.mts` sends one prompt to
Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5 and prints the time, tokens and
cost of each (`npm run compare`; every run is a billed request).
`weather.mts` is a tool-use example: Claude (Claude Opus 5.5) gets a
`get_weather` tool backed by [Open-Meteo](https://open-meteo.com/) (free, no
key) and says whether now is a good time for a walk, given the weather,
daylight and local time (`npm run weather -- Leeds`). If Claude Opus 5.5
declines, another model answers and the script says which.
`npm test` in `scripts/` runs its tests (`scripts/test/`), with a stand-in
for the Claude API and Open-Meteo, so they need no network or key; CI runs
them too.

`agent.py` is the same idea in Python, kept minimal for learning how a
tool-use loop works: Claude (Claude Sonnet 5) picks between two stub tools,
`get_weather` (hard-coded weather) and `lookup_building_code` (placeholder
text, not real code; a bad section number goes back to Claude as an error).
`road_trip.py` plans a road trip with Claude (Claude Opus 5.5) and prints a
summary of its reasoning as it goes (`display: "summarized"`, effort
`medium`). Its `get_weather` is a stub too: made-up weather, but the same
city always gets the same report. There's no drive-time tool, so Claude
estimates drive times and says so. Both need Python 3.10 or later:

```sh
cd scripts
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python agent.py "What should I wear in Austin today?"
.venv/bin/python road_trip.py   # or add your own request in quotes
.venv/bin/python -m unittest discover -s test   # their tests
```

`status-report-skill/` is an Agent Skill: a `SKILL.md` telling Claude how
to turn an activity log into a daily status report (Done, Blockers and a
two-sentence Summary). `upload_skill.py` uploads it and prints its id; run
it again with that id after you change the folder, and it adds a new
version instead of a second skill. It checks `SKILL.md`'s frontmatter
first and skips hidden files, so keep secrets out of the folder.
`status_report.py` then has Claude (Claude Opus 5.5) run the skill in a
code-execution container on a log you give it (a file, piped in, or a
sample). The report comes back as JSON (structured output), so it can be
piped to `jq`: `done` and `blockers` (each entry with its time), a
two-sentence `summary`, `top_risk_source` (the log entry that shows the
risk, quoted before the risk is named), a `top_risk` (or `null`) and a
`status` of `on_track`, `at_risk` or `delayed`. A reassuring note ("no
issues expected") isn't a risk. It warns if the status is `on_track` while
there are blockers, or if the quote isn't in the log.

`--check test/golden.json` runs every case in the golden file and prints
PASS or FAIL for each: the entries under `done` and `blockers` must match
by time, `status` must match, and `top_risk` must mention one of the
expected keywords (or be `null` when none are given), with its quote
found in the log. It ends with a
table of each category's cases, failures and the fields that failed, so
you can see where failures cluster. Each case has an
`id` and a `category`: `typical`, `multi_project`, `missed_deadline`, and
`missing_risk` (nothing is blocked: either the log still shows a risk, or
it only has a reassuring note, so the answer is `null`). Each case is a
billed request; run the check two or more times before trusting a score,
since the same case can pass one run and fail the next. After changing
`SKILL.md`, upload it again with `upload_skill.py skill_01...`.

Golden cases marked `"smoke": true` (one per category) are the smoke
eval: `--check test/golden.json --smoke` runs only those, and `--output`
and `--comment` save the results as JSON and as a pull-request comment.
`.github/workflows/prompt-eval.yml` runs it on pull requests that change
the status report, its skill or its golden cases, comments the results and
fails unless every smoke case passes. It needs the repository secrets
`ANTHROPIC_API_KEY` and `STATUS_REPORT_SKILL_ID` and is skipped without
them (and on pull requests from forks, which get no secrets). Each run is
billed. It tests the pull request's script and golden cases against the
uploaded skill, so upload a changed `SKILL.md` before relying on it. To
block merging on a failure, make "Smoke eval" a required check in the
branch's protection rules.

```sh
.venv/bin/python upload_skill.py                   # prints skill_01...
STATUS_REPORT_SKILL_ID=skill_01... .venv/bin/python status_report.py log.txt
STATUS_REPORT_SKILL_ID=skill_01... .venv/bin/python status_report.py --check test/golden.json
.venv/bin/python upload_skill.py skill_01...       # after editing SKILL.md
```

The id can also go in `.env.local` as `STATUS_REPORT_SKILL_ID=...`. Uploads,
reports and checks are billed requests; the tests use a stand-in API.

To keep a key in a file instead of using `ant auth login`, put
`ANTHROPIC_API_KEY=...` in `scripts/.env.local` (git ignores `.env` files);
the npm scripts load it when it exists. An `ANTHROPIC_API_KEY` or
`ANTHROPIC_AUTH_TOKEN` exported in your shell takes priority over both
`.env.local` and `ant auth login`: `unset` it if you meant to use those. The
scripts need Node 22.18 or later.
