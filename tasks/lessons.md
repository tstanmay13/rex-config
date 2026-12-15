# Lessons
- Rex's own Claude Code hook reports session and resume info only. Status (working/blocked/done) needs our own hook.

- Test fixtures must use the real producer's field names. desk-model tests used {block, session}, but listAgents returns {address, home}, so the tests passed while the real Inbox was broken. Build fixtures from the producer's output, or test the two together.
- Inside a Rex pane, always pass -s SESSION to block calls. In Lua actions, session.* calls only reach ctx's session.
- Before moving a pane out of its session, check who else addresses it by block id. Orchestrate leads use `rex send -b`, which is scoped to the lead's session, so moving a worker cut the lead off from it. Desk auto-pull is now off by default for this reason (6f19315).
- Treat a failed read as "unknown", never as "empty". Persisting state derived from a failed read wiped the desk's pin.

## 2026-12-07: Focus is not presence
- Rex leaves keyboard focus where you last clicked, so "pane has focus" stays true long after you've moved on. A slot rule that held a lead while focused kept a finished lead in the column indefinitely.
- Rule: never treat a sticky UI state (focus, selection) as proof the user is still there. Give it a time limit counted from the last real change (the lead finishing), and keep only direct evidence (text in the prompt) as an indefinite hold.
- Follow-up (same day): Claude's status record also stays "working" while a background monitor runs after the turn ended. "Still busy" must come from the turn itself (the footer's "esc to interrupt"), not the status record.

## A run's word is not GitHub's rule (2026-12-08)
- The board listed a PR as waiting on a code-owner review because the lead wrote that in state.md. The repo didn't enforce code owners and the only approval rule was one the user can bypass, so they could merge it themselves.
- Rule: who may merge comes from GitHub (rulesets and `current_user_can_bypass`, path-scoped `required_reviewers`, reviews, checks), never from what an agent wrote. tui/lib/merge.js does this; state.md only says which PRs to look at.
- rex-config is a public repo: keep work org names, PR numbers and ruleset names out of code, tests, lessons and commit messages.

## Don't drop an approved task when another lands (2026-12-08)
- I paused the yard replacement for an urgent board bug and then didn't go back to it until the user asked "what happened to that?".
- Rule: when an interruption pauses approved work, say in the report that it's paused and resume it right after, unless told otherwise.

- 2026-12-10: committed a real PR number to the public repo after the staged-diff grep printed it. Rule: the grep's result decides the commit. Any added line that matches stops the commit until it's replaced with made-up values, and test fixtures always use made-up numbers (e.g. 9407), never ones copied from a live pad.

- 2026-12-15: a test meant to use a stand-in `rex` opened a real session, because `ls` is aliased to print colour codes and the path built from it was wrong, so PATH fell through to the real program. Rule: a test with stand-in programs checks `command -v` points at the stand-in and stops if not, and scripts never build paths from `ls`.
- 2026-12-15: many single lines from one run on the pad read as a spree of questions. Rule: a run's questions are one item, answered in one go.
