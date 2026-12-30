#!/usr/bin/env node
// pad.js: the pane beside daily that lists what needs you, numbered, on one screen. It reads every
// open orchestrate run's state.md, GitHub's merge verdicts, and writes
// the same list to <state>/pad.md and pad.json, so daily answers "2 yes" from the file you see.
// It uses no model. When something new needs you it reports "blocked" to Rex (OSC 7501), so the
// sidebar, notification and Dock badge come from Rex itself.
//   node tui/pad.js             the pane (runs in the home session)
//   node tui/pad.js --selected  print the selected item's session (Cmd-Shift-G goes there)
import { writeFileSync, readFileSync, mkdirSync, appendFileSync, renameSync, existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { join, basename, dirname } from "node:path";
import { listRuns } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { rexSession } from "./lib/leads.js";
import { paneProcess, isClaude } from "./lib/panes.js";
import { tables, section, decisions, reportsIn } from "./lib/state.js";
import { loadPunted, stoppedLine } from "./lib/punted.js";
import { mergeVerdict, SLOW_TTL, myOpenPrs, promotions, forget, me, reportErrors } from "./lib/merge.js";
import { watch } from "node:fs";
import { ROOTS } from "./runs.js";
import { stateHome, exec } from "./lib/host.js";
import { collect, number, fresh, markdown, links, linked, answered, chase, untracked, clip, paused, pausedText, group, seenKeys, HOLD_MS } from "./pad-model.js";
import { homedir } from "node:os";

import { readOrg, originOf, workOnly } from "./lib/workonly.js";
import { prStats } from "./lib/prstats.js";
import { repoOfPr, reposNamed } from "./lib/prrepo.js";
import { listAgents } from "./agents.js";
import { copyRich } from "./lib/clipboard.js";
import { mdToHtml } from "./lib/mdhtml.js";
import { fileToRead, openReader } from "./lib/reader.js";
const POLL_MS = 5_000;
const RECENT_S = 14 * 86400; // a run untouched this long is left off
const P = (f) => join(stateHome(), f);
const log = (...a) => { try { appendFileSync(P("pad.log"), `${new Date().toISOString()} ${a.join(" ")}\n`); } catch {} };
const readJson = (f, d) => { try { return JSON.parse(readFileSync(P(f), "utf8")); } catch { return d; } };
const writeAtomic = (f, s) => { const tmp = P(`${f}.tmp`); writeFileSync(tmp, s); renameSync(tmp, P(f)); };

// `pad.js --answered N "<answer>"` (daily runs it after acting on item N): the item moves to
// "Answered, waiting on the lead" at once, instead of waiting for the lead to edit its state.md.
function markAnswered(it, answer) {
  const marks = readJson("pad-answered.json", {});
  for (const x of it.parts ?? [it]) marks[x.key] = { answer: answer || "answered", at: new Date().toISOString(), text: x.reply ? `Answer: ${x.text}` : x.text };
  writeAtomic("pad-answered.json", JSON.stringify(marks, null, 2));
  writeFileSync(P("pad-refresh"), new Date().toISOString());
}
// Item "2", or only some lines of a grouped one: "2b", "2bd".
const padItem = (arg) => {
  const [, n, only] = /^(\d+)([a-z]*)$/i.exec(String(arg)) ?? [];
  const it = readJson("pad.json", { items: [] }).items.find((x) => String(x.n) === n);
  if (!it) { console.error(`no item ${arg} on the pad`); process.exit(1); }
  if (!only) return it;
  const parts = [...only.toLowerCase()].map((l) => it.parts?.find((x) => x.letter === l));
  if (parts.includes(undefined)) { console.error(`item ${n} has no line ${[...only].filter((_, i) => !parts[i]).join(", ")}`); process.exit(1); }
  return { ...it, parts };
};
if (process.argv[2] === "--answered") {
  const it = padItem(process.argv[3]);
  markAnswered(it, process.argv.slice(4).join(" "));
  console.log(`${it.n}. ${it.text} → answered`);
  process.exit(0);
}

// `pad.js --answer N "<answer>"`: hand the human's answer on item N to its run's lead. It is
// appended to the run's inbox.md first, so it survives a lead that is dead or compacting (the
// lead reads inbox.md when it resumes), then typed to the lead if its pane runs Claude Code, and
// the item is marked answered. Exits 1 only when the answer couldn't be saved.
if (process.argv[2] === "--answer") {
  const it = padItem(process.argv[3]);
  const answer = process.argv.slice(4).join(" ").trim();
  if (!answer) { console.error("usage: pad --answer N \"<answer>\""); process.exit(1); }
  if (!it.state) { console.error(`item ${it.n} has no run to answer (${it.kind})`); process.exit(1); }
  const bare = (x) => x.text.replace(/\s*\[[^\]]+\]\s*$/, ""), what = bare(it);
  const tag = it.tag ? `[${it.tag}] ` : "", at = `${new Date().toISOString().slice(0, 16)}Z`;
  // A grouped item: one inbox line per question, with the letter the answer refers to, and one
  // line for the answers the human has now read.
  const asks = (it.parts ?? []).filter((x) => !x.reply), read = (it.parts ?? []).filter((x) => x.reply);
  const lines = it.parts ? asks.map((x) => `- ${at} ${x.tag ? `[${x.tag}] ` : ""}(${x.letter}) "${bare(x)}": ${answer}`) : [`- ${at} ${tag}"${what}": ${answer}`];
  if (read.length) lines.push(`- ${at} Read by the human, remove from For you: ${read.map((x) => (x.tag ? `[${x.tag}]` : `"${bare(x)}"`)).join(" ")}${asks.length ? "" : ` (they said: ${answer})`}`);
  appendFileSync(join(dirname(it.state), "inbox.md"), lines.join("\n") + "\n");
  let told = "saved to inbox.md only: ";
  if (!it.session_id || !it.lead) told += "the run names no lead pane";
  else if (!isClaude(await paneProcess(it.session_id, it.lead))) told += "the lead's pane isn't running Claude Code; it reads inbox.md when it resumes";
  else {
    const msg = it.parts
      ? `From the human via daily, on your For you items (${asks.map((x) => `${x.letter} = ${x.tag ?? bare(x)}`).join(", ") || "the answers they asked for"}): ${answer}. inbox.md has one line per item; record each in state.md and clear those inbox lines.`
      : `From the human via daily, on your For you item ${tag}"${what}": ${answer}. It is in inbox.md too; record it in state.md and clear that inbox line.`;
    const sent = await exec("rex", ["send", "-s", it.session_id, "-b", it.lead, msg]);
    const enter = sent.code === 0 ? await exec("rex", ["send-key", "-s", it.session_id, "-b", it.lead, "enter"]) : sent;
    told = enter.code === 0 ? "sent to the lead and saved to inbox.md" : `saved to inbox.md only: typing to the lead failed (${(enter.stderr || "").trim().slice(0, 100)})`;
  }
  markAnswered(it, answer);
  console.log(`${it.n}. ${what} → ${told}`);
  process.exit(0);
}

