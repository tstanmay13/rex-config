# rex-config

Run many coding agents at once from one conversation, with a pad beside it that shows only what needs you.

This is my config for [Rex](https://www.superlogical.com/rex), the terminal multiplexer built on libghostty. It works with [orchestrate](https://github.com/tstanmay13/orchestrate), the skill that runs the agents.

```
Waiting on you
  1  Should the limit be 100 or 1,000 requests a minute? — billing-limits · I'd pick 1,000
  2  Merge #412 (Reject requests over the limit) — billing-limits
  3  3 things to answer — docs-search

Reviews to chase
  → #398 needs the platform team's review (asked Monday) — export-button

Working on what you asked
  ⟳ Try the export on a large account — running on dev · export-button

Waiting on others
  · #405 — checks running
```

You answer by number in the conversation: `1 yes`, `2 merge`, `3 yes to all, except b: keep it open`.

## How it works

1. **Each job is a run.** An orchestrate lead plans it, briefs workers and has the result verified. It keeps a `state.md` with what it needs from you.
2. **A script builds the pad.** It reads every open run's `state.md` and asks GitHub about each PR. No model writes the pad, so no agent has to remember to update it. It redraws when a `state.md` changes.
3. **You talk to daily.** Daily is one Claude Code session that explains new items, passes your answers to the right run and starts new runs. It ends every reply with the pad, pasted from a command.

What keeps the pad right:

- **GitHub decides what you can merge**, not the agent: rules you can bypass, required reviews, checks and conflicts.
- **A merge is tied to the commit that was verified.** If the PR changes afterwards, the pad stops offering it.
- **A number stays with its item** while it is listed, even if the lead rewords it.
- **Every open PR of yours is accounted for.** One that nothing on the pad mentions is listed with what it needs, even if no run opened it. PRs of a paused run stay hidden with it.
- **An answer covers only the question it was given to.** A new question under the same tag comes back as open.

The weak spot: a lead still has to keep its `state.md` current. orchestrate has it run a format check after every edit, and `sweep` finds leads that have stalled.

## Install

You need macOS 15 or later, Node 20 or later, Claude Code, `git`, and `gh` signed in.

```sh
git clone https://github.com/tstanmay13/rex-config ~/rex-config
~/rex-config/install.sh

# the skill that runs the jobs the pad shows
claude plugin marketplace add tstanmay13/claude-skills
claude plugin install orchestrate@tstanmay13-skills
```

`install.sh` is safe to run again. It:
- installs Rex if it is missing;
- links `~/.config/rex` to this repo's `rex/`, moving any config you have to a backup first;
- links the commands below into `~/.local/bin`, which must be on your `PATH`;
- links the `daily` skill into `~/.claude/skills`, and runs `rex skill setup`.

Then set the repository new runs start in, in `~/.config/rex-config/settings.json`:

```json
{ "repo": "/path/to/your/repo", "org": "your-github-org" }
```

`org` is the GitHub org whose PRs of yours the pad lists and counts. Runs whose repos are all outside it, such as a personal site, stay off the pad and the sweep. Without it, the pad shows every run and uses the org most open runs are in.

Build home once with the folder daily should start in. After that, **Cmd-Shift-H** goes there:

```sh
node ~/rex-config/tui/home.js --cwd /path/to/your/repo
```

Start a first job by telling daily what you want, or with `ws new export-button "Add an export button to the reports page"`. `./verify.sh` checks the setup.

### Optional settings

- **Ticket links.** `~/.config/rex-config/links.json` turns ticket ids on the pad into links: `{"tickets": {"url": "https://tracker/issue/{id}", "teams": ["ABC"]}}`.
- **Look.** Run **Apply Ghostty Look** from the palette (Cmd-Shift-P) for my theme, font size and cursor. It needs Ghostty installed for the theme file.
- **Promotions and reviews.** `ws promote` and `ws review` each keep one session for all such requests. They start `/promote` and `/pr-reviews`, which are skills you write for your own team; they aren't in this repo.

## Home

Cmd-Shift-H opens one tab: daily on the left, the pad on the right, and scratch under the pad.

- **Daily** (`skills/daily/SKILL.md`) is the one conversation you type in. Start a fresh one each morning.
- **The pad** (`tui/pad.js`) also writes `pad.md` and `pad.json` to `~/.local/state/rex-config/`, which is what daily reads. When something new needs you it reports `blocked` to Rex, so the alert comes from Rex. Press `v` on an item to read its full write-up, or `m` to open its report (or its run's `state.md`) in [mddog](https://mddog.dev), which needs `brew install mddog`; `q` closes it.
- **Scratch** is a plain Claude Code session for side questions, so they stay out of daily's context.

Each run has its own session in Rex's sidebar, with its lead and workers in one tab.

## Keys

Rex's own defaults, plus:

| Key | Does |
| --- | --- |
| Cmd-Shift-H | Go home, building or repairing it if needed |
| Cmd-Shift-G | Go to the session of the item selected on the pad |
| Cmd-Shift-A | Agent history: every past session, searchable, on a tab of its own ([details](#agent-history-optional)); press again to go back |
| Cmd-Shift-C | Copy the focused agent's last reply for Slack, links kept (on the pad, `c` copies a line and `C` the whole pad) |
| Alt-arrows, Cmd-arrows, Alt-Backspace, Cmd-Backspace | Word and line moves in the terminal |

The rest is in the palette: New Task Worktree, Clean Up Worktrees, Next Agent, For You, Toggle Job Board.

## Commands

| Command | Does |
| --- | --- |
| `ws new`, `ws ls`, `ws close` | Start, list and end runs. `--mini` starts a one-session run in its own worktree. |
| `can-merge <PR>` | GitHub's answer on one PR: `merge`, `checks` (still running) or `blocked`, with the reason |
| `sweep` | List runs whose agents look lost, stuck or stalled. Daily runs it every hour. |
| `pad`, `pad-render`, `pad-wait` | Used by daily: answer an item, print the pad, wake when something new appears |
| `incidents` | Build the incident monitor below |

## Incident monitor (optional)

`incidents` builds a separate session with a Claude Code pane and a plain script, `tui/alert-watch.js`. The script asks Datadog every 10 seconds which of your monitors are alerting and wakes the agent only when one starts or stops. What needs you goes on the pad in red, above everything else.

It needs:
- an `incident-monitor` skill of your own, which says what matters and what to do;
- `~/.config/rex-config/incidents.json` with `query`, a Datadog monitor search such as `notification:slack-<channel>`, and optional `site`, `every_s`, `statuses` and `cwd`;
- a Datadog API key and application key in the Keychain:

```sh
security add-generic-password -a "$USER" -s rex-config-datadog-api -w
security add-generic-password -a "$USER" -s rex-config-datadog-app -w
```

## Agent history (optional)

Cmd-Shift-A opens a "history" tab in the home session with every past Claude Code and Codex session, from the local archive [AgentsView](https://www.agentsview.io) keeps. It is there when you want it and out of the way otherwise. Pressing the key again goes back to daily and the pad.

The tab runs `rex-history`, a small Rust program in `history/` that draws plain text, so it stays fast. A web page drawn inside a terminal pane redraws as images and lags. It lists sessions newest first. `/` filters them by name as you type, and Enter on the filter searches every message. Enter opens a transcript (at the match, after a search), `o` opens the session in AgentsView's web UI for charts and cost, and Esc goes back.

It needs `agentsview` (`uv tool install agentsview`) and Rust (`cargo`, from [rustup](https://rustup.rs)). `install.sh` builds the viewer, and the key rebuilds it when its source changes. The key starts AgentsView's server when it isn't running, on 127.0.0.1 only, with its usage reporting off (`AGENTSVIEW_TELEMETRY_ENABLED=0` and `DO_NOT_TRACK=1`). Its archive is a copy of your transcripts, in `~/.agentsview/`.

## Worktree settings

The worktree actions read these from each repo's git config:

```sh
git config rex.branchPrefix yourname     # default: $REX_BRANCH_PREFIX, else $USER
git config rex.worktreeRoot ~/worktrees  # default: ../<repo>-worktrees
git config rex.worktreeBase origin/main  # default: the remote's HEAD
```

## Layout of this repo

| Path | Contents |
| --- | --- |
| `rex/` | The Rex config: `init.lua` and its modules |
| `tui/` | The pad, home, `ws` and the other commands. Parsing is in `tui/lib/`. |
| `skills/daily/` | The skill daily loads |
| `bin/` | The git work behind the worktree actions |
| `docs/rex-notes.md` | The Rex facts this relies on, checked against Rex 1.0.1 |

Rex is closed-source beta software, so action names may change. `rex keymap` reports bindings whose action no longer exists.

This grew out of [herdr-config](https://github.com/tstanmay13/herdr-config), my setup for another terminal app, so some comments in the code still mention Herdr.

## License

MIT
