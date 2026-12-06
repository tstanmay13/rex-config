# Rex facts this config relies on

Checked against Rex 1.0.1 (commit fd6318a, API revision 31) on macOS, 2026-12-06. Most facts come from the docs at https://www.superlogical.com/rex/docs/llms-full.txt. The ones marked **tested** were run against a live server.

## Config
- The config is `~/.config/rex/init.lua`. It is Lua 5.1, can `require` sibling files, and is read by the **server**. Apply changes with `rex config reload`, and check them with `rex config check [path]`.
- `io.popen` and `os.execute` raise errors, so use `rex.exec(argv, {cwd, env, timeout})` instead. It returns `{ok, code, stdout, stderr}`. `rex.exec.start(argv, {detach=true})` starts a command and returns without waiting.
- **What works where:**
  - `rex.on`, `rex.every` and `rex.after` work only in scripts run with `rex do`, not in init.lua.
  - `rex.ui.input` and `rex.ui.pick` work only inside an action's `run`.
  - `rex.session.*` calls fail while the file loads.
- **Settings the Mac app keeps** (font, theme, notifications and so on) are client actions, set with `rex -C <client> do client.setting.<path> value=...`. `rex client ls` lists clients, and the app's KIND is `app`. **Tested.**

## CLI
| Task | Command |
| --- | --- |
| New session | `rex new LABEL --cwd DIR -- CMD...` |
| New tab | `rex window new -s SESSION LABEL -- CMD...` |
| Split | `rex split -s S --split right\|left\|above\|below --ratio PCT --label L -- CMD` |
| List sessions | `rex ls --json` → `{sessions:[{session_id,label}]}` **(tested)** |
| List blocks | `rex block ls -s S --json` → `{blocks:[{block_id,label,flavor,placement,window_id}]}` **(tested)** |
| Session layout | `rex window ls -s S --json` → `{windows:[{window_id,label,focused_block_id,layers:[...]}]}` **(tested)** |
| Foreground process | `rex block call -b BLOCK process` → `{foreground:{name,argv0,cwd,pid}, child:{...}}` **(tested)** |
| Program status | `rex block call -b BLOCK program_status` → `{records:[...]}` **(tested)** |
| Title | `rex block call -b BLOCK title` → `{title}` |
| Events | `rex events -s S --json` (one JSON object per line). Events include `terminal.program_status_changed` (`id`, `record`, `reason`). |
| Focus | `rex focus ...`; switching sessions in the app: `rex -C <client> do session.switch` (opens a picker) |

## Terminal capabilities (tested inside a Rex pane)
- **Kitty graphics.** The query `ESC_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA ESC\` gets the reply `ESC_Gi=31;OK ESC\`.
- **OSC 7501.** The query `ESC]7501;? ESC\` gets the reply `states=idle,working,done,blocked,error:kinds=permission,question,auth`.
- **OSC 7501 report format:** `ESC ] 7501 ; state=S:kind=K:app=A:msg=<base64> ESC \`. `working` and `blocked` clear when the process exits or the next prompt appears. `done` and `error` stay until the user sees them.

## Claude Code
- `rex skill setup --agent claude` installs `~/.claude/skills/rex` and a SessionStart hook in `~/.claude/settings.json`. The hook tells the agent its session and terminal, and reports the session for resume. **It does not report working, blocked or done.** This repo's `hooks/claude-status.sh` does that by writing OSC 7501 to the agent's terminal.
- Inside Rex every program has `REX_BLOCK` (its block id) in its environment.
