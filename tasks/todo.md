# rex-config migration (plan: ~/.claude/plans/curried-rolling-crescent.md)
- [x] Install rex-app 1.0.1; verify kitty graphics + OSC 7501 live
- [x] Scaffold repo; copy job-panel/pokemon libs + tests; Node shim for the Herdr API
- [x] init.lua + keys + agent nav + "Apply Herdr Look" action
- [x] Status: Claude Code reports OSC 7501 natively (working/blocked/done verified) -> no hook
- [x] task-worktree / worktree-prune scripts + Lua actions (scratch repo tested)
- [x] job board TUI + notifier (launchd) -- live in Rex with real runs
- [x] Pokémon strip + sprite/box migration (102 sprites, box XP)
- [x] layout toggles, install.sh, verify.sh (16/16), README
- [ ] Tanmay: visual check of strip + Apply Herdr Look; palette prompts (Cmd-N, Cmd-Alt-K)
- [ ] push public repo; memory note

## Review
- 22 node tests pass; verify.sh all ok; install.sh run on this machine.
- Unverified by me: pixels (kitty sprites), palette prompt UX, notification banners, agent_next across sessions in the app.

# Workstation (approved 2026-12-07)
A reply slot rotates through orchestrator leads that need the user, with an orchestrators-only board on the right; each board row expands to show context. daily stays in its own session (Cmd-Shift-H switches between the two). Workers never move.
- [ ] 1. orchestrate 0.1.6: lead records its run session id in state.md; every rex call passes -s <id>; slug read from state, not the live session label. Release through claude-skills, then message the running leads.
- [ ] 2. Workstation: the slot (one lead at a time, permission prompts first, oldest first, 15s grace, focus rule) and the board (leads only; ask, wait time, state.md status; Enter/Space expands context: the lead's last message, the full question, for-you items).
- [ ] 3. Leads launch their own workers, including second-repo worktrees; merge detection through gh instead of "merged".
- [ ] 4. macOS notification when a lead starts waiting.
- [ ] 5. Pokémon strip: no autowrap on the last row, clear label rows, rescale positions on resize.

## Incident monitor (proposed 2026-12-10, waiting on Tanmay)
- [ ] Slack app with Socket Mode (Tanmay creates it from the manifest; tokens in Keychain, never in the repo)
- [ ] tui/alerts-listener.js: Socket Mode client; message events from the configured channels -> rex send into the monitor pane
- [ ] Monitor agent: own Rex session "incidents", private skill (channel names and paging rules stay out of this public repo)
- [ ] Pad: an `incident` kind shown first in red, only for pages / real impact
- [ ] Verify with a test post in a -dev alerts channel
