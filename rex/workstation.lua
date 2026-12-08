-- The workstation: one window with three columns: daily (giga-orch's daily pane, pinned), the
-- reply slot, and the orchestrator board (tui/workstation.js). An orchestrator that needs you
-- moves into the slot, live, and you answer it there; workers never move.
--   Cmd-Shift-H  go to the workstation; inside it, jump between daily and the slot
--   Cmd-Shift-J  put the next orchestrator that needs you in the slot
--   Cmd-Shift-G  go to the run session of the lead selected on the board
--   Cmd-Shift-B  collapse the board to a thin strip, or open it again (and focus it)
--   Cmd-W        on a lead in the slot column, sends it home; on daily or the board, does nothing

local NODE = os.getenv("REX_CONFIG_NODE") or "node"
local WS = os.getenv("REX_WORKSTATION_SESSION") or "workstation"
local DAILY = os.getenv("REX_DAILY_SESSION") or "giga-orch"
local REX = os.getenv("REX_BIN") or "/opt/homebrew/bin/rex"
local SHELL = "com.superlogical.terminal.shell"
local SLOT_RATIO = 0.62 -- the slot's share of the width until daily is pinned (the board resizes then)
local FIXED = { board = true, ["slot-idle"] = true, daily = true, pulse = true, yard = true } -- blocks that are never the slot lead

local function node_ws(...)
  local argv = { NODE, REX_CONFIG_REPO .. "/tui/workstation.js", ... }
  rex.exec(argv, { cwd = REX_CONFIG_REPO, timeout = 20 })
end

-- The workstation's placed blocks: { label = block_id } plus the slot lead, if any.
local function ws_blocks(id)
  local by, lead = {}, nil
  local r = rex.call("session.list_blocks", { session_id = id })
  for _, b in ipairs((r and r.blocks) or {}) do
    if b.placement == "placed" then
      by[b.label] = b.block_id
      if not FIXED[b.label] then lead = b.block_id end
    end
  end
  return by, lead
end

local function session_id(label)
  local r = rex.call("session.list", {})
  for _, s in ipairs((r and r.sessions) or {}) do
    if s.label == label then return s.session_id end
  end
end

-- A pane running one of our scripts. The board is restarted if it crashes; quitting it closes it.
local function pane(label, script, restart)
  local cmd = { NODE, REX_CONFIG_REPO .. "/tui/" .. script }
  if restart then cmd = { "/bin/sh", "-c", 'until "$0" "$1"; do sleep 2; done', cmd[1], cmd[2] } end
  return { block = { flavor = SHELL, label = label, options = { command = cmd, cwd = REX_CONFIG_REPO } } }
end

-- The workstation's window, its blocks by label, and its root node id. Session calls in Lua only
-- reach the session the action runs in, so this runs inside the workstation (see repair).
local function ws_window(id)
  local v = rex.session.view{ session_id = id }
  local w = v and (v.windows or {})[1]
  if not w then return nil end
  local labels, others = {}, 0
  local r = rex.session.list_blocks{ session_id = id }
  for _, b in ipairs((r and r.blocks) or {}) do
    if b.window_id == w.window_id and b.placement == "placed" then
      labels[b.label] = b.block_id
      if not FIXED[b.label] then others = others + 1 end
    end
  end
  local root
  for _, layer in ipairs(w.layers or {}) do
    if layer.kind == "tiled" and layer.layout then
      local n = layer.layout
      root = (n.split and n.split.split_id) or n.block_id
    end
  end
  return w, labels, root, others
end

-- Put back the board or the slot placeholder if either is missing.
local function repair(id)
  local w, labels, root, others = ws_window(id)
  if not w then return end
  if not labels.board then
    local r, err = rex.session.new_split{ session_id = id, anchor_id = root, direction = "horizontal",
      side = "after", ratio = SLOT_RATIO, focus = false, layout = pane("board", "workstation.js", true) }
    if not r then rex.log("warn", "workstation board: " .. tostring(err)) end
    w, labels, root, others = ws_window(id)
  end
  -- No placeholder and no lead in the slot: the slot is gone, put the placeholder back.
  if w and labels.board and not labels["slot-idle"] and others == 0 then
    local r, err = rex.session.new_split{ session_id = id, anchor_id = labels.board, direction = "horizontal",
      side = "before", ratio = SLOT_RATIO, focus = false, layout = pane("slot-idle", "slot-idle.js", true) }
    if not r then rex.log("warn", "workstation slot: " .. tostring(err)) end
  end
end

rex.action{
  name = "workstation_toggle", title = "Workstation / Daily", category = "Workstation",
  description = "Switch between the workstation (orchestrators) and daily.",
  run = function(ctx)
    local id = session_id(WS)
    if id and ctx.session_id == id then
      -- Inside: jump between daily and the slot.
      local by, lead = ws_blocks(id)
      local slot = lead or by["slot-idle"]
      local to = (ctx.block_id == by.daily) and slot or by.daily or slot
      if to then rex.call("session.focus_block", { session_id = id, block_id = to }) end
      return true
    end
    node_ws("--pin")
    if id then
      rex.exec({ REX, "do", "-s", id, "workstation_repair" }, { timeout = 20 })
    else
      local r, err = rex.call("session.create", {
        label = WS,
        initial_windows = { {
          window_label = "workstation",
          layout = { split = { direction = "horizontal", ratio = SLOT_RATIO,
            before = pane("slot-idle", "slot-idle.js", true), after = pane("board", "workstation.js", true) } },
        } },
      })
      if not r then rex.log("warn", "workstation: " .. tostring(err)); return false end
      id = r.session_id or (r.session and r.session.session_id)
    end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.action{
  name = "workstation_repair", title = "Repair Workstation", category = "Workstation",
  description = "Put back the workstation's board or slot if either is missing.",
  run = function(ctx)
    local id = session_id(WS)
    if id and id == ctx.session_id then repair(id) end
    return true
  end,
}

rex.action{
  name = "workstation_next", title = "Next Orchestrator That Needs You", category = "Workstation",
  description = "Put the next orchestrator that needs you in the workstation's slot.",
  run = function(ctx)
    node_ws("--next")
    local id = session_id(WS)
    if id and ctx.session_id ~= id then rex.client.queue("session.select", { session_id = id }) end
    return true
  end,
}

rex.action{
  name = "workstation_board", title = "Collapse or Open the Workstation Board", category = "Workstation",
  run = function(ctx)
    local id = session_id(WS)
    if not id then return false end
    if ctx.session_id ~= id then rex.client.queue("session.select", { session_id = id }) end
    node_ws("--toggle-board") -- the board resizes itself, and takes focus when it opens
    return true
  end,
}

-- Cmd-W: in the workstation, the lead in the slot goes home rather than closing (closing it
-- would end the orchestrator), and daily and the board stay put. Elsewhere it closes the pane,
-- tab or window as before.
rex.action{
  name = "close_or_home", title = "Close (or Send Home from the Workstation)", category = "Workstation",
  run = function(ctx)
    if ctx.session_id and ctx.session_id == session_id(WS) and ctx.block_id then
      local r = rex.call("session.list_blocks", { session_id = ctx.session_id })
      for _, b in ipairs((r and r.blocks) or {}) do
        if b.block_id == ctx.block_id and not FIXED[b.label] then node_ws("--home", ctx.block_id) end
      end
      return true
    end
    rex.client.queue("client.close", {})
    return true
  end,
}

rex.action {
  name = "workstation_go_run", title = "Go to the Selected Orchestrator's Session", category = "Workstation",
  description = "Open the run session of the lead selected on the board; Cmd-Shift-H comes back.",
  run = function(ctx)
    local r = rex.exec({ NODE, REX_CONFIG_REPO .. "/tui/workstation.js", "--selected" }, { cwd = REX_CONFIG_REPO, timeout = 10 })
    local id = r and r.ok and r.stdout:gsub("%s+$", "") or ""
    if id == "" then return false end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.bind("cmd+shift+h", "workstation_toggle")
rex.bind("cmd+shift+g", "workstation_go_run")
rex.bind("cmd+shift+j", "workstation_next")
rex.bind("cmd+shift+b", "workstation_board")
rex.bind("cmd+w", "close_or_home")
