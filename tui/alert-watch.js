#!/usr/bin/env node
// alert-watch: wake the incident monitor when a Datadog monitor starts or stops alerting.
// A plain process, no model: every few seconds it asks Datadog's monitor search which monitors
// matching the configured query are in Alert, and sends one line to the monitor agent's pane when
// one newly alerts (or re-alerts) and when it recovers. Between alerts it costs nothing.
//
// Config: ~/.config/rex-config/incidents.json (outside this repo, since it names channels):
//   { "query": "notification:slack-… OR notification:slack-…",   Datadog monitor search
//     "site": "datadoghq.com", "every_s": 10, "statuses": ["Alert"], "cwd": "/path/to/repo" }
// Keys: the macOS Keychain, services rex-config-datadog-api and rex-config-datadog-app.
// Runs as the "watch" pane of the "incidents" session (tui/incidents.js builds it).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir, userInfo } from "node:os";
import { exec, stateHome } from "./lib/host.js";
import { newAlerts } from "./lib/alerts.js";
import { paneProcess, isClaude } from "./lib/panes.js";

const SESSION = process.env.REX_INCIDENTS_SESSION || "incidents";
const cfgPath = join(homedir(), ".config", "rex-config", "incidents.json");
const memoPath = join(stateHome(), "alert-watch.json");
const say = (s) => process.stdout.write(`${new Date().toLocaleTimeString()}  ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function key(service) {
  const r = await exec("security", ["find-generic-password", "-a", userInfo().username, "-s", service, "-w"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

// The monitor agent's pane, or null.
async function monitorPane() {
  const s = JSON.parse((await exec("rex", ["ls", "--json"])).stdout || "{}").sessions?.find((x) => x.label === SESSION);
  if (!s) return null;
  const b = JSON.parse((await exec("rex", ["block", "ls", "-s", s.session_id, "--json"])).stdout || "{}").blocks?.find((x) => x.label === "monitor");
  return b ? { session: s.session_id, block: b.block_id } : null;
}

// Start the monitor session's missing parts (tui/incidents.js), and give Claude time to start.
async function rebuild() {
  await exec(process.execPath, [new URL("./incidents.js", import.meta.url).pathname]);
  await sleep(10_000);
  return monitorPane();
}

// Type the lines into the monitor agent's pane. Returns false (the caller keeps the alert and
// retries) unless they were sent to a pane running Claude Code: after a reboot the pane comes
// back as a plain shell, and typing an alert there runs it as a command.
async function tell(lines) {
  let p = await monitorPane() ?? await rebuild();
  if (!p) { say("couldn't find or start the monitor pane; will retry"); return false; }
  if (!isClaude(await paneProcess(p.session, p.block))) {
    // incidents.js replaces a monitor pane that isn't running Claude Code.
    say("the monitor pane isn't running Claude Code; rebuilding it");
    p = await rebuild();
    if (!p || !isClaude(await paneProcess(p.session, p.block))) { say("the monitor pane still isn't running Claude Code; will retry"); return false; }
  }
  const sent = await exec("rex", ["send", "-s", p.session, "-b", p.block, lines.join(" ¶ ")]);
  const enter = sent.code === 0 ? await exec("rex", ["send-key", "-s", p.session, "-b", p.block, "enter"]) : sent;
  if (enter.code !== 0) { say(`couldn't type into the monitor pane (${(enter.stderr || "").trim().slice(0, 120)}); will retry`); return false; }
  return true;
}

const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
const every = Math.max(5, cfg.every_s ?? 10) * 1000;
const statuses = cfg.statuses ?? ["Alert"];
const api = `https://api.${cfg.site ?? "datadoghq.com"}/api/v1/monitor/search`;
let memo = (() => { try { return JSON.parse(readFileSync(memoPath, "utf8")); } catch { return null; } })();

let keys = null, watching = -1;
for (;;) {
  keys ??= await (async () => { const a = await key("rex-config-datadog-api"), b = await key("rex-config-datadog-app"); return a && b ? { a, b } : null; })();
  if (!keys) { say("no Datadog keys in the Keychain yet (rex-config-datadog-api, rex-config-datadog-app); checking again in a minute"); await sleep(60_000); continue; }
  // Every monitor matching the query (all pages); which are alerting is decided here, not in the query.
  const monitors = [];
  let fail = null;
  for (let page = 0; ; page++) {
    let res;
    let body;
    // A request that hangs would stop the watch without a word, so each one gets 20 seconds.
    try {
      res = await fetch(`${api}?${new URLSearchParams({ query: cfg.query, per_page: "100", page: String(page) })}`, { headers: { "DD-API-KEY": keys.a, "DD-APPLICATION-KEY": keys.b }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 429) { const w = Number(res.headers.get("x-ratelimit-reset") ?? 60); fail = { wait: w * 1000, why: `Datadog rate limit: waiting ${w}s` }; break; }
      if (res.status === 401 || res.status === 403) { keys = null; fail = { wait: 60_000, why: `Datadog refused the keys (${res.status}); re-reading them in a minute` }; break; }
      if (!res.ok) { fail = { wait: every * 3, why: `Datadog answered ${res.status}: ${(await res.text()).slice(0, 200)}` }; break; }
      body = await res.json();
    } catch (e) { fail = { wait: every * 3, why: `Datadog unreachable or answered badly: ${e.message}` }; break; }
    monitors.push(...(body.monitors ?? []));
    if (page + 1 >= (body.metadata?.page_count ?? 1)) break;
  }
  if (fail) { say(fail.why); await sleep(fail.wait); continue; }
  if (monitors.length !== watching) { watching = monitors.length; say(`watching ${watching} monitors${watching ? "" : ": the query matches none, check incidents.json"}`); }
  const now = monitors.filter((m) => statuses.includes(m.status));
  const { fired, recovered, seen } = newAlerts(memo, now, `https://app.${cfg.site ?? "datadoghq.com"}`);
  const lines = [...fired.map((f) => `ALERT ${f}`), ...recovered.map((r) => `RECOVERED ${r}`)];
  if (lines.length && !(await tell(lines))) { await sleep(every); continue; } // keep memo: retry next pass
  if (lines.length) for (const l of lines) say(l.slice(0, 160));
  memo = seen;
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(memoPath, JSON.stringify(memo));
  process.stdout.write(`\x1b]2;watch · ${now.length} alerting\x07`);
  await sleep(every);
}
