-- Herdr's "tanmay" layout, approximated with Rex splits in the current tab:
--   Cmd-Alt-O  toggle the job board column on the right (Herdr's hidden "ops" column)
--   Cmd-Alt-P  toggle the Pokémon strip along the bottom
--   "Herdr Layout" in the palette adds both.
-- Rex's own sidebar (Cmd-B) and its Activity view stand in for Herdr's spaces/agents sidebar.

local TERMINAL = "com.superlogical.terminal"
local NODE = os.getenv("REX_CONFIG_NODE") or "node"

local function active_window(ctx)
  local v = rex.session.view{ session_id = ctx.session_id }
  if not v then return nil end
  for _, w in ipairs(v.windows or {}) do
    if w.window_id == v.active_window_id then return w end
  end
end

-- The whole tiled area of a window: its root split, or its only block.
local function root_of(w)
  for _, layer in ipairs(w.layers or {}) do
    if layer.kind == "tiled" and layer.layout then
      local n = layer.layout
      return (n.split and n.split.split_id) or (n.block and n.block.block_id)
    end
  end
end

local function find_label(ctx, window_id, label)
  local r = rex.session.list_blocks{ session_id = ctx.session_id }
  for _, b in ipairs((r and r.blocks) or {}) do
    if b.window_id == window_id and b.label == label and b.placement == "placed" then return b.block_id end
  end
end

-- Close the labelled pane if this tab has one, else add it beside the whole tab.
local function toggle(ctx, spec)
  local w = active_window(ctx)
  if not w then return false end
  local existing = find_label(ctx, w.window_id, spec.label)
  if existing then
    rex.call("block.close", { session_id = ctx.session_id, block_id = existing })
    return true
  end
  local r, err = rex.session.new_split{
    session_id = ctx.session_id,
    anchor_id = root_of(w),
    direction = spec.direction,
    side = "after",
    ratio = spec.ratio,
    focus = false,
    layout = { block = {
      flavor = TERMINAL .. ".shell",
      label = spec.label,
      options = {
        command = { NODE, REX_CONFIG_REPO .. "/tui/" .. spec.script },
        cwd = REX_CONFIG_REPO,
      },
    } },
  }
  if not r then rex.log("warn", "layout: " .. tostring(err)) end
  return r ~= nil
end

local JOBS = { label = "jobs", script = "job-board.js", direction = "horizontal", ratio = 0.72 }
local POKEMON = { label = "pokemon", script = "pokemon.js", direction = "vertical", ratio = 0.86 }

rex.action{ name = "jobs_toggle", title = "Toggle Job Board", category = "Layout",
  description = "Show or hide the orchestrate job board column in this tab.",
  run = function(ctx) return toggle(ctx, JOBS) end }
rex.action{ name = "pokemon_toggle", title = "Toggle Pokémon Strip", category = "Layout",
  description = "Show or hide the Pokémon agents strip along the bottom of this tab.",
  run = function(ctx) return toggle(ctx, POKEMON) end }
rex.action{ name = "herdr_layout", title = "Herdr Layout", category = "Layout",
  description = "Add the Pokémon strip and the job board to this tab.",
  run = function(ctx)
    local w = active_window(ctx)
    if w and not find_label(ctx, w.window_id, POKEMON.label) then toggle(ctx, POKEMON) end
    w = active_window(ctx)
    if w and not find_label(ctx, w.window_id, JOBS.label) then toggle(ctx, JOBS) end
    return true
  end }

rex.bind("cmd+alt+o", "jobs_toggle")
rex.bind("cmd+alt+p", "pokemon_toggle")
