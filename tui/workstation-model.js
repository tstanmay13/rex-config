// workstation-model.js: pure logic for the workstation. It finds the orchestrator leads, builds
// the board's rows, picks which lead sits in the reply slot, and pulls a lead's last message out
// of its screen. No I/O, so the rules are unit tested.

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
      session_id: rs.session_id, agent: byBlock.get(rs.lead) ?? null,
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

// Does this lead need you? A prompt or a question always does. A finished turn does when the
// run lists something for you, because then the turn ended on what it needs from you.
export const needsYou = (row) => row.state === "perm" || row.state === "ask" || (row.state === "turn" && row.forYou.length > 0);

// The board: one row per lead, those needing you first (permission prompts, then questions,
// then finished turns), oldest wait first; then the rest.
export function boardRows(leads, forYou = {}, review = {}) {
  const rows = leads.map((l) => ({ ...l, ...leadState(l.agent), forYou: forYou[l.run] ?? [], review: review[l.run] ?? [] }));
  return rows.sort((a, b) => {
    const na = needsYou(a) ? 0 : 1, nb = needsYou(b) ? 0 : 1;
    if (na !== nb) return na - nb;
    if (RANK[a.state] !== RANK[b.state]) return RANK[a.state] - RANK[b.state];
    return na === 0 ? a.since - b.since : a.short.localeCompare(b.short);
  });
}

// Who sits in the reply slot. slot: { block, leftAt?, manual? } or null. rows: boardRows().
// typing: you have text in the slot lead's prompt. Returns { pull, send, slot }.
//   - An empty slot takes the first lead that needs you.
//   - A lead in the slot stays while it needs you, while you are typing into it, and for
//     GRACE_MS after it stops needing you. After that it gives way only to another lead that
//     needs you; with nobody waiting it stays, so you can watch it work.
// held: { block: since } for leads you sent home. A held lead isn't pulled back in until its
// status changes (a new since), so sending one home doesn't bounce it straight back.
export function planSlot({ slot = null, rows = [], typing = false, now = Date.now(), held = {} }) {
  const waiting = rows.filter((r) => needsYou(r) && !(Object.hasOwn(held, r.block) && held[r.block] === r.since)).map((r) => r.block);
  if (!slot) return waiting.length ? { pull: waiting[0], send: null, slot: { block: waiting[0] } } : { pull: null, send: null, slot: null };
  if (!rows.some((r) => r.block === slot.block && r.state !== "gone") && !slot.manual) {
    // The lead's pane is gone or its run closed: free the slot.
    return { pull: waiting[0] ?? null, send: slot.block, slot: waiting[0] ? { block: waiting[0] } : null };
  }
  if (waiting.includes(slot.block)) return { pull: null, send: null, slot: { ...slot, leftAt: undefined } };
  const leftAt = slot.leftAt ?? now;
  const next = waiting.find((b) => b !== slot.block);
  if (typing || now - leftAt < GRACE_MS || !next) return { pull: null, send: null, slot: { ...slot, leftAt } };
  return { pull: next, send: slot.block, slot: { block: next } };
}

// Text in Claude Code's prompt line, from a screen capture: "" when the prompt is empty.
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

// Hold a lead you sent home at its current status; drop holds whose lead has moved on or gone.
export function holdLeads(held = {}, rows = [], block = null) {
  const since = Object.fromEntries(rows.map((r) => [r.block, r.since]));
  const out = Object.fromEntries(Object.entries(held).filter(([b, t]) => since[b] === t));
  if (block && block in since) out[block] = since[block];
  return out;
}
