#!/usr/bin/env node
// home.js: build the home session, or repair it and print its id. One tab:
//   daily (a Claude Code session using the daily skill) | the pad (tui/pad.js) over scratch
//   (a plain Claude Code session for random questions, kept out of daily's context)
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
// Where daily and scratch start: --cwd once, remembered after.
const saved = (() => { try { return JSON.parse(readFileSync(join(stateHome(), "home.json"), "utf8")).cwd; } catch { return null; } })();
const CWD = at > 0 ? process.argv[at + 1] : saved || homedir();
if (at > 0) { mkdirSync(stateHome(), { recursive: true }); writeFileSync(join(stateHome(), "home.json"), JSON.stringify({ cwd: CWD })); }

async function rex(...args) {
  const r = await exec("rex", args, { timeout: 30_000 });
  if (r.code !== 0) throw new Error(`rex ${args.slice(0, 3).join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : r.stdout;
}
// A pane that restarts its script whenever it exits.
const looped = (script) => ["/bin/sh", "-c", 'while :; do "$0" "$1"; sleep 2; done', NODE, `${REPO}/tui/${script}`];

const pane = (S, anchor, split, ratio, label, script) =>
  rex("split", "-s", S, "-b", anchor, "--split", split, "--ratio", String(ratio), "--label", label, "--focus=false", "--shell=none", "--cwd", REPO, "--json", "--", ...looped(script))
    .then((r) => r.block_id ?? r.block_ids?.[0]);

// Whether a looped script's node process is running. After a reboot Rex restores the panes but
// not the programs in them: the pad's pane comes back as a plain shell.
async function running(script) {
  const r = await exec("pgrep", ["-f", `${REPO}/tui/${script}$`]);
  return r.code === 0 && r.stdout.trim() !== "";
}

// Put back whatever is missing or dead: the pad right of daily, scratch under the pad. Also repairs
// the incidents session (tui/incidents.js), so one Cmd-Shift-H after a reboot restarts everything. The board and pulse
// (an older home) close: the pad covers them.
async function repair(S) {
  const blocks = (await rex("block", "ls", "-s", S, "--json")).blocks ?? [];
  const find = (l) => blocks.find((b) => b.label === l)?.block_id;
  for (const old of ["board", "pulse"]) if (find(old)) await rex("block", "close", "-s", S, find(old)).catch(() => {});
  const daily = find("daily");
  if (!daily) return;
  let pad = find("pad");
  if (pad && !(await running("pad.js"))) { await rex("block", "close", "-s", S, pad).catch(() => {}); pad = null; }
  if (!pad) pad = find("scratch") ? await pane(S, find("scratch"), "above", 50, "pad", "pad.js") : await pane(S, daily, "right", 50, "pad", "pad.js");
  if (!find("scratch")) await rex("split", "-s", S, "-b", pad, "--split", "below", "--ratio", "50", "--label", "scratch", "--focus=false", "--cwd", CWD, "--", "claude");
  await api("session.resize_pane", { before_block_id: daily, after_block_id: pad, direction: "horizontal", ratio: 0.5 }, S).catch(() => {});
  await exec(NODE, [`${REPO}/tui/incidents.js`], { timeout: 60_000 });
}

const existing = (await rex("ls", "--json")).sessions?.find((s) => s.label === HOME_LABEL);
if (existing) {
  await repair(existing.session_id);
  console.log(existing.session_id);
  process.exit(0);
}

const made = await rex("new", HOME_LABEL, "--cwd", CWD, "--json", "--", "claude",
  "You are daily. Load the daily skill and follow it.");
const S = made.session_id;
const win = made.initial_windows[0];
const daily = win.block_ids[0];
await rex("window", "rename", "-s", S, win.window_id, "home");
await rex("block", "rename", "-s", S, daily, "daily");
await repair(S);
await rex("focus", "-s", S, daily).catch(() => {});
console.log(S);
