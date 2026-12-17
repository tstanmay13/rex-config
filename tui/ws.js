#!/usr/bin/env node
// ws: start and close orchestrate workstreams in Rex. Each workstream is its own session named
// after it, with its lead in a window called "lead"; the lead opens its workers as windows
// beside it (orchestrate 0.1.9), so the sidebar shows one tidy group per workstream.
//
//   ws new <slug> "<task>" [--repo DIR]   open the session and start /orchestrate in it
//   ws new <slug> --kickoff FILE [--repo DIR]  the same, with a longer brief from FILE
//   ws new <slug> … --mini                the same as a mini run: one session, in a worktree of its own
//   ws promote "<ask>" [--repo DIR]       hand a promotion to the promote session, opening it if needed
//   ws review "<PRs>" [--repo DIR]        hand PR reviews to the reviews session, the same way
//   ws close <slug> [--force]             end a closed run: kill its session
//   ws ls                                 list workstreams and what each is doing

import { homedir } from "node:os";
import { loadPunted } from "./lib/punted.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { exec, runRoots } from "./lib/host.js";
import { paneProcess, isClaude } from "./lib/panes.js";
import { readArgs, defaultRepo, orchestratePrompt, standingStep, STANDING } from "./lib/workstreams.js";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { findLeads, boardRows, needsYou, rexSession } from "./lib/leads.js";
import * as R from "./rex-moves.js";

const [cmd, slug, ...rest] = process.argv.slice(2);
const die = (m) => { console.error(`ws: ${m}`); process.exit(1); };
// The repository a session starts in when no --repo is given.
const settings = join(homedir(), ".config/rex-config/settings.json");
const REPO = defaultRepo(process.env, existsSync(settings) ? readFileSync(settings, "utf8") : "");
const repoFor = (opts) => {
  const repo = opts.repo || REPO;
  if (!repo) die('no repository: pass --repo DIR, or set a default in ~/.config/rex-config/settings.json: { "repo": "/path/to/repo" }');
  if (!existsSync(repo)) die(`no such folder: ${repo}`);
  return repo;
};
const rex = async (...a) => { const r = await exec("rex", a); if (r.code !== 0) die((r.stderr || r.stdout).trim()); return r.stdout; };

// A session named after the workstream, with Claude started on `prompt` in its "lead" window.
const open = (label, cwd, prompt) => rex("session", "new", label, "--cwd", cwd, "--interactive", "--keep-open",
  "--window", "lead", "--", "claude", "-n", label, prompt);

// A mini run works in its own session's folder, so it needs a worktree, never the main checkout.
// Detached at origin/main: the lead names the branch.
async function ownWorktree(repo, name) {
  const dir = join(`${repo.replace(/\/$/, "")}-worktrees`, name);
  if (existsSync(dir)) die(`${dir} already exists`);
  for (const a of [["fetch", "-q", "origin", "main"], ["worktree", "add", "--detach", dir, "origin/main"]]) {
    const r = await exec("git", ["-C", repo, ...a], { timeout: 180_000 });
    if (r.code !== 0) die(`git ${a[0]}: ${(r.stderr || r.stdout).trim()}`);
  }
  return dir;
}

// The open run recorded in this slug's session, with its lead's board row.
async function runFor(label) {
  const runs = await listRuns();
  const mine = runs.filter((r) => rexSession(r.text ?? "")?.label === label);
  const rows = boardRows(findLeads(mine, await listAgents()), forYouByRun(mine), reviewByRun(mine), loadPunted(mine));
  return { runs: mine, row: rows[0] ?? null };
}

