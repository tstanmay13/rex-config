#!/usr/bin/env node
// can-merge: can the human merge this PR now? The same verdict the pad and board use
// (tui/lib/merge.js): GitHub's rulesets, which of them the human may bypass, checks and conflicts.
//   can-merge <PR> [-R owner/name] [--json]
// Prints one line: "merge: …", "checks: …" or "blocked: …" (exit 0 for merge, 1 otherwise).
// Without -R it uses the GitHub repo of the current directory.
import { mergeVerdict } from "./lib/merge.js";
import { exec } from "./lib/host.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const r = args.indexOf("-R");
let repo = r >= 0 ? args[r + 1] : null;
const pr = args.find((a, i) => /^#?\d+$/.test(a) && args[i - 1] !== "-R")?.replace("#", "");
if (!pr) { console.error("usage: can-merge <PR> [-R owner/name] [--json]"); process.exit(2); }
if (!repo) {
  const o = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  repo = o.stdout.trim();
  if (!repo) { console.error("not in a GitHub repo; pass -R owner/name"); process.exit(2); }
}
const v = await mergeVerdict(repo, pr);
if (!v) { console.error(`couldn't get a verdict for ${repo}#${pr}`); process.exit(2); }
const why = v.detail ?? v.why;
console.log(json ? JSON.stringify({ repo, pr, ...v }) : `${v.state}${why ? `: ${why}` : ""}`);
process.exit(v.state === "merge" ? 0 : 1);
