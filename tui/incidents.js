#!/usr/bin/env node
// incidents.js: build the "incidents" session, or repair it and print its id. One tab:
//   monitor (a Claude Code session using the incident-monitor skill) | watch (tui/alert-watch.js)
// It stays off home: the monitor writes what needs the human to its state.md, which the pad shows.
// Needs ~/.config/rex-config/incidents.json (see tui/alert-watch.js); without it, does nothing.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { exec } from "./lib/host.js";
import { paneRunsScript, nodeBin, paneProcess, isClaude } from "./lib/panes.js";

const LABEL = process.env.REX_INCIDENTS_SESSION || "incidents";
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const cfgPath = join(homedir(), ".config", "rex-config", "incidents.json");
if (!existsSync(cfgPath)) { console.error(`no ${cfgPath}; nothing to build`); process.exit(0); }
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
const CWD = cfg.cwd || homedir();
const BRIEF = "You are the incident monitor. Load the incident-monitor skill and follow it.";

async function rex(...args) {
  const r = await exec("rex", args, { timeout: 30_000 });
  if (r.code !== 0) throw new Error(`rex ${args.slice(0, 3).join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : r.stdout;
}
const watchCmd = ["/bin/sh", "-c", 'while :; do "$0" "$1"; sleep 5; done', nodeBin(), `${REPO}/tui/alert-watch.js`];

let S = (await rex("ls", "--json")).sessions?.find((s) => s.label === LABEL)?.session_id;
if (!S) {
  const made = await rex("new", LABEL, "--cwd", CWD, "--json", "--", "claude", BRIEF);
  S = made.session_id;
  await rex("block", "rename", "-s", S, made.initial_windows[0].block_ids[0], "monitor");
}
const blocks = (await rex("block", "ls", "-s", S, "--json")).blocks ?? [];
let monitor = blocks.find((b) => b.label === "monitor")?.block_id;
let watch = blocks.find((b) => b.label === "watch")?.block_id;
// After a reboot Rex restores the pane but not the program in it.
if (watch && !(await paneRunsScript(S, watch, `${REPO}/tui/alert-watch.js`))) {
  await rex("block", "close", "-s", S, watch).catch(() => {});
  watch = null;
}
// The same for the monitor: a pane with no Claude Code in it would get alerts typed in as commands.
if (monitor && !isClaude(await paneProcess(S, monitor))) {
  await rex("block", "close", "-s", S, monitor).catch(() => {});
  monitor = null;
}
if (!monitor && watch) {
  const m = await rex("split", "-s", S, "-b", watch, "--split", "left", "--ratio", "70", "--label", "monitor", "--focus=false", "--cwd", CWD, "--json", "--", "claude", BRIEF);
  monitor = m.block_id ?? m.block_ids?.[0];
}
if (!watch && monitor) {
  await rex("split", "-s", S, "-b", monitor, "--split", "right", "--ratio", "30", "--label", "watch", "--focus=false", "--shell=none", "--cwd", REPO, "--", ...watchCmd);
}
// The run folder the pad reads: create it once, and keep its Rex session line pointing here.
const runDir = join(homedir(), ".config", "agent-orchestrate", "runs", "incident-monitor");
const statePath = join(runDir, "state.md");
const rexLine = `**Rex session:** ${LABEL} (${S}) · lead ${monitor}`;
mkdirSync(runDir, { recursive: true });
if (!existsSync(statePath)) {
  writeFileSync(statePath, `# State\n\n${rexLine}\n**Last alert:** none yet\n\n## For you\n\n## Asked by you\n\n## Waiting on others\n\n## Incidents\n\n## Noisy monitors\n\n## Units\n\n## Workers\n`);
} else {
  const text = readFileSync(statePath, "utf8");
  const next = /^\*\*Rex session:\*\*.*$/m.test(text) ? text.replace(/^\*\*Rex session:\*\*.*$/m, rexLine) : text.replace(/^# State\n/, `# State\n\n${rexLine}\n`);
  if (next !== text) writeFileSync(statePath, next);
}
console.log(S);
