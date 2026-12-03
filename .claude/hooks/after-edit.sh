#!/usr/bin/env bash
# PostToolUse hook (Edit|Write). For a file Claude edited inside the repo:
#   1. formats it with the pinned Prettier (.prettierignore applies), then
#   2. runs the Playwright specs that cover it (the whole suite for files
#      that every page or test depends on).
# Silent when the tests pass. When they fail, exits 2 so Claude Code shows
# Claude the failures. Missing tools are reported with exit 1 (shown to the
# user, not treated as a test failure).
#
# Each run writes to its own temporary folder, so it never empties the
# test-results/ of a run you started. Kept on failure, removed on success.
#
# HOOK_DRY_RUN=1 prints what it would test ("all", spec paths, or nothing)
# and does nothing else. HOOK_GLOBAL_TIMEOUT_MS caps the run (default 150 s,
# below the hook's 180 s timeout, so Playwright stops and reports first).

[ -n "$CLAUDE_PROJECT_DIR" ] || exit 0
if ! command -v jq >/dev/null 2>&1; then
  echo "after-edit hook: jq is not installed, so edits are not formatted or tested." >&2
  exit 1
fi

# Compare real paths, so a trailing slash or a symlinked folder still matches.
root=$(cd "$CLAUDE_PROJECT_DIR" 2>/dev/null && pwd -P) || exit 0
file=$(jq -r '.tool_input.file_path // empty')
[ -n "$file" ] || exit 0
dir=$(cd "$(dirname "$file")" 2>/dev/null && pwd -P) || exit 0
file="$dir/$(basename "$file")"
case "$file" in
  "$root"/*) rel=${file#"$root"/} ;;
  *) exit 0 ;;
esac

# What covers the file: specs as positional parameters, or "all".
scope=specs
case "$rel" in
  js/photo-upload.js) set -- tests/photo-upload.spec.js tests/booking-form.spec.js tests/helpers.spec.js ;;
  js/app.js) set -- tests/theme.spec.js ;;
  css/styles.css) set -- tests/palette.spec.js tests/theme.spec.js tests/booking-form.spec.js tests/photo-upload.spec.js ;;
  index.html) set -- tests/booking-form.spec.js tests/theme.spec.js tests/photo-upload.spec.js tests/helpers.spec.js ;;
  README.md) set -- tests/palette.spec.js ;;
  .claude/settings.json | .claude/hooks/* | .github/workflows/*) set -- tests/config.spec.js ;;
  tests/*.spec.js) set -- "$rel" ;;
  # Everything every page or test depends on, and any new site file.
  tests/helpers.js | playwright.config.js | package.json | package-lock.json | js/* | css/*) scope=all ;;
  *) scope=none ;;
esac

if [ -n "$HOOK_DRY_RUN" ]; then
  case "$scope" in
    all) echo all ;;
    specs) echo "$*" ;;
  esac
  exit 0
fi

cd "$root" || exit 0
if [ ! -x node_modules/.bin/playwright ] || [ ! -x node_modules/.bin/prettier ]; then
  echo "after-edit hook: run npm install in $root first; $rel was not formatted or tested." >&2
  exit 1
fi

npx --no-install prettier --write --ignore-unknown -- "$file" >/dev/null 2>&1
[ "$scope" = none ] && exit 0
[ "$scope" = all ] && set --

# Playwright empties its --output folder when it starts, so the log sits
# beside it rather than inside.
work=$(mktemp -d "${TMPDIR:-/tmp}/pawsome-hook.XXXXXX") || exit 1
out="$work/results"
log="$work/log.txt"
# FORCE_COLOR=0: colour and cursor codes would hide the lines matched below.
FORCE_COLOR=0 npx --no-install playwright test "$@" --reporter=line --trace off --output "$out" \
  --global-timeout "${HOOK_GLOBAL_TIMEOUT_MS:-150000}" >"$log" 2>&1
status=$?
if [ "$status" -eq 0 ]; then
  rm -rf "$work"
  exit 0
fi

ran=${*:-the whole suite}
# Drop the "[3/15] test name" progress lines; keep failures and the summary.
shown=$(grep -v '^\[[0-9]*/[0-9]*\] ' "$log")
lines=$(printf '%s\n' "$shown" | wc -l | tr -d ' ')
{
  if grep -q '^ *[0-9][0-9]* failed' "$log"; then
    echo "Tests failed after editing $rel (ran: $ran):"
  else
    echo "Playwright exited with an error (code $status) after editing $rel (ran: $ran):"
  fi
  printf '%s\n' "$shown" | head -n 150
  if [ "$lines" -gt 150 ]; then
    echo "(Output shortened: $lines lines. Full log: $log)"
  fi
  echo "(Screenshots and full log kept in $work)"
} >&2
exit 2
