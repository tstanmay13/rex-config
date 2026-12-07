# Lessons
- Rex's own Claude Code hook reports session and resume info only. Status (working/blocked/done) needs our own hook.

- Test fixtures must use the real producer's field names. desk-model tests used {block, session}, but listAgents returns {address, home}, so the tests passed while the real Inbox was broken. Build fixtures from the producer's output, or test the two together.
- Inside a Rex pane, always pass -s SESSION to block calls. In Lua actions, session.* calls only reach ctx's session.
