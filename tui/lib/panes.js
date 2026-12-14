// What is running in a Rex pane, from Rex itself (`rex block call … process`), so a check looks at
// the pane it means and not at whatever matches a pattern anywhere on the machine.
import { existsSync } from "node:fs";
import { exec } from "./host.js";

// { child: { pid, argv0, path }, foreground: { … } } or null when the pane or Rex can't be reached.
export async function paneProcess(session, block) {
  const r = await exec("rex", ["block", "call", "-s", session, "-b", block, "process"], { timeout: 10_000 });
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// Whether the pane's own program is the loop that runs `script` (tui/pad.js, tui/alert-watch.js).
// The loop restarts the script when it exits, so a live loop is a live pane. After a reboot Rex
// restores the pane as a plain shell, and this is false.
export async function paneRunsScript(session, block, script) {
  const pid = (await paneProcess(session, block))?.child?.pid;
  if (!pid) return false;
  const r = await exec("ps", ["-o", "args=", "-p", String(pid)]);
  return r.code === 0 && r.stdout.includes(script);
}

// Whether Claude Code runs in the pane: its foreground program, or a parent of it (while Claude
// runs a command, that command can be the foreground). Claude's argv0 is "claude"; the binary
// lives under ~/.local/share/claude/versions/.
const claudeProc = (x) => x?.argv0 === "claude" || /\/claude\/versions\//.test(x?.path ?? "");
export const isClaude = (p) => !!p && [p.foreground, ...(p.ancestors ?? [])].some(claudeProc);

// The node to start looped scripts with. process.execPath is inside one Homebrew version's Cellar
// folder, which disappears when Homebrew upgrades node, and the loop then fails forever.
export function nodeBin() {
  if (process.env.REX_CONFIG_NODE) return process.env.REX_CONFIG_NODE;
  for (const p of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) if (existsSync(p)) return p;
  return process.execPath;
}
