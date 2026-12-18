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
if [ -x "$HOME/.cargo/bin/cargo" ] || command -v cargo >/dev/null; then
  check "history viewer tests (cargo)" bash -c "PATH=\$PATH:\$HOME/.cargo/bin cargo test --release --locked --quiet --manifest-path '$REPO/history/Cargo.toml'"
fi

echo "installed"
check "~/.config/rex links here" bash -c "[ \"\$(readlink -f \"\${XDG_CONFIG_HOME:-\$HOME/.config}/rex\")\" = \"\$(readlink -f '$REPO/rex')\" ]"
check "home keys are bound" bash -c "k=\$(rex keymap 2>/dev/null); for a in home_open; do echo \"\$k\" | grep -q \$a || exit 1; done"
check "only home and text keys are ours" bash -c "[ \$(rex keymap 2>/dev/null | grep -cE '(home|keys)\\.lua') -eq 10 ] && ! rex keymap 2>/dev/null | grep -qE '(layout|worktree|agents)\\.lua'"
check "agent skill installed" bash -c "rex skill status | grep -A2 'Claude Code' | grep -q 'skill  current'"
check "pad command linked" bash -c "[ \"\$(readlink \$HOME/.local/bin/pad)\" = '$REPO/tui/pad.js' ]"
check "can-merge command linked" bash -c "[ \"\$(readlink \$HOME/.local/bin/can-merge)\" = '$REPO/tui/can-merge.js' ]"
check "sweep command linked" bash -c "[ \"\$(readlink \$HOME/.local/bin/sweep)\" = '$REPO/tui/sweep.js' ]"
check "pad-wait command linked" bash -c "[ \"\$(readlink \$HOME/.local/bin/pad-wait)\" = '$REPO/tui/pad-wait.js' ]"
check "incidents command linked" bash -c "[ \"\$(readlink \$HOME/.local/bin/incidents)\" = '$REPO/tui/incidents.js' ]"
check "daily skill linked" bash -c "[ \"\$(readlink \$HOME/.claude/skills/daily)\" = '$REPO/skills/daily' ]"
check "old notifier gone" bash -c "! launchctl print gui/\$(id -u)/com.rexconfig.notifier >/dev/null 2>&1"

exit $fail
