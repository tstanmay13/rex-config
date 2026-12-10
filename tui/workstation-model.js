// workstation-model.js: pure logic for the workstation. It finds the orchestrator leads, builds
// the board's rows, picks which lead sits in the reply slot, and pulls a lead's last message out
// of its screen. No I/O, so the rules are unit tested.
import { tables, orchWord } from "./lib/state.js";

// How far a run thinks it is: { done, total } over its Units table, one unit per PR. Done is a
// merged unit (or one at stage done); dropped units don't count. Units added later raise the
// total, so it is the lead's current estimate, not a promise. null when it lists no units.
export function runProgress(text = "") {
  const units = tables(text).units.filter((u) => orchWord(u.status).word !== "dropped");
  if (!units.length) return null;
  const done = units.filter((u) => orchWord(u.status).word === "merged" || /^done$/i.test(u.stage ?? "")).length;
  return { done, total: units.length };
}

// Claude Code's own status record has no id. Child records (ours: id=orchestrate) have one.
export function ownRecord(records = []) {
  return [...records].reverse().find((r) => !r.id) ?? null;
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

export const GRACE_MS = 15_000; // an answered lead stays in the slot this long, so you see the reply land

const LINE = /^\*\*Rex session:\*\*\s*(\S+)\s*\((session:[0-9a-f-]+)\)(?:\s*·\s*lead\s+(block:[0-9a-f-]+))?/m;

// The run's Rex session line in state.md (orchestrate 0.1.6+), or null.
export function rexSession(stateText = "") {
  const m = LINE.exec(stateText);
  return m ? { label: m[1], session_id: m[2], lead: m[3] ?? null } : null;
}

// One lead per open run that names its lead block. runs: listRuns() rows. agents: listAgents()
// rows. Returns [{ run, short, block, session_id, agent }] where agent may be null (pane gone).
export function findLeads(runs, agents) {
  const byBlock = new Map(agents.map((a) => [a.address, a]));
  const leads = [];
  for (const r of runs) {
    if (!r.text || /^\*\*Closed:\*\*/m.test(r.text)) continue;
    const rs = rexSession(r.text);
    if (!rs?.lead) continue;
    leads.push({
      run: r.run, short: r.run.replace(/^\d{4}-\d{2}-\d{2}-/, ""), block: rs.lead,
      session_id: rs.session_id, agent: byBlock.get(rs.lead) ?? null, progress: runProgress(r.text),
      stateAt: r.mtime ? r.mtime * 1000 : 0,
    });
  }
  return leads;
}

// What a lead is doing, from Claude Code's own status record.
//   perm: waiting on a permission prompt   ask: asked you a question
//   turn: finished a turn and stopped       working   idle   gone (no pane)
export function leadState(agent) {
  if (!agent) return { state: "gone", since: 0, text: "" };
  const r = ownRecord(agent.records);
  const since = Date.parse(r?.updated_at ?? "") || 0;
  if (r?.state === "blocked") return { state: r.kind === "permission" ? "perm" : "ask", since, text: r.msg ?? "" };
  if (r?.state === "done") return { state: "turn", since, text: r.msg ?? "" };
  if (r?.state === "working") return { state: "working", since, text: r.msg ?? "" };
  return { state: "idle", since, text: r?.msg ?? "" };
}

const RANK = { perm: 0, ask: 1, turn: 2, working: 3, idle: 4, gone: 5 };

// Does this lead need you? A prompt or a question always does, and so does anything the run
// lists for you, even while the lead works: workers' messages wake it right after it asks you.
// A punted run (lib/punted.js) never needs you: it waits until you unpunt it.
export const needsYou = (row) => !row.punted && (row.state === "perm" || row.state === "ask" || (row.state !== "gone" && row.forYou.length > 0));

// What a lead is waiting on you for. Sending a lead home holds it until this changes: a new
// prompt or question, or a changed For you list. A working lead's status updates don't count.
export const waitKey = (row) =>
  row.state === "perm" || row.state === "ask" ? `q:${row.since}` : `f:${row.forYou.map((f) => f.key ?? f.ask).join("|")}`;

// The board: one row per lead, those needing you first (permission prompts, then questions,
// then finished turns), oldest wait first; then the rest.
// How long a lead's state.md has lagged behind its pane, in ms, or 0. The board, pad and
// alerts read only state.md, so a lead that keeps replying in its pane without updating it
// looks like it needs nothing. Flagged when its last turn ended more than 30 minutes after
// state.md last changed, and state.md is over an hour old.
export function stateLag(row, now = Date.now()) {
  // Only a lead that finished a turn: a working one's record moves while a background shell
  // runs, so its time says nothing about replies.
  if (!row?.stateAt || !row.since || row.punted || row.state !== "turn") return 0;
  if (row.since - row.stateAt < 30 * 60_000 || now - row.stateAt < 60 * 60_000) return 0;
  return now - row.stateAt;
}

export function boardRows(leads, forYou = {}, review = {}, punted = new Set()) {
  const rows = leads.map((l) => ({ ...l, ...leadState(l.agent), forYou: forYou[l.run] ?? [], review: review[l.run] ?? [], punted: punted.has(l.run) }));
  return rows.sort((a, b) => {
    if (a.punted !== b.punted) return a.punted ? 1 : -1; // punted runs sink to the bottom
    const na = needsYou(a) ? 0 : 1, nb = needsYou(b) ? 0 : 1;
    if (na !== nb) return na - nb;
    if (RANK[a.state] !== RANK[b.state]) return RANK[a.state] - RANK[b.state];
    return na === 0 ? a.since - b.since : a.short.localeCompare(b.short);
  });
}

export const MAX_SLOTS = 3;
export const MANUAL_GRACE_MS = 60_000;
// A focused pane with an empty prompt: Rex leaves focus where you last clicked, so focus alone
// can't mean you're still there. It holds a lead while it works on what you asked, then this long.
export const FOCUS_GRACE_MS = 60_000;

// Who sits in the slot column. Every lead that needs you is there (up to `max`, stacked); one
// that stops needing you leaves after GRACE_MS, so an empty column means nothing needs you.
//   slots:  [{ block, leftAt?, manual? }]   typing: { block: true } when its prompt has text
//   focused: { block: true } when its pane has keyboard focus
//   busy:   { block: true } while a turn is running (its screen says "esc to interrupt"). A
//           background task keeps Claude's status at working after the turn ends, so the
//           status alone can't say whether it's still doing what you asked.
//   held:   leads you sent home, see holdLeads()
// A lead never leaves while you have text in its prompt (`typing`). A focused one stays while it
// works (you probably just asked it something) and FOCUS_GRACE_MS after. One you brought in
// yourself (manual) gets MANUAL_GRACE_MS, so you can talk to it, but it still leaves once
// nothing needs you: an empty column always means nothing does.
// Returns { send: [blocks], pull: [blocks], slots }.
export function planSlots({ slots = [], rows = [], typing = {}, focused = {}, busy = {}, now = Date.now(), held = {}, max = MAX_SLOTS }) {
  const live = new Set(rows.filter((r) => r.state !== "gone").map((r) => r.block));
  const waiting = rows.filter((r) => needsYou(r) && !(Object.hasOwn(held, r.block) && held[r.block] === waitKey(r))).map((r) => r.block);
  const keep = [], send = [];
  for (const s of slots) {
    if (!live.has(s.block)) send.push(s.block);
    // Punted: it goes home now, not after the grace period, unless you're typing in it.
    else if (rows.find((r) => r.block === s.block)?.punted && !typing[s.block]) send.push(s.block);
    else if (waiting.includes(s.block)) keep.push({ block: s.block, origin: s.origin });
    else if (typing[s.block]) keep.push({ ...s, leftAt: undefined });
    else if (focused[s.block] && (busy[s.block] ?? rows.find((r) => r.block === s.block)?.state === "working")) keep.push({ ...s, leftAt: undefined });
    else {
      const leftAt = s.leftAt ?? now;
      const grace = Math.max(GRACE_MS, s.manual ? MANUAL_GRACE_MS : 0, focused[s.block] ? FOCUS_GRACE_MS : 0);
      if (now - leftAt < grace) keep.push({ ...s, leftAt }); else send.push(s.block);
    }
  }
  const here = new Set(keep.map((s) => s.block));
  const pull = waiting.filter((b) => !here.has(b)).slice(0, Math.max(0, max - keep.length));
  return { send, pull, slots: [...keep, ...pull.map((block) => ({ block }))] };
}

// Text in Claude Code's prompt line, from a screen capture: "" when the prompt is empty.
// Is a turn running? Claude Code's footer says "esc to interrupt" only then.
export const turnRunning = (screen = "") => /esc to interrupt/.test(screen.trimEnd().split("\n").slice(-6).join("\n"));

export function promptText(screen = "") {
  const lines = screen.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*❯\s?(.*)$/.exec(lines[i]);
    if (m) return m[1].trim();
  }
  return "";
}

