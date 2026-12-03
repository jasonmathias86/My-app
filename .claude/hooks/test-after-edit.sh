#!/usr/bin/env bash
# PostToolUse hook (Edit|Write): after Claude edits a site or test file, run
# the Playwright specs that cover it. Silent when they pass; on failure, exit
# 2 so Claude Code shows Claude the end of the test output.
# HOOK_DRY_RUN=1 prints the specs it would run instead of running them.

[ -n "$CLAUDE_PROJECT_DIR" ] || exit 0
file=$(jq -r '.tool_input.file_path // empty')
case "$file" in
  "$CLAUDE_PROJECT_DIR"/*) rel=${file#"$CLAUDE_PROJECT_DIR"/} ;;
  *) exit 0 ;;
esac

case "$rel" in
  js/photo-upload.js) specs="tests/photo-upload.spec.js tests/booking-form.spec.js" ;;
  js/app.js) specs="tests/theme.spec.js" ;;
  css/styles.css) specs="tests/palette.spec.js tests/theme.spec.js" ;;
  index.html) specs="tests/booking-form.spec.js tests/theme.spec.js tests/photo-upload.spec.js" ;;
  tests/helpers.js) specs="tests/helpers.spec.js" ;;
  tests/*.spec.js) specs="$rel" ;;
  *) exit 0 ;;
esac

if [ -n "$HOOK_DRY_RUN" ]; then
  echo "$specs"
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR" || exit 0
# shellcheck disable=SC2086 # $specs is a space-separated list of paths
if ! output=$(npx --no-install playwright test $specs --reporter=line --trace off 2>&1); then
  {
    echo "Tests failed after editing $rel ($specs):"
    # Drop the "[3/15] test name" progress lines: keep the failures and summary.
    printf '%s\n' "$output" | grep -v '^\[[0-9]*/[0-9]*\] ' | tail -n 40
  } >&2
  exit 2
fi
