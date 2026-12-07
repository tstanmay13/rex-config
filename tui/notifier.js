#!/usr/bin/env node
// notifier.js — headless watcher that posts macOS notifications for new For-you items.
// Same watching as job-board.js; same de-duplication via shared "job-panel.forYou.seen".
// Usage: node tui/notifier.js [--once]
//   --once: one pass, then exit (for tests / cron).

import { readdir, stat, readFile } from "node:fs/promises";
import { watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { forYouByRun, computeFlags } from "./board-model.js";
import { shared, setShared } from "./lib/host.js";
import { newItems, notice } from "./lib/forYou.js";
import { publish } from "./orchestrators.js";


const SEEN = "job-panel.forYou.seen";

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

// ---------- notify via osascript ----------
function macNotify(title, body) {
  // Pass text as argv to osascript's `on run argv` to avoid shell escaping issues.
  return new Promise((resolve) => {
    execFile("osascript", [
      "-e", "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run",
      "--", title, body,
    ], { timeout: 10_000 }, (err) => resolve(!err));
  });
}

// ---------- one pass ----------
async function pass() {
  const runs = await listRuns();
  const byRun = forYouByRun(runs);

  // Publish flags
  const flags = computeFlags(byRun);
  const existing = shared("orchestrate.flags") ?? {};
  if (JSON.stringify(flags) !== JSON.stringify(existing)) {
    setShared("orchestrate.flags", flags);
  }
  // Show each run's pill on its orchestrator pane in Rex (Activity sidebar, tab badge).
  await publish(flags).catch((e) => console.error("orchestrators:", e.message));

  // Check for new items
  const seen = shared(SEEN);
  const { fresh, next } = newItems(seen, byRun);
  setShared(SEEN, next);

  let notified = 0;
  for (const [name, items] of Object.entries(fresh)) {
    const slug = name.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    const { title, body } = notice(slug, items);
    await macNotify(title, body);
    notified++;
  }
  return notified;
}

// ---------- main ----------
async function main() {
  const once = process.argv.includes("--once");

  const count = await pass();
  if (once) {
    console.log(`notifier: ${count} notification(s) posted`);
    process.exit(0);
  }

  // Watch mode: fs.watch + 60s timer
  const watchers = [];
  for (const root of ROOTS()) {
    try {
      watchers.push(watch(root, { recursive: true }, () => {
        clearTimeout(debounce);
        debounce = setTimeout(pass, 1000);
      }));
    } catch { /* dir may not exist */ }
  }

  let debounce;
  const timer = setInterval(pass, 60_000);

  const cleanup = () => {
    clearInterval(timer);
    for (const w of watchers) w.close();
  };
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
  process.on("SIGINT", () => { cleanup(); process.exit(0); });
}

main().catch((e) => { console.error(e); process.exit(1); });
