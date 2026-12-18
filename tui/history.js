#!/usr/bin/env node
// history.js: Cmd-Shift-A. A "history" tab in the home session with AgentsView
// (https://www.agentsview.io), a local, searchable archive of every Claude Code and Codex session,
// open in a terminal browser. It is there when you want it and out of the way otherwise:
// pressing the key on the history tab goes back to daily and the pad.
//   node tui/history.js   prints the home session's id; the key then selects it
// It starts AgentsView's background server when it isn't running, with its usage reporting off
// (AGENTSVIEW_TELEMETRY_ENABLED=0, DO_NOT_TRACK=1). Needs `agentsview` and `terminal-browser`.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { exec } from "./lib/host.js";
import { paneProcess } from "./lib/panes.js";

const HOME_LABEL = process.env.REX_HOME_SESSION || "home";
const PORT = process.env.AGENTSVIEW_PORT || "8080";
const ADDR = `http://127.0.0.1:${PORT}`;
const QUIET = { AGENTSVIEW_TELEMETRY_ENABLED: "0", DO_NOT_TRACK: "1" };

// Rex runs actions with a short PATH, so look in the usual install folders too.
function bin(name) {
  const dirs = [...(process.env.PATH ?? "").split(":"), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return dirs.filter(Boolean).map((d) => join(d, name)).find((p) => existsSync(p)) ?? null;
}
const die = (msg) => { console.error(msg); process.exit(1); };

async function rex(...args) {
  const r = await exec("rex", args, { timeout: 30_000 });
  if (r.code !== 0) throw new Error(`rex ${args.slice(0, 3).join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : r.stdout;
}

const agentsview = bin("agentsview"), browser = bin("terminal-browser");
if (!agentsview) die("agentsview isn't installed: uv tool install agentsview (or brew install --cask agentsview)");
if (!browser) die("terminal-browser isn't installed");

// The server, started if it isn't running (after a reboot it isn't).
const env = { ...process.env, ...QUIET };
if ((await exec(agentsview, ["daemon", "status"], { env, timeout: 20_000 })).code !== 0) {
  const r = await exec(agentsview, ["daemon", "start"], { env, timeout: 60_000 });
  if (r.code !== 0) die(`agentsview didn't start: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
}

let home = (await rex("ls", "--json")).sessions?.find((s) => s.label === HOME_LABEL)?.session_id;
if (!home) {
  const r = await exec(process.execPath, [new URL("./home.js", import.meta.url).pathname], { timeout: 60_000 });
  home = r.stdout.trim().split("\n").pop();
  if (r.code !== 0 || !home) die(`couldn't build the home session: ${r.stderr.trim()}`);
}

const wins = await rex("window", "ls", "-s", home, "--json");
const tab = (label) => wins.windows?.find((w) => w.label === label);
const history = tab("history");

// On the history tab already: go back to the home tab.
if (history && wins.active_window_id === history.window_id && tab(HOME_LABEL)) {
  await rex("window", "focus", "-s", home, tab(HOME_LABEL).window_id);
  console.log(home);
  process.exit(0);
}

// The tab exists and its pane still runs the browser: show it. After a reboot Rex brings the pane
// back as a plain shell, so a pane without terminal-browser in it is closed and opened again.
if (history) {
  const block = history.focused_block_id;
  const p = block && await paneProcess(home, block);
  const runs = p && [p.child, p.foreground].some((x) => /terminal-browser/.test(`${x?.path ?? ""} ${x?.argv0 ?? ""}`));
  if (runs) {
    await rex("window", "focus", "-s", home, history.window_id);
    console.log(home);
    process.exit(0);
  }
  await rex("window", "close", "-s", home, history.window_id).catch(() => {});
}
await rex("window", "new", "-s", home, "history", "--cwd", homedir(), "--", browser, "open", ADDR);
console.log(home);
