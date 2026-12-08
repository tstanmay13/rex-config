#!/usr/bin/env node
// ws: start and close orchestrate workstreams in Rex. Each workstream is its own session named
// after it, with its lead in a window called "lead"; the lead opens its workers as windows
// beside it (orchestrate 0.1.9), so the sidebar shows one tidy group per workstream.
//
//   ws new <slug> "<task>" [--repo DIR]   open the session and start /orchestrate in it
//   ws new <slug> --kickoff FILE [--repo DIR]  the same, with a longer brief from FILE
//   ws close <slug> [--force]             end a closed run: lead home from the workstation, then kill
//   ws ls                                 list workstreams and what each is doing

import { homedir } from "node:os";
import { loadPunted } from "./lib/punted.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "./lib/host.js";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { findLeads, boardRows, needsYou, rexSession } from "./workstation-model.js";
import * as R from "./rex-moves.js";

const REPO = process.env.WS_REPO || join(homedir(), "Documents/stlabs/repo");
const NODE = process.execPath;
const HERE = new URL(".", import.meta.url).pathname;
const [cmd, slug, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null; };
const die = (m) => { console.error(`ws: ${m}`); process.exit(1); };
const rex = async (...a) => { const r = await exec("rex", a); if (r.code !== 0) die((r.stderr || r.stdout).trim()); return r.stdout; };

// The open run recorded in this slug's session, with its lead's board row.
async function runFor(label) {
  const runs = await listRuns();
  const mine = runs.filter((r) => rexSession(r.text ?? "")?.label === label);
  const rows = boardRows(findLeads(mine, await listAgents()), forYouByRun(mine), reviewByRun(mine), loadPunted(mine));
  return { runs: mine, row: rows[0] ?? null };
}

if (cmd === "new") {
  const opts = new Set(["--repo", "--kickoff"]);
  const words = rest.filter((x, i) => !opts.has(x) && !opts.has(rest[i - 1])).join(" ").trim();
  let task = words;
  if (flag("--kickoff")) { try { task = readFileSync(flag("--kickoff"), "utf8").trim(); } catch (e) { die(`can't read ${flag("--kickoff")}: ${e.message}`); } }
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) die("give a slug of lowercase letters, digits and dashes, such as pdx-2100-docs");
  if (!task) die(`say what the workstream is for: ws new ${slug} "<task>"`);
  if ((await R.sessions()).some((s) => s.label === slug)) die(`a session named ${slug} already exists`);
  await rex("session", "new", slug, "--cwd", flag("--repo") || REPO, "--interactive", "--keep-open", "--window", "lead",
    "--", "claude", "-n", slug, task.startsWith("/orchestrate") ? task : `/orchestrate ${task}`);
  console.log(`started ${slug}: its lead appears on the workstation board once it records its session.`);
} else if (cmd === "close") {
  if (!slug) die("ws close <slug>");
  const sess = (await R.sessions()).find((s) => s.label === slug);
  if (!sess) die(`no session named ${slug}`);
  const { runs, row } = await runFor(slug);
  const open = runs.filter((r) => !/^\*\*Closed:\*\*/m.test(r.text ?? ""));
  if (open.length && !rest.includes("--force")) {
    die(`${open.map((r) => r.run).join(", ")} is still open. Ask its lead to close the run first, or pass --force to end it anyway.`);
  }
  // The lead may be in the workstation's slot column: send it home first, or killing the run's
  // session would leave it running in the workstation.
  const lead = row?.block ?? rexSession(runs[0]?.text ?? "")?.lead;
  if (lead) {
    const at = await R.locate(lead);
    if (at && at.session_id !== sess.session_id) {
      await exec(NODE, [join(HERE, "workstation.js"), "--home", lead]);
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if ((await R.locate(lead))?.session_id === sess.session_id) break;
        if (i === 29) die(`the lead (${lead}) did not get home from ${at.label}; nothing was closed`);
      }
    }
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
  ws new <slug> "<task>" [--repo DIR]   start a workstream in its own Rex session (default repo ${REPO})
  ws new <slug> --kickoff FILE          the same, with the brief read from FILE
  ws close <slug> [--force]             end it once its run is closed
  ws ls                                 list workstreams`);
}