if (cmd === "new") {
  const { words, opts } = readArgs(rest, { values: ["--repo", "--kickoff"], flags: ["--mini"] });
  let task = words;
  if (opts.kickoff) { try { task = readFileSync(opts.kickoff, "utf8").trim(); } catch (e) { die(`can't read ${opts.kickoff}: ${e.message}`); } }
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) die("give a slug of lowercase letters, digits and dashes, such as pdx-2100-docs");
  if (!task) die(`say what the workstream is for: ws new ${slug} "<task>"`);
  if ((await R.sessions()).some((s) => s.label === slug)) die(`a session named ${slug} already exists`);
  const repo = repoFor(opts);
  await open(slug, opts.mini ? await ownWorktree(repo, slug) : repo, orchestratePrompt(task, opts.mini));
  console.log(`started ${slug}: its lead shows on the pad once it records its session.`);
} else if (Object.hasOwn(STANDING, cmd ?? "")) {
  const { name, skill, ask: usage } = STANDING[cmd];
  const { words: ask, opts } = readArgs(process.argv.slice(3), { values: ["--repo"] });
  if (!ask) die(usage);
  const dir = join(runRoots()[0], name), state = join(dir, "state.md");
  const text = existsSync(state) ? readFileSync(state, "utf8") : "";
  const sess = (await R.sessions()).find((s) => s.label === name) ?? null;
  const at = rexSession(text);
  const lead = sess && at?.session_id === sess.session_id ? at.lead : null;
  const step = standingStep({ session: sess, text, claude: lead ? isClaude(await paneProcess(sess.session_id, lead)) : false });
  if (step === "stuck") die(`the ${name} session is open, but Claude isn't running in the pane its state.md names. If it only just started, wait a minute and try again. Otherwise look at it; \`ws close ${name} --force\` ends it, then run this again.`);
  if (step === "send") {
    // Saved first, so a session that is compacting still gets it.
    const line = ask.replace(/\s+/g, " ");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "inbox.md"), `- ${new Date().toISOString().slice(0, 16)}Z · new request: ${line}\n`);
    await rex("send", "-s", sess.session_id, "-b", lead, `New request (also in inbox.md): ${line}`);
    await rex("send-key", "-s", sess.session_id, "-b", lead, "enter");
    console.log(`sent to the open ${name} session.`);
  } else {
    const repo = repoFor(opts); // before the kill: a missing repo must not cost the open session
    if (step === "restart") await rex("session", "kill", sess.session_id);
    await open(name, repo, `${skill} ${ask}`);
    console.log(`started ${name}: it shows on the pad once it records its session.`);
  }
} else if (cmd === "close") {
  if (!slug) die("ws close <slug>");
  const sess = (await R.sessions()).find((s) => s.label === slug);
  if (!sess) die(`no session named ${slug}`);
  const { runs } = await runFor(slug);
  const open = runs.filter((r) => !/^\*\*Closed:\*\*/m.test(r.text ?? ""));
  if (open.length && !rest.includes("--force")) {
    die(`${open.map((r) => r.run).join(", ")} is still open. Ask its lead to close the run first, or pass --force to end it anyway.`);
  }
  await rex("session", "kill", sess.session_id);
  console.log(`closed ${slug}.`);
} else if (cmd === "ls") {
  const runs = await listRuns();
  const rows = boardRows(findLeads(runs, await listAgents()), forYouByRun(runs), reviewByRun(runs), loadPunted(runs));
  for (const r of rows) {
    const what = r.punted ? "punted" : needsYou(r) ? "needs you" : r.review.length ? "in review" : r.state;
    console.log(`${(rexSession(runs.find((x) => x.run === r.run)?.text ?? "")?.label ?? r.short).padEnd(32)} ${what}`);
  }
  if (!rows.length) console.log("no workstreams with a recorded lead");
} else {
  console.log(`usage:
  ws new <slug> "<task>" [--repo DIR]   start a workstream in its own Rex session (default repo: ${REPO ?? "none set"})
  ws new <slug> --kickoff FILE          the same, with the brief read from FILE
  ws new <slug> … --mini                a mini run: one session, in a worktree of its own
  ws promote "<ask>" [--repo DIR]       hand a promotion to the promote session, opening it if needed
  ws review "<PRs>" [--repo DIR]        hand PR reviews to the reviews session, the same way
  ws close <slug> [--force]             end it once its run is closed
  ws ls                                 list workstreams`);
}
