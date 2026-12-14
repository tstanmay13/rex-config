#!/usr/bin/env node
// copy-reply.js <session> <block>: copy the last reply of the Claude agent in a Rex pane, for
// Slack; when the reply holds a draft as a "> " quote block, only the draft. A terminal selection keeps only the visible text, so links are lost; the transcript
// keeps the reply's markdown with every URL. The pane's process id leads to the session file
// (~/.claude/sessions/<pid>.json), whose session id names the transcript. Prints what it did.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { exec } from "./lib/host.js";
import { mdToHtml, lastReply, draftOf } from "./lib/mdhtml.js";
import { copyRich } from "./lib/clipboard.js";

const [session, block] = process.argv.slice(2);
const fail = (m) => { console.error(m); process.exit(1); };
if (!session || !block) fail("usage: copy-reply.js <session> <block>");

const r = await exec("rex", ["block", "call", "-s", session, "-b", block, "process"]);
if (r.code !== 0) fail(`can't read the pane's process: ${r.stderr.trim()}`);
const pid = JSON.parse(r.stdout).foreground?.pid;
const sessFile = join(homedir(), ".claude", "sessions", `${pid}.json`);
if (!pid || !existsSync(sessFile)) fail("the focused pane isn't a Claude session");
const { sessionId } = JSON.parse(readFileSync(sessFile, "utf8"));
const projects = join(homedir(), ".claude", "projects");
const dir = readdirSync(projects).find((d) => existsSync(join(projects, d, `${sessionId}.jsonl`)));
if (!dir) fail(`no transcript for session ${sessionId}`);
const reply = lastReply(readFileSync(join(projects, dir, `${sessionId}.jsonl`), "utf8"));
if (!reply) fail("no reply yet");
const md = draftOf(reply); // a quoted draft alone, else the whole reply
const err = await copyRich(mdToHtml(md), md);
if (err) fail(`copy failed: ${err}`);
console.log(`copied ${md.split("\n").length} lines`);
