// scratch.js: one-off questions, each in its own tab of the "scratch" Rex session with its own
// Claude, so their context never lands in daily. A question's record lives in
// <state>/scratch/<id>.json: { id, question, cwd, session_id, window_id, at, answer, answeredAt }.
// The scratch agent writes its one-line answer with `scratch answer`; the pad shows it; the tab
// closes with `scratch done`, or by itself a few hours after the answer.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stateHome, exec } from "./host.js";

export const SESSION = process.env.REX_SCRATCH_SESSION || "scratch";
export const MAX_OPEN = 5;
export const CLOSE_AFTER_MS = 4 * 3600_000; // an answered tab you never closed

const dir = () => join(stateHome(), "scratch");
const file = (id) => join(dir(), `${id}.json`);

export function list() {
  let names = [];
  try { names = readdirSync(dir()).filter((f) => f.endsWith(".json")); } catch { return []; }
  return names.map((f) => { try { return JSON.parse(readFileSync(join(dir(), f), "utf8")); } catch { return null; } })
    .filter(Boolean).sort((a, b) => a.at - b.at);
}
export const get = (id) => list().find((s) => s.id === id) ?? null;
export function save(s) { mkdirSync(dir(), { recursive: true }); writeFileSync(file(s.id), JSON.stringify(s, null, 2)); }
export function forget(id) { rmSync(file(id), { force: true }); }

// "Why did the payments alert fire at 3am?" -> "why-did-the-payments-alert-k3x"
export function slug(question, now = Date.now()) {
  const words = question.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean).slice(0, 5).join("-").slice(0, 32).replace(/-+$/, "");
  return `${words || "q"}-${(now % 46656).toString(36).padStart(3, "0")}`;
}

export const label = (question) => (question.length > 28 ? `${question.slice(0, 27).trimEnd()}…` : question);

// What the scratch agent is told, ahead of the question.
export function brief(id, question) {
  return [
    `Scratch question ${id}. You are a scratch agent: answer this one question, then stop.`,
    "Investigate read-only unless the question asks for a change.",
    `When you have the answer, run: scratch answer ${id} "<the answer in one line, under 140 characters>"`,
    "Then give the full answer here, bottom line first.",
    "If follow-ups turn this into real work (building or fixing something), say it should become an orchestrate run instead of doing it here.",
    "",
    `Question: ${question}`,
  ].join("\n");
}

async function rex(args) {
  const r = await exec("rex", args, { timeout: 20_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `rex ${args.join(" ")} failed`);
  return r.stdout;
}

export async function sessionId() {
  const all = JSON.parse(await rex(["ls", "--json"])).sessions ?? [];
  return all.find((s) => s.label === SESSION)?.session_id ?? null;
}

// The scratch session's window ids, or null if the session is gone.
export async function windowIds() {
  const id = await sessionId();
  if (!id) return null;
  return new Set((JSON.parse(await rex(["window", "ls", "-s", id, "--json"])).windows ?? []).map((w) => w.window_id));
}

// Open a tab for the question; returns its record. Refuses past MAX_OPEN open questions.
export async function ask(question, cwd) {
  const open = list();
  if (open.length >= MAX_OPEN) {
    const err = new Error(`${open.length} scratch questions are open; close one first (scratch done <id>):\n` + open.map((s) => `  ${s.id}  ${s.question}`).join("\n"));
    err.code = "FULL";
    throw err;
  }
  const id = slug(question);
  const cmd = ["--", "claude", brief(id, question)];
  const env = ["--env", `REX_SCRATCH_ID=${id}`];
  let session_id = await sessionId(), window_id;
  if (!session_id) {
    const made = JSON.parse(await rex(["new", SESSION, "--cwd", cwd, "--json", ...env, ...cmd]));
    session_id = made.session_id;
    window_id = made.initial_windows?.[0]?.window_id ?? made.windows?.[0]?.window_id ?? null;
    if (window_id) await rex(["window", "rename", "-s", session_id, window_id, label(question)]).catch(() => {});
  } else {
    const made = JSON.parse(await rex(["window", "new", "-s", session_id, label(question), "--cwd", cwd, "--focus=false", "--json", ...env, ...cmd]));
    window_id = made.window_id ?? made.window?.window_id ?? null;
  }
  const rec = { id, question, cwd, session_id, window_id, at: Date.now(), answer: null, answeredAt: null };
  save(rec);
  return rec;
}

export function answer(id, text) {
  const s = get(id);
  if (!s) throw new Error(`no scratch question ${id}`);
  save({ ...s, answer: String(text).trim().slice(0, 200), answeredAt: Date.now() });
}

// Close the question's tab and forget it.
export async function done(id) {
  const s = get(id);
  if (!s) throw new Error(`no scratch question ${id}`);
  const ids = await windowIds().catch(() => null);
  if (s.window_id && ids?.has(s.window_id)) await rex(["window", "close", "-s", s.session_id, s.window_id]);
  forget(id);
}

// Tidy up: forget questions whose tab you closed; close tabs answered more than CLOSE_AFTER_MS
// ago. Returns the ids it removed. A failed read of the session changes nothing.
export async function sweep(now = Date.now()) {
  const ids = await windowIds().catch(() => undefined);
  if (ids === undefined) return [];
  const gone = [];
  for (const s of list()) {
    if (!ids || (s.window_id && !ids.has(s.window_id))) { forget(s.id); gone.push(s.id); continue; }
    if (s.answeredAt && now - s.answeredAt > CLOSE_AFTER_MS) { await done(s.id).catch(() => {}); gone.push(s.id); }
  }
  return gone;
}
