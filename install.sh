#!/usr/bin/env bash
# Install rex-config: Rex, this config, Rex's agent skill and the daily skill.
# Safe to run again. Leaves any other terminal setup (Ghostty, Herdr, cmux) alone.
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
say() { printf '\033[1m==> %s\033[0m\n' "$*"; }

say "Rex"
if ! command -v rex >/dev/null 2>&1; then
  command -v brew >/dev/null || { echo "Homebrew is needed: https://brew.sh"; exit 1; }
  brew install --cask rex-app
fi
command -v node >/dev/null || { echo "Node 20+ is needed for the pad and the job board (brew install node)"; exit 1; }

say "Config: ~/.config/rex -> $REPO/rex"
CFG="${XDG_CONFIG_HOME:-$HOME/.config}/rex"
if [ -L "$CFG" ]; then
  ln -sfn "$REPO/rex" "$CFG"
elif [ -e "$CFG" ]; then
  backup="$CFG.backup-$(date +%Y%m%d%H%M%S)"
  mv "$CFG" "$backup"
  echo "   moved the old config to $backup"
  ln -s "$REPO/rex" "$CFG"
else
  mkdir -p "$(dirname "$CFG")"
  ln -s "$REPO/rex" "$CFG"
fi
rex config reload

say "ws command (start and close workstreams): ~/.local/bin/ws"
mkdir -p "$HOME/.local/bin"
ln -sfn "$REPO/tui/ws.js" "$HOME/.local/bin/ws"

say "Agent skill (Claude Code, Codex...)"
rex skill setup

rm -f "$HOME/.local/bin/scratch" # scratch is now a plain Claude pane on home
say "pad command (daily marks an item answered): ~/.local/bin/pad"
ln -sfn "$REPO/tui/pad.js" "$HOME/.local/bin/pad"
say "can-merge command (can the human merge a PR now, from GitHub's rules): ~/.local/bin/can-merge"
ln -sfn "$REPO/tui/can-merge.js" "$HOME/.local/bin/can-merge"
say "sweep command (runs whose agents look lost, stuck or paused; daily runs it hourly): ~/.local/bin/sweep"
ln -sfn "$REPO/tui/sweep.js" "$HOME/.local/bin/sweep"
say "pad-wait command (daily runs it in the background: exits when the pad has items daily hasn't told you about): ~/.local/bin/pad-wait"
ln -sfn "$REPO/tui/pad-wait.js" "$HOME/.local/bin/pad-wait"
say "pad-render command (prints the Pad block daily ends each reply with, from pad.json): ~/.local/bin/pad-render"
ln -sfn "$REPO/tui/pad-render.js" "$HOME/.local/bin/pad-render"
say "incidents command (build the incident monitor session; needs ~/.config/rex-config/incidents.json): ~/.local/bin/incidents"
ln -sfn "$REPO/tui/incidents.js" "$HOME/.local/bin/incidents"
CARGO="$(command -v cargo || echo "$HOME/.cargo/bin/cargo")"
if [ -x "$CARGO" ]; then
  say "rex-history (the Cmd-Shift-A history tab; Cmd-Shift-A also builds it when its source changes)"
  "$CARGO" build --release --locked --quiet --manifest-path "$REPO/history/Cargo.toml"
else
  say "rex-history skipped: the Cmd-Shift-A history tab needs Rust (https://rustup.rs)"
fi

say "daily skill (the conversation beside the pad): ~/.claude/skills/daily"
mkdir -p "$HOME/.claude/skills"
ln -sfn "$REPO/skills/daily" "$HOME/.claude/skills/daily"

# The old notifier: Rex's own notifications replace it.
launchctl bootout "gui/$(id -u)/com.rexconfig.notifier" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.rexconfig.notifier.plist"

cat <<EOF

Done. In Rex:
  1. Cmd-Shift-P -> "Apply Ghostty Look" (optional: theme, font, cursor, quiet notifications)
  2. Cmd-Shift-H goes home (daily beside the pad, scratch under it).
The pad lists what orchestrate runs need from you, so install that too (in a shell):
  claude plugin marketplace add tstanmay13/claude-skills
  claude plugin install orchestrate@tstanmay13-skills
Set the repository new runs start in: ~/.config/rex-config/settings.json, { "repo": "/path/to/repo" }
$HOME/.local/bin must be on your PATH.
Check everything with: $REPO/verify.sh
EOF
