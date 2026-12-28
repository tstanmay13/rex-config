// pad-model.js: what the pad shows. The pad is one screen of what needs you across every open
// orchestrate run, and nothing else. Pure functions, no I/O.
//
// Items, in this order:
//   incident  a "For you" line starting "Incident:" (the incident monitor: a page or real impact)
//   decide  a "For you" line that asks a question ("Decide …", or ends in "?")
//   do      any other "For you" line that isn't a PR you can merge
//   merge   a PR GitHub says you can merge now (or once checks finish)
//   promo   a promotion you started that has its approval
// Everything else that is moving but waiting on someone other than you goes under "waiting".
//
// Numbers stay with an item while it is listed, so "2 yes" means the same item even if the pad
// was rewritten in between. A new item takes the lowest free number.
import { stoppedLine, stoppedSince } from "./lib/punted.js";

const KINDS = ["incident", "decide", "do", "merge", "promo", "answer"];
const short = (run) => run.replace(/^\d{4}-\d{2}-\d{2}-/, "");

// A "For you" line's recommendation, written by the lead as "<question> — I'd <answer>".
export function splitAdvice(text = "") {
  const m = /^(.*?)\s+[—–-]+\s+(I'd\b.*)$/.exec(text);
  return m ? { text: m[1].trim(), advice: m[2].trim() } : { text: text.trim(), advice: "" };
}

export const isQuestion = (text = "") => /^decide\b/i.test(text) || /\?\s*(\[[^\]]*\])?\s*$/.test(splitAdvice(text).text);

// "Merge #N …", "Approve #N …" or "Approve and merge #N …" only: "Approve posting the question on
// #N?" is a decision.
const asksMerge = (x, text) => !!x.pr && new RegExp(`^(merge|approve(\\s+and\\s+merge)?)\\s+(pr\\s+)?#${x.pr}\\b`, "i").test(text);

