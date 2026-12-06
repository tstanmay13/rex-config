#!/usr/bin/env node
// job-board.js — full-screen ANSI TUI for the orchestrate job board.
// Run: node tui/job-board.js
// Keys: j/k or arrows to move, Enter to focus the Rex session, o to open PR, q to quit.
// No npm dependencies. Redraws on fs.watch, 60s timer, SIGWINCH.

import { readdir, stat, readFile } from "node:fs/promises";
import { watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { buildRunView, forYouByRun, computeFlags, unitLabel, ago, short } from "./board-model.js";
import { shared, setShared } from "./lib/host.js";
import { newItems, notice } from "./lib/forYou.js";

// ---------- Catppuccin Mocha-ish palette ----------
const C = {
  bg:       "\x1b[48;2;30;30;46m",
  fg:       "\x1b[38;2;205;214;244m",
  dim:      "\x1b[38;2;108;112;134m",
  muted:    "\x1b[38;2;147;153;178m",
  surface:  "\x1b[48;2;36;39;58m",
  accent:   "\x1b[38;2;137;180;250m",
  green:    "\x1b[38;2;166;227;161m",
  red:      "\x1b[38;2;243;139;168m",
  yellow:   "\x1b[38;2;249;226;175m",
  peach:    "\x1b[38;2;250;179;135m",
  bold:     "\x1b[1m",
  reset:    "\x1b[0m",
  inv:      "\x1b[7m",
};

const WORD_COLOR = {
  "needs-you": C.red, ready: C.green, working: C.fg, waiting: C.muted,
  paused: C.dim, merged: C.dim, dropped: C.dim,
};

// ---------- runs root dirs ----------
const ROOTS = () => {
  if (process.env.REX_CONFIG_RUNS) return process.env.REX_CONFIG_RUNS.split(":");
  return [
    join(homedir(), ".config/agent-orchestrate/runs"),
    join(homedir(), ".claude/orchestrate/runs"),
  ];
};

// ---------- list runs ----------
async function listRuns() {
  const runs = [];
  for (const root of ROOTS()) {
    let entries;
    try { entries = await readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const p = join(root, e.name, "state.md");
      try {
        const s = await stat(p);
        const text = await readFile(p, "utf8");
        runs.push({ run: e.name, path: p, mtime: s.mtimeMs / 1000, text });
      } catch { /* no state.md */ }
    }
  }
  return runs.sort((a, b) => b.mtime - a.mtime);
}

// ---------- shell helper ----------
function sh(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => {
      resolve(err ? "" : String(stdout).trim());
    });
  });
}

// ---------- rendering ----------

function render(state) {
  const { cols } = state;
  const runs = state.runs;
  const sel = state.selected;

  const lines = [];
  const push = (s) => lines.push(s);

  // Header
  push(`${C.bg}${C.bold}${C.accent} ORCHESTRATE JOB BOARD ${C.reset}${C.bg}${C.dim} ${runs.length} run${runs.length !== 1 ? "s" : ""}${C.reset}`);
  push("");

  // For-you items
  const byRun = state.byRun;
  const fyItems = Object.values(byRun).flat().sort((a, b) => (a.word === "ready" ? 0 : 1) - (b.word === "ready" ? 0 : 1));
  if (fyItems.length) {
    push(`${C.bold}${C.yellow} FOR YOU (${fyItems.length})${C.reset}`);
    for (const item of fyItems.slice(0, 6)) {
      const wc = item.word === "ready" ? C.green : C.red;
      const label = item.word === "ready" ? "ready" : "needs you";
      const runShort = short(item.run.replace(/^\d{4}-\d{2}-\d{2}-/, ""), 18);
      const pr = item.pr ? ` ${C.accent}#${item.pr}${C.reset}` : "";
      const ask = item.ask ? ` ${C.muted}${short(item.ask, cols - 40)}${C.reset}` : "";
      push(`  ${wc}${label.padEnd(10)}${C.reset} ${C.dim}${runShort.padEnd(20)}${C.reset}${pr}${ask}`);
    }
    if (fyItems.length > 6) push(`  ${C.dim}+${fyItems.length - 6} more${C.reset}`);
    push("");
  } else {
    push(`${C.dim} FOR YOU -- nothing right now${C.reset}`);
    push("");
  }

  // Runs and their rows
  let idx = 0;
  for (const r of runs.slice(0, 8)) {
    const view = buildRunView(r);
    const runSlug = short(r.run.replace(/^\d{4}-\d{2}-\d{2}-/, ""), 24);
    const live = view.rows.filter((row) => row.rank < 5);
    const done = view.rows.filter((row) => row.rank >= 5);
    const closedTag = view.closed ? ` ${C.dim}(closed)${C.reset}` : "";
    const timeAgo = ago(r.mtime);

    push(`${C.bold}${C.peach} ${runSlug.toUpperCase()}${C.reset}${closedTag} ${C.dim}${timeAgo} -- ${live.length} open, ${done.length} done${C.reset}`);

    // Group rows
    const groups = {};
    for (const row of live) {
      const g = row.group;
      if (!groups[g]) groups[g] = [];
      groups[g].push(row);
    }

    const groupOrder = ["merge", "fix", "verify", "ai-review", "self-check", "build", "working", "waiting", "other"];
    for (const g of groupOrder) {
      const items = groups[g];
      if (!items) continue;
      for (const row of items) {
        const isSel = idx === sel;
        const prefix = isSel ? `${C.inv}${C.accent}>` : " ";
        const wc = WORD_COLOR[row.word] ?? C.fg;
        const wordStr = row.word.padEnd(10);
        const tagStr = row.tag ? `${C.muted}${row.tag.padEnd(4)}${C.reset}` : "    ";
        const nameStr = short(row.name || row.unit || "", Math.max(20, cols - 55));
        const pr = row.pr ? `${C.accent}#${row.pr}${C.reset}` : "";
        const stageStr = row.stage ? `${C.dim}${row.stage}${C.reset}` : "";
        const rest = row.rest ? ` ${C.dim}${short(row.rest, 40)}${C.reset}` : "";
        push(`${prefix} ${wc}${wordStr}${C.reset} ${tagStr} ${nameStr.padEnd(Math.max(20, cols - 55))} ${pr.padEnd(14)} ${stageStr}${rest}${isSel ? C.reset : ""}`);
        // Store metadata on the index for Enter/o actions
        state.rowData[idx] = row;
        idx++;
      }
    }

    if (done.length) {
      push(`  ${C.dim}${done.length} merged/closed${C.reset}`);
    }

    // Workers summary
    const working = view.workers.filter((w) => {
      const ww = String(w.status ?? "").trim().toLowerCase();
      return ww.startsWith("working");
    });
    if (view.workers.length) {
      push(`  ${C.dim}${working.length}/${view.workers.length} workers active${C.reset}`);
    }

    push("");
  }

  // Footer
  push(`${C.dim} j/k:move  Enter:focus session  o:open PR  q:quit${C.reset}`);

  state.totalRows = idx;
  return lines;
}

