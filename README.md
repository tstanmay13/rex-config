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
4. Links the `scratch` command into `~/.local/bin` and the `daily` skill into `~/.claude/skills`.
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

## Daily workflow

A session is a group: one per task or orchestrate run. A tab is one agent in it.

| Key | Creates | Use it for |
| --- | --- | --- |
| Cmd-N | a new **session** with its own worktree and Claude | starting a task or an orchestrate run |
| Cmd-Shift-T | a new **tab** with its own worktree, in the current session | adding a worker to the run you are in |
| Cmd-T | a plain tab in the current session | a shell |

To run orchestrate:

1. Press Cmd-N and name the task, for example `pdx-2100-webhooks`.
2. In its Claude, run `/orchestrate <goal>`. With [orchestrate](https://github.com/tstanmay13/orchestrate) newer than 0.1.4, the run takes the session's name, and each worker opens as a tab in this session (`rex window new`). With an older version, ask it to open workers as Rex windows in this session.
3. Watch the run from Cmd-. (the Activity sidebar). Cmd-Shift-F lists "for you" items. Cmd-] jumps to the next agent with a status.
4. When the run is done, use Cmd-Alt-K to remove its worktrees and close their tabs.

The "for you" and "to approve" labels attach to the session whose name matches the run, without its date: run `2026-12-04-pdx-2003-cli-feedback` matches session `pdx-2003-cli-feedback`.

## Keys

| Key | Does |
| --- | --- |
| Cmd-N | New task worktree: prompts for a name and an optional first message, creates `<prefix>/<slug>` from the fetched default branch, and starts Claude in a new session |
| Cmd-Shift-T | The same, as a worker tab in this session |
| Cmd-Alt-K | Clean up worktrees: merged and clean ones start ticked, their panes close, and nothing is removed with `--force` |
| Cmd-Alt-O | Toggle the job board column |
| Cmd-] / Cmd-[ | Next or previous agent, across sessions |
| Cmd-Shift-F | For You: every orchestrate item waiting on you, across runs. Choose one to jump to its orchestrator |
| Cmd-. | Rex's Activity sidebar. Group it by priority to see blocked agents and orchestrators first |
| Ctrl-1..9, Cmd-Alt-] / [ | Go to session N, or the next or previous session |
| Cmd-1..9, Ctrl-Tab, Cmd-Shift-] / [ | Tabs |
| Cmd-D / Cmd-Shift-D | Split right or down |
| Cmd-Alt-arrows | Focus a pane |
| Cmd-Alt-Shift-arrows | Move a pane |
| Cmd-Shift-Enter | Zoom a pane |
| Cmd-P / Cmd-K / Cmd-Shift-P | Go to anything, the session picker, the command palette |
| Alt-arrows, Cmd-arrows, Alt-Backspace, Cmd-Backspace | Readline word and line moves |

The full map is in `rex/keys.lua`. Run `rex keymap` to see what each key does after the config is merged.

## Home: talk to daily, read the pad

Cmd-Shift-H opens the **home** session (`tui/home.js` builds it the first time):

- **Left, daily.** A Claude Code session that loads the `daily` skill (`skills/daily/SKILL.md`). It is the one conversation you type in. It answers pad items by number (`2 yes`, `3 merge`, `1 hold until Thursday`), starts runs (`ws new`) and scratch questions, and otherwise says nothing: it watches nothing and relays nothing. Start a fresh one each morning.
- **Right, the pad** (`tui/pad.js`, 40%). One screen of what needs you, numbered: decisions (with the lead's advice), actions, PRs GitHub says you can merge, approved promotions you started, and scratch answers. Below them, dimmed, what waits on someone else. It is rebuilt every 10 seconds from every open run's `## For you` and `## Waiting on review`, GitHub's merge verdicts, and the scratch questions; no model is involved. A number stays with its item while it is listed. The same list is written to `~/.local/state/rex-config/pad.md` and `pad.json`, which is what daily reads. When something new needs you, the pad reports `blocked` to Rex (OSC 7501), so Rex's sidebar, notification and Dock badge come from Rex itself.
- **Tab "overview".** The board (`tui/workstation.js` with `REX_BOARD_MODE=overview`) over pulse. It never moves panes; Enter on a lead goes to its session.

Leads stay in their own run sessions. Rex's sidebar grouped by priority (Cmd-Shift-H sets it) shows which ones are waiting; Cmd-Shift-G goes to the session of the item selected on the pad. Double-click on the pad also switches session when Rex's Remote Control setting is on.

**Scratch.** A one-off question ("why did this alert fire?") goes to its own tab in the `scratch` session with its own Claude, so it never fills daily's context: Cmd-Shift-A, or `scratch "question" [--cwd DIR]`, or ask daily. The scratch agent records a one-line answer with `scratch answer ID "…"`, which shows on the pad. `scratch done ID` closes the tab; a tab answered more than 4 hours ago closes by itself, and at most 5 can be open. `scratch ls` lists them.

**Orchestrate runs** write everything for you in `## For you` before any message (orchestrate 0.2.1+), and punt with a `**Punted:** <why>` line, which the pad and board both honour.

The old workstation (`rex/workstation.lua`, which pulled leads into a slot beside daily) is no longer loaded. Its code stays for now and goes once the home has run for a week.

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
| `tui/` | The pad, scratch, home builder, board, pulse and job board. `tui/lib/` holds parsing copied unchanged from herdr-config's mods, with `host.js` standing in for the Herdr mod API. |
| `skills/daily/` | The skill daily loads. |
| `docs/rex-notes.md` | The Rex facts this relies on, checked against Rex 1.0.1. |

## Known gaps

- **Herdr's sidebar can't be rebuilt.** Rex's sidebar cannot be extended. Rex's sidebar and Activity view replace it, with the pad reporting what needs you as a status record (see Home).
- **Herdr swapped panes; Rex moves them.** Cmd-Alt-Shift-arrows moves the focused pane.
- **Rex is closed-source beta software.** Action names may change. `rex keymap` reports bindings whose action no longer exists.

## License

The code is MIT.
