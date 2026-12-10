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

require("agents")   -- agent navigation and session select actions (palette)
require("keys")     -- Rex defaults plus text-editing keys
require("worktree") -- task worktree actions (palette)
require("layout")   -- job board actions (palette)
require("look")     -- "Apply Herdr Look": theme, font, cursor, notifications
require("home")     -- home: daily, the pad and the board; scratch (Cmd-Shift-H, Cmd-Shift-A)
