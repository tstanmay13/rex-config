-- Keys: Rex's own defaults, plus only the text-editing keys a Mac text field has, typed into the
-- terminal so the shell and Claude Code see them. Everything else this config adds (home,
-- worktrees, the job board, agent navigation) is in the command palette (Cmd-Shift-P), unbound.
rex.bind("alt+left", REX_SEND("\027b"))       -- word left
rex.bind("alt+right", REX_SEND("\027f"))      -- word right
rex.bind("alt+backspace", REX_SEND("\023"))   -- delete word
rex.bind("cmd+left", REX_SEND("\001"))        -- start of line
rex.bind("cmd+right", REX_SEND("\005"))       -- end of line
rex.bind("cmd+backspace", REX_SEND("\021"))   -- delete line
