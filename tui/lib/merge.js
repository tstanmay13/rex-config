// merge.js: asks GitHub whether you can merge a PR yourself (see ../merge-model.js for the
// rules). Rulesets, CODEOWNERS and team members change rarely, so they are cached for 10
// minutes; a PR's own state is cached for 20 seconds, or longer when the caller says so. Every call is gh, as you.

import { exec } from "./host.js";
import { branchRules, parseCodeowners, verdict, promotionRows, askedOf, settled } from "../merge-model.js";

const REPO_TTL = 10 * 60_000, PR_TTL = 20_000;
// For open PRs no run tracks: they rarely move, and asking every 20 seconds spends the hourly
// GitHub limit that every agent on this machine shares.
export const SLOW_TTL = 5 * 60_000;
const cache = new Map(); // key -> { at, value, pending }

// Drop the cached PR verdicts and promotion lists (not the repo rules), so the next ask goes to GitHub.
export function forget() {
  for (const k of [...cache.keys()]) if (!k.startsWith("repo:")) cache.delete(k);
}

// A failed ask keeps the last good value and asks again after RETRY_MS, not after the full TTL,
// and is reported through onError (the pad logs it to pad.log).
const RETRY_MS = 30_000;
let onError = () => {};
export const reportErrors = (fn) => { onError = fn; };

async function cached(key, ttl, load) {
  const c = cache.get(key);
  if (c?.pending) return c.pending;
  if (c && Date.now() - c.at < ttl) return c.value;
  const pending = load().then(
    (value) => { cache.set(key, { at: Date.now(), value }); return value; },
    (e) => {
      try { onError(key, e); } catch {}
      cache.set(key, { at: Date.now() - ttl + Math.min(RETRY_MS, ttl), value: c?.value ?? null });
      return c?.value ?? null;
    },
  );
  cache.set(key, { ...(c ?? {}), pending });
  return pending;
}

const gh = async (args) => {
  const r = await exec("gh", args, { timeout: 30_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `gh ${args.join(" ")} failed`);
  return JSON.parse(r.stdout || "null");
};

// Everything about a repo that the verdict needs and that rarely changes.
const repoInfo = (repo) => cached(`repo:${repo}`, REPO_TTL, async () => {
  const meta = await gh(["api", `repos/${repo}`]);
  const list = await gh(["api", `repos/${repo}/rulesets?includes_parents=true&per_page=100`]);
  const rulesets = await Promise.all(list.map((r) => gh(["api", `repos/${repo}/rulesets/${r.id}`])));
  let owners = null;
  for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const r = await exec("gh", ["api", `repos/${repo}/contents/${path}`, "-H", "Accept: application/vnd.github.raw"], { timeout: 30_000 });
    if (r.code === 0) { owners = parseCodeowners(r.stdout); break; }
  }
  return { orgId: meta.owner?.id, org: meta.owner?.login, defaultBranch: meta.default_branch, rulesets, owners };
});

// A team by ruleset id or by "org/slug": { name, logins }.
const team = (info, key) => cached(`team:${key}`, REPO_TTL, async () => {
  const base = typeof key === "number" ? `organizations/${info.orgId}/team/${key}` : `orgs/${key.split("/")[0]}/teams/${key.split("/")[1]}`;
  const [t, members] = await Promise.all([gh(["api", base]), gh(["api", `${base}/members?per_page=100`, "--paginate"])]);
  return { name: t.slug, logins: members.map((m) => m.login) };
});

const lastKnown = new Map(); // "repo#n" -> { head, mergeable }: what GitHub last knew about conflicts
const FIELDS = "state,isDraft,mergeable,files,reviews,statusCheckRollup,author,baseRefName,headRefOid,reviewRequests,title";

// The verdict on PR `n` of `repo` ("owner/name"): { state, why } from merge-model's verdict(),
// or null when GitHub can't be asked (offline, no gh auth): the board then keeps what the run
// says.
export async function mergeVerdict(repo, n, ttl = PR_TTL) {
  if (!repo || !n) return null;
  return cached(`pr:${repo}#${n}`, ttl, async () => {
    const info = await repoInfo(repo);
    if (!info) return null;
    const pr = await settled(() => gh(["pr", "view", String(n), "-R", repo, "--json", FIELDS]), { last: lastKnown.get(`${repo}#${n}`) });
    if (pr.mergeable !== "UNKNOWN") lastKnown.set(`${repo}#${n}`, { head: pr.headRefOid, mergeable: pr.mergeable });
    const asked = askedOf(pr);
    // A stacked PR (based on another PR's branch, not the default branch) merges with its
    // stack, never on its own: say what it sits on.
    if (pr.state === "OPEN" && pr.baseRefName && pr.baseRefName !== info.defaultBranch) {
      const below = await gh(["pr", "list", "-R", repo, "--head", pr.baseRefName, "--state", "open", "--json", "number"]).catch(() => []);
      const on = below?.[0]?.number ? `#${below[0].number}` : pr.baseRefName;
      return { state: "blocked", why: `stacked on ${on}`, detail: `based on ${pr.baseRefName}: merge it with its stack`, author: pr.author?.login ?? "", head: pr.headRefOid ?? null, asked };
    }
    const rules = branchRules(info.rulesets, pr.baseRefName, info.defaultBranch);
    // Load the teams the rules name before judging, so members() can answer synchronously.
    const keys = [...rules.reviewers.map((r) => r.team).filter((t) => t != null)];
    if (rules.codeOwners.length && info.owners) keys.push(...info.owners.flatMap((o) => o.owners.filter((x) => x.includes("/"))));
    const teams = Object.fromEntries(await Promise.all([...new Set(keys)].map(async (k) => [k, await team(info, k)])));
    return { ...verdict(pr, rules, (k) => teams[k] ?? null, info.owners), asked, title: pr.title ?? "" };
  });
}

// Your GitHub login, for the promotions you started.
export const me = () => cached("me", REPO_TTL, async () => (await gh(["api", "user"])).login);

// Every PR you have open in a GitHub org, newest first: [{ repo, pr, title, created }], or null
// when GitHub has never answered. One search, cached for a minute.
export const myOpenPrs = (owner) => cached(`mine:${owner}`, 60_000, async () =>
  (await gh(["api", "-X", "GET", "search/issues", "-f", `q=author:@me org:${owner} is:pr is:open`, "-f", "per_page=100", "-f", "sort=created"])).items
    .map((x) => ({ repo: x.repository_url.split("/").slice(-2).join("/"), pr: String(x.number), title: x.title, created: x.created_at })));

// The repo's open promotions that you started (see promotionRows), cached for a minute; []
// when GitHub can't be asked.
export async function promotions(repo) {
  if (!repo) return [];
  return (await cached(`promotions:${repo}`, 60_000, async () => {
    const login = await me();
    if (!login) return [];
    const list = await gh(["pr", "list", "-R", repo, "--state", "open", "--search", "head:promote/", "--limit", "50",
      "--json", "number,title,headRefName,isDraft,author,reviews,url,body"]);
    return promotionRows(list, login);
  })) ?? [];
}
