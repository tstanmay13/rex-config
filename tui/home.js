#!/usr/bin/env node
// home.js: build the home session, or print its id if it exists.
//   window "home":     daily (a Claude Code session using the daily skill) | pad (tui/pad.js, 40%)
//   window "overview": the board in overview mode (never moves panes) over pulse
// Leads stay in their own run sessions; Rex's sidebar shows which ones are waiting.
//   node tui/home.js [--cwd DIR]   DIR is where daily starts; remembered for next time (default ~)
import { homedir } from "node:os";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { exec, stateHome } from "./lib/host.js";

const HOME_LABEL = process.env.REX_HOME_SESSION || "home";
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const NODE = process.execPath;
const at = process.argv.indexOf("--cwd");
// Where daily (and scratch questions asked from a key) start: --cwd once, remembered after.
const saved = (() => { try { return JSON.parse(readFileSync(join(stateHome(), "home.json"), "utf8")).cwd; } catch { return null; } })();
const CWD = at > 0 ? process.argv[at + 1] : saved || homedir();
if (at > 0) { mkdirSync(stateHome(), { recursive: true }); writeFileSync(join(stateHome(), "home.json"), JSON.stringify({ cwd: CWD })); }

async function rex(...args) {
  const r = await exec("rex", args, { timeout: 30_000 });
  if (r.code !== 0) throw new Error(`rex ${args.slice(0, 3).join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : r.stdout;
}
// A pane that restarts its script if it crashes; q quits it for good.
const looped = (script) => ["/bin/sh", "-c", 'until "$0" "$1"; do sleep 2; done', NODE, `${REPO}/tui/${script}`];

const existing = (await rex("ls", "--json")).sessions?.find((s) => s.label === HOME_LABEL);
if (existing) { console.log(existing.session_id); process.exit(0); }

const made = await rex("new", HOME_LABEL, "--cwd", CWD, "--json", "--", "claude",
  "You are daily. Load the daily skill and follow it.");
const S = made.session_id;
const win = made.initial_windows[0];
const daily = win.block_ids[0];
await rex("window", "rename", "-s", S, win.window_id, "home");
await rex("block", "rename", "-s", S, daily, "daily");
await rex("split", "-s", S, "-b", daily, "--split", "right", "--ratio", "40", "--label", "pad", "--focus=false", "--shell=none", "--cwd", REPO, "--", ...looped("pad.js"));

const ov = await rex("window", "new", "-s", S, "overview", "--focus=false", "--json", "--shell=none", "--cwd", REPO,
  "--env", "REX_BOARD_MODE=overview", "--env", `REX_WORKSTATION_SESSION=${HOME_LABEL}`, "--", ...looped("workstation.js"));
const board = ov.block_ids[0];
await rex("block", "rename", "-s", S, board, "board");
await rex("split", "-s", S, "-b", board, "--split", "below", "--ratio", "45", "--label", "pulse", "--focus=false", "--shell=none", "--cwd", REPO, "--", ...looped("pulse.js"));
await rex("focus", "-s", S, daily).catch(() => {});
console.log(S);
