-- Agent and session navigation that Rex doesn't ship.

local TERMINAL = "com.superlogical.terminal"

-- Sessions in server order, as { {session_id=..., label=...}, ... }.
local function sessions()
  local r = rex.call("session.list", {})
  return (r and r.sessions) or {}
end

-- Every block, across all sessions, whose program reports a status: the agents.
-- Ordered by session, then by the session's block order, so cycling is stable.
local function agents()
  local list = {}
  for _, s in ipairs(sessions()) do
    local blocks = rex.call("session.list_blocks", { session_id = s.session_id })
    for _, b in ipairs((blocks and blocks.blocks) or {}) do
      if b.placement == "placed" and (b.creator_name == TERMINAL or (b.flavor or ""):find(TERMINAL, 1, true)) then
        local st = rex.block.call(TERMINAL, "program_status", { session_id = s.session_id, block_id = b.block_id })
        if st and st.records and #st.records > 0 then
          table.insert(list, { session_id = s.session_id, block_id = b.block_id, window_id = b.window_id })
        end
      end
    end
  end
  return list
end

local function go(target)
  rex.call("session.focus_block", { session_id = target.session_id, block_id = target.block_id })
  rex.client.queue("session.select", { session_id = target.session_id, window_id = target.window_id })
end

local function step(ctx, delta)
  local list = agents()
  if #list == 0 then return false end
  local at = 0
  for i, a in ipairs(list) do
    if a.block_id == ctx.block_id then at = i end
  end
  local n = ((at - 1 + delta) % #list) + 1
  if at == 0 and delta < 0 then n = #list end
  go(list[n])
  return true
end

rex.action{
  name = "agent_next", title = "Next Agent", category = "Agents",
  description = "Focus the next pane where an agent reports status, across sessions.",
  run = function(ctx) return step(ctx, 1) end,
}
rex.action{
  name = "agent_prev", title = "Previous Agent", category = "Agents",
  description = "Focus the previous pane where an agent reports status, across sessions.",
  run = function(ctx) return step(ctx, -1) end,
}
rex.action{
  name = "session_goto", title = "Go to Session by Number", category = "Sessions",
  args = { index = "integer" },
  run = function(ctx, args)
    local s = sessions()[args.index]
    if s then rex.client.queue("session.select", { session_id = s.session_id }) end
    return s ~= nil
  end,
}

-- Type bytes into the focused terminal (readline shortcuts that Herdr sent).
function REX_SEND(bytes)
  return function(ctx)
    if not ctx.block_id then return false end
    rex.block.call(TERMINAL, "write", { session_id = ctx.session_id, block_id = ctx.block_id, data = bytes })
    return true
  end
end
