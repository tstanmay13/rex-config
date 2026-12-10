-- Home: daily (the one conversation you talk to) beside the pad (what needs you, numbered), plus
-- an optional "overview" tab with the board and pulse. Leads stay in their own run sessions;
-- Rex's sidebar, grouped by priority, shows which ones are waiting.
--   Cmd-Shift-H  go home (builds the home session the first time)
--   (palette) "Go to the Pad Item's Session": the run or scratch session of the item selected on the pad
--   Cmd-Shift-A  ask a one-off question in its own scratch tab

local NODE = os.getenv("REX_CONFIG_NODE") or "node"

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
  description = "Open the run (or scratch) session of the item selected on the pad; Cmd-Shift-H comes back.",
  run = function(ctx)
    local id = node("pad.js", { "--selected" })
    if not id or id == "" then return false end
    rex.client.queue("session.select", { session_id = id })
    return true
  end,
}

rex.action {
  name = "scratch_ask", title = "Ask in Scratch", category = "Home",
  description = "Open a one-off question in its own Claude tab in the scratch session. The answer comes back on the pad.",
  run = function(ctx)
    local q = rex.ui.input { title = "Ask in scratch", placeholder = "e.g. why did the payments alert fire at 3am?" }
    if not q or q == "" then return false end
    local out, r = node("scratch.js", { q }, 30) -- starts where daily works
    if not out then error((r and r.stderr) or "scratch failed") end
    return true
  end,
}

rex.bind("cmd+shift+h", "home_open")
rex.bind("cmd+shift+a", "scratch_ask")