const NOISE = /^\s*(⎿|Ran \d+ |⏺ (Running|Bash|Read|Edit|Write|Update|Search|Grep|Glob|List|Fetch|Task|Agent)\b|[✻✽✶✢·*] \S+ing…|[✻✽] (Baked|Cooked|Churned|Brewed|Worked|Crunched|Sautéed|Cogitated)|⏵⏵|─{5,}|Tip: )/;

// The lead's last reply, from a screen-and-scrollback capture: the text after your last
// message, without tool lines, plus the recap line if Claude Code printed one.
// Returns { recap, lines }.
export function lastReply(capture = "", max = 40) {
  const lines = capture.split("\n");
  let end = lines.length;
  // Stop above the prompt box: the last "❯" line and the rule above it.
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*❯/.test(lines[i])) { end = i; break; }
  let start = 0;
  for (let i = end - 1; i >= 0; i--) if (/^\s*❯\s?\S/.test(lines[i])) { start = i + 1; break; }
  // Your message wraps onto the following lines, up to a blank line.
  if (start > 0) while (start < end && lines[start].trim()) start++;
  let recap = "";
  const out = [];
  for (const raw of lines.slice(start, end)) {
    const l = raw.replace(/\s+$/, "");
    if (/^※ recap:/.test(l)) { recap = l.replace(/^※ recap:\s*/, "").replace(/\s*\(turn off recaps in \/config\)\s*$/, ""); continue; }
    if (!l.trim() || NOISE.test(l)) continue;
    out.push(l.replace(/^⏺ /, ""));
  }
  return { recap, lines: out.slice(-max) };
}