// runs: [{ run, session_id, lead }] (open, not punted). forYou: forYouByRun() items by run.
// review: reviewByRun() by run. verdicts: { "<run>#<pr>": mergeVerdict() }. promos: promotionRows().
// Returns { items: [{ key, kind, run, text, advice, pr, url, why, session_id, lead }], waiting: [...] }.
// asked: { run: ["<what you asked> — <status>", ...] } from each run's `## Asked by you`.
// Work you handed out (a run's `## Asked by you`) goes in `working`.
// me: the human's GitHub login, when known: a waiting PR someone else wrote is never offered to merge.
export function collect({ runs = [], forYou = {}, review = {}, verdicts = {}, promos = [], asked = {}, me = null }) {
  const items = [], waiting = [], working = [], seenPr = new Set(), spokenFor = new Set();
  // verdicts are keyed "<run>#<pr>" (the run's repo), or by the bare number in older callers.
  const verdictOf = (run, pr) => verdicts[`${run}#${pr}`] ?? verdicts[pr];
  // PRs a run asks you to merge. That line is the PR's row even when a run read earlier waits on
  // the same PR, so the wait can't hide the merge.
  const toMerge = new Set(Object.values(forYou).flat().filter((x) => asksMerge(x, splitAdvice(x.ask ?? "").text)).map((x) => x.pr));
  const place = ([where, row]) => (where === "items" ? items : waiting).push(row);
  for (const r of runs) {
    const base = { run: short(r.run), state: r.state ?? null, session_id: r.session_id ?? null, lead: r.lead ?? null };
    for (const line of asked[r.run] ?? []) {
      for (const m of line.matchAll(/(?<![\w/-])#(\d+)\b/g)) spokenFor.add(m[1]);
      const [what, status] = line.split(/\s+[—–]\s+/, 2);
      working.push({ ...base, key: `a:${r.run}:${what}`, text: what.replace(/\s*\[[^\]]+\]\s*$/, ""), status: (status ?? "").replace(/\s*\[[^\]]+\]\s*$/, "") });
    }
    // An item's identity is its run and tag ("[D3]", first word), so a lead can reword the line
    // without the item getting a new number or losing its answer. A tag used twice in the run, or
    // no tag, falls back to the text. `alias` is the text key, which numbers, answered marks and
    // pad-wait's seen list were keyed by before tags.
    const tagOf = (x) => String(x.unit ?? "").trim().split(/\s+/)[0];
    const uses = {};
    for (const x of forYou[r.run] ?? []) { const t = tagOf(x); if (t) uses[t] = (uses[t] ?? 0) + 1; }
    for (const x of forYou[r.run] ?? []) {
      const v = x.pr ? verdictOf(r.run, x.pr) : null;
      if (x.pr) spokenFor.add(String(x.pr));
      const tag = tagOf(x), textKey = `f:${r.run}:${x.ask}`;
      const id = tag && uses[tag] === 1 ? { key: `t:${r.run}:${tag}`, alias: textKey, tag } : { key: textKey, tag: tag || null };
      const { text, advice } = splitAdvice(x.ask ?? "");
      const isMerge = asksMerge(x, text);
      // Only a merge item is done when its PR merges; another item may just mention the PR.
      if (isMerge && v && (v.state === "merged" || v.state === "closed")) continue;
      if (isMerge) {
        if (seenPr.has(x.pr)) continue;
        seenPr.add(x.pr);
        // Its tag or text key is the alias, so an item read as a "do" item before keeps its number.
        place(prRow({ ...base, tag: tag || null, alias: id.key }, x, v, true, me));
        continue;
      }
      items.push({ ...base, ...id, kind: /^incident:/i.test(text) ? "incident" : isQuestion(x.ask) ? "decide" : "do", text, advice, pr: x.pr ?? null, url: x.url ?? null, why: "" });
    }
    for (const x of review[r.run] ?? []) {
      // A blocker with no PR (a ticket, another team, a person) waits as the lead wrote it.
      if (!x.pr) { waiting.push({ ...base, key: `w:${r.run}:${x.ask}`, text: x.ask }); continue; }
      // A line can list a stack; it is about the first PR still open, and the ones above follow.
      const left = (x.prs ?? [x.pr]).filter((n) => !["merged", "closed"].includes(verdictOf(r.run, n)?.state));
      if (!left.length) {
        // "gateway with #N live in prod" still waits after #N merges: only a line about the PR is done.
        if (x.about === false) waiting.push({ ...base, key: `w:${r.run}:${x.ask}`, text: x.ask });
        continue;
      }
      const [pr, ...above] = left;
      if (seenPr.has(pr) || toMerge.has(pr)) continue;
      seenPr.add(pr);
      place(prRow(base, { ...x, pr, above, ask: above.length || x.prs?.length > 1 ? aboutPr(x.ask, pr) : x.ask }, verdictOf(r.run, pr), false, me));
    }
  }
  for (const p of promos) {
    // A run already lists this promotion: keep its item (it has the context), noting an approval.
    if (seenPr.has(String(p.pr))) {
      const mine = items.find((x) => String(x.pr) === String(p.pr));
      if (mine && p.state === "approved" && !mine.why) mine.why = `approved by ${p.approvedBy}`;
      continue;
    }
    // A run has some other line about it ("Don't merge #N yet: …?", or a change you asked for that
    // it is making): that line stands, and an approval doesn't make the PR ready.
    if (spokenFor.has(String(p.pr))) continue;
    const v = verdicts[`promo#${p.pr}`], wait = (why) => waiting.push({ key: `promo:${p.pr}`, run: "promotion", pr: p.pr, url: p.url, text: `#${p.pr} ${p.what} — ${why}` });
    // With a promote session open, one it has no line for hasn't been checked yet.
    if (p.state === "approved" && runs.some((r) => r.run === "promote")) { wait("approved, but the promote session hasn't checked it"); continue; }
    // One approval may not be all GitHub wants.
    if (p.state === "approved" && (v?.state === "blocked" || v?.state === "checks")) { wait(v.why); continue; }
    if (p.state === "approved") items.push({ key: `promo:${p.pr}`, kind: "promo", run: "promotion", text: `Merge promotion #${p.pr} ${p.what}`, advice: "", pr: p.pr, url: p.url, why: `approved by ${p.approvedBy}` });
    else waiting.push({ key: `promo:${p.pr}`, run: "promotion", pr: p.pr, url: p.url, text: `#${p.pr} ${p.what} ${p.state === "draft" ? "draft" : "no approval yet"}` });
  }
  return { items, waiting, working };
}

