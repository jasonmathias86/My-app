#!/usr/bin/env bash
# PostToolUse hook (Edit|Write). For a file Claude edited inside the repo:
#   1. formats it with the pinned Prettier (.prettierignore applies), then
#   2. runs the Playwright specs that cover it (the whole suite for files
#      that every page or test depends on).
# Silent when the tests pass. When they fail, time out, or Prettier fails,
# exits 2 so Claude Code shows Claude what happened. A missing tool (jq,
# node, npm install) is reported with exit 1: shown to the user, not treated
# as a test failure.
#
# Each run writes to its own temporary folder, so it never empties the
# test-results/ of a run you started. Kept on failure (removed after an
# hour), removed on success. One run at a time per repo: a second edit waits
# for the first run, so parallel runs don't slow each other into failing.
#
# HOOK_DRY_RUN=1 prints what it would test ("all", spec paths, or nothing)
# and does nothing else. HOOK_GLOBAL_TIMEOUT_MS caps the test run (default
# 140 s) and HOOK_LOCK_WAIT_S the wait for another run (default 30 s); both
# together stay under the hook's 180 s timeout.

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
  js/weather.js) set -- tests/weather.spec.js tests/helpers.spec.js ;;
  css/styles.css) set -- tests/palette.spec.js tests/theme.spec.js tests/booking-form.spec.js tests/photo-upload.spec.js tests/weather.spec.js ;;
  index.html) set -- tests/booking-form.spec.js tests/theme.spec.js tests/photo-upload.spec.js tests/helpers.spec.js tests/weather.spec.js ;;
  README.md) set -- tests/palette.spec.js ;;
  # config.spec.js tests the hook, CI and settings, and expects Prettier's output.
  .claude/settings.json | .claude/hooks/* | .github/workflows/* | .prettierrc.json | .prettierignore)
    set -- tests/config.spec.js ;;
  tests/*.spec.js) set -- "$rel" ;;
  # What every page or test depends on, and any new file under js/ or css/.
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
if ! command -v node >/dev/null 2>&1; then
  echo "after-edit hook: node is not on the hook's PATH; $rel was not formatted or tested." >&2
  exit 1
fi
if [ ! -x node_modules/.bin/playwright ] || [ ! -x node_modules/.bin/prettier ]; then
  echo "after-edit hook: run npm install in $root first; $rel was not formatted or tested." >&2
  exit 1
fi

prettier_error=$(node_modules/.bin/prettier --write --ignore-unknown --log-level warn -- "$file" 2>&1 >/dev/null)
prettier_status=$?
if [ "$scope" = none ]; then
  if [ "$prettier_status" -ne 0 ]; then
    printf 'Prettier could not format %s:\n%s\n' "$rel" "$prettier_error" >&2
    exit 2
  fi
  exit 0
fi
[ "$scope" = all ] && set --
ran=${*:-the whole suite}

# Playwright reads each spec argument as a regular expression: escape it.
escaped=()
for spec in "$@"; do
  escaped+=("$(printf '%s' "$spec" | sed 's/[][\.*^$()+?{}|]/\\&/g')")
done
[ ${#escaped[@]} -gt 0 ] && set -- "${escaped[@]}"

tmp=${TMPDIR:-/tmp}
tmp=${tmp%/}
# Folders kept from failed runs: remove those over an hour old.
find "$tmp" -maxdepth 1 -type d -name 'pawsome-hook.*' -mmin +60 -exec rm -rf {} + 2>/dev/null

# One run at a time for this repo. A lock left by a run that was killed
# (its process is gone) is taken over.
lock="$tmp/pawsome-hook-lock-$(printf '%s' "$root" | cksum | cut -d ' ' -f 1)"
waited=0
until mkdir "$lock" 2>/dev/null; do
  holder=$(cat "$lock/pid" 2>/dev/null)
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    rm -rf "$lock"
    continue
  fi
  if [ "$waited" -ge "${HOOK_LOCK_WAIT_S:-30}" ]; then
    echo "Tests not run after editing $rel: another after-edit run was still going after ${waited} s. Run them yourself (ran: $ran)." >&2
    exit 2
  fi
  sleep 1
  waited=$((waited + 1))
done
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT

# Playwright empties its --output folder when it starts, so the log sits
# beside it rather than inside.
work=$(mktemp -d "$tmp/pawsome-hook.XXXXXX") || exit 1
out="$work/results"
log="$work/log.txt"
# FORCE_COLOR=0: colour and cursor codes would hide the lines matched below.
FORCE_COLOR=0 node_modules/.bin/playwright test "$@" --reporter=line --trace off --output "$out" \
  --global-timeout "${HOOK_GLOBAL_TIMEOUT_MS:-140000}" >"$log" 2>&1
status=$?
if [ "$status" -eq 0 ] && [ "$prettier_status" -eq 0 ]; then
  rm -rf "$work"
  exit 0
fi

# Drop the "[3/15] test name" progress lines.
shown=$(grep -v '^\[[0-9]*/[0-9]*\] ' "$log")
lines=$(printf '%s\n' "$shown" | wc -l | tr -d ' ')
{
  if [ "$prettier_status" -ne 0 ]; then
    printf 'Prettier could not format %s:\n%s\n\n' "$rel" "$prettier_error"
  fi
  if [ "$status" -eq 0 ]; then
    echo "The tests passed after editing $rel (ran: $ran)."
  elif grep -q '^Timed out waiting' "$log"; then
    echo "Tests timed out (limit ${HOOK_GLOBAL_TIMEOUT_MS:-140000} ms) after editing $rel (ran: $ran):"
  elif grep -q '^ *[0-9][0-9]* failed' "$log"; then
    echo "Tests failed after editing $rel (ran: $ran):"
  else
    echo "Playwright exited with an error (code $status) after editing $rel (ran: $ran):"
  fi
  if [ "$status" -ne 0 ]; then
    if [ "$lines" -le 150 ]; then
      printf '%s\n' "$shown"
    else
      # The start (first failures) and the summary (counts and every failed test).
      printf '%s\n' "$shown" | head -n 100
      echo "..."
      echo "(Output shortened from $lines lines; the summary follows.)"
      printf '%s\n' "$shown" | awk '/^ *[0-9]+ (failed|flaky|interrupted|did not run|skipped|passed)/ { s = 1 } s'
    fi
    echo "(Screenshots and full log: $work)"
  else
    rm -rf "$work"
  fi
} >&2
exit 2