// Hold a lead you sent home at what it waits on; drop holds whose lead has moved on or gone.
export function holdLeads(held = {}, rows = [], block = null) {
  const since = Object.fromEntries(rows.map((r) => [r.block, waitKey(r)]));
  const out = Object.fromEntries(Object.entries(held).filter(([b, t]) => since[b] === t));
  if (block && block in since) out[block] = since[block];
  return out;
}

// The board's two PR lists: PRs you can act on now (a For you item naming a PR) and PRs waiting
// on someone else's review. `what` drops the verb and the number, which the board shows apart.
export function prLists(rows = []) {
  const item = (r, x, kind) => {
    const notRequested = /\(not requested yet\)/i.test(x.ask ?? "");
    const what = String(x.ask ?? x.key ?? "")
      .replace(/\s*\(not requested yet\)/i, "")
      .replace(/^.*?#\d+\s*(?:[—–-]\s*)?/, "")
      .trim();
    return { kind, pr: x.pr, url: x.url ?? null, what, unit: x.unit ?? "", run: r.run, short: r.short, block: r.block, notRequested };
  };
  return {
    // A punted run's PRs aren't ready for you until you unpunt it.
    ready: rows.filter((r) => !r.punted).flatMap((r) => r.forYou.filter((x) => x.pr).map((x) => item(r, x, "ready"))),
    review: rows.flatMap((r) => r.review.filter((x) => x.pr).map((x) => item(r, x, "review"))),
  };
}

// The board's PR sections, from prLists() and GitHub's verdicts (tui/lib/merge.js), keyed by
// PR number. GitHub decides, not the run: a PR the run lists as waiting on review goes under
// "mine" when no rule you can't bypass applies, and a PR it lists as ready goes under
// "blocked" when one does. Merged and closed PRs drop off. Without a verdict (GitHub not
// asked yet, or unreachable), the run's own list stands. PRs in `skip` (promotions, which
// the board lists on their own) are left out.
export function prSections(prs = { ready: [], review: [] }, verdicts = {}, skip = new Set()) {
  const mine = [], blocked = [], seen = new Set(skip);
  for (const x of [...prs.ready, ...prs.review]) {
    if (seen.has(x.pr)) continue;
    seen.add(x.pr);
    const v = verdicts[x.pr] ?? null;
    if (v && (v.state === "merged" || v.state === "closed")) continue;
    const ok = v ? v.state === "merge" : x.kind === "ready"; // checks still running: not yours yet
    (ok ? mine : blocked).push({ ...x, kind: ok ? "ready" : "review", verdict: v });
  }
  return { mine, blocked };
}
