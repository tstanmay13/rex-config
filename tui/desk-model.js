// desk-model.js: pure logic for the desk. It decides what the Inbox lists and which panes
// move onto the desk or back home. No I/O, so the rules below are unit tested.

export const GRACE_MS = 15_000; // keep an answered pane on the desk this long, so you see the reply land
export const MAX_PANES = 3; // live panes on the desk at once; the rest stay as Inbox rows

// Claude Code's own status record has no id. Child records (ours: id=orchestrate) have one.
export function ownRecord(records = []) {
  return [...records].reverse().find((r) => !r.id) ?? null;
}

const ORDER = { ask: 0, error: 1, foryou: 2, approve: 3, done: 4 };

// The Inbox rows. agents: listAgents() rows [{ address, home, windowLabel, title, records }]; home is the
// pane's home session label. forYou: { <run>: [items from forYouItems] }. dismissed: Set of
// done-row keys you cleared with x.
export function deskItems({ agents = [], forYou = {}, dismissed = new Set() }) {
  const rows = [];
  for (const a of agents) {
    const r = ownRecord(a.records);
    if (!r) continue;
    const at = Date.parse(r.updated_at ?? "") || 0;
    const base = { block: a.address, who: a.windowLabel || a.title || "agent", where: a.home, at };
    if (r.state === "blocked") rows.push({ ...base, kind: "ask", key: `ask:${a.address}`, text: r.msg || (r.kind === "permission" ? "wants permission" : "is asking you") });
    else if (r.state === "error") rows.push({ ...base, kind: "error", key: `err:${a.address}:${at}`, text: r.msg || "stopped with an error" });
    else if (r.state === "done") {
      const key = `done:${a.address}:${at}`;
      if (!dismissed.has(key)) rows.push({ ...base, kind: "done", key, text: r.msg || a.title || "finished" });
    }
  }
  for (const [run, items] of Object.entries(forYou)) {
    const short = run.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    for (const x of items) {
      rows.push({
        kind: x.word === "ready" ? "approve" : "foryou", key: `fy:${run}:${x.key}`, who: x.unit || short,
        where: short, text: x.ask || x.key, url: x.url ?? null, pr: x.pr ?? null, run, at: 0,
      });
    }
  }
  return rows.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.at - a.at);
}

// Which panes move. desk: { <block>: { leftAt?, manual? } } for panes on the desk now.
// asking: blocks whose own record is blocked, oldest first. focused: Set of focused blocks,
// which never move. pinned: the pinned block, never part of this.
// Returns { pull, send, desk } where desk is the next desk state.
export function planMoves({ desk = {}, asking = [], focused = new Set(), pinned = null, now = Date.now() }) {
  const next = {};
  const send = [];
  const want = new Set(asking.filter((b) => b !== pinned));
  for (const [block, e] of Object.entries(desk)) {
    if (want.has(block) || e.manual) { next[block] = { ...e, leftAt: undefined }; continue; }
    const leftAt = e.leftAt ?? now;
    if (now - leftAt >= GRACE_MS && !focused.has(block)) send.push(block);
    else next[block] = { ...e, leftAt };
  }
  const pull = [];
  for (const block of want) {
    if (next[block] || send.includes(block) || focused.has(block)) continue;
    if (Object.keys(next).length + pull.length >= MAX_PANES) break;
    pull.push(block);
  }
  for (const b of pull) next[b] = {};
  return { pull, send, desk: next };
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
