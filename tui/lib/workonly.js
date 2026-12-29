// workonly.js: which runs belong to another GitHub org than the one the pad is for ("org" in
// settings.json), such as a personal site next to work. The pad and the sweep leave those out.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "./host.js";
import { tables } from "./state.js";
import { settingsOrg } from "./workstreams.js";

export function readOrg() {
  try { return settingsOrg(readFileSync(join(homedir(), ".config/rex-config/settings.json"), "utf8")); } catch { return null; }
}

// "owner/name" of a folder's origin remote on GitHub, or null.
export async function originOf(dir) {
  const r = await exec("git", ["-C", dir, "remote", "get-url", "origin"]);
  return (r.code === 0 && /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(r.stdout)?.[1]) || null;
}

// True only when the run's PR links and worktrees name repos and none is in `org`. A run that names
// no repo yet is kept, so a work run can't go missing. Links to anything but a PR don't count: a
// research run links to other people's repos.
export async function outsideOrg(text, org, remoteOf = originOf) {
  if (!org) return false;
  const inOrg = (owner) => owner.toLowerCase() === org.toLowerCase();
  const owners = [...text.matchAll(/github\.com\/([\w.-]+)\/[\w.-]+\/pull\/\d+/g)].map((m) => m[1]);
  if (owners.some(inOrg)) return false;
  for (const dir of new Set(tables(text).units.map((u) => u.worktree).filter((w) => w?.startsWith("/")))) {
    const repo = await remoteOf(dir);
    if (repo) owners.push(repo.split("/")[0]);
  }
  return owners.length > 0 && !owners.some(inOrg);
}

// The runs that aren't outside the org.
export async function workOnly(runs, org = readOrg(), remoteOf = originOf) {
  const out = await Promise.all(runs.map((r) => outsideOrg(r.text ?? "", org, remoteOf)));
  return runs.filter((_, i) => !out[i]);
}
