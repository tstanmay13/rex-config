#!/usr/bin/env node
// home.js: build the home session, or print its id if it exists. One window, three columns:
//   daily (a Claude Code session using the daily skill, 40%) | pad (tui/pad.js, 30%) |
//   the board in overview mode (never moves panes) over pulse (30%)
// Leads stay in their own run sessions; Rex's sidebar shows which ones are waiting.
//   node tui/home.js [--cwd DIR]   DIR is where daily starts; remembered for next time (default ~)
import { homedir } from "node:os";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { exec, stateHome } from "./lib/host.js";
import { api } from "./rex-moves.js";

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
const looped = (script) => ["/bin/sh", "-c", 'while :; do "$0" "$1"; sleep 2; done', NODE, `${REPO}/tui/${script}`];

// The board column: the board (overview mode: never moves panes) over pulse, right of the pad.
async function boardColumn(S, pad) {
  const b = await rex("split", "-s", S, "-b", pad, "--split", "right", "--ratio", "50", "--label", "board", "--focus=false", "--shell=none", "--cwd", REPO,
    "--env", "REX_BOARD_MODE=overview", "--env", `REX_WORKSTATION_SESSION=${HOME_LABEL}`, "--json", "--", ...looped("workstation.js"));
  const board = b.block_id ?? b.block_ids?.[0];
  await rex("split", "-s", S, "-b", board, "--split", "below", "--ratio", "45", "--label", "pulse", "--focus=false", "--shell=none", "--cwd", REPO, "--", ...looped("pulse.js"));
}

const existing = (await rex("ls", "--json")).sessions?.find((s) => s.label === HOME_LABEL);
if (existing) {
  // A home from before the board moved in beside the pad: close its overview tab, add the column.
  const S = existing.session_id;
  const blocks = (await rex("block", "ls", "-s", S, "--json")).blocks ?? [];
  const pad = blocks.find((b) => b.label === "pad");
  const board = blocks.find((b) => b.label === "board");
  const daily = blocks.find((b) => b.label === "daily");
  if (!pad && daily && board) {
    // The pad's pane closed: split it off daily again, then put the columns back to 40/30/30.
    const p = await rex("split", "-s", S, "-b", daily.block_id, "--split", "right", "--ratio", "43", "--label", "pad", "--focus=false", "--shell=none", "--cwd", REPO, "--json", "--", ...looped("pad.js"));
    const padId = p.block_id ?? p.block_ids?.[0];
    await api("session.resize_pane", { before_block_id: padId, after_block_id: board.block_id, direction: "horizontal", ratio: 0.7 }, S).catch(() => {});
    await api("session.resize_pane", { before_block_id: daily.block_id, after_block_id: padId, direction: "horizontal", ratio: 0.57 }, S).catch(() => {});
  } else if (pad && board && board.window_id !== pad.window_id) {
    await rex("window", "close", "-s", S, board.window_id);
    await boardColumn(S, pad.block_id);
  }
  console.log(S);
  process.exit(0);
}

const made = await rex("new", HOME_LABEL, "--cwd", CWD, "--json", "--", "claude",
  "You are daily. Load the daily skill and follow it.");
const S = made.session_id;
const win = made.initial_windows[0];
const daily = win.block_ids[0];
await rex("window", "rename", "-s", S, win.window_id, "home");
await rex("block", "rename", "-s", S, daily, "daily");
const p = await rex("split", "-s", S, "-b", daily, "--split", "right", "--ratio", "60", "--label", "pad", "--focus=false", "--shell=none", "--cwd", REPO, "--json", "--", ...looped("pad.js"));
await boardColumn(S, p.block_id ?? p.block_ids?.[0]);
await rex("focus", "-s", S, daily).catch(() => {});
console.log(S);
