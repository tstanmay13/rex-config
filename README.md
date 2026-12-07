# rex-config

This repo is a config for [Rex](https://www.superlogical.com/rex), the terminal and multiplexer built on libghostty, set up as a workspace for running many coding agents at once. It ports my [Herdr app setup](https://github.com/tstanmay13/herdr-config) to Rex. That setup has four parts:
- task worktrees opened with one key
- an orchestrate job board
- notifications when an agent needs you or is ready
- a strip of walking Pokémon, one per agent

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
4. Starts a launchd agent for the notifier.
5. Imports Pokémon sprites and XP from Herdr, if Herdr data is present.

Then, in Rex, open the palette with **Cmd-Shift-P** and run **Apply Ghostty Look**. It imports Ghostty's Catppuccin Mocha theme file (Rex has none built in) and sets size 14, a block cursor with the blaze shader, Option as Alt, and sounds off. Rex 1.0.1 has no settings for Ghostty's copy-on-select, padding, unfocused-split dimming or mouse hiding. If the import does nothing, use Settings > Themes > Import and pick `/Applications/Ghostty.app/Contents/Resources/ghostty/themes/Catppuccin Mocha`.

To check everything, run `./verify.sh`.

Requirements:
- macOS 15 or later
- Node 20 or later
- `git`, and `gh` for PR state
- ImageMagick, optional, for Pokémon sprites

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
| Cmd-Alt-P | Toggle the Pokémon strip |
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

## How "tell me when it's ready" works

- **Agent state.** Claude Code reports `working`, `blocked` (with the question it is asking) and `done` to Rex through OSC 7501, with no hook needed. Rex shows the state on tabs, in the session picker and in the Activity sidebar. Rex's notification settings decide whether it also sends a macOS notification.
- **Orchestrators.** This replaces Herdr's Orchestrators section and its ⚑ pills. Each run's orchestrator pane carries a second Rex status record, for example `⚑ 2 for you · ✓ 1 to approve`. That puts the pane in Rex's Activity sidebar with the message, badges its tab, counts it on the Dock badge, and notifies you when the count changes. The record clears when nothing is waiting.
  - **How the pane is found:** the first agent tab in the session holding the run's workers, or else the first agent in a session named after the run, such as `dev-rehearsal-orch` for run `2026-11-06-dev-rehearsal`.
  - **How the record gets there:** the notifier writes the OSC 7501 sequence to that pane's tty.
- **Orchestrate runs.** `tui/notifier.js` runs under launchd. It watches `state.md` in `~/.claude/orchestrate/runs` and `~/.config/agent-orchestrate/runs`, and posts one macOS notification for each new "For you" item. The job board (`tui/job-board.js`) shows the same runs, with units, PR state, For you and Activity. Both use the same "already seen" list, so nothing is announced twice.

## Workstation

The workstation is one Rex session where you talk to daily and answer every orchestrator without opening their sessions. It has three columns:

- **Left, daily.** giga-orch's `daily` pane, pinned here, live. If it's missing, the board pulls it back in.
- **Middle, the slot.** When an orchestrator (run lead) needs you, its live pane moves in and you answer it there. When you've answered and another lead is waiting, it goes home after 15 seconds and the next one moves in. It never moves while you have text in its prompt. Workers never move.
- **Right, the board** (`tui/workstation.js`). One line per orchestrator, most urgent first: `?` a question or permission prompt, `⚑` "for you" items, `◷` waiting on someone else's review, `●` working, `▶` in the slot. Below them, two PR lists: **PRs ready for you** (a "for you" item naming a PR) and **PRs in review** (the runs' `## Waiting on review`, marked `not requested` until the review is requested). Space opens a lead's details: what it asks, its "for you" items and its last message. The board collapses to a strip a few columns wide that shows only the counts.

- **Under the board, the yard** (`tui/yard.js`). An open meadow of grass and flowers where every agent is a Pokémon. Each orchestrator has a camp in the field and wanders around it, and its workers and verifiers roam near their lead, so each run moves as a small herd. Working Pokémon walk briskly, idle ones amble and fall asleep (`ᶻ`) after a few minutes, and one that needs you hops with a `!` over its head. Leads sometimes go on trips across the meadow, and workers wander off or go and visit someone; two resting Pokémon that meet turn to each other with a `♪` (same run) or `♥` (different runs). XP paid out floats up as `+N xp`. By day butterflies drift over the grass; after 7 pm it darkens and fireflies come out. Lower Pokémon draw in front of higher ones. Nothing is labelled: hover over one for its form, level, run, role and how far it is from evolving, and double-click one to bring its lead into the slot. Merged units and reviews pay XP into the box once a minute; at Lv 16 or 32 a Pokémon stops, sparkles and flickers into its next form. Sprites for all 151 Pokémon come from PMDCollab's SpriteCollab and are downloaded the first time one is needed. Each is cropped to the Pokémon itself and sized from its pixel size (`PX_PER_ROW` in `tui/yard.js`; lower is bigger), and movement uses pixel offsets inside cells, so it glides instead of stepping a cell at a time.
- When nothing needs you, the slot column shows how many agents are running and each orchestrator with its workers and verifiers.

