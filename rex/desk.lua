-- The desk: one session where your pinned orchestrator sits on the left, the Inbox on the
-- top right, and agents that wait on you are moved in below it (tui/desk.js does the moving).
-- The Pokémon strip runs along the bottom, under both columns.
--   Cmd-Shift-H      open the desk (creates it the first time)
--   Cmd-Alt-Shift-P  pin the focused pane as the desk's main pane
--   Cmd-W on the desk sends a parked pane home instead of closing it; closing it would end the agent.

local NODE = os.getenv("REX_CONFIG_NODE") or "node"
local DESK = os.getenv("REX_DESK_SESSION") or "desk"
local SCRIPT = REX_CONFIG_REPO .. "/tui/desk.js"
local REX = os.getenv("REX_BIN") or "/opt/homebrew/bin/rex"

local function desk_id()
  local r = rex.call("session.list", {})
  for _, s in ipairs((r and r.sessions) or {}) do
    if s.label == DESK then return s.session_id end
  end
end

local function desk_js(...)
  return rex.exec({ NODE, SCRIPT, ... }, { cwd = REX_CONFIG_REPO, timeout = 60 })
end

-- A pane running a TUI script that is restarted if it crashes; quitting it (exit 0) closes it.
local function tui(label, script)
  return { block = {
    flavor = "com.superlogical.terminal.shell",
    label = label,
    options = {
      command = { "/bin/sh", "-c", 'until "$0" "$1"; do sleep 2; done', NODE, REX_CONFIG_REPO .. "/tui/" .. script },
      cwd = REX_CONFIG_REPO,
    },
  } }
end

local STRIP_RATIO = 0.86 -- the strip gets the bottom 14%

-- The desk's window, its blocks by label, and its root node id.
local function desk_window(id)
  local v = rex.session.view{ session_id = id }
  local w = v and (v.windows or {})[1]
  if not w then return nil end
  local labels = {}
  local r = rex.session.list_blocks{ session_id = id }
  for _, b in ipairs((r and r.blocks) or {}) do
    if b.window_id == w.window_id and b.placement == "placed" then labels[b.label] = b.block_id end
  end
  local root
  for _, layer in ipairs(w.layers or {}) do
    if layer.kind == "tiled" and layer.layout then
      local n = layer.layout
      root = (n.split and n.split.split_id) or n.split_id or n.block_id or (n.block and n.block.block_id)
    end
  end
  return w, labels, root
end

-- Put back an Inbox or Pokémon strip that was closed or crashed out. Session calls in Lua
-- only reach the session the action runs in, so desk_open runs this as `rex do -s desk`.
local function repair(id)
  local w, labels, root = desk_window(id)
  if not w then return end
  if not labels.inbox then
    -- Beside the pinned pane if there is one, else as the whole top.
    local anchor = root
    for label, block in pairs(labels) do if label ~= "pokemon" then anchor = block end end
    local r, err = rex.session.new_split{
      session_id = id, anchor_id = anchor, direction = "horizontal", side = "after",
      ratio = 0.58, focus = false, layout = tui("inbox", "desk.js"),
    }
    if not r then rex.log("warn", "desk inbox: " .. tostring(err)) end
    w, labels, root = desk_window(id)
  end
  if w and not labels.pokemon then
    local r, err = rex.session.new_split{
      session_id = id, anchor_id = root, direction = "vertical", side = "after",
      ratio = STRIP_RATIO, focus = false, layout = tui("pokemon", "pokemon.js"),
    }
    if not r then rex.log("warn", "desk pokemon: " .. tostring(err)) end
  end
end

rex.action{
  name = "desk_open", title = "Open Desk", category = "Desk",
  description = "Show the desk: your pinned orchestrator, everything that needs you, and the Pokémon strip.",
  run = function(ctx)
    local id = desk_id()
    if id then
      if id == ctx.session_id then repair(id)
      else rex.exec({ REX, "do", "-s", id, "desk_repair" }, { timeout = 20 }) end
    else
      local inbox, strip = tui("inbox", "desk.js"), tui("pokemon", "pokemon.js")
      local r, err = rex.call("session.create", {
        label = DESK,
        initial_windows = { {
          window_label = "desk",
          layout = { split = { direction = "vertical", ratio = STRIP_RATIO, before = inbox, after = strip } },
        } },
      })
      if not r then rex.log("warn", "desk: " .. tostring(err)); return false end
      id = r.session_id or (r.session and r.session.session_id)
    end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.action{
  name = "desk_repair", title = "Repair Desk", category = "Desk",
  description = "Put back the desk's Inbox or Pokémon strip if either is missing.",
  run = function(ctx)
    local id = desk_id()
    if id and id == ctx.session_id then repair(id) end
    return true
  end,
}

rex.action{
  name = "desk_pin", title = "Pin to Desk", category = "Desk",
  description = "Make the focused pane the desk's main pane, on the left.",
  run = function(ctx)
    if not ctx.block_id then return false end
    desk_js("--pin", ctx.block_id)
    local id = desk_id()
    if id then rex.client.queue("session.select", { session_id = id }) end
    return true
  end,
}

rex.action{
  name = "desk_return_all", title = "Send Desk Panes Home", category = "Desk",
  description = "Move every pane on the desk, the pinned one included, back to its own session.",
  run = function(ctx) desk_js("--return-all"); return true end,
}

-- Cmd-W: on the desk, a parked or pinned pane goes home rather than closing. Elsewhere it
-- closes the pane, tab or window as before.
rex.action{
  name = "close_or_home", title = "Close (or Send Home on the Desk)", category = "Desk",
  run = function(ctx)
    if ctx.session_id and ctx.session_id == desk_id() and ctx.block_id then
      local r = rex.call("session.list_blocks", { session_id = ctx.session_id })
      for _, b in ipairs((r and r.blocks) or {}) do
        if b.block_id == ctx.block_id and b.label ~= "inbox" and b.label ~= "pokemon" then
          desk_js("--home", ctx.block_id)
          return true
        end
      end
    end
    rex.client.queue("client.close", {})
    return true
  end,
}

rex.bind("cmd+shift+h", "desk_open")
rex.bind("cmd+alt+shift+p", "desk_pin")
rex.bind("cmd+w", "close_or_home")
