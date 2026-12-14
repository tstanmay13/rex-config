// The small part of Herdr's mod API that the copied modules use (exec, home, appHome,
// readTextFile, shared, setShared), implemented on Node. The copied logic stays unchanged,
// so it can be diffed against herdr-config's mods.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";

export const home = () => homedir();
// orchestrate's run folders: REX_CONFIG_RUNS (colon-separated, for tests) when set, else
// <ORCHESTRATE_HOME or ~/.config/agent-orchestrate>/runs, then the legacy ~/.claude/orchestrate/runs.
export const runRoots = () => {
  if (process.env.REX_CONFIG_RUNS) return process.env.REX_CONFIG_RUNS.split(":");
  return [join(process.env.ORCHESTRATE_HOME || join(homedir(), ".config/agent-orchestrate"), "runs"), join(homedir(), ".claude/orchestrate/runs")];
};

// Scripts started by the Rex server (its actions) inherit launchd's short PATH, without Homebrew
// or ~/.local/bin, so "rex", "gh" and "claude" weren't found there. Add those folders once.
{
  const have = (process.env.PATH ?? "").split(":");
  const add = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin")].filter((d) => !have.includes(d));
  if (add.length) process.env.PATH = [...have.filter(Boolean), ...add].join(":");
}

// Where data lives. Overridable for tests.
export const appHome = () =>
  process.env.REX_CONFIG_DATA ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "rex-config");

// Where runtime state lives: the desk's parked panes, worktree logs.
export const stateHome = () =>
  process.env.REX_CONFIG_STATE ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "rex-config");

export const readTextFile = (path) => readFile(path, "utf8");

// Resolves to { code, stdout, stderr } like Herdr's exec; a missing program is code 127.
export const exec = (cmd, args = [], opts = {}) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd, maxBuffer: 64 << 20, timeout: opts.timeout ?? 120_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 127) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

// Shared state: one JSON file, read fresh on every call so separate processes see each
// other's writes. Writes go through a rename.
const sharedPath = () => join(appHome(), "shared.json");
const readAll = () => {
  try { return JSON.parse(readFileSync(sharedPath(), "utf8")); } catch { return {}; }
};
export const shared = (key) => readAll()[key];
export function setShared(key, value) {
  const all = readAll();
  all[key] = value;
  const p = sharedPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.tmp`, JSON.stringify(all));
  renameSync(`${p}.tmp`, p);
}
