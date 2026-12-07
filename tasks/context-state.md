# Context state (2026-12-07)
Objective: build the "workstation" in rex-config, using the plan in tasks/todo.md (Workstation section).
Done so far: the desk exists (session "desk", tui/desk.js, rex/desk.lua). Auto-pull is off (REX_DESK_AUTOPULL), and daily is pinned on the desk (it must go home before orchestrate work). Commits 3d7dfc5 and 6f19315 are pushed.
Key facts:
- A moved pane acts as part of its new session: from it, `rex session inspect` reports that session, and `rex send -b` only finds blocks in that session.
- Running `env -u REX_BLOCK rex ...` (no REX_BLOCK set) finds a block in any session.
- Moving a pane doesn't restart its program (daily, pid 99808, survived two moves).
- Lua session.* calls only reach the session the action runs in; use `rex do -s`.
- The orchestrate skill repo is ~/Documents/personal/orchestrate (0.1.5); the release flow is in claude-skills/PUBLISHING.md.
Transcript findings: about 56% of the user's replies to leads are substantive, so answers go to the lead directly, not through a relay. The longest stalls are pasting launch commands, permission prompts and reporting merges.