// ---------- draw to terminal ----------
function draw(state) {
  const termRows = process.stdout.rows || 24;
  state.cols = process.stdout.columns || 80;
  state.rowData = {};
  const lines = render(state);

  let out = "\x1b[2J\x1b[H"; // clear + home
  for (let i = 0; i < Math.min(lines.length, termRows); i++) {
    out += lines[i] + "\x1b[K\n";
  }
  process.stdout.write(out);
}

// ---------- Rex integration ----------
async function focusSession(runName) {
  // Find the Rex session whose label matches or starts with the run name
  const json = await sh("rex", ["ls", "--json"]);
  if (!json) return;
  let data;
  try { data = JSON.parse(json); } catch { return; }
  const sessions = data.sessions ?? [];
  // Try exact match, then prefix match, then slug match
  const slug = runName.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const match = sessions.find((s) => s.label === runName)
    ?? sessions.find((s) => s.label.startsWith(runName))
    ?? sessions.find((s) => s.label.includes(slug));
  if (match) {
    // rex focus takes a label within a session context; to switch sessions
    // use rex -C <client> do session.switch but that opens a picker.
    // The simplest is to focus the session's label
    await sh("rex", ["focus", "-s", match.session_id, match.label]);
  }
}

function openPR(prNumber) {
  if (!prNumber) return;
  // We don't have the full URL, so try `gh pr view --web`
  execFile("gh", ["pr", "view", prNumber, "--web"], { timeout: 10_000 }, () => {});
}

// ---------- publish flags ----------
function publishFlags(byRun) {
  const flags = computeFlags(byRun);
  const existing = shared("orchestrate.flags") ?? {};
  if (JSON.stringify(flags) !== JSON.stringify(existing)) {
    setShared("orchestrate.flags", flags);
  }
}

// ---------- main ----------
async function main() {
  const state = {
    runs: [],
    byRun: {},
    selected: 0,
    totalRows: 0,
    cols: process.stdout.columns || 80,
    rowData: {},
  };

  async function reload() {
    state.runs = await listRuns();
    state.byRun = forYouByRun(state.runs);
    publishFlags(state.byRun);

    // Notify on new for-you items
    const SEEN = "job-panel.forYou.seen";
    const { fresh, next } = newItems(shared(SEEN), state.byRun);
    setShared(SEEN, next);
    for (const [name, items] of Object.entries(fresh)) {
      const slug = name.replace(/^\d{4}-\d{2}-\d{2}-/, "");
      const { title, body } = notice(slug, items);
      execFile("osascript", ["-e",
        'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run',
        "--", title, body], () => {});
    }

    draw(state);
  }

  await reload();

  // Set up watchers
  const watchers = [];
  for (const root of ROOTS()) {
    try {
      watchers.push(watch(root, { recursive: true }, () => {
        clearTimeout(state._debounce);
        state._debounce = setTimeout(reload, 500);
      }));
    } catch { /* dir may not exist */ }
  }

  // 60s timer
  const timer = setInterval(reload, 60_000);

  // SIGWINCH
  process.on("SIGWINCH", () => draw(state));

  // Keyboard input
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", async (buf) => {
      const key = buf.toString();
      if (key === "q" || key === "\x03") { // q or Ctrl-C
        cleanup();
        process.exit(0);
      }
      if (key === "j" || key === "\x1b[B") { // down
        state.selected = Math.min(state.selected + 1, state.totalRows - 1);
        draw(state);
      }
      if (key === "k" || key === "\x1b[A") { // up
        state.selected = Math.max(state.selected - 1, 0);
        draw(state);
      }
      if (key === "\r" || key === "\n") { // Enter: focus session
        const row = state.rowData[state.selected];
        if (row) {
          // Find which run this row belongs to by checking run views
          for (const r of state.runs) {
            const view = buildRunView(r);
            if (view.rows.some((vr) => vr.unit === row.unit && vr.pr === row.pr)) {
              await focusSession(r.run);
              break;
            }
          }
        }
      }
      if (key === "o") { // open PR
        const row = state.rowData[state.selected];
        if (row?.pr) openPR(row.pr);
      }
    });
  }

  function cleanup() {
    clearInterval(timer);
    for (const w of watchers) w.close();
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write("\x1b[?25h\x1b[0m"); // show cursor, reset
  }

  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
  process.on("SIGINT", () => { cleanup(); process.exit(0); });

  // Hide cursor
  process.stdout.write("\x1b[?25l");
}

main().catch((e) => { console.error(e); process.exit(1); });
