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