| Key | What it does |
| --- | --- |
| Cmd-Shift-H | Go to the workstation. Inside it, jump between daily and the slot. |
| Cmd-Shift-J | Put the next orchestrator that needs you in the slot. |
| Cmd-Shift-G | Go to the run session of the lead selected on the board (to see its workers); Cmd-Shift-H comes back. Useful with Rex's sidebar hidden (Cmd-B). |
| Cmd-Shift-B | Collapse the board to a strip, or open it again and focus it. |
| `p` on a board row | Punt that run: it stays on the board, dimmed as "⏸ punted" (with "asking" or "N for you" if something is waiting), but never comes into the slot column, counts as needing you, or lists its PRs as ready, until you press `p` again. Kept in `~/.local/state/rex-config/punted.json`. |
| Cmd-Alt-Arrows | Move focus between the columns (Rex). |
| Cmd-Shift-Enter | Zoom the focused pane to the full window, and back (Rex). |
| Cmd-W | On the slot, send the lead home. On daily or the board, nothing. Elsewhere it closes as usual. |
| Board: j/k or the wheel, click, double-click or Enter, Space, o, c | Move, select, bring that lead into the slot (on a PR: open it), open a lead's details, open its PR, collapse. |

A lead you send home stays home until what it waits on changes: a new question, or a changed "for you" list. Leads address their own run session with `-s <session_id>` from `state.md` (orchestrate 0.1.6+), so they keep reaching their workers from the slot. daily is now in the workstation session, so a `rex` command daily runs without `-s` acts on the workstation, not giga-orch.

**Workstreams.** Each orchestrate run lives in its own Rex session named after it, with its lead in a window called `lead` and each worker in a window labelled with its unit id, `verifier` or `runner`. The lead opens those worker windows itself (orchestrate 0.1.6+). `ws` (`tui/ws.js`, linked to `~/.local/bin/ws`) starts and ends them, so daily can do it for you:

- `ws new <slug> "<task>"` opens the session and runs `/orchestrate <task>` in it. The lead shows up on the board once it records its session.
- `ws close <slug>` refuses while the run is open (ask its lead to close the run first, or pass `--force`). It sends the lead home if it is in the slot column, then kills the session.
- `ws ls` lists workstreams and what each is doing.

Positions are kept in `~/.local/state/rex-config/workstation.json`, and every move is logged to `workstation.log` beside it. Before closing the workstation session, run `node tui/workstation.js --home-all` to send daily and the slot lead home; closing the session would end them. `--pin` pins daily again.

## Pokémon

The strip (`tui/pokemon.js`) gives each Claude agent in Rex a Pokémon. Its sprite walks while the agent works, stands with `!` when the agent needs you, and sleeps when the agent is idle. Pokémon gain XP from merged orchestrate units and evolve at Lv 16 and 32. The strip draws with the kitty graphics protocol, which Rex supports. On other terminals use `--ansi` for half-block art. Click a Pokémon to focus its pane. Cmd-Alt-P toggles it in the current tab.

No art ships with this repo. On first use, sprites are downloaded from [PMDCollab SpriteCollab](https://github.com/PMDCollab/SpriteCollab) and cut into frames with ImageMagick. Pokémon is © Nintendo, Creatures and GAME FREAK, and each sprite belongs to the artist credited by SpriteCollab.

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
| `tui/` | The job board, notifier and Pokémon strip. `tui/lib/` holds parsing copied unchanged from herdr-config's mods, with `host.js` standing in for the Herdr mod API. |
| `launchd/` | The notifier's launch agent template. |
| `docs/rex-notes.md` | The Rex facts this relies on, checked against Rex 1.0.1. |

## Known gaps

- **Herdr's sidebar can't be rebuilt.** Rex's sidebar cannot be extended. Rex's sidebar and Activity view replace it, with orchestrator pills reported as status records (see above).
- **Pills are written from outside the pane.** The notifier writes the pill straight to the orchestrator's tty. The write is one short invisible sequence, sent only when the count changes. In rare cases it could land in the middle of a screen update from Claude Code, and garble one frame.
- **Herdr swapped panes; Rex moves them.** Cmd-Alt-Shift-arrows moves the focused pane.
- **Pokémon picks** made in Herdr are keyed by Herdr pane ids, so they are not imported. Box XP and evolutions are.
- **Rex is closed-source beta software.** Action names may change. `rex keymap` reports bindings whose action no longer exists.

## License

The code is MIT.
