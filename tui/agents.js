// Lists Claude Code agents from Rex sessions and returns them in the shape
// that workflow.js mapAgents() expects.
//
// The shape mapAgents() needs per agent:
//   { address, pane, space, space_name, tab, tab_name, tab_index, title, status, focused }
//
// In Rex terms:
//   address  = block_id (unique across sessions)
//   pane     = block_id (Rex blocks are Herdr panes)
//   space    = session_id
//   space_name = session label
//   tab      = block_id (one block = one tab)
//   tab_name = block label
//   tab_index = index among blocks in the session
//   title    = the terminal title (from `rex block call -b BLOCK title`)
//   status   = from program_status: working/blocked/done/idle
//   focused  = false (we do not track focus in the TUI)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exec, stateHome } from "./lib/host.js";

// A lead sitting in the workstation's reply slot keeps its home session's name, so run
// matching still finds it.
function parked() {
  try {
    const d = JSON.parse(readFileSync(join(stateHome(), "workstation.json"), "utf8"));
    const out = {};
    for (const x of [...(d.slots ?? [d.slot]), d.daily]) if (x?.origin) out[x.block] = x.origin;
    return out;
  } catch { return {}; }
}

// Pure parsing: given the JSON outputs, produce the agent list.
// sessions: { sessions: [{ session_id, label }] }
// blocks: Map<session_id, { blocks: [{ block_id, label, ... }] }>
// processes: Map<block_id, { foreground: { name, argv0, cwd, pid }, child? }>
// statuses: Map<block_id, { records: [...] }>
// titles: Map<block_id, { title }>
export function parseAgents(sessions, blocksMap, processMap, statusMap, titleMap) {
  const agents = [];
  for (const sess of sessions) {
    const blocks = blocksMap.get(sess.session_id) ?? [];
    blocks.forEach((block, index) => {
      const proc = processMap.get(block.block_id);
      if (!proc) return;
      // Claude Code runs as node with 'claude' in argv or as a process named 'claude'
      const fg = proc.foreground ?? proc.child ?? {};
      // An agent is Claude, or any program that reports its status (OSC 7501), such as Codex.
      const statusRec = statusMap.get(block.block_id);
      if (!isClaude_(fg, proc) && !(statusRec?.records ?? []).length) return;

      const status = deriveStatus(statusRec);
      const title = titleMap.get(block.block_id)?.title ?? "";

      agents.push({
        address: block.block_id,
        pane: block.block_id,
        space: sess.session_id,
        space_name: block.home_label ?? sess.label,
        home: block.home_label ?? sess.label,
        tab: block.block_id,
        tab_name: block.window_label || block.label || "",
        window: block.window_id ?? null,
        windowLabel: block.window_label ?? "",
        records: statusRec?.records ?? [],
        tab_index: index,
        title,
        status,
        focused: false,
        cwd: fg.cwd ?? null,
        pid: fg.pid ?? null,
      });
    });
  }
  return agents;
}

function isClaude_(fg, proc) {
  const name = String(fg.name ?? "").toLowerCase();
  const argv0 = String(fg.argv0 ?? "").toLowerCase();
  const child = proc.child ?? {};
  const childName = String(child.name ?? "").toLowerCase();
  const childArgv0 = String(child.argv0 ?? "").toLowerCase();
  // Claude Code shows as node running claude, or directly as claude
  if (name === "claude" || argv0.includes("claude")) return true;
  if (childName === "claude" || childArgv0.includes("claude")) return true;
  // node process whose argv contains claude
  if ((name === "node" || childName === "node") &&
      (argv0.includes("claude") || childArgv0.includes("claude"))) return true;
  return false;
}

function deriveStatus(statusRec) {
  if (!statusRec) return "idle";
  // program_status returns { records: [{ state, ... }] }
  // The last record is the current state
  const records = statusRec.records ?? [];
  if (!records.length) return "idle";
  const last = records[records.length - 1];
  const state = String(last.state ?? last.status ?? "").toLowerCase();
  if (state === "working") return "working";
  if (state === "blocked") return "blocked";
  if (state === "done") return "done";
  if (state === "error") return "blocked";
  return "idle";
}

// I/O layer: calls Rex CLI and assembles the data.
export async function listAgents(sessionFilter) {
  // 1. List sessions
  const sessResult = await exec("rex", ["ls", "--json"]);
  if (sessResult.code !== 0) return [];
  let sessData;
  try { sessData = JSON.parse(sessResult.stdout); } catch { return []; }
  let sessions = sessData.sessions ?? [];
  if (sessionFilter) {
    sessions = sessions.filter((s) => s.label === sessionFilter);
  }
  if (!sessions.length) return [];

  // 2. List blocks per session
  const blocksMap = new Map();
  await Promise.all(sessions.map(async (sess) => {
    const [r, w] = await Promise.all([
      exec("rex", ["block", "ls", "-s", sess.session_id, "--json"]),
      exec("rex", ["api", "call", "-s", sess.session_id, "session.view"]),
    ]);
    if (r.code === 0) {
      const labels = {};
      try { for (const win of JSON.parse(w.stdout).windows ?? []) labels[win.window_id] = win.label; } catch {}
      const away = parked();
      let listed = [];
      try { listed = JSON.parse(r.stdout).blocks ?? []; } catch {}
      const blocks = listed.map((b) => ({
        ...b, window_label: away[b.block_id]?.window_label ?? labels[b.window_id] ?? "", home_label: away[b.block_id]?.session,
      }));
      blocksMap.set(sess.session_id, blocks);
    }
  }));

  // 3. For each block, get process, program_status, and title
  // Each call names the block's session: inside a Rex pane, REX_BLOCK would otherwise limit
  // block lookups to that pane's own session.
  const allBlocks = [];
  for (const [sid, blocks] of blocksMap) {
    for (const b of blocks) allBlocks.push({ ...b, session_id: sid });
  }

  const processMap = new Map();
  const statusMap = new Map();
  const titleMap = new Map();

  await Promise.all(allBlocks.map(async (block) => {
    const [procR, statR, titleR] = await Promise.all([
      exec("rex", ["block", "call", "-s", block.session_id, "-b", block.block_id, "process"]),
      exec("rex", ["block", "call", "-s", block.session_id, "-b", block.block_id, "program_status"]),
      exec("rex", ["block", "call", "-s", block.session_id, "-b", block.block_id, "title"]),
    ]);
    if (procR.code === 0) {
      try { processMap.set(block.block_id, JSON.parse(procR.stdout)); } catch {}
    }
    if (statR.code === 0) {
      try { statusMap.set(block.block_id, JSON.parse(statR.stdout)); } catch {}
    }
    if (titleR.code === 0) {
      try { titleMap.set(block.block_id, JSON.parse(titleR.stdout)); } catch {}
    }
  }));

  return parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
}