// Where a PR goes, decided by GitHub's verdict (tui/lib/merge.js), never by what the run wrote
// about reviews: you can merge → for you; checks still running or a rule you can't bypass → waiting
// on others. Without a verdict yet, the run's own list stands (`mine`: it was under For you).
// What a line listing several PRs says about one of them: its clauses, minus the ones that open
// with other PRs ("…; #13 also waits on billing" says nothing about #12).
const aboutPr = (ask, pr) => ask.split(/;\s+/).filter((c) => !/^#\d{3,}\b/.test(c) || new RegExp(`#${pr}\\b`).test(c)).join("; ");

function prRow(base, x, v, mine, me = null) {
  let what = tidy(x.ask, x.pr).split(/\s+[—–]\s+/)[0];
  if (!mine) what = what.split(/,?\s+then\s+#|;\s|,\s+#|\s+and\s+#|(?:^|\s+)waits?\s+(?:on|for)\s/)[0].trim() || /\(([^()]+)\)/.exec(x.ask)?.[0] || (v?.title ? `(${v.title})` : what);
  const above = x.above?.length ? `then ${x.above.map((n) => `#${n}`).join(", ")} above it` : "";
  const row = { ...base, key: `pr:${x.pr}`, pr: x.pr, url: x.url ?? null, sha: x.sha ?? null, head: v?.head ?? null, asked: v?.asked ?? [] };
  // A merge line names the commit its verifier checked ("[U3 @abc1234]"). When the PR's head has
  // moved since, what would merge wasn't checked: it waits for the lead to check it again.
  if (mine && x.sha && v?.head && !v.head.toLowerCase().startsWith(x.sha)) {
    return ["waiting", { ...row, ask: x.ask, why: "changed since it was checked", text: `#${x.pr} ${what} — changed since it was checked (checked ${x.sha.slice(0, 7)}, now ${v.head.slice(0, 7)}); the lead checks it again` }];
  }
  // A waiting line becomes "Merge #N" only when what it waits on is a review GitHub would let the
  // human bypass. One held for anything else (a domain, a promotion, another PR) stays waiting:
  // the lead's hold outranks GitHub saying the merge is allowed.
  // Nor does someone else's PR: theirs to merge, whatever GitHub lets you do.
  const theirs = !mine && me && v?.author && v.author.toLowerCase() !== me.toLowerCase();
  // And when it waits on its author ("waits on kim's changes", the reviews session's line), that is
  // what there is to say, not the approval GitHub still wants.
  if (theirs && /\bwaits? on .+?'s (?:changes|reply)\b/i.test(x.ask)) return ["waiting", { ...row, ask: x.ask, text: `#${x.pr} ${tidy(x.ask, x.pr)}` }];
  if (v?.state === "merge" && !mine && (held(x.ask, v.asked) || theirs)) return ["waiting", { ...row, ask: x.ask, text: `#${x.pr} ${tidy(x.ask, x.pr)}` }];
  if (v?.state === "merge") return ["items", { ...row, kind: "merge", text: `Merge #${x.pr} ${what}`.trim(), advice: "", why: mine ? "" : [`GitHub lets you merge it${v.asked?.length && !v.approved?.length ? " without waiting for the review" : ""}`, above].filter(Boolean).join("; ") }];
  // "Approve #N": your own approval is one it still needs, so it is yours to do until you gave it.
  if (mine && v?.state === "blocked" && me && /^approve\b/i.test(x.ask) && v.author !== me && !v.approved?.includes(me)) return ["items", { ...row, kind: "do", text: `Approve #${x.pr} ${what}`.trim(), advice: "", why: v.why }];
  const label = `#${x.pr}${what ? ` ${what}` : ""}`;
  if (v?.state === "checks") return ["waiting", { ...row, text: `${label} — checks running` }];
  if (v?.state === "blocked") return ["waiting", { ...row, ask: x.ask, why: v.why, text: `${label} — ${v.why}` }];
  return mine ? ["items", { ...row, kind: "merge", text: tidyMerge(x.ask, x.pr), advice: "", why: "" }] : ["waiting", { ...row, ask: x.ask, text: `#${x.pr} ${tidy(x.ask, x.pr)}` }];
}

// The line waits on something other than a review: "waits for/until/on", "after", "hold", "until".
// A wait is for a review only when the review is what it names: "waits on the agents team's
// review", "waiting for approval", "waits on code owners". "Waits on Kim's audit of how useful
// approval actions are" waits on an audit.
const REVIEW_WAIT = /^(?:(?:a|an|the|their|its|required)\s+)?(?:[\w@./-]+(?:'s)?\s+){0,3}(?:review|reviews|reviewer|reviewers|approval|approvals|approve|stamp|code\s*owners?|owners?|team)\b/i;
// Leads also write only who: "waits on Kim, Robin or the web team". That is a review wait when each one
// is someone whose review GitHub says was asked for (`asked`: logins and team names).
const plainName = (t) => t.toLowerCase().replace(/^(?:the|an?)\s+/, "").replace(/\s+teams?$/, "").replace(/[^a-z0-9]/g, "");
const waitsForReview = (what, asked = []) => REVIEW_WAIT.test(what) || (asked.length > 0 && what.split(/,|\bor\b|\band\b|\//).map((t) => plainName(t.trim())).filter(Boolean).every((t) => t.length > 1 && asked.some((a) => plainName(a).startsWith(t))));
const PUT_OFF = /\b(punt|punted|park|parked)\b|\b(don'?t|do not|not to|never)\s+merge\b|\bbeing (?:re)?(?:checked|fixed|built|rebased)\b|\b(?:rebasing|rechecking)\b/i;
export const held = (ask = "", asked = []) => {
  const s = ask.replace(/\s*\[[^\]]+\]\s*$/, "");
  if (/\b(hold|holds|held|holding|until|after)\b/i.test(s) || PUT_OFF.test(s)) return true;
  const waits = [...s.matchAll(/\bwait(?:s|ing)?\s+(?:for|on)\s+(.+?)(?=[;,—–(]|\s+(?:and|then)\s|$)/gi)].map((m) => m[1].trim());
  return waits.some((w) => !waitsForReview(w, asked));
};
// ---------- reviews to chase ----------
// The Waiting on others PRs blocked on someone's review, taken out of `waiting` and ranked:
//   1. done but the review isn't requested yet;
//   2. unblocks a stalled run (the run has nothing in progress and nothing for you) or says it unblocks;
//   3. the rest;
//   4. also waits on someone's decision.
// Oldest first within each (a date in the line, "asked 3 Dec"; else the lower PR number).
// A PR also held for something that isn't a review (a domain, a promotion, checks) stays waiting.
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const REVIEW = /review|approv|code ?owner/i;
const askOf = (w) => (w.ask ?? w.text ?? "").replace(/\s*\[[^\]]+\]\s*$/, "");
function otherHold(ask, asked) {
  if (/\b(hold|holds|held|holding|until)\b/i.test(ask) || PUT_OFF.test(ask)) return true;
  const waits = [...ask.matchAll(/\bwait(?:s|ing)?\s+(?:for|on)\s+(.+?)(?=[;,—–]|\s+(?:and|then)\s|$)/gi)].map((m) => m[1]);
  return waits.some((w) => !REVIEW.test(w) && !waitsForReview(w, asked));
}
function whoReviews(w) {
  const fromWhy = [...new Set([...(w.why ?? "").matchAll(/needs (?:\d+ more )?([\w -]+?) review/gi)].map((m) => m[1].trim()))];
  if (fromWhy.length) return fromWhy.join(", ");
  const ask = askOf(w);
  const m = /(?:approval|review)s?\s+(?:from|by)\s+(?:an?\s+|the\s+)?([^,;—–()]+?)(?:\s+reviewer)?(?=[,;—–()]|$)/i.exec(ask)
    ?? /(?:the\s+)?([\w -]+?)(?:'s| team's)\s+(?:approval|review)/i.exec(ask);
  return m ? m[1].trim() : (w.asked ?? []).join(", ");
}
function waitedSince(ask, year) {
  const m = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(ask);
  return m ? Date.UTC(year, MONTHS.indexOf(m[2].toLowerCase()), Number(m[1])) : null;
}
export function chase({ waiting = [], items = [], working = [] }, now = new Date()) {
  const busy = new Set([...items, ...working].map((x) => x.run));
  const picked = [], rest = [];
  for (const w of waiting) {
    const ask = askOf(w);
    if (w.pr && w.run !== "promotion" && (REVIEW.test(`${ask} ${w.why ?? ""}`) || /\bwaits?\s+(?:on|for)\b/i.test(ask)) && !otherHold(ask, w.asked)) picked.push(w);
    else rest.push(w);
  }
  const tier = (w) => {
    const ask = askOf(w);
    if (/not requested/i.test(ask)) return 1;
    if (/\b(decid\w*|decision|choose|you're holding|holding it)\b/i.test(ask)) return 4;
    if (!busy.has(w.run) || /\bunblock/i.test(ask)) return 2;
    return 3;
  };
  const year = now.getUTCFullYear();
  const since = (w) => { const t = waitedSince(askOf(w), year); return t != null && t > now.getTime() ? Date.UTC(year - 1, new Date(t).getUTCMonth(), new Date(t).getUTCDate()) : t; };
  const ranked = picked.map((w) => ({ w, tier: tier(w), since: since(w) }))
    .sort((a, b) => a.tier - b.tier || (a.since ?? Infinity) - (b.since ?? Infinity) || Number(a.w.pr) - Number(b.w.pr))
    .map(({ w }) => {
      const what = (w.text ?? "").split(/\s+[—–]\s+/)[0];
      const who = whoReviews(w);
      return { ...w, key: `chase:${w.pr}`, text: `${what}${who ? ` — review: ${who}` : ""}` };
    });
  return { chase: ranked, waiting: rest };
}

// Whether `text` names the PR: by URL, as "app#12", or as a bare "#12" when the PR is in `usual`,
// the repo most runs are in.
function namesPr(text, { repo, pr }, usual) {
  const name = repo.split("/")[1].replace(/\./g, "\\.");
  return new RegExp(`(?:/${name}/pull/|(?<![\\w.-])${name}#)${pr}\\b`).test(text) || (repo === usual && new RegExp(`(?<![\\w/.-])#${pr}\\b`).test(text));
}

// Every stopped run (punted or paused), so a stop never hides work silently: how long it has been
// stopped, and which of your open PRs it holds. A PR an "**Exception …:**" line names is marked
// resumed. runs: [{ run, text, hidden (punted runs are off the pad), forYou (its For you count) }].
// prs: myOpenPrs(). Runs holding PRs come first, then those with items for you, then the rest.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function paused({ runs = [], prs = [], usual = null, now = new Date() }) {
  const rank = (p) => (p.prs.length ? 0 : p.hidden && p.forYou ? 1 : 2);
  return runs.map((r) => {
    const since = stoppedSince(stoppedLine(r.text) ?? "", now);
    const exceptions = (r.text.match(/^\*\*Exception\b.*$/gm) ?? []).join("\n");
    const held = prs.filter((p) => namesPr(r.text, p, usual)).map((p) => ({ pr: p.pr, url: `https://github.com/${p.repo}/pull/${p.pr}`, resumed: namesPr(exceptions, p, usual) }));
    return {
      key: `paused:${r.run}`, run: short(r.run), prs: held, forYou: r.forYou ?? 0, hidden: !!r.hidden,
      since: since && `${since.getDate()} ${MON[since.getMonth()]}`, days: since && Math.floor((now - since) / 86400_000),
      links: Object.fromEntries(held.map((x) => [`#${x.pr}`, x.url])),
    };
  }).sort((a, b) => rank(a) - rank(b) || (b.days ?? -1) - (a.days ?? -1));
}

export function pausedText(p) {
  const when = p.days == null ? "paused" : `paused ${p.days === 0 ? "today" : `${p.days} ${p.days === 1 ? "day" : "days"}`} (since ${p.since})`;
  const what = [
    p.prs.length ? `your open PRs: ${p.prs.map((x) => `#${x.pr}${x.resumed ? " (resumed)" : ""}`).join(", ")}` : "",
    p.hidden && p.forYou ? `hidden from the pad, ${p.forYou} for you` : "",
  ].filter(Boolean).join(" · ") || "nothing open";
  return `${p.run} · ${when} · ${what}`;
}

// Your open PRs that nothing on the pad mentions, whoever opened them: a PR no run's state.md
// names would otherwise never be seen. Those a punted run names stay hidden with that run.
// prs: myOpenPrs(). shown: every row on the pad, with its links. punted: the punted runs' texts.
// open: [{ run, text }]; a run that names the PR is shown as its run. usual: the repo a bare "#N"
// means. verdicts: { "<repo>#<n>": mergeVerdict() }.
export function untracked({ prs = [], shown = [], punted = [], open = [], usual = null, verdicts = {} }) {
  const urls = new Set(shown.flatMap((x) => [x.url, ...Object.values(x.links ?? {})]).filter(Boolean));
  const names = (text, p) => namesPr(text, p, usual);
  return prs.filter((p) => !urls.has(`https://github.com/${p.repo}/pull/${p.pr}`) && !punted.some((t) => names(t, p))).flatMap((p) => {
    const v = verdicts[`${p.repo}#${p.pr}`];
    if (v?.state === "merged" || v?.state === "closed") return []; // GitHub's search lags a little
    const run = open.find((r) => names(r.text, p))?.run;
    const url = `https://github.com/${p.repo}/pull/${p.pr}`;
    const nobody = /needs/.test(v?.why ?? "") && !v.asked?.length ? "nobody asked to review" : "";
    return [{ key: `untracked:${p.repo}#${p.pr}`, pr: p.pr, created: p.created, url, run: run ? short(run) : "no run", text: `#${p.pr} ${p.title}`, why: [v?.why, nobody].filter(Boolean).join(" · "), links: { [`#${p.pr}`]: url } }];
  });
}

const tidy = (ask = "", pr) => ask.replace(new RegExp(`^.*?#${pr}\\s*(?:[—–-]\\s*)?`), "").replace(/\s*\[[^\]]+\]\s*$/, "").trim();
const tidyMerge = (text, pr) => `Merge #${pr} ${tidy(text, pr)}`.trim();

// Give each item its number. prev: { key: n } from the last rewrite; seen: { key: ms } when each
// key was last listed. A key that drops out keeps its number for HOLD_MS, so an item that leaves
// for a pass or two (a restart before GitHub answers, a lead rewriting its state.md) comes back
// as the same number instead of taking the lowest free one. Returns { items (sorted, with n),
// numbers (listed and held keys), seen }.
export const HOLD_MS = 15 * 60_000;
export function number(items, prev = {}, seen = {}, now = Date.now()) {
  const keep = {}, used = new Set(), last = {};
  for (const x of items) {
    const p = prev[x.key] ?? (x.alias ? prev[x.alias] : undefined);
    if (p && !used.has(p)) { keep[x.key] = p; used.add(p); }
    last[x.key] = now;
  }
  const held = {};
  for (const [k, n] of Object.entries(prev)) {
    if (k in keep || used.has(n) || !(now - (seen[k] ?? 0) < HOLD_MS)) continue;
    held[k] = n; used.add(n); last[k] = seen[k];
  }
  let next = 1;
  const order = [...items].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  for (const x of order) {
    if (keep[x.key]) continue;
    while (used.has(next)) next++;
    keep[x.key] = next; used.add(next);
  }
  const sorted = order.map((x) => ({ ...x, n: keep[x.key] }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.n - b.n);
  return { items: sorted, numbers: { ...held, ...keep }, seen: last };
}

// What an item is remembered by once the human has been told of it. A question asked again after an
// answer (see `answered`) has its own, so it is announced once more.
export const seenKey = (x) => x.again ?? x.key;
const known = (x, p) => x.parts ? x.parts.every((y) => known(y, p)) : p.has(seenKey(x)) || (!x.again && x.alias && p.has(x.alias));
export const seenKeys = (items) => items.flatMap((x) => (x.parts ?? [x]).map(seenKey));

// A run's questions and answers as one item, answered in one go ("2 yes to all, except b: no").
// A run that lists two or more decisions, to-dos or "Answer: …" lines gets one item whose `parts`
// are those lines: the ones needing a reply carry a letter that stays theirs while they are listed;
// answers to what the human asked (`reply`) need none. Merges, promotions, incidents and a whole
// planning list ([G1]) keep their own number, and so does a PR review ([R12] on #12), answered one
// PR at a time. `numbers` are the pad's saved numbers: a run that has
// a group keeps it down to its last line, so its number holds. `letters` is the last pass's.
// Returns { items, letters }.
const isReview = (x) => !!x.pr && x.tag === `R${x.pr}`;
const isReply = (x) => /^answer:/i.test(x.text);
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const bare = (t) => t.replace(/\s*\[[^\]]+\]\s*$/, ""); // the [tag] is for agents
export function group(items, numbers = {}, letters = {}) {
  const by = {}, out = [], kept = {};
  const keyOf = (x) => (["decide", "do"].includes(x.kind) && x.state && !/^G\d+$/.test(x.tag ?? "") && !isReview(x) && !x.key.startsWith("pr:") ? `g:${x.state}` : null);
  for (const x of items) { const k = keyOf(x); if (k) (by[k] ??= []).push(x); }
  for (const x of items) {
    const k = keyOf(x), all = k && by[k];
    if (!all || (all.length < 2 && !numbers[k])) { out.push(x); continue; }
    if (all[0] !== x) continue;
    const named = number(all.filter((y) => !isReply(y)).map((y) => ({ ...y, kind: "do" })), letters[k]?.numbers, letters[k]?.seen);
    kept[k] = { numbers: named.numbers, seen: named.seen };
    const asks = named.items.map(({ n, ...y }) => ({ ...y, advice: bare(y.advice ?? ""), kind: all.find((z) => z.key === y.key).kind, letter: n <= 26 ? String.fromCharCode(96 + n) : `z${n - 26}` }));
    const replies = all.filter(isReply).map((y) => ({ ...y, reply: true, text: y.text.replace(/^answer:\s*/i, "") }));
    const body = (y) => (y.detail ?? "").split("\n").filter((l) => !/^###\s/.test(l)).join("\n").trim();
    const detail = [
      ...asks.map((y) => [`### ${y.letter}. ${bare(y.text)}`, y.why, y.advice && `→ ${y.advice}`, body(y)].filter(Boolean).join("\n")),
      replies.length && ["### Answers to what you asked", ...replies.map((y) => `- ${bare(y.text)}`)].join("\n"),
    ].filter(Boolean).join("\n\n");
    out.push({
      key: k, kind: asks.some((y) => y.kind === "decide") ? "decide" : "do", run: x.run, state: x.state, session_id: x.session_id, lead: x.lead,
      text: [asks.length && many(asks.length, "thing to answer", "things to answer"), replies.length && many(replies.length, "answer to what you asked", "answers to what you asked")].filter(Boolean).join(", "),
      advice: asks.length ? "" : 'nothing to decide; say "read" to clear them', why: "", pr: null, url: null, tag: null, parts: [...asks, ...replies], detail,
      detailRefs: [...new Set(asks.flatMap((y) => y.detailRefs ?? []))], links: Object.assign({}, ...all.map((y) => y.links ?? {})),
    });
  }
  return { items: out, letters: kept };
}
// An item's number is bold text in a bullet, never "16.": markdown renders that as a numbered list
// and counts 4, 16 as 4, 5, so the human answered numbers the pad didn't have.
// The lines under a grouped item, as nested markdown; `isNew(part)` adds "(new)".
const partLines = (x, isNew = () => false) => (x.parts ?? []).filter((y) => !y.reply)
  .map((y) => linked(`   - **${y.letter}** ${bare(y.text)}${[y.why, y.advice].filter(Boolean).map((t) => ` — ${t}`).join("")}${isNew(y) ? " (new)" : ""}`, y.links, md));
export const fresh = (items, prevKeys = []) => { const p = new Set(prevKeys); return items.filter((x) => !known(x, p)); };


export function markdown({ items, chase = [], untracked = [], waiting, sent = [], working = [], paused: stopped = [] }, at) {
  const out = [items.length ? `**Waiting on you** · ${at}` : `**Nothing needs you right now** · ${at}`, ""];
  for (const x of items) {
    const tail = [x.run, x.why, x.advice].filter(Boolean).join(" · ");
    out.push(linked(`- **${x.n}** ${x.kind === "answer" ? `Answer: ${x.text}` : x.text}${tail ? ` — ${tail}` : ""}`, x.links, md), ...partLines(x));
  }
  if (chase.length) {
    out.push("", "Reviews to chase");
    for (const w of chase) out.push(linked(`- ${w.text} · ${w.run}`, w.links, md));
  }
  if (untracked.length) {
    out.push("", "Your open PRs nothing here tracks");
    for (const w of untracked) out.push(linked(`- ${[w.text, w.why, w.run].filter(Boolean).join(" · ")}`, w.links, md));
  }
  if (sent.length || working.length) {
    out.push("", "Working on what you asked");
    for (const x of working) out.push(linked(`- ${x.text}${x.status ? ` — ${x.status}` : ""} · ${x.run}`, x.links, md));
    for (const x of sent) out.push(linked(`- ${x.text} — you said: ${x.answer}; the lead hasn't recorded it yet · ${x.run}`, x.links, md));
  }
  if (waiting.length) {
    out.push("", "Waiting on others");
    for (const w of waiting) out.push(linked(`- ${w.text} · ${w.run}`, w.links, md));
  }
  if (stopped.length) {
    out.push("", "Paused by you");
    for (const p of stopped) out.push(linked(`- ${pausedText(p)}`, p.links, md));
  }
  return out.join("\n") + "\n";
}

// The Pad block daily ends every reply with, from pad.json, so the human sees the same numbers
// the pad shows and daily never writes it from memory. Every item on one line with its links;
// "(new)" on items not in `prevKeys` (the keys the last block showed; null: mark nothing);
// the other lists only as counts. Returns { text, keys }.
const RECENT_PR_MS = 7 * 86400_000;
export function padBlock({ items = [], chase = [], untracked = [], waiting = [], working = [], sent = [], paused: stopped = [] }, prevKeys = null, now = Date.now()) {
  const prev = prevKeys && new Set(prevKeys);
  const out = ["**Pad**", ""];
  if (!items.length) out.push("Nothing needs you.");
  for (const x of items) {
    const tail = [x.run, x.why, x.advice].filter(Boolean).join(" · ");
    const isNew = prev && !known(x, prev);
    const text = x.text.replace(/\s*\[[^\]]+\]\s*$/, ""); // the [tag] is for agents
    out.push(linked(`- **${x.n}** ${x.kind === "answer" ? `Answer: ${text}` : text}${tail ? ` — ${tail}` : ""}${isNew && !x.parts?.some((y) => !y.reply) ? " (new)" : ""}`, x.links, md), ...partLines(x, (y) => prev && !known(y, prev)));
  }
  // A recent PR nothing tracks is named here, since daily's reply is where it gets read; older
  // ones are only counted.
  const recent = untracked.filter((x) => now - Date.parse(x.created) < RECENT_PR_MS), older = untracked.length - recent.length;
  if (recent.length) {
    out.push("", "Your open PRs nothing here tracks:");
    for (const x of recent) out.push(linked(`- ${[x.text, x.why, x.run].filter(Boolean).join(" · ")}`, x.links, md));
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const also = [
    plural(working.length + sent.length, "in progress", "in progress"),
    plural(waiting.length, "waiting on others", "waiting on others"),
    plural(chase.length, "review to chase", "reviews to chase"),
    ...(older ? [plural(older, "older open PR nothing tracks", "older open PRs nothing tracks")] : []),
  ];
  out.push("", `Also on the pad: ${also.join(", ")}.`);
  // Stopped runs holding something are named; the rest are counted.
  const holding = stopped.filter((p) => p.prs.length || (p.hidden && p.forYou)), idle = stopped.length - holding.length;
  if (stopped.length) out.push("");
  if (holding.length) out.push("Paused by you:", ...holding.map((p) => linked(`- ${pausedText(p)}`, p.links, md)));
  if (idle) out.push(`${holding.length ? plural(idle, "more paused run", "more paused runs") : plural(idle, "paused run", "paused runs")} with nothing open.`);
  return { text: out.join("\n") + "\n", keys: seenKeys(items) };
}

// What the pad's copy keys put on the clipboard, for pasting into Slack: `html` keeps every link
// (Slack pastes HTML links as links; a terminal selection keeps only the visible text) and
// `plain` writes each URL out for apps that take only text. One line per row, as the pad shows it,
// without the run's name. `rows` is a list of pad rows, or of { heading } entries.
const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function clip(rows) {
  const html = [], plain = [];
  for (const r of rows) {
    if (r.heading) { html.push(`<b>${esc(r.heading)}</b>`); plain.push(r.heading); continue; }
    const t = `${r.n ? `${r.n}. ` : ""}${r.kind === "answer" ? `Answer: ${r.text}` : r.text}`;
    html.push(linked(esc(t), r.links, (k, url) => `<a href="${esc(url)}">${k}</a>`));
    plain.push(linked(t, r.links, (k, url) => `${k} (${url})`));
    for (const y of (r.parts ?? []).filter((y) => !y.reply)) {
      const l = `${y.letter}. ${bare(y.text)}`;
      html.push(linked(esc(l), y.links, (k, url) => `<a href="${esc(url)}">${k}</a>`));
      plain.push(linked(l, y.links, (k, url) => `${k} (${url})`));
    }
  }
  return { html: html.join("<br>"), plain: plain.join("\n") };
}

// Links for the PR numbers and ticket ids an item mentions: { "#123": url, "ABC-12": url }.
// `repo` is the run's "owner/name" (or null); `tickets` is { url: "...{id}...", teams?: ["ABC"] } from the
// local links.json, so no tracker address lives in this repo.
// A bare "#N" goes to prRepo[N] when known (the run can span repos), else to `repo`; a ref that
// names its repo ("name#N", "owner/name#N") goes there, with `owner` for a bare name.
export function links(x, { repo, tickets, prRepo = {} } = {}) {
  const out = {};
  const s = [x.text, x.advice].filter(Boolean).join(" ");
  const owner = repo?.split("/")[0];
  for (const [, n] of s.matchAll(/(?<![\w/-])#(\d{2,})\b/g)) {
    const r = prRepo[n] ?? repo;
    if (r) out[`#${n}`] = `https://github.com/${r}/pull/${n}`;
  }
  for (const [ref, o, name, n] of s.matchAll(/(?<![\w./-])(?:([\w.-]+)\/)?([A-Za-z][\w.-]*)#(\d+)\b/g)) {
    if (o || owner) out[ref] = `https://github.com/${o ?? owner}/${name}/pull/${n}`;
  }
  if (x.pr && x.url) out[`#${x.pr}`] = x.url;
  if (tickets?.url) {
    for (const [id, team] of s.matchAll(/\b([A-Z]{2,})-\d+\b/g)) {
      if (tickets.teams && !tickets.teams.includes(team)) continue;
      out[id] = tickets.url.replace("{id}", id);
    }
  }
  return out;
}

// `s` with every key of `map` replaced by as(key, url).
export function linked(s, map, as) {
  const keys = Object.keys(map ?? {}).sort((a, b) => b.length - a.length);
  if (!s || !keys.length) return s;
  const esc = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return s.replace(new RegExp(`(?<![\\w/\\[])(${esc.join("|")})(?![\\w\\]])`, "g"), (k) => as(k, map[k]));
}
const md = (k, url) => `[${k}](${url})`;

// Items the human has answered in daily (`pad.js --answered N …`) leave the numbered list at once
// and wait, dimmed, until the lead removes them from its For you. `marks` is
// { key: { answer, at, text } }; a mark whose item has gone is dropped after MARK_MS.
// An answer covers only the question it was given to (`text`). A lead that asks something else
// under the same tag gets the item listed again, with the earlier answer beside it: showing a
// reworded question twice costs a glance, hiding a new one stalls the run.
// Returns { items, sent, marks }.
const sameAsk = (a, b) => { const f = (t) => (t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); return f(a) === f(b); };
export const MARK_MS = 24 * 3600_000;
export function answered(items, marks = {}, now = Date.now()) {
  const keep = {}, sent = [], open = [], moved = new Set();
  for (const x of items) {
    const k = x.key in marks ? x.key : x.alias && x.alias in marks ? x.alias : null;
    if (!k) { open.push(x); continue; }
    // "Approve #N" or "Merge #N" under the tag of an answered question is the next step, not the
    // question again.
    if (x.key.startsWith("pr:") && marks[k].text && !/^(?:merge|approve)\b/i.test(marks[k].text)) { moved.add(k); open.push(x); continue; }
    const m = keep[x.key] = marks[k].text == null ? { ...marks[k], text: x.text } : marks[k];
    moved.add(k);
    if (sameAsk(m.text, x.text)) sent.push({ ...x, answer: m.answer });
    else open.push({ ...x, again: `${x.key}@${m.at}`, why: [x.why, `asked again; you said: ${m.answer}`].filter(Boolean).join(" · ") });
  }
  // A mark whose item is missing this pass (checks restarting, a state.md mid-write) is kept for a
  // day, so the item doesn't come back as unanswered when it reappears.
  for (const [k, m] of Object.entries(marks)) {
    if (!(k in keep) && !moved.has(k) && now - Date.parse(m.at) < MARK_MS) keep[k] = m;
  }
  return { items: open, sent, marks: keep };
}

export { KINDS };
