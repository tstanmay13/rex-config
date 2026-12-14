// leads.js: the open runs' leads, from each run's state.md and Rex's agent list, and which of
// them need you. Pure logic, no I/O. (Kept from the old workstation, which is gone.)
import { tables, orchWord } from "./state.js";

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
