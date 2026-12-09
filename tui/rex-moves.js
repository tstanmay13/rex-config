// rex-moves.js: moving a live pane between sessions. A block can only be split next to a block of
// the same session, so a pane travels between sessions inside a window of its own
// (session.transfer_window). Programs and scrollback keep running throughout.

import { exec } from "./lib/host.js";

const SHELL = "com.superlogical.terminal.shell";

export async function api(method, args = {}, session) {
  const argv = ["api", "call", method, JSON.stringify(args)];
  if (session) argv.splice(2, 0, "-s", session);
  const r = await exec("rex", argv);
  if (r.code !== 0) throw new Error(`${method}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}

export const view = (session) => api("session.view", {}, session);
export async function sessions() {
  const r = await exec("rex", ["ls", "--json"]);
  return r.code === 0 ? JSON.parse(r.stdout).sessions ?? [] : [];
}

// Every block id in a layout tree.
export function blocksIn(node) {
  if (!node) return [];
  if (node.block_id) return [node.block_id];
  if (node.layout) return blocksIn(node.layout);
  if (node.split) return [...blocksIn(node.split.before), ...blocksIn(node.split.after)];
  return [...blocksIn(node.before), ...blocksIn(node.after)];
}
export const windowBlocks = (w) => (w.layers ?? []).flatMap((l) => blocksIn(l.layout ?? l));

// Where a block is: { session_id, label, window, index, next } or null.
export async function locate(block) {
  for (const s of await sessions()) {
    const v = await view(s.session_id).catch(() => null);
    if (!v) continue;
    const i = (v.windows ?? []).findIndex((w) => windowBlocks(w).includes(block));
    if (i >= 0) {
      const w = v.windows[i];
      return { session_id: s.session_id, label: s.label, window: w, blocks: windowBlocks(w), next: v.windows[i + 1]?.window_id ?? null };
    }
  }
  return null;
}

// A window holding only `block`, in `session`, labelled `label`. Made with a throwaway pane that
// the block is moved next to and that is then closed.
async function soloWindow(block, session, label) {
  const w = await api("session.new_window", {
    window_label: label, focus: false,
    layout: { block: { flavor: SHELL, label: "move-temp", options: { command: ["sleep", "30"] } } },
  }, session);
  const temp = w.block_ids[0];
  // A new window's pane can take a moment to be placed; until then move_block can't find it.
  for (let i = 0; ; i++) {
    try { await api("session.move_block", { block_id: block, anchor_block_id: temp }, session); break; }
    catch (e) { if (i >= 5 || !/not found/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 300)); }
  }
  await exec("rex", ["block", "close", "-s", session, temp]);
  return w.window_id;
}

// Move `block` into the host session next to `anchor`. Returns its origin, to send it home later.
export async function pullIn(block, { hostSession, anchor, direction = "vertical", side = "after", ratio = 0.5 }) {
  const at = await locate(block);
  if (!at) throw new Error(`block ${block} not found`);
  const origin = { session_id: at.session_id, session: at.label, window_label: at.window.label, before: at.next };
  if (at.session_id !== hostSession) {
    const win = at.blocks.length === 1 ? at.window.window_id : await soloWindow(block, at.session_id, at.window.label);
    await api("session.transfer_window", { window_id: win, to_session_id: hostSession, focus: false }, at.session_id);
  }
  const r = direction === "vertical" || direction === "horizontal" ? direction : "vertical";
  await api("session.move_block", { block_id: block, anchor_block_id: anchor, direction: r, side, ratio }, hostSession);
  return origin;
}

// Send `block` back to its own window in its home session, where it was in the window order.
export async function sendHome(block, origin, hostSession) {
  const win = await soloWindow(block, hostSession, origin.window_label || "agent");
  const all = await sessions();
  const home = all.find((s) => s.session_id === origin.session_id);
  if (!home) return { window: win, stayed: true }; // its session is gone: it stays as a window in the host session
  const v = await view(home.session_id);
  const before = (v.windows ?? []).some((w) => w.window_id === origin.before) ? origin.before : undefined;
  await api("session.transfer_window", { window_id: win, to_session_id: home.session_id, ...(before ? { before_window_id: before } : {}) }, hostSession);
  return { window: win, stayed: false };
}

// A new session named `label` for a lead whose home session is gone (Rex closes a session when
// its last window leaves). It starts with a throwaway pane, closed once the lead's window is in.
// Returns the new session's id.
export async function newHome(label, windowId, fromSession) {
  const r = await exec("rex", ["session", "new", label, "--json", "--window", "placeholder", "--shell=none", "--", "sleep", "60"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "rex session new failed");
  const made = JSON.parse(r.stdout);
  const id = made.session_id;
  await api("session.transfer_window", { window_id: windowId, to_session_id: id, focus: false }, fromSession);
  for (const b of made.initial_windows?.[0]?.block_ids ?? []) await exec("rex", ["block", "close", "-s", id, b]);
  return id;
}
