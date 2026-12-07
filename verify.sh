#!/usr/bin/env bash
# Check the repo and the installed setup. Exits non-zero if anything fails.
set -uo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
fail=0
check() { # check NAME CMD...
  local name=$1; shift
  if out=$("$@" 2>&1); then printf '  ok    %s\n' "$name"; else printf '  FAIL  %s\n%s\n' "$name" "$(printf '%s' "$out" | tail -15 | sed 's/^/        /')"; fail=1; fi
}

echo "repo"
check "lua config loads with no errors" bash -c "rex config check '$REPO/rex/init.lua' | grep -q '^bindings: [1-9]' && ! rex config check '$REPO/rex/init.lua' 2>&1 | grep -q '^error'"
check "node tests" node --test "$REPO"/test/*.test.mjs
check "bin/task-worktree syntax" bash -n "$REPO/bin/task-worktree"
for f in "$REPO"/bin/worktree-prune "$REPO"/tui/*.js; do check "$(basename "$f") syntax" node --check "$f"; done
check "notifier one pass" env REX_CONFIG_DATA="$(mktemp -d)" node "$REPO/tui/notifier.js" --once

echo "installed"
check "~/.config/rex links here" bash -c "[ \"\$(readlink -f \"\${XDG_CONFIG_HOME:-\$HOME/.config}/rex\")\" = \"\$(readlink -f '$REPO/rex')\" ]"
check "server keymap has our actions" bash -c "rex keymap 2>/dev/null | grep -q task_worktree"
check "workstation keys are bound" bash -c "k=\$(rex keymap 2>/dev/null); for a in workstation_toggle close_or_home; do echo \"\$k\" | grep -q \$a || exit 1; done"
check "agent skill installed" bash -c "rex skill status | grep -A2 'Claude Code' | grep -q 'skill  current'"
check "notifier running" bash -c "launchctl print gui/\$(id -u)/com.rexconfig.notifier | grep -q 'state = running'"

exit $fail
