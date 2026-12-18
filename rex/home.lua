-- Home: daily (the one conversation you talk to) beside the pad (what needs you, numbered).
-- Leads stay in their own run sessions;
-- Rex's sidebar, grouped by priority, shows which ones are waiting.
--   Cmd-Shift-H  go home (builds the home session the first time)
--   Cmd-Shift-A  history: past agent sessions (rex-history over AgentsView), on a tab of its own; again goes back
--   Cmd-Shift-C  copy the focused agent's last reply for Slack, links kept
--   (palette) "Go to the Pad Item's Session": the run session of the item selected on the pad

local NODE = REX_CONFIG_NODE -- init.lua

local function node(script, args, timeout)
  local argv = { NODE, REX_CONFIG_REPO .. "/tui/" .. script }
  for _, a in ipairs(args or {}) do argv[#argv + 1] = a end
  local r = rex.exec(argv, { cwd = REX_CONFIG_REPO, timeout = timeout or 20 })
  return r and r.ok and r.stdout:gsub("%s+$", "") or nil, r
end

rex.action {
  name = "home_open", title = "Go Home (Daily and the Pad)", category = "Home",
  description = "Switch to the home session, building it the first time.",
  run = function(ctx)
    local id, r = node("home.js", {}, 60)
    if not id or id == "" then error("home.js failed: " .. ((r and r.stderr) or "")) end
    rex.client.queue("session.select", { session_id = id })
    rex.client.queue("client.sidebar.activity.by_priority", {})
    return true
  end,
}

rex.action {
  name = "home_go", title = "Go to the Pad Item's Session", category = "Home",
  description = "Open the run session of the item selected on the pad; Cmd-Shift-H comes back.",
  run = function(ctx)
    local id = node("pad.js", { "--selected" })
    if not id or id == "" then return false end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.action {
  name = "copy_reply", title = "Copy the Agent's Last Reply for Slack", category = "Home",
  description = "Copy the focused Claude pane's last reply with its links, as Slack pastes them.",
  run = function(ctx)
    local out, r = node("copy-reply.js", { ctx.session_id, ctx.block_id })
    if not out then
      error(("copy-reply.js (%s, %s): %s %s"):format(tostring(ctx.session_id), tostring(ctx.block_id),
        rex.json and rex.json.encode(r) or tostring(r), ""))
    end
    return true
  end,
}

rex.action {
  name = "history_toggle", title = "Agent History (AgentsView)", category = "Home",
  description = "Open the history tab with every past agent session, searchable; on it, go back home.",
  run = function(ctx)
    local id, r = node("history.js", {}, 90)
    if not id or id == "" then error("history.js failed: " .. ((r and r.stderr) or "")) end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.bind("cmd+shift+h", "home_open")
rex.bind("cmd+shift+a", "history_toggle")
rex.bind("cmd+shift+c", "copy_reply")
rex.bind("cmd+shift+g", "home_go")
