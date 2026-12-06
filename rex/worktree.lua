-- Herdr's task-worktree (Cmd-N, Cmd-Shift-T) and worktree-prune (Cmd-Alt-K) mods, as
-- Rex actions. The git work lives in bin/; these only ask questions and open the result.

local TERMINAL = "com.superlogical.terminal"
local BIN = REX_CONFIG_REPO .. "/bin/"

-- The focused terminal's folder, else home.
local function folder_of(ctx)
  if ctx.block_id then
    local p = rex.block.call(TERMINAL, "process", { session_id = ctx.session_id, block_id = ctx.block_id })
    local cwd = p and ((p.foreground and p.foreground.cwd) or (p.child and p.child.cwd))
    if cwd and cwd ~= "" then return cwd end
  end
  return os.getenv("HOME")
end

local function first_line(s) return ((s or ""):match("[^\n]+") or ""):gsub("%s+$", "") end

local function new_task(mode)
  return function(ctx)
    local folder = folder_of(ctx)
    local name = rex.ui.input{
      title = mode == "tab" and "New worker tab" or "New task worktree",
      placeholder = mode == "tab" and "worker name, e.g. ratelimits-worker1" or "task name, e.g. ticket search timeout",
    }
    if not name or name == "" then return false end
    -- Validate before asking anything else, so a typo costs one prompt.
    local plan = rex.exec({ BIN .. "task-worktree", "plan", folder, name })
    if not plan or not plan.ok then
      rex.ui.pick{ title = first_line(plan and plan.stderr) ~= "" and first_line(plan.stderr) or "Could not plan the worktree",
                   items = { { id = "ok", title = "OK", icon = "tag" } } }
      return false
    end
    local branch = plan.stdout:match("branch=([^\n]+)")
    local message = rex.ui.input{
      title = "First message for Claude (optional)",
      placeholder = "e.g. /orchestrate …",
      confirm = "Create " .. branch,
    }
    if message == nil then return false end -- cancelled; an empty string means no message
    local r = rex.exec({ BIN .. "task-worktree", "create", folder, mode, name, message, ctx.session_id or "" })
    if not r or not r.ok then return false end
    if mode ~= "tab" then
      -- The new session is labelled with the slug; show it.
      local slug = branch:match("([^/]+)$")
      local list = rex.call("session.list", {})
      for _, s in ipairs((list and list.sessions) or {}) do
        if s.label == slug then rex.client.queue("session.select", { session_id = s.session_id }) end
      end
    end
    return true
  end
end

rex.action{ name = "task_worktree", title = "New Task Worktree…", category = "Worktrees",
  description = "Create <prefix>/<task> from the fetched default branch and start Claude in a new session.",
  run = new_task("session") }
rex.action{ name = "task_worktree_tab", title = "New Worker Tab…", category = "Worktrees",
  description = "Create a worktree and start Claude in a new tab of this session.",
  run = new_task("tab") }

rex.action{
  name = "worktree_prune", title = "Clean Up Worktrees…", category = "Worktrees",
  description = "Remove merged, clean worktrees of this repo and close their panes.",
  run = function(ctx)
    local folder = folder_of(ctx)
    local r = rex.exec({ BIN .. "worktree-prune", "list", folder }, { timeout = 60 })
    local repo = r and r.ok and rex.json.decode(r.stdout)
    if not repo then
      rex.ui.pick{ title = "Not in a git repository", items = { { id = "ok", title = "OK", icon = "tag" } } }
      return false
    end
    if #repo.trees == 0 then
      rex.ui.pick{ title = "No linked worktrees in " .. repo.name, items = { { id = "ok", title = "OK" } } }
      return false
    end
    local items = {}
    for _, t in ipairs(repo.trees) do
      local pr = t.pr and ("#" .. t.pr.number .. " " .. t.pr.state:lower()) or (repo.ghOk and "no PR" or "PR unknown")
      local bits = { pr }
      if t.dirty then table.insert(bits, "uncommitted changes") end
      if #t.blocks > 0 then table.insert(bits, #t.blocks .. " open pane" .. (#t.blocks > 1 and "s" or "")) end
      if not t.dirty then
        table.insert(items, {
          id = t.path, title = t.path:match("([^/]+)$"), subtitle = t.branch or "(detached)",
          detail = table.concat(bits, " · "), selected = t.selected, icon = "branch",
        })
      end
    end
    if #items == 0 then
      rex.ui.pick{ title = "Every worktree has uncommitted changes", items = { { id = "ok", title = "OK" } } }
      return false
    end
    local chosen = rex.ui.pick{ title = "Remove worktrees from " .. repo.name, items = items, multiple = true, confirm = "Remove" }
    if not chosen or #chosen == 0 then return false end
    local argv = { BIN .. "worktree-prune", "remove", folder }
    for _, p in ipairs(chosen) do table.insert(argv, p) end
    local out = rex.exec(argv, { timeout = 120 })
    local res = out and rex.json.decode(out.stdout or "") or { done = {}, failed = { "worktree-prune did not run" } }
    if #res.failed > 0 then
      local fitems = {}
      for _, f in ipairs(res.failed) do table.insert(fitems, { id = f, title = f, icon = "tag" }) end
      rex.ui.pick{ title = "Removed " .. #res.done .. ", failed " .. #res.failed, items = fitems }
    end
    return true
  end,
}

rex.bind("cmd+n", "task_worktree")
rex.bind("cmd+shift+t", "task_worktree_tab")
rex.bind("cmd+alt+k", "worktree_prune")
