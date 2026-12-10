-- "Apply Ghostty Look": the Ghostty and Herdr app settings, as Rex app settings.
-- Rex keeps fonts, themes and notification choices in the app, not in init.lua, so this
-- action asks the app to set them. Run it once from the palette (Cmd-Shift-P); it is safe
-- to run again. Sources: ghostty-config (theme, font size, cursor, padding, option key,
-- copy on select, cursor_blaze shader), cmux.conf (block cursor), Herdr settings (sounds off).

-- Rex has no Catppuccin Mocha of its own; it imports Ghostty's theme file and selects it.
local GHOSTTY_THEME = "/Applications/Ghostty.app/Contents/Resources/ghostty/themes/Catppuccin Mocha"

-- Only settings this Rex (1.0.1) has; checked against the setting names in the app.
-- Ghostty's copy-on-select, window padding and mouse hiding have
-- no Rex setting yet, and neither do per-status notification choices.
local SETTINGS = {
  { "client.theme.import", { path = GHOSTTY_THEME } },
  { "client.setting.terminal.typography.size", { value = 14 } },
  { "client.setting.terminal.keyboard.option", { value = "sends_alt" } },
  { "client.setting.terminal.cursor.style", { value = "block" } },
  { "client.setting.terminal.cursor.blink", { value = "off" } },
  { "client.setting.terminal.cursor.shaders", { value = true } },
  { "client.setting.terminal.cursor.shader", { value = "blaze" } },
  -- Unfocused panes draw at full strength (Tanmay, 10 Dec 2026: no dimming). Past the top of
  -- the range, the app uses the top.
  { "client.setting.interface.inactive_panes.content_opacity", { value = 100 } },
  { "client.setting.interface.inactive_panes.surface_opacity", { value = 100 } },
  -- Herdr had sounds off.
  { "client.setting.notifications.activity.sounds", { value = false } },
}

rex.action{
  name = "herdr_look", title = "Apply Ghostty Look", category = "Settings",
  description = "Import Ghostty's Catppuccin Mocha theme and set its font size, cursor, blaze shader and Option-as-Alt; sounds off; unfocused panes not dimmed.",
  run = function(ctx)
    for _, s in ipairs(SETTINGS) do rex.client.queue(s[1], s[2]) end
    return true
  end,
}
