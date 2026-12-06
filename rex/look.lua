-- "Apply Herdr Look": the Ghostty and Herdr app settings, as Rex app settings.
-- Rex keeps fonts, themes and notification choices in the app, not in init.lua, so this
-- action asks the app to set them. Run it once from the palette (Cmd-Shift-P); it is safe
-- to run again. Sources: ghostty-config (theme, font size, cursor, padding, option key,
-- copy on select, cursor_blaze shader), cmux.conf (block cursor), Herdr settings (sounds off).

local SETTINGS = {
  { "client.theme.change", { name = "Catppuccin Mocha" } },
  { "client.setting.terminal.typography.size", { value = 14 } },
  { "client.setting.terminal.keyboard.option", { value = "sends_alt" } },
  { "client.setting.terminal.selection.copy_on_select", { value = true } },
  { "client.setting.terminal.cursor.style", { value = "block" } },
  { "client.setting.terminal.cursor.blink", { value = "off" } },
  { "client.setting.terminal.cursor.shaders", { value = true } },
  { "client.setting.terminal.cursor.shader", { value = "blaze" } },
  { "client.setting.interface.pane_padding.horizontal", { value = 8 } },
  { "client.setting.interface.pane_padding.vertical", { value = 6 } },
  -- Tell me when agents need me or finish, quietly (Herdr had sounds off).
  { "client.setting.notifications.activity.tab_activity", { value = true } },
  { "client.setting.notifications.activity.system_notifications", { value = true } },
  { "client.setting.notifications.activity.sounds", { value = false } },
  { "client.setting.notifications.activity.status_blocked", { notifications = true, dock_badge = true, sound = false } },
  { "client.setting.notifications.activity.status_done", { notifications = true, dock_badge = true, sound = false } },
  { "client.setting.notifications.activity.status_error", { notifications = true, dock_badge = true, sound = false } },
}

rex.action{
  name = "herdr_look", title = "Apply Herdr Look", category = "Settings",
  description = "Set the Catppuccin theme, font, cursor, padding, Option-as-Alt and quiet agent notifications.",
  run = function(ctx)
    for _, s in ipairs(SETTINGS) do rex.client.queue(s[1], s[2]) end
    return true
  end,
}
