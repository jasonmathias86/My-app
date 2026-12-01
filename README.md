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

## Palette and contrast (WCAG 2.1)

| Token | Light | Dark |
|---|---|---|
| `--color-bg` | `#f8fafc` | `#0b1120` |
| `--color-surface` | `#ffffff` | `#151e2f` |
| `--color-text` | `#0f172a` (17.1:1) | `#e2e8f0` (15.3:1) |
| `--color-text-muted` | `#475569` (7.2:1) | `#94a3b8` (7.3:1) |
| `--color-primary` | `#0f766e` teal (5.2:1) | `#2dd4bf` (10.1:1) |
| `--color-on-primary` | `#ffffff` (5.5:1) | `#0b1120` (10.1:1) |

Ratios are against the page background (button text against the primary
color). All text meets WCAG AA (4.5:1); borders and the toggle track meet the
3:1 UI-component minimum.
