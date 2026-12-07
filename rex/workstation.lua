-- The workstation: one window with a reply slot on the left and the orchestrator board on the
-- right (tui/workstation.js). An orchestrator that needs you moves into the slot, live, and you
-- answer it there; workers never move.
--   Cmd-Shift-H  switch between the workstation and daily (creates or repairs the workstation)
--   Cmd-W        on the workstation's slot, sends the lead home instead of closing it

local NODE = os.getenv("REX_CONFIG_NODE") or "node"
local WS = os.getenv("REX_WORKSTATION_SESSION") or "workstation"
local DAILY = os.getenv("REX_DAILY_SESSION") or "giga-orch"
local REX = os.getenv("REX_BIN") or "/opt/homebrew/bin/rex"
local SHELL = "com.superlogical.terminal.shell"
local SLOT_RATIO = 0.62 -- the slot's share of the width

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
      if b.label ~= "board" and b.label ~= "slot-idle" then others = others + 1 end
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
      side = "before", ratio = SLOT_RATIO, focus = false, layout = pane("slot-idle", "slot-idle.js", false) }
    if not r then rex.log("warn", "workstation slot: " .. tostring(err)) end
  end
end

rex.action{
  name = "workstation_toggle", title = "Workstation / Daily", category = "Workstation",
  description = "Switch between the workstation (orchestrators) and daily.",
  run = function(ctx)
    local id = session_id(WS)
    if id and ctx.session_id == id then
      local daily = session_id(DAILY)
      if daily then rex.client.queue("session.select", { session_id = daily }) end
      return true
    end
    if id then
      rex.exec({ REX, "do", "-s", id, "workstation_repair" }, { timeout = 20 })
    else
      local r, err = rex.call("session.create", {
        label = WS,
        initial_windows = { {
          window_label = "workstation",
          layout = { split = { direction = "horizontal", ratio = SLOT_RATIO,
            before = pane("slot-idle", "slot-idle.js", false), after = pane("board", "workstation.js", true) } },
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

-- Cmd-W: in the workstation, the lead in the slot goes home rather than closing (closing it
-- would end the orchestrator). Elsewhere it closes the pane, tab or window as before.
rex.action{
  name = "close_or_home", title = "Close (or Send Home from the Workstation)", category = "Workstation",
  run = function(ctx)
    if ctx.session_id and ctx.session_id == session_id(WS) and ctx.block_id then
      local r = rex.call("session.list_blocks", { session_id = ctx.session_id })
      for _, b in ipairs((r and r.blocks) or {}) do
        if b.block_id == ctx.block_id and b.label ~= "board" and b.label ~= "slot-idle" then
          rex.exec({ NODE, REX_CONFIG_REPO .. "/tui/workstation.js", "--home" }, { cwd = REX_CONFIG_REPO, timeout = 20 })
          return true
        end
      end
    end
    rex.client.queue("client.close", {})
    return true
  end,
}

rex.bind("cmd+shift+h", "workstation_toggle")
rex.bind("cmd+w", "close_or_home")
