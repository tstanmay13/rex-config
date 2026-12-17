// merge-model.js: can you merge this PR yourself? Pure functions over what GitHub reports: the
// PR (files, reviews, checks), the base branch's rulesets, team members and CODEOWNERS. The
// board uses the verdict instead of what a run's state.md says, because a lead may assume a
// review is required when the rules don't require it. No I/O; tested in
// test/merge-model.test.mjs.

// A ruleset or CODEOWNERS path pattern as a RegExp over a repo path ("apps/ui/x.tsx").
// A leading "/" anchors to the root; a pattern without a "/" before its end matches anywhere;
// a trailing "/" means everything under that folder. "**" crosses folders, "*" doesn't.
export function pathRe(pattern) {
  let p = String(pattern).trim();
  const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
  p = p.replace(/^\//, "");
  if (p.endsWith("/")) p += "**";
  const body = p
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((t) => (t === "**/" ? "(?:.*/)?" : t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  // A plain folder name ("docs" or "/apps/ui") also covers what is inside it.
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}(?:/.*)?$`);
}

// The rules that apply to merging into `base` (default branch name `main`), from ruleset
// details (GET /repos/{r}/rulesets/{id}). A rule you can bypass doesn't bind you.
export function branchRules(rulesets = [], base = "main", defaultBranch = "main") {
  const ref = `refs/heads/${base}`;
  const applies = (rs) => {
    const inc = rs.conditions?.ref_name?.include ?? [], exc = rs.conditions?.ref_name?.exclude ?? [];
    const hit = (list) => list.some((x) => x === "~ALL" || x === ref || (x === "~DEFAULT_BRANCH" && base === defaultBranch) || (x.includes("*") && pathRe(x.replace(/^refs\/heads\//, "/")).test(base)));
    return hit(inc) && !hit(exc);
  };
  const out = { approvals: [], reviewers: [], codeOwners: [], checks: [] };
  for (const rs of rulesets) {
    if (rs.target !== "branch" || rs.enforcement !== "active" || !applies(rs)) continue;
    if (rs.current_user_can_bypass && rs.current_user_can_bypass !== "never") continue;
    for (const r of rs.rules ?? []) {
      const p = r.parameters ?? {};
      if (r.type === "pull_request") {
        if (p.required_approving_review_count > 0) out.approvals.push({ ruleset: rs.name, n: p.required_approving_review_count });
        if (p.require_code_owner_review) out.codeOwners.push({ ruleset: rs.name });
        for (const rr of p.required_reviewers ?? []) {
          out.reviewers.push({ ruleset: rs.name, patterns: rr.file_patterns ?? [], min: rr.minimum_approvals ?? 1, team: rr.reviewer?.id ?? null });
        }
      }
      if (r.type === "required_status_checks") for (const c of p.required_status_checks ?? []) out.checks.push({ ruleset: rs.name, context: c.context });
    }
  }
  return out;
}

// CODEOWNERS text -> [{ re, owners }], in file order (the last match wins).
export function parseCodeowners(text = "") {
  return text.split("\n")
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map((l) => { const [pat, ...owners] = l.split(/\s+/); return { re: pathRe(pat), owners: owners.map((o) => o.replace(/^@/, "")) }; });
}
export function ownersOf(rules, file) {
  let hit = null;
  for (const r of rules) if (r.re.test(file)) hit = r;
  return hit?.owners ?? [];
}

// Each reviewer's latest approving-or-not review; returns the logins that approve now.
export function approvers(reviews = [], author = "") {
  const last = new Map();
  for (const r of reviews) {
    const who = r.author?.login;
    if (!who || who === author || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) continue;
    last.set(who, r.state);
  }
  return [...last].filter(([, s]) => s === "APPROVED").map(([w]) => w);
}

// Whose review was asked for, as logins and team names: the open requests, and everyone who has
// reviewed (GitHub drops the request then).
export const askedOf = (pr) => [...new Set([...(pr.reviewRequests ?? []).map((r) => r.login ?? r.slug?.split("/").pop() ?? r.name),
  ...(pr.reviews ?? []).map((r) => r.author?.login)].filter((n) => n && n !== pr.author?.login))];

// Ask for a PR until GitHub knows whether it conflicts: asking is what makes it work that out, and
// the answer takes a few seconds. Still unknown after `tries`: a conflict seen on this same head
// (`last`: { head, mergeable }) stands, since only a push to the PR normally clears one.
export async function settled(ask, { last = null, tries = 4, wait = () => new Promise((r) => setTimeout(r, 2000)) } = {}) {
  let pr = await ask();
  for (let i = 1; i < tries && pr.state === "OPEN" && pr.mergeable === "UNKNOWN"; i++) { await wait(); pr = await ask(); }
  if (pr.state === "OPEN" && pr.mergeable === "UNKNOWN" && last?.mergeable === "CONFLICTING" && last.head === pr.headRefOid) return { ...pr, mergeable: "CONFLICTING" };
  return pr;
}

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const checkName = (c) => c.name ?? c.context ?? "";
// "pass" | "fail" | "pending", from one statusCheckRollup entry.
const checkState = (c) => {
  const v = c.conclusion || c.state || "";
  if (FAILED.has(v)) return "fail";
  if (c.status && c.status !== "COMPLETED") return "pending";
  if (v === "PENDING" || v === "EXPECTED" || v === "QUEUED" || v === "IN_PROGRESS" || !v) return "pending";
  return "pass";
};

// The verdict on one PR. pr: gh pr view --json state,isDraft,mergeable,files,reviews,
// statusCheckRollup,author. rules: branchRules(). members(team id or "org/slug") ->
// { name, logins } or null (unknown). owners: parseCodeowners() rules or null.
// Returns { state: "merged" | "closed" | "merge" | "checks" | "blocked", why, detail }: why is
// short, for the board; detail names the rules, files and checks.
//   merge: you can merge it now        checks: you can once the checks finish
//   blocked: something you can't do yourself (why says what)
export function verdict(pr, rules, members = () => null, owners = null) {
  if (pr.state === "MERGED") return { state: "merged", why: "merged", detail: "" };
  if (pr.state === "CLOSED") return { state: "closed", why: "closed", detail: "" };
  const author = pr.author?.login ?? "", head = pr.headRefOid ?? null;
  const files = (pr.files ?? []).map((f) => f.path);
  const ok = approvers(pr.reviews, author);
  const block = [], detail = [];
  const add = (short, long = short) => { block.push(short); detail.push(long); };
  if (pr.isDraft) add("draft");
  if (pr.mergeable === "CONFLICTING") add("conflicts");
  for (const a of rules.approvals) if (ok.length < a.n) add(ok.length ? `needs ${a.n - ok.length} more approval${a.n - ok.length > 1 ? "s" : ""}` : `needs ${a.n} approval${a.n > 1 ? "s" : ""}`, `needs ${a.n} approval${a.n > 1 ? "s" : ""} (${a.ruleset})`);
  for (const r of rules.reviewers) {
    const hit = files.filter((f) => r.patterns.some((p) => pathRe(p).test(f)));
    if (!hit.length) continue;
    const team = members(r.team);
    const got = team ? ok.filter((w) => team.logins.includes(w)).length : 0;
    const who = team?.name ?? "a required team";
    if (got < r.min) add(got ? `needs ${r.min - got} more ${who} review` : `needs ${who} review`, `needs ${r.min} approval${r.min > 1 ? "s" : ""} from ${who} (${r.ruleset}) for ${hit.join(", ")}`);
  }
  if (rules.codeOwners.length && owners) {
    const unmet = new Set();
    for (const f of files) {
      const own = ownersOf(owners, f);
      if (!own.length) continue;
      const okd = own.some((o) => (o.includes("/") ? (members(o)?.logins ?? []).some((w) => ok.includes(w)) : ok.includes(o)));
      if (!okd) unmet.add(own.join(" "));
    }
    for (const o of unmet) add(`needs ${o}`, `needs code owner ${o}`);
  }
  const rollup = pr.statusCheckRollup ?? [];
  // Each check by its latest run. A cancelled run (usually superseded by a newer one) counts as
  // failing only for a check the rules require: GitHub doesn't block on the others.
  const required = new Set(rules.checks.map((c) => c.context));
  const when = (c) => Date.parse(c.completedAt || c.startedAt || c.createdAt || "") || 0;
  const latest = new Map();
  for (const c of rollup) { const k = checkName(c); if (!latest.has(k) || when(c) >= when(latest.get(k))) latest.set(k, c); }
  const failed = [...latest].filter(([k, c]) => checkState(c) === "fail" && ((c.conclusion || c.state) !== "CANCELLED" || required.has(k))).map(([k]) => k);
  if (failed.length) add(`${failed.length} check${failed.length > 1 ? "s" : ""} failing`, `checks failing: ${failed.join(", ")}`);
  if (block.length) return { state: "blocked", author, head, approved: ok, why: [...new Set(block)].join(" · "), detail: [...new Set(detail)].join("; ") };
  const seen = new Set(rollup.map(checkName));
  const pending = rollup.some((c) => checkState(c) === "pending") || rules.checks.some((c) => !seen.has(c.context));
  // GitHub works out conflicts only when asked, and forgets the answer each time the base branch
  // moves. Anything but a plain MERGEABLE is "not known yet", never a yes.
  if (!pending && pr.mergeable !== "MERGEABLE") return { state: "checks", author, head, why: "GitHub is still checking for conflicts", detail: "GitHub hasn't said yet whether it conflicts; ask again in a few seconds" };
  return pending ? { state: "checks", author, head, why: "checks running", detail: "you can merge once the checks finish" } : { state: "merge", author, head, approved: ok, why: "you can merge", detail: "no rule you can't bypass applies" };
}

// ---------- promotions ----------
// A promotion is a bot-opened PR from a "promote/..." branch that moves service images to
// the next environment. It is listed on its own, by approval, never as "you can merge": you
// may hold the rights to merge one, but someone else should have approved it first.
export const isPromotion = (head = "") => head.startsWith("promote/");

// "⚠️ Merge after #12 · promote(a, b): dev → prod @ v-123" -> { what: "a, b", after: 12 }. The
// usual target, dev → prod, goes unsaid so the services fit; any other is kept.
export function promotionTitle(title = "") {
  const after = /merge after #(\d+)/i.exec(title);
  const body = title.replace(/^.*?·\s*(?=promote\()/i, "");
  const m = /^promote\((.+?)\):\s*(.+?)(?:\s+@\s+\S+)?$/i.exec(body.trim());
  const to = m && !/^dev\s*→\s*prod$/i.test(m[2]) ? `  ${m[2]}` : "";
  return { what: m ? `${m[1]}${to}` : body.trim(), after: after ? Number(after[1]) : null };
}

// Who started a promotion: its body's "Triggered by: @login" line, or null.
export const triggeredBy = (body = "") => /triggered by:\s*@([\w.\[\]-]+)/i.exec(body)?.[1] ?? null;

// Open promotions from `gh pr list --json number,title,headRefName,isDraft,author,reviews,url,body`,
// only those `me` started when `me` is given,
// each { pr, what, url, after, approvedBy, state: "approved" | "none" | "draft" }: approved
// first, then those still waiting for an approval, then drafts (waiting on another PR).
export function promotionRows(list = [], me = null) {
  const order = { approved: 0, none: 1, draft: 2 };
  return list
    .filter((p) => isPromotion(p.headRefName) && (!me || triggeredBy(p.body) === me))
    .map((p) => {
      const approvedBy = approvers(p.reviews ?? [], p.author?.login ?? "");
      const state = p.isDraft ? "draft" : approvedBy.length ? "approved" : "none";
      return { pr: p.number, url: p.url ?? null, ...promotionTitle(p.title), approvedBy, state };
    })
    .sort((a, b) => order[a.state] - order[b.state] || b.pr - a.pr);
}
