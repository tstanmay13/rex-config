-- The Herdr app key map (~/.config/herdr-app/keys.json), in Rex.
-- Herdr "space" = Rex session, Herdr "tab" = Rex tab.

-- Tabs
rex.bind("cmd+t", "client.tab.new")
-- cmd+w is bound in workstation.lua: it closes as usual, but in the workstation sends the slot lead home
rex.bind("ctrl+tab", "client.tab.next")
rex.bind("ctrl+shift+tab", "client.tab.previous")
rex.bind("cmd+shift+]", "client.tab.next")
rex.bind("cmd+shift+[", "client.tab.previous")
rex.bind("f2", "client.tab.rename")
for i = 1, 9 do
  rex.bind("cmd+" .. i, "client.tab.goto", { index = i })
end

-- Spaces -> sessions
rex.bind("cmd+alt+]", "session.next")
rex.bind("cmd+alt+[", "session.previous")
rex.bind("cmd+shift+n", "session.new")
rex.bind("shift+f2", "session.rename")
for i = 1, 9 do
  rex.bind("ctrl+" .. i, "session_goto", { index = i })
end

-- Agents
rex.bind("cmd+]", "agent_next")
rex.bind("cmd+[", "agent_prev")

-- Pickers and app
rex.bind("cmd+p", "pane.go_to")                -- Herdr's picker
rex.bind("cmd+shift+p", "client.palette.toggle")
rex.bind("cmd+,", "client.settings")
rex.bind("cmd+b", "client.sidebar.toggle")
rex.bind("cmd+=", "client.font.increase")
rex.bind("cmd+shift+=", "client.font.increase")
rex.bind("cmd+-", "client.font.decrease")
rex.bind("cmd+0", "client.font.reset")
-- cmd+k stays Rex's session picker (chosen in Rex onboarding).

-- Panes
rex.bind("cmd+d", "pane.split", { direction = "right" })
rex.bind("cmd+shift+d", "pane.split", { direction = "down" })
rex.bind("cmd+shift+w", "pane.close")
rex.bind("cmd+shift+enter", "pane.zoom")
rex.bind("ctrl+alt+z", "pane.zoom")            -- from the Herdr TUI config (Rex onboarding)
for _, d in ipairs({ "left", "right", "up", "down" }) do
  rex.bind("cmd+alt+" .. d, "pane.focus." .. d)
  rex.bind("cmd+alt+shift+" .. d, "pane.move." .. d)  -- Herdr swapped; Rex moves
end

-- Readline keys Herdr typed into the terminal
rex.bind("alt+left", REX_SEND("\027b"))
rex.bind("alt+right", REX_SEND("\027f"))
rex.bind("alt+backspace", REX_SEND("\023"))
rex.bind("cmd+left", REX_SEND("\001"))
rex.bind("cmd+right", REX_SEND("\005"))
rex.bind("cmd+backspace", REX_SEND("\021"))
