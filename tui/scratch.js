#!/usr/bin/env node
// scratch: ask a one-off question in its own Claude tab, away from daily.
//   scratch "why did the alert fire?"   open a tab in the scratch session (--cwd DIR to pick where)
//   scratch ls                          the open questions
//   scratch answer ID "one line"        the scratch agent records its answer (the pad shows it)
//   scratch done ID                     close the tab and drop it from the pad
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as S from "./lib/scratch.js";
import { stateHome } from "./lib/host.js";

const [cmd, ...rest] = process.argv.slice(2);
const die = (m) => { console.error(m); process.exit(1); };

try {
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log("usage: scratch \"question\" [--cwd DIR] | ls | answer ID \"text\" | done ID");
  } else if (cmd === "ls") {
    const all = S.list();
    if (!all.length) console.log("no scratch questions open");
    for (const s of all) console.log(`${s.id}  ${s.answer ? "answered" : "working "}  ${s.question}${s.answer ? `\n    ${s.answer}` : ""}`);
  } else if (cmd === "answer") {
    const [id, ...text] = rest;
    if (!id || !text.length) die("usage: scratch answer ID \"one line\"");
    S.answer(id, text.join(" "));
    console.log(`recorded; it is on the pad`);
  } else if (cmd === "done") {
    if (!rest.length) die("usage: scratch done ID...");
    for (const id of rest) { await S.done(id); console.log(`closed ${id}`); }
  } else {
    const args = [cmd, ...rest];
    const at = args.indexOf("--cwd");
    // Without --cwd: where daily works (tui/home.js remembers it), else here.
    let cwd = (() => { try { return JSON.parse(readFileSync(join(stateHome(), "home.json"), "utf8")).cwd; } catch { return process.cwd(); } })();
    if (at >= 0) { cwd = args[at + 1]; args.splice(at, 2); }
    const question = args.join(" ").trim();
    if (!question) die("no question");
    const s = await S.ask(question, cwd);
    console.log(`${s.id}: opened in the ${S.SESSION} session`);
  }
} catch (e) { die(e.message ?? String(e)); }
