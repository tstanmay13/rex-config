-- rex-config: a Herdr-style agent workspace on Rex.
-- Herdr spaces are Rex sessions, Herdr tabs are Rex tabs, and agents are the panes
-- where a program (Claude Code, Codex...) reports status with OSC 7501.
-- Apply changes with: rex config reload

-- Where this repo lives: bin/ and tui/ are next to rex/. install.sh links
-- ~/.config/rex to <repo>/rex, so follow the link back.
local function repo_root()
  local cfg = os.getenv("REX_CONFIG")
  local dir = cfg and cfg:match("(.*)/[^/]+$") or (os.getenv("HOME") .. "/.config/rex")
  local r = rex.exec({ "/usr/bin/readlink", "-f", dir })
  if r and r.ok then dir = r.stdout:gsub("%s+$", "") end
  return (dir:gsub("/rex/?$", ""))
end
REX_CONFIG_REPO = os.getenv("REX_CONFIG_REPO") or repo_root()

-- The node binary for tui/ scripts. The Rex server's PATH is the short launchd one, without
-- Homebrew, so a bare "node" isn't found there: actions that ran node failed without a word.
local function node_bin()
  local env = os.getenv("REX_CONFIG_NODE")
  if env and env ~= "" then return env end
  for _, p in ipairs({ "/opt/homebrew/bin/node", "/usr/local/bin/node" }) do
    local f = io.open(p, "r")
    if f then f:close(); return p end
  end
  return "node"
end
REX_CONFIG_NODE = node_bin()

require("agents")   -- agent navigation and session select actions (palette)
require("keys")     -- Rex defaults plus text-editing keys
require("worktree") -- task worktree actions (palette)
require("layout")   -- job board actions (palette)
require("look")     -- "Apply Ghostty Look": theme, font, cursor, notifications
require("home")     -- home: daily, the pad and scratch (Cmd-Shift-H)
