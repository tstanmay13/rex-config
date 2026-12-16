// board-model.js — pure functions that turn orchestrate runs into the board view model.
// No I/O; reuses tui/lib/state.js, forYou.js, activity.js unchanged.

import { tables, runAsk, orchWord, strictWord, prNumber, forYouSection, reviewSection } from "./lib/state.js";
import { forYouItems } from "./lib/forYou.js";
import { snapshot, record } from "./lib/activity.js";

// ---------- stage ----------

const STAGES = ["build", "self-check", "ai-review", "verify", "fix", "merge", "real-run", "done"];

function stageOf(u) {
  const s = String(u.stage ?? "").trim().toLowerCase().split(/\s/)[0];
  if (STAGES.includes(s)) return s;
  const note = String(u.status ?? "").toLowerCase();
  const hits = [
    ["self-check", /self-check/], ["ai-review", /ai-review|review round/], ["verify", /verif|recheck/],
    ["fix", /\bfix|rework|\bf\d+\b|\bred\b|finding/], ["build", /build|implement|prompted|dispatch/],
  ].map(([st, re]) => { const m = re.exec(note); return m ? [st, m.index] : null; }).filter(Boolean);
  return hits.sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
}

// ---------- unit row ----------

const isBranch = (b) => /^[\w.\/-]+$/.test(b) && !/^(detached|none|-+|n\/a)$/i.test(b);

function unitRow(u) {
  const b = (u.branch ?? "").split(/[\s,]/)[0];
  return { unit: u, branch: isBranch(b) ? b : "", number: prNumber(u.pr), stage: stageOf(u) };
}

export function unitLabel(unit) {
  const m = /^([A-Z0-9][A-Za-z0-9-]{0,5})\s+(.+)$/.exec(unit ?? "");
  return m && /[A-Z0-9]/.test(m[1][0]) ? { tag: m[1], name: m[2] } : { tag: "", name: unit ?? "" };
}

// ---------- status word ----------

const RANK = { "needs-you": 0, ready: 1, open: 2, working: 2, waiting: 3, paused: 4, dropped: 5, closed: 5, merged: 6 };

function statusWord(u) {
  const { word, rest } = orchWord(u.status);
  return { word, rest, rank: RANK[word] ?? 3 };
}

// ---------- group ----------

function groupOf(row, word) {
  const rank = RANK[word] ?? 3;
  if (rank >= 5) return "done";
  if (!row.unit) return "other";
  if (word === "ready") return "merge";
  if (word === "waiting" || word === "paused") return "waiting";
  return row.stage && row.stage !== "done" && row.stage !== "real-run" ? row.stage : "working";
}

// ---------- build the view model for a single run ----------

export function buildRunView(run) {
  // run: { run (name), path, mtime, text }
  const text = run.text ?? "";
  const t = tables(text);
  const ask = runAsk(text);
  const closed = /^\*\*Closed:\*\*/m.test(text);

  const rows = t.units.map((u) => {
    const r = unitRow(u);
    const st = statusWord(u);
    const label = unitLabel(u.unit);
    return {
      tag: label.tag,
      name: label.name,
      unit: u.unit,
      branch: r.branch,
      pr: r.number,
      stage: r.stage,
      word: st.word,
      rest: st.rest,
      rank: st.rank,
      group: groupOf(r, st.word),
    };
  });

  return { run: run.run, mtime: run.mtime, closed, ask, rows, workers: t.workers };
}

// ---------- for-you items across runs ----------

export function forYouByRun(runs) {
  const byRun = {};
  const cutoff = Date.now() / 1000 - 14 * 86400;
  for (const r of runs.filter((x) => x.mtime > cutoff).slice(0, 15)) {
    if (!r.text || /^\*\*Closed:\*\*/m.test(r.text)) continue;
    const t = tables(r.text);
    byRun[r.run] = forYouItems(r.run, {
      units: t.units,
      workers: t.workers,
      ask: runAsk(r.text),
      forYou: forYouSection(r.text),
    }, strictWord, prNumber);
  }
  return byRun;
}

// The PR a waiting line is about, or null. In "worker — hold until web with #12 is live" #12 is
// what the hold waits for, not its subject: tied to #12, the hold would go when #12 merges.
function subjectPr(text) {
  const m = /(?<![\w\/])#(\d{3,})\b/.exec(text);
  return m && !/\b(hold|holds|held|until|after)\b/i.test(text.slice(0, m.index)) ? m[1] : null;
}

// Every PR a waiting line lists, in merge order, when it starts with one: "#12 (evals), then #13
// (tools) wait on …; #14 above it …". A line that starts with words is about those words, so its
// PR is only the one it mentions.
function listedPrs(text) {
  const first = subjectPr(text);
  if (!first || !/^#\d{3,}\b/.test(text)) return first ? [first] : [];
  const more = [...text.matchAll(/(?:\bthen|\band|[,;])\s+#(\d{3,})\b/g)].filter((m) => !/\b(hold|holds|held|until|after)\b/i.test(text.slice(0, m.index))).map((m) => m[1]);
  return [...new Set([first, ...more])];
}

// PRs waiting on someone else's required review, per run: { unit, ask, pr, url }. Not the
// human's to-do, so they never count as "for you" and never alert.
export function reviewByRun(runs) {
  const byRun = {};
  for (const r of runs) {
    if (!r.text || /^\*\*Closed:\*\*/m.test(r.text)) continue;
    const lines = reviewSection(r.text);
    if (!lines?.length) continue;
    byRun[r.run] = lines.map((text) => {
      const url = (/https:\/\/github\.com\/[^\s)\]]+\/pull\/\d+/.exec(text) ?? [null])[0];
      return {
        unit: (/\[([^\]]+)\]\s*$/.exec(text) ?? [])[1] ?? "",
        ask: text.replace(/\s*\[[^\]]+\]\s*$/, ""),
        pr: subjectPr(text),
        prs: listedPrs(text),
        about: /^#\d{3,}\b/.test(text), // the line is about its PRs, so it is done when they merge
        url,
      };
    });
  }
  return byRun;
}

// ---------- activity ----------

export function recordActivity(store, runs) {
  const now = Date.now();
  let s = store ?? {};
  for (const r of runs) {
    if (!r.text) continue;
    const t = tables(r.text);
    s = record(s, r.run, snapshot(t.units, forYouSection(r.text), orchWord, prNumber), now);
  }
  return s;
}

// ---------- flags (orchestrate.flags) ----------
// Simplified for Rex: keyed by run name instead of agent address.

export function computeFlags(byRun) {
  const flags = {};
  for (const [name, items] of Object.entries(byRun)) {
    const f = { run: name, ready: 0, need: 0 };
    for (const x of items) x.word === "ready" ? f.ready++ : f.need++;
    flags[name] = f;
  }
  return flags;
}

// ---------- ago ----------

export function ago(epochSec) {
  const d = Date.now() / 1000 - epochSec;
  return d < 90 ? "just now" : d < 3600 ? `${Math.round(d / 60)}m ago` : d < 86400 ? `${Math.round(d / 3600)}h ago` : `${Math.round(d / 86400)}d ago`;
}

// ---------- short ----------

export const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
