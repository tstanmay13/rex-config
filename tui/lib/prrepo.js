// prrepo.js: which repo a bare "#N" in a run's state.md means. The pad first asks the PR's own
// unit row (its worktree's git remote, exact); this lookup is the fallback. A run can span repos (a website
// PR written "site#216" next to a bare "#9407" in the main repo), so the repo is found per PR:
// the candidate repos that have PR N, and of those the most recently created one (an old PR with
// the same number elsewhere is almost never the one meant). Answers are cached: found ones for
// good, misses for an hour (the number may not exist yet).
import { exec } from "./host.js";

const MISS_MS = 10 * 60_000;
const cache = {}; // "owner/name#N" -> { created: ISO | null, at }

async function created(repo, n) {
  const k = `${repo}#${n}`, c = cache[k];
  if (c && (c.created || Date.now() - c.at < MISS_MS)) return c.created;
  const r = await exec("gh", ["api", `repos/${repo}/pulls/${n}`, "--jq", ".created_at"]);
  // Remember only a real answer: found, or GitHub saying there is no such PR. A failed call
  // (network, rate limit) is asked again next time instead of hiding the PR for the cache's life.
  if (r.code === 0) cache[k] = { created: r.stdout.trim() || null, at: Date.now() };
  else if (/not found|404/i.test(r.stderr)) cache[k] = { created: null, at: Date.now() };
  else return null;
  return cache[k].created;
}

// found: [{ repo, created }] for the repos that have the PR; the one meant, or null.
export function pick(found) {
  const have = found.filter((f) => f.created).sort((a, b) => b.created.localeCompare(a.created));
  return have[0]?.repo ?? null;
}

// The repo PR n is in, among candidates (in order of preference when only one is known).
export async function repoOfPr(n, candidates) {
  const list = [...new Set(candidates.filter(Boolean))];
  if (list.length <= 1) return list[0] ?? null;
  return pick(await Promise.all(list.map(async (repo) => ({ repo, created: await created(repo, n) }))));
}

// Repos a run's text names: PR URLs and "name#N" or "owner/name#N" refs (owner defaults to `owner`).
export function reposNamed(text, owner) {
  const out = new Set();
  for (const [, r] of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/\d+/g)) out.add(r);
  for (const [, o, name] of text.matchAll(/(?<![\w./-])(?:([\w.-]+)\/)?([A-Za-z][\w.-]*)#\d+\b/g)) if (o || owner) out.add(`${o ?? owner}/${name}`);
  return [...out];
}
