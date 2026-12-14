# rex-config

This repo is a config for [Rex](https://www.superlogical.com/rex), the terminal and multiplexer built on libghostty, set up as a workspace for running many coding agents at once. It ports my [Herdr app setup](https://github.com/tstanmay13/herdr-config) to Rex. That setup has three parts:
- task worktrees opened with one key
- an orchestrate job board
- notifications when an agent needs you or is ready

Rex has no plugin system or custom panels. So the parts that were Herdr UI mods are now terminal programs that run in Rex splits, plus Rex Lua actions that prompt you in the command palette.

## Install

```sh
git clone https://github.com/tstanmay13/rex-config ~/rex-config
~/rex-config/install.sh
```

`install.sh` is safe to run again. It does five things:
1. Installs Rex if it is missing (`brew install --cask rex-app`).
2. Links `~/.config/rex` to `rex/`. Any existing config is moved to a backup first.
3. Runs `rex skill setup` so Claude Code and Codex know how to drive Rex.
4. Links the `pad` and `can-merge` commands into `~/.local/bin` and the `daily` skill into `~/.claude/skills`.
5. Removes the old notifier's launchd agent, if it is there.

Then, in Rex, open the palette with **Cmd-Shift-P** and run **Apply Ghostty Look**. It imports Ghostty's Catppuccin Mocha theme file (Rex has none built in) and sets size 14, a block cursor with the blaze shader, Option as Alt, and sounds off. Rex 1.0.1 has no settings for Ghostty's copy-on-select, padding, unfocused-split dimming or mouse hiding. If the import does nothing, use Settings > Themes > Import and pick `/Applications/Ghostty.app/Contents/Resources/ghostty/themes/Catppuccin Mocha`.

To check everything, run `./verify.sh`.

Requirements:
- macOS 15 or later
- Node 20 or later
- `git`, and `gh` for PR state

## Concepts

| Herdr | Rex |
| --- | --- |
| space | session |
| tab | tab |
| agent | a pane whose program reports status (OSC 7501). Claude Code does this natively. |
| sidebar (spaces and agents) | Rex's sidebar (Cmd-B) and its Activity view |
| mods | Lua actions in `rex/`, and Node TUIs in `tui/` |

## Keys

Rex's own defaults, with two additions:

| Key | Does |
| --- | --- |
| Cmd-Shift-H | Go home (build it if missing) and group the sidebar by priority |
| Cmd-Shift-G | Go to the session of the item selected on the pad |
| Cmd-Shift-C | Copy the focused agent's last reply for Slack, links kept (on the pad, `c` copies a line and `C` the whole pad) |
| Alt-arrows, Cmd-arrows, Alt-Backspace, Cmd-Backspace | Word and line moves, typed into the terminal |

Everything else this config adds is in the command palette (Cmd-Shift-P), unbound: New Task Worktree, Clean Up Worktrees, Next Agent, For You, Toggle Job Board, Go to the Pad Item's Session. Run `rex keymap` to see the merged map.

## Home: talk to daily, read the pad

Cmd-Shift-H opens the **home** session (`tui/home.js` builds it the first time). It is one tab: daily on the left, the pad over scratch on the right.

- **Left, daily.** A Claude Code session that loads the `daily` skill (`skills/daily/SKILL.md`). It is the one conversation you type in. It answers pad items by number (`2 yes`, `3 merge`, `1 hold until Thursday`), starts runs (`ws new`), and otherwise says nothing: it watches nothing and relays nothing. Start a fresh one each morning.
- **Right, the pad** (`tui/pad.js`). One screen of what needs you, numbered: decisions (with the lead's advice), actions, PRs GitHub says you can merge, and approved promotions you started. Below them, dimmed, what waits on someone else. It is rebuilt within seconds of any change, from every open run's `## For you`, `## Asked by you` and `## Waiting on others`, GitHub's merge verdicts; no model is involved. A number stays with its item while it is listed. PR numbers and ticket ids are links (click them); the ticket tracker's address comes from `~/.config/rex-config/links.json`, `{"tickets": {"url": "https://tracker/issue/{id}", "teams": ["ABC"]}}`, which stays out of this repo. The same list is written to `~/.local/state/rex-config/pad.md` and `pad.json`, which is what daily reads. When something new needs you, the pad reports `blocked` to Rex (OSC 7501), so Rex's sidebar, notification and Dock badge come from Rex itself.
- **Under the pad, scratch.** A plain Claude Code session for random questions, so they stay out of daily's context. Nothing tracks it; if you quit it, Cmd-Shift-H opens a fresh one.

The board and pulse (`tui/workstation.js`, `tui/pulse.js`) are no longer on home; `node tui/home.js` closes them in an older home. They still run on their own if you start them.

Leads stay in their own run sessions. Rex's sidebar grouped by priority (Cmd-Shift-H sets it) shows which ones are waiting; Cmd-Shift-G ("Go to the Pad Item's Session" in the palette) goes to the session of the item selected on the pad. Double-click on the pad also switches session when Rex's Remote Control setting is on.

**Who can merge.** `can-merge <PR>` prints GitHub's answer: `merge` (you can merge, bypassing any rule you're allowed to), `checks` (checks still running) or `blocked` (a rule you can't bypass, a conflict, failing checks). The pad, the board and the leads all use this one verdict, so a run never decides for itself that a PR needs someone else's review.

**Lost agents.** `sweep` lists open runs whose lead pane is gone, which have a pane stuck at Claude Code's folder-trust prompt (flagged at once: nobody answers it), whose agents have sat at a prompt since the last sweep (it reads the screen to confirm), whose lead has been idle for 2 hours with units open, or that were punted over a day ago. Daily runs it every hour, nudges stalled leads and tells you the rest. It never answers a prompt.

**Orchestrate runs** are one tab each: the lead on the left and its workers as panes beside it (orchestrate 0.2.2+), so the sidebar has one row per run. They write everything for you in `## For you` before any message, and punt with a `**Punted:** <why>` line, which the pad and board both honour.

The old workstation (`rex/workstation.lua`, which pulled leads into a slot beside daily) is no longer loaded. Its code stays for now and goes once the home has run for a week.

Daily keeps one `pad-wait` (`tui/pad-wait.js`) running as a background command. It reads
`pad.json` every 5 seconds and exits when the pad lists items daily hasn't told you about, which
wakes daily to explain them without being asked; it doesn't type into daily's pane.

Daily ends each reply with the output of `pad-render` (`tui/pad-render.js`): every pad item with its
number and links, "(new)" on items the last reply didn't show, and the other lists as counts. It
reads `pad.json`, so daily never writes the pad from memory.

Each pad item whose For you line ends in a tag (`[D3]`) carries its run's `### D3 …` Decisions
entry as `detail` in `pad.json`. In the pad, the selected item previews it and `v` shows all of it.

### Incident monitor

`incidents` builds a separate Rex session (not on home): a Claude Code pane that loads the
`incident-monitor` skill (kept in a private skills repo, since it names channels), and a `watch`
pane running `tui/alert-watch.js`. The watcher is a plain script: every 10 seconds it asks
Datadog's monitor search which monitors matching a query are in Alert, and types one line into
the monitor pane when one starts or stops alerting. Between alerts no model runs. The monitor
investigates and writes only what needs you to `runs/incident-monitor/state.md`; the pad shows a
For you line starting `Incident:` in red, above everything else.

Setup: `~/.config/rex-config/incidents.json` with `query` (a Datadog monitor search such as
`notification:slack-<channel>`), and optional `site`, `every_s`, `statuses`, `cwd`; and a
Datadog API key and application key in the Keychain:

```
security add-generic-password -a "$USER" -s rex-config-datadog-api -w
security add-generic-password -a "$USER" -s rex-config-datadog-app -w
```

## Per-repo settings

The worktree commands read git config from the `rex.`, `herdr.` and `cmux.` namespaces, in that order:

```sh
git config rex.branchPrefix yourname     # default: $REX_BRANCH_PREFIX, else $USER
git config rex.worktreeRoot ~/worktrees  # default: ../<repo>-worktrees
git config rex.worktreeBase origin/main  # default: the remote's HEAD
```

## Layout of this repo

| Path | Contents |
| --- | --- |
| `rex/` | `init.lua` and its modules (`keys`, `agents`, `worktree`, `layout`, `look`). This folder is `~/.config/rex`. |
| `bin/` | `task-worktree` and `worktree-prune`, the git work behind the actions. |
| `tui/` | The pad, home builder, board, pulse and job board. `tui/lib/` holds parsing copied unchanged from herdr-config's mods, with `host.js` standing in for the Herdr mod API. |
| `skills/daily/` | The skill daily loads. |
| `docs/rex-notes.md` | The Rex facts this relies on, checked against Rex 1.0.1. |

## Known gaps

- **Herdr's sidebar can't be rebuilt.** Rex's sidebar cannot be extended. Rex's sidebar and Activity view replace it, with the pad reporting what needs you as a status record (see Home).
- **Herdr swapped panes; Rex moves them.** Cmd-Alt-Shift-arrows moves the focused pane.
- **Rex is closed-source beta software.** Action names may change. `rex keymap` reports bindings whose action no longer exists.

## License

The code is MIT.