if (process.argv[2] === "--selected") {
  const pad = readJson("pad.json", { items: [] });
  const sel = readJson("pad-selected.json", {});
  const it = [...pad.items, ...(pad.chase ?? []), ...(pad.untracked ?? []), ...(pad.waiting ?? [])].find((x) => x.key === sel.key);
  console.log(it?.session_id ?? "");
  process.exit(0);
}

const C = { // Catppuccin Mocha, as the board
  text: "\x1b[38;2;205;214;244m", sub: "\x1b[38;2;166;173;200m", dim: "\x1b[38;2;108;112;134m",
  red: "\x1b[38;2;243;139;168m", peach: "\x1b[38;2;250;179;135m", yellow: "\x1b[38;2;249;226;175m",
  green: "\x1b[38;2;166;227;161m", blue: "\x1b[38;2;137;180;250m", mauve: "\x1b[38;2;203;166;247m",
  sel: "\x1b[48;2;49;50;68m", bold: "\x1b[1m", off: "\x1b[0m",
};
// The number's colour says what kind of item it is; the text itself says what to do.
const KIND = { incident: [C.red], decide: [C.peach], do: [C.yellow], merge: [C.green], promo: [C.mauve], answer: [C.blue] };
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, "")].length;
function wrap(text, n, indent = "") {
  const out = [];
  let line = "";
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    if (line && vis(line) + 1 + vis(w) > n - indent.length) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out.map((l, i) => (i ? indent : "") + l);
}
const hhmm = (d = new Date()) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;

// ---------- reading the world ----------
const repos = {}; // run -> "owner/name"
// A worktree's origin remote is the repo its work is in, exactly.
// A miss (no worktree yet, no PR link yet) is asked again after MISS_MS instead of kept forever.
const remotes = {}; // dir -> "owner/name"
const missed = {}; // dir or "run:<run>" -> when it was last not found
const MISS_MS = 10 * 60_000;
const recentMiss = (k) => Date.now() - (missed[k] ?? 0) < MISS_MS;
async function remoteOf(dir) {
  if (dir in remotes) return remotes[dir];
  if (recentMiss(dir)) return null;
  const repo = await originOf(dir);
  if (!repo) { missed[dir] = Date.now(); return null; }
  return (remotes[dir] = repo);
}
async function repoOf(text, run) {
  if (run in repos) return repos[run];
  if (recentMiss(`run:${run}`)) return null;
  // The run's worktrees say exactly which repos it works in: the one most of them are in is the
  // run's repo. The first PR link in the text is only a guess (a run that mentions a website PR
  // first is not a website run), so it is used only when no worktree is left.
  const dirs = tables(text).units.map((u) => u.worktree).filter((w) => w?.startsWith("/"));
  const counts = {};
  for (const d of dirs) { const r = await remoteOf(d); if (r) counts[r] = (counts[r] ?? 0) + 1; }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (top) return (repos[run] = top);
  const pull = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(text);
  if (!pull) { missed[`run:${run}`] = Date.now(); return null; }
  return (repos[run] = pull[1]);
}

