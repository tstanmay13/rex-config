// runs.js: the orchestrate run folders and their state.md, newest first. Shared by the
// notifier and the workstation.
import { readdir, stat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// ---------- runs root dirs ----------
export const ROOTS = () => {
  if (process.env.REX_CONFIG_RUNS) return process.env.REX_CONFIG_RUNS.split(":");
  return [
    join(homedir(), ".config/agent-orchestrate/runs"),
    join(homedir(), ".claude/orchestrate/runs"),
  ];
};

// ---------- list runs ----------
export async function listRuns() {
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
