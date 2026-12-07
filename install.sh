#!/usr/bin/env bash
# Install rex-config: Rex, this config, Rex's agent skill, the notifier, and the Pokémon data.
# Safe to run again. Leaves any other terminal setup (Ghostty, Herdr, cmux) alone.
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
say() { printf '\033[1m==> %s\033[0m\n' "$*"; }

say "Rex"
if ! command -v rex >/dev/null 2>&1; then
  command -v brew >/dev/null || { echo "Homebrew is needed: https://brew.sh"; exit 1; }
  brew install --cask rex-app
fi
command -v node >/dev/null || { echo "Node 20+ is needed for the job board and Pokémon strip (brew install node)"; exit 1; }
command -v magick >/dev/null || command -v convert >/dev/null || echo "   (optional) brew install imagemagick for Pokémon sprites"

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

say "Notifier (macOS notifications for orchestrate's 'For you' items)"
AGENTS="$HOME/Library/LaunchAgents"
PLIST="$AGENTS/com.rexconfig.notifier.plist"
mkdir -p "$AGENTS"
sed -e "s#__NODE__#$(command -v node)#g" -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" \
  "$REPO/launchd/com.rexconfig.notifier.plist" > "$PLIST"
launchctl bootout "gui/$(id -u)/com.rexconfig.notifier" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

say "Pokémon: import sprites and box XP from Herdr, if present"
node "$REPO/tui/pokemon-migrate.js" || echo "   nothing to import"

cat <<EOF

Done. In Rex:
  1. Cmd-Shift-P -> "Apply Herdr Look" (theme, font, cursor, quiet notifications)
  2. Cmd-Alt-P toggles the Pokémon strip, Cmd-Alt-O the job board, Cmd-N starts a task.
Check everything with: $REPO/verify.sh
EOF