// GitHub asks still out. Just after the pad starts, before any verdict is back, a For you merge
// line would show as mergeable on the lead's word and leave seconds later, waking daily for
// nothing: so for STARTUP_MS the pad keeps the files it wrote last until the asks are answered.
const STARTUP_MS = 30_000, startedAt = Date.now();
let outstanding = 0;
const asking = (p) => { outstanding++; return p.finally(() => { outstanding--; }); };
const settling = () => Date.now() - startedAt < STARTUP_MS && outstanding > 0;
// verdicts: "<run>#<pr>" -> mergeVerdict(), since two repos can have a PR with the same number.
const verdicts = {}, promosByRepo = {};
let mine = []; // your open PRs, from GitHub
// The repo each run's bare "#N" is in, looked up in the background (lib/prrepo.js); a lookup
// that lands redraws the pad. Until then the run's own repo is used.
const prRepos = {}, prPending = new Set();
// A unit row names its PR and worktree: the worktree's origin is the PR's repo, exactly.
const unitRepos = {}; // "<run>#<n>" -> "owner/name", from unit rows
async function readUnitRepos(run, text) {
  for (const u of tables(text).units) {
    const n = /^#(\d+)$/.exec(u.pr ?? "")?.[1];
    if (!n || !u.worktree?.startsWith("/")) continue;
    const r = await remoteOf(u.worktree);
    if (r) unitRepos[`${run}#${n}`] = r;
  }
}
function prRepo(run, n, candidates) {
  const k = `${run}#${n}`;
  if (unitRepos[k]) return unitRepos[k];
  if (k in prRepos) return prRepos[k];
  if (!prPending.has(k)) {
    prPending.add(k);
    repoOfPr(n, candidates).then((r) => { if (r) { prRepos[k] = r; soon(); } })
      .catch(() => {}).finally(() => setTimeout(() => prPending.delete(k), 60_000));
  }
  return null;
}
// Your GitHub login, asked once (a failure asks again next pass).
// GitHub failures go to pad.log, at most once per key every 10 minutes.
const errLogged = {};
reportErrors((key, e) => {
  if (Date.now() - (errLogged[key] ?? 0) < 10 * 60_000) return;
  errLogged[key] = Date.now();
  log(`GitHub ask failed (${key}):`, String(e?.message ?? e).split("\n")[0].slice(0, 200));
});
let myLogin = null;
async function look() {
  if (!myLogin) myLogin = await me().catch(() => null);
  const all = await workOnly(await listRuns(), readOrg(), remoteOf);
  const punted = loadPunted(all);
  const now = Date.now() / 1000;
  const open = all.filter((r) => r.text && !/^\*\*Closed:\*\*/m.test(r.text) && !punted.has(r.run) && now - r.mtime < RECENT_S);
  const runs = open.map((r) => ({ run: r.run, state: r.path, ...(rexSession(r.text) ?? {}) }));
  const forYou = forYouByRun(open), review = reviewByRun(open);
  const asked = Object.fromEntries(open.map((r) => [r.run, section(r.text, "Asked by you") ?? []]));
  // A run whose repo can't be found (no PR link in its state, worktrees gone) is most likely in
  // the repo most runs are in.
  const found = {};
  for (const r of open) found[r.run] = await repoOf(r.text, r.run);
  const counts = {};
  for (const r of Object.values(found).filter(Boolean)) counts[r] = (counts[r] ?? 0) + 1;
  const usual = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const owner = usual?.split("/")[0];
  const org = readOrg() ?? owner; // whose PRs of yours are counted and listed
  statsSoon(org);
  // Every repo any open run names: where a bare "#N" may be.
  const named = Object.fromEntries(open.map((r) => [r.run, reposNamed(r.text, owner)]));
  const everyRepo = [...new Set([...Object.values(found), ...Object.values(named).flat(), ...Object.values(remotes), usual].filter(Boolean))];
  const candidatesOf = (run) => [found[run] ?? usual, ...(named[run] ?? []), ...everyRepo];
  for (const r of open) await readUnitRepos(r.run, r.text);
  const repoBySession = {}, runRepo = {};
  for (const r of open) {
    const repo = found[r.run] ?? usual;
    if (!repo) continue;
    runRepo[r.run] = repo;
    const sid = rexSession(r.text)?.session_id;
    if (sid) repoBySession[sid] = repo;
    const prs = [...(forYou[r.run] ?? []), ...(review[r.run] ?? [])].flatMap((x) => x.prs ?? [x.pr]).filter(Boolean);
    // A verdict that changes redraws at once instead of waiting for the next pass.
    for (const pr of new Set(prs)) asking(mergeVerdict(prRepo(r.run, pr, candidatesOf(r.run)) ?? repo, pr)).then((v) => {
      if (!v) return;
      const k = `${r.run}#${pr}`;
      const changed = verdicts[k]?.state !== v.state || verdicts[k]?.why !== v.why;
      verdicts[k] = v;
      if (changed) soon();
    }).catch(() => {});
    if (!(repo in promosByRepo)) promosByRepo[repo] = [];
    promotions(repo).then((l) => {
      const changed = JSON.stringify(promosByRepo[repo]) !== JSON.stringify(l ?? []);
      promosByRepo[repo] = l ?? [];
      if (changed) soon();
      for (const p of (l ?? []).filter((y) => y.state === "approved")) mergeVerdict(repo, p.pr).then((v) => {
        const k = `promo#${p.pr}`, was = verdicts[k];
        if (!v) return;
        verdicts[k] = v;
        if (was?.state !== v.state || was?.why !== v.why) soon();
      }).catch(() => {});
    }).catch(() => {});
  }
  // Promotions only from the repos open runs are in now.
  const live = new Set(Object.values(runRepo));
  const promos = Object.entries(promosByRepo).filter(([repo]) => live.has(repo)).flatMap(([, l]) => l);
  const got = collect({ runs, forYou, review, verdicts, promos, asked, me: myLogin });
  // Each tagged item carries its Decisions entry, so "what is 3" is answered without a trip to
  // the lead, and the report files that entry names.
  const entries = Object.fromEntries(open.map((r) => [r.run.replace(/^\d{4}-\d{2}-\d{2}-/, ""), { dir: dirname(r.path), by: decisions(r.text) }]));
  for (const x of got.items) {
    const e = x.tag && entries[x.run];
    const detail = e?.by[x.tag];
    if (!detail) continue;
    x.detail = detail;
    const refs = reportsIn(detail).map((p) => join(e.dir, p)).filter((p) => existsSync(p));
    if (refs.length) x.detailRefs = refs;
  }
  const tickets = readLinks();
  // Review waits leave Waiting on others for their own ranked list.
  Object.assign(got, chase(got));
  for (const x of [...got.items, ...got.chase, ...got.waiting, ...got.working]) {
    const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(x.url ?? "")?.[1] ?? (x.state && runRepo[basename(dirname(x.state))]) ?? repoBySession[x.session_id] ?? usual;
    const prRepo_ = {};
    const bare = [x.pr, ...[x.text, x.advice].filter(Boolean).join(" ").matchAll(/(?<![\w/-])#(\d{2,})\b/g)].map((m) => (Array.isArray(m) ? m[1] : m)).filter(Boolean);
    // Rows carry the run's short name; its folder (from the state path) is the full one.
    const run = x.state ? basename(dirname(x.state)) : null;
    for (const n of new Set(bare.map(String))) { const r = run && prRepo(run, n, candidatesOf(run)); if (r) prRepo_[n] = r; }
    if (x.pr && !x.url && (prRepo_[x.pr] ?? repo)) x.url = `https://github.com/${prRepo_[x.pr] ?? repo}/pull/${x.pr}`;
    x.links = links(x, { repo, tickets, prRepo: prRepo_ });
  }
  // Your open PRs that none of those rows mention. The list and each verdict come in the
  // background and redraw the pad when they change.
  if (org) myOpenPrs(org).then((l) => {
    if (!l || JSON.stringify(l) === JSON.stringify(mine)) return;
    mine = l;
    soon();
  }).catch(() => {});
  // Every stopped run, punted (off the pad) or paused (on it), with how long and what it holds.
  const stopped = all.filter((r) => r.text && !/^\*\*Closed:\*\*/m.test(r.text) && now - r.mtime < RECENT_S && (punted.has(r.run) || stoppedLine(r.text)));
  got.paused = paused({ runs: stopped.map((r) => ({ run: r.run, text: r.text, hidden: punted.has(r.run), forYou: section(r.text, "For you")?.length ?? 0 })), prs: mine, usual });
  const isPunted = (r) => r.text && punted.has(r.run) && !/^\*\*Closed:\*\*/m.test(r.text);
  got.untracked = untracked({ prs: mine, shown: [...got.items, ...got.chase, ...got.waiting, ...got.working, ...got.paused], punted: all.filter(isPunted).map((r) => r.text), open, usual, verdicts });
  for (const x of got.untracked) {
    const repo = x.key.slice("untracked:".length).split("#")[0], k = `${repo}#${x.pr}`;
    mergeVerdict(repo, x.pr, SLOW_TTL).then((v) => {
      const was = verdicts[k];
      if (!v) return;
      verdicts[k] = v;
      if (was?.state !== v.state || was?.why !== v.why) soon();
    }).catch(() => {});
  }
  return got;
}

// The ticket tracker's address, kept out of this public repo: ~/.config/rex-config/links.json
// is { "tickets": { "url": "https://tracker/issue/{id}", "teams": ["ABC"] } }.
function readLinks() {
  try { return JSON.parse(readFileSync(join(homedir(), ".config/rex-config/links.json"), "utf8")).tickets ?? null; } catch { return null; }
}
const osc8 = (k, url) => `\x1b]8;;${url}\x1b\\${k}\x1b]8;;\x1b\\`;

// ---------- status to Rex (OSC 7501) ----------
let lastStatus = "";
function status(items, isNew) {
  const state = items.length ? "blocked" : "idle";
  const msg = items.length ? `${items.length} need${items.length === 1 ? "s" : ""} you: ${items[0].text}` : "";
  const sig = `${state}:${msg}`;
  if (sig === lastStatus && !isNew) return;
  lastStatus = sig;
  // A new item re-raises the flag: idle first, so Rex treats it as a fresh report.
  if (isNew && state === "blocked") process.stdout.write("\x1b]7501;state=idle:app=pad\x1b\\");
  const b64 = Buffer.from(msg.slice(0, 200)).toString("base64");
  process.stdout.write(state === "blocked" ? `\x1b]7501;state=blocked:kind=question:app=pad:msg=${b64}\x1b\\` : "\x1b]7501;state=idle:app=pad\x1b\\");
}

// ---------- drawing ----------
const ui = { items: [], chase: [], waiting: [], untracked: [], sent: [], working: [], paused: [], sel: 0, note: "", at: "", lineMap: {}, top: 0, follow: true };
const selectable = () => [...ui.items, ...ui.chase, ...ui.untracked, ...ui.waiting];
// Your PR counts in the org of the repo most runs are in: refreshed every 15 minutes, in the
// background, and kept in pad-stats.json so a restart shows the last counts at once.
const STATS_MS = 15 * 60_000;
let stats = readJson("pad-stats.json", null), statsBusy = false;
function statsSoon(owner) {
  if (!owner || statsBusy || (stats?.owner === owner && stats.open != null && Date.now() - stats.at < STATS_MS)) return;
  statsBusy = true;
  prStats(owner).then((got) => {
    if (got) { stats = { ...got, owner }; writeAtomic("pad-stats.json", JSON.stringify(stats)); render(); }
  }).catch((e) => log("PR stats failed:", e.message)).finally(() => { statsBusy = false; });
}
// Agents across every Rex session: how many are working, of how many open. Listing them costs
// several rex calls per session (about a hundred in all), so it runs once a minute.
let agentCount = null, agentsBusy = false;
function countAgents() {
  if (agentsBusy) return;
  agentsBusy = true;
  listAgents().then((list) => {
    const next = { working: list.filter((a) => a.status === "working").length, all: list.length };
    if (next.working !== agentCount?.working || next.all !== agentCount?.all) { agentCount = next; render(); }
  }).catch((e) => log("agent count failed:", e.message)).finally(() => { agentsBusy = false; });
}
function statsLine() {
  const parts = [];
  if (stats?.open != null) { // counts saved before open PRs were counted are skipped
    const m = stats.merged;
    parts.push(`${C.dim}Your PRs  ${C.off}${C.green}merged${C.off}${C.dim} ${m.today} today · ${m.week} week · ${m.month} month · ${m.all} all   ${C.off}${C.blue}open now${C.off}${C.dim} ${stats.open}${C.off}`);
  }
  if (agentCount) parts.push(`${C.peach}agents${C.off}${C.dim} ${agentCount.working} working of ${agentCount.all}${C.off}`);
  return parts.length ? parts.join("   ") : null;
}

// A Decisions entry without its `### TAG title` heading, blank lines dropped.
const preview = (detail) => detail.split("\n").filter((l) => l.trim() && !/^###\s/.test(l));

// `v` on an item with a detail: its whole Decisions entry, until `v` or Esc.
function renderDetail(x) {
  const cols = process.stdout.columns || 60, rows = process.stdout.rows || 30;
  const out = [`${C.bold}${String(x.n).padStart(2)}. ${x.text.replace(/\s*\[[^\]]+\]\s*$/, "")}${C.off}`, `${C.dim}${x.run}${x.tag ? ` ${x.tag}` : ""}${x.advice ? ` · ${x.advice}` : ""}${C.off}`, ""];
  for (const l of x.detail.split("\n")) {
    const head = /^###\s/.test(l);
    for (const w of wrap(l.replace(/^###\s+/, ""), cols - 2, "  ")) out.push(head ? `${C.bold}${w}${C.off}` : `${C.text}${linked(w, x.links, osc8)}${C.off}`);
  }
  if (x.detailRefs?.length) { out.push(""); for (const r of x.detailRefs) out.push(`${C.dim}report: ${osc8(r, `file://${r}`)}${C.off}`); }
  const body = out.slice(0, rows - 1);
  if (out.length > body.length) body[body.length - 1] = `${C.dim}  … ${out.length - body.length + 1} more lines: m opens the file${C.off}`;
  process.stdout.write("\x1b[H" + body.map((l) => l + "\x1b[K").join("\r\n") + "\x1b[J" + `\x1b[${rows};1H${C.dim}v or esc back · m read file · c copy this detail · ⏎ open${C.off}\x1b[K`);
}

function render() {
  const viewing = ui.view && selectable().find((x) => x.key === ui.view && x.detail);
  if (viewing) { ui.lineMap = {}; renderDetail(viewing); return; }
  ui.view = null;
  const cols = process.stdout.columns || 60, rows = process.stdout.rows || 30;
  const out = [], map = {};
  const push = (s, i) => { if (i != null) map[out.length + 1] = i; out.push(s); };
  const n = ui.items.length;
  push(`${C.bold}${n ? `${C.red}Waiting on you` : `${C.green}Nothing needs you right now`}${C.off}${C.dim} · ${ui.at}${C.off}`);
  push("");
  ui.items.forEach((x, i) => {
    const [col] = KIND[x.kind];
    const on = i === ui.sel ? C.sel : "";
    const head = `${on}${col}${C.bold}${String(x.n).padStart(2)}.${C.off}${on} `;
    const tag = (/\s*\[([^\]]+)\]\s*$/.exec(x.text) ?? [])[1];
    const text = (x.kind === "answer" ? `Answer: ${x.text}` : x.text).replace(/\s*\[[^\]]+\]\s*$/, "");
    wrap(text, cols - 4, "    ").forEach((l, j) => push(`${j ? on : head}${C.text}${linked(l, x.links, osc8)}${C.off}`, i));
    for (const y of (x.parts ?? []).filter((y) => !y.reply)) {
      const l = [y.text.replace(/\s*\[[^\]]+\]\s*$/, ""), y.why].filter(Boolean).join(" · ");
      wrap(l, cols - 7, "").forEach((w, j) => push(`${on}    ${C.bold}${j ? " " : y.letter}${C.off}${on}  ${C.text}${linked(w, y.links, osc8)}${C.off}`, i));
      if (y.advice) for (const w of wrap(`→ ${y.advice}`, cols - 7, "")) push(`${on}       ${C.dim}${linked(w, y.links, osc8)}${C.off}`, i);
    }
    const tail = [tag ? `${x.run} ${tag}` : x.run, x.why, x.advice].filter(Boolean).join(" · ");
    for (const l of wrap(tail, cols - 4, "    ")) push(`${on}    ${C.dim}${linked(l.trimStart(), x.links, osc8)}${C.off}`, i);
    // The selected item previews its Decisions entry; `v` shows all of it.
    if (on && x.parts) push(`${on}    ${C.dim}│ v: background and answers${C.off}`, i);
    else if (on && x.detail) {
      const lines = preview(x.detail);
      for (const l of lines.slice(0, 2)) push(`${on}    ${C.dim}│ ${l.length > cols - 7 ? `${l.slice(0, cols - 8)}…` : l}${C.off}`, i);
      push(`${on}    ${C.dim}│ v: full detail${lines.length > 2 ? ` (${lines.length} lines)` : ""}${C.off}`, i);
    }
  });
  if (ui.chase.length) {
    push("");
    push(`${C.bold}${C.peach}Reviews to chase${C.off}`);
    ui.chase.forEach((w, j) => {
      const i = n + j, on = i === ui.sel ? C.sel : "";
      wrap(w.text, cols - 4, "    ").forEach((l, k) => push(`${on}${k ? "" : `${C.peach} → `}${C.text}${linked(l, w.links, osc8)}${C.off}`, i));
      push(`${on}    ${C.dim}${w.run}${C.off}`, i);
    });
  }
  if (ui.untracked.length) {
    push("");
    push(`${C.bold}${C.yellow}Your open PRs nothing here tracks${C.off}`);
    ui.untracked.forEach((w, j) => {
      const i = n + ui.chase.length + j, on = i === ui.sel ? C.sel : "";
      push(`${on}${C.yellow} ? ${C.text}${linked(wrap(w.text, cols - 4)[0], w.links, osc8)}${C.off}`, i);
      push(`${on}    ${C.dim}${wrap([w.why, w.run].filter(Boolean).join(" · "), cols - 5)[0]}${C.off}`, i);
    });
  }
  if (ui.sent.length || ui.working.length) {
    push("");
    push(`${C.bold}${C.blue}Working on what you asked${C.off}`);
    for (const x of ui.working) {
      wrap(`${x.text}${x.status ? ` — ${x.status}` : ""}`, cols - 4, "    ").forEach((l, j) => push(`${j ? "" : `${C.blue} ⟳ `}${C.text}${linked(l, x.links, osc8)}${C.off}`));
      push(`    ${C.dim}${x.run}${C.off}`);
    }
    for (const x of ui.sent) {
      wrap(`${x.text} — you said: ${x.answer}`, cols - 4, "    ").forEach((l, j) => push(`${j ? "" : `${C.blue} ✓ `}${C.text}${linked(l, x.links, osc8)}${C.off}`));
      push(`    ${C.dim}${x.run} · the lead hasn't recorded it yet${C.off}`);
    }
  }
  if (ui.waiting.length) {
    push("");
    push(`${C.dim}Waiting on others${C.off}`);
    ui.waiting.forEach((w, j) => {
      const i = n + ui.chase.length + ui.untracked.length + j, on = i === ui.sel ? C.sel : "";
      push(`${on}${C.dim} · ${linked(wrap(`${w.text} · ${w.run}`, cols - 4)[0], w.links, osc8)}${C.off}`, i);
    });
  }
  if (ui.paused.length) {
    push("");
    push(`${C.dim}Paused by you${C.off}`);
    for (const p of ui.paused) wrap(pausedText(p), cols - 4).forEach((l, j) => push(`${C.dim} ${j ? "  " : "· "}${linked(l, p.links, osc8)}${C.off}`));
  }
  const foot = `${C.dim}${ui.note || "⏎ open · v detail · m read file · c copy line · C copy pad · r refresh · answer in daily: \"2 yes\""}${C.off}`;
  const stat = statsLine();
  // Scrolling: the wheel moves the view (ui.top); j/k move the selection and the view follows it.
  const avail = Math.max(3, rows - (stat ? 3 : 2));
  const selLine = Number(Object.keys(map).find((r) => map[r] === ui.sel) ?? 1) - 1;
  if (ui.follow) {
    if (selLine < ui.top + 1) ui.top = selLine - 1;
    if (selLine > ui.top + avail - 2) ui.top = selLine - avail + 2;
  }
  ui.top = Math.max(0, Math.min(ui.top, out.length - avail));
  const body = out.slice(ui.top, ui.top + avail);
  const above = ui.top, below = out.length - ui.top - body.length;
  if (above) body[0] = `${C.dim}  ↑ ${above} more · scroll or k${C.off}`;
  if (below) body[body.length - 1] = `${C.dim}  ↓ ${below} more · scroll or j${C.off}`;
  ui.lineMap = {};
  body.forEach((_, j) => {
    const i = map[ui.top + j + 1];
    if (i != null && !(above && j === 0) && !(below && j === body.length - 1)) ui.lineMap[j + 1] = i;
  });
  process.stdout.write("\x1b[H" + body.map((l) => l + "\x1b[K").join("\r\n") + "\x1b[J" + (stat ? `\x1b[${rows - 1};1H${stat}\x1b[K` : "") + `\x1b[${rows};1H${foot}\x1b[K`);
}

// ---------- acting on an item ----------
async function appClient() {
  const r = await exec("rex", ["client", "ls", "--json"]);
  const list = r.code === 0 ? JSON.parse(r.stdout).clients ?? [] : [];
  return list.find((c) => c.info?.kind === "app" && c.connection_state === "connected")?.client_id ?? null;
}
async function go(x) {
  if (x.url && (x.kind === "merge" || x.kind === "promo" || !x.session_id)) { execFile("open", [x.url]); return; }
  if (!x.session_id) { ui.note = "nothing to open for this one"; return; }
  if (x.window_id) await exec("rex", ["focus", "-s", x.session_id, x.window_id]);
  const client = await appClient();
  const r = client ? await exec("rex", ["-C", client, "do", "session.select", `session_id=${x.session_id}`]) : { code: 1 };
  if (r.code !== 0) ui.note = "press ⌘⇧G to go there (or turn on Remote Control in Rex's settings)";
}
function remember() {
  const it = selectable()[ui.sel];
  try { writeFileSync(P("pad-selected.json"), JSON.stringify({ key: it?.key ?? null })); } catch {}
}

// ---------- main ----------
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, (e) => { try { log(`${ev}:`, e?.stack ?? e); } catch {} process.exit(1); });

async function pass() {
  try {
    const got = await look();
    if (settling()) { soon(1000); return; }
    const prev = readJson("pad-state.json", { numbers: {} });
    const { items: open, sent, marks } = answered(got.items, readJson("pad-answered.json", {}));
    const grouped = group(open, prev.numbers, prev.letters);
    // A state file from before `seen` existed: treat every saved number as just seen, so none is lost.
    const numbered = number(grouped.items, prev.numbers, prev.seen ?? Object.fromEntries(Object.keys(prev.numbers).map((k) => [k, Date.now()])));
    const items = [...numbered.items].sort((a, b) => a.n - b.n);
    const { waiting, working, paused: stopped } = got, toChase = got.chase ?? [], numbers = numbered.numbers, loose = got.untracked ?? [];
    writeAtomic("pad-answered.json", JSON.stringify(marks, null, 2));
    // What was listed in the last HOLD_MS is known, so a line that drops out for a pass isn't new.
    const told = Object.fromEntries(Object.entries(prev.told ?? {}).filter(([, t]) => Date.now() - t < HOLD_MS));
    const isNew = !!prev.told && fresh(items, Object.keys(told)).length > 0;
    for (const k of seenKeys(items)) told[k] = Date.now();
    const at = hhmm();
    const md = markdown({ items, chase: toChase, untracked: loose, waiting, sent, working, paused: stopped }, at);
    const json = JSON.stringify({ at: new Date().toISOString(), items, chase: toChase, untracked: loose, sent, working, waiting, paused: stopped }, null, 2);
    const changed = md.replace(/ · \d+:\d+/, "") !== (readJson("pad-state.json", {}).md ?? "");
    writeAtomic("pad.json", json);
    if (changed) { writeAtomic("pad.md", md); log("pad changed:", items.length, "for you,", waiting.length, "waiting"); }
    writeFileSync(P("pad-state.json"), JSON.stringify({ numbers, seen: numbered.seen, letters: grouped.letters, told, md: md.replace(/ · \d+:\d+/, "") }));
    const key = selectable()[ui.sel]?.key;
    Object.assign(ui, { items, chase: toChase, untracked: loose, waiting, sent, working, paused: stopped, at });
    const i = selectable().findIndex((x) => x.key === key);
    ui.sel = i >= 0 ? i : Math.min(ui.sel, Math.max(0, selectable().length - 1));
    status(items, isNew);
    remember();
  } catch (e) { ui.note = `couldn't read the runs: ${e.message}`; log("pass failed:", e.stack ?? e); }
  render();
}

mkdirSync(stateHome(), { recursive: true });
process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h");
const restore = () => process.stdout.write("\x1b]7501;state=idle:app=pad\x1b\\\x1b[?1000l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
let lastClick = { i: -1, t: 0 };
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
// Copy for Slack (lib/clipboard.js): HTML with links kept, and plain text.
function copy(rows, what) {
  const { html, plain } = clip(rows);
  copyRich(html, plain).then((err) => {
    ui.note = err ? `copy failed: ${err.slice(0, 60)}` : `copied ${what} for Slack, links kept`;
    render();
  });
}
function copyDetail(x) {
  copyRich(mdToHtml(x.detail), x.detail).then((err) => {
    ui.note = err ? `copy failed: ${err.slice(0, 60)}` : "copied this detail for Slack, links kept";
    render();
  });
}
function wholePad() {
  const rows = [{ heading: ui.items.length ? "Waiting on you" : "Nothing needs you right now" }, ...ui.items];
  for (const [h, l] of [["Reviews to chase", ui.chase], ["Your open PRs nothing here tracks", ui.untracked], ["Working on what you asked", ui.working], ["Waiting on others", ui.waiting]]) {
    if (l.length) rows.push({ heading: h }, ...l);
  }
  return rows;
}
process.stdin.on("data", (d) => {
  let k = d.toString();
  // A fast wheel sends several mouse events in one chunk: scroll by all of them.
  const events = [...k.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)];
  if (events.length > 1 || (events.length === 1 && events[0][0] !== k)) {
    const wheel = events.filter((e) => e[1] === "64" || e[1] === "65");
    if (wheel.length && !ui.view) {
      for (const e of wheel) ui.top += e[1] === "64" ? -3 : 3;
      ui.follow = false;
      render();
      return;
    }
    k = events[events.length - 1][0];
  }
  const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(k);
  if (m) {
    const [btn, row, press] = [+m[1], +m[3], m[4] === "M"];
    if (btn === 64 || btn === 65) { if (!ui.view) { ui.top += btn === 64 ? -3 : 3; ui.follow = false; render(); return; } k = btn === 64 ? "k" : "j"; }
    else if (btn !== 0 || !press) return;
    else {
      const i = ui.lineMap[row];
      if (i == null) return;
      const now = Date.now(), double = lastClick.i === i && now - lastClick.t < 450;
      lastClick = double ? { i: -1, t: 0 } : { i, t: now };
      ui.sel = i; remember();
      if (!double) { render(); return; }
      k = "\r";
    }
  }
  ui.note = "";
  const all = selectable();
  if (k === "\x03" || k === "q") { restore(); process.exit(0); }
  const page = Math.max(1, (process.stdout.rows || 30) - 4);
  if (["\x1b[5~", "\x1b[6~", "\x1b[H", "\x1b[F", "\x1b[1~", "\x1b[4~"].includes(k) && !ui.view) {
    ui.follow = false;
    ui.top = k === "\x1b[5~" ? ui.top - page : k === "\x1b[6~" ? ui.top + page : ["\x1b[H", "\x1b[1~"].includes(k) ? 0 : 1e9;
    render();
    return;
  }
  if (k !== "r" && k !== "C") ui.follow = true;
  if (k === "j" || k === "\x1b[B") ui.sel = Math.min(ui.sel + 1, all.length - 1);
  else if (k === "k" || k === "\x1b[A") ui.sel = Math.max(ui.sel - 1, 0);
  else if (k === "r") { forget(); soon(0); return; }
  else if (k === "v" || (k === "\x1b" && ui.view)) {
    const it = all[ui.sel];
    if (ui.view || k === "\x1b") ui.view = null;
    else if (it?.detail) ui.view = it.key;
    else ui.note = "no detail for this one: its lead hasn't written a Decisions entry";
  }
  else if (k === "c" && ui.view && all[ui.sel]?.detail) { copyDetail(all[ui.sel]); return; }
  else if (k === "c" && all[ui.sel]) { copy([all[ui.sel]], "this line"); return; }
  else if (k === "C") { copy(wholePad(), "the pad"); return; }
  else if (k === "m" && all[ui.sel]) {
    const file = fileToRead(all[ui.sel]);
    if (!file) ui.note = "no file for this one";
    else openReader(file, process.env.REX_BLOCK).then((err) => { ui.note = err ?? ""; render(); });
  }
  else if (k === "\r" && all[ui.sel]) { go(all[ui.sel]).then(render); }
  remember();
  render();
});
process.stdout.on("resize", render);
process.on("SIGTERM", () => { restore(); process.exit(0); });
// Redraw soon after anything changes: a run's state.md, or `touch
// <state>/pad-refresh` (daily does this after acting, which also re-asks GitHub). The poll is
// the fallback, and is what re-asks GitHub about PRs on its own.
let running = false, again = false, timer = null;
function soon(ms = 300) { clearTimeout(timer); timer = setTimeout(runPass, ms); }
async function runPass() {
  if (running) { again = true; return; }
  running = true;
  try { await pass(); } finally { running = false; if (again) { again = false; soon(); } }
}
for (const root of ROOTS()) {
  try { watch(root, { recursive: true }, (_, f) => { if (!f || /state\.md$/.test(f)) soon(); }); } catch {}
}
try {
  watch(stateHome(), (_, f) => { if (f === "pad-refresh") { forget(); soon(0); } });
} catch {}
runPass();
setInterval(runPass, POLL_MS);
countAgents();
setInterval(countAgents, 60_000);
