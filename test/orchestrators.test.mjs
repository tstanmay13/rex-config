import assert from "node:assert/strict";
import { pillText, statusSequence, leadsByRun } from "../tui/orchestrators.js";

assert.equal(pillText({ need: 2, ready: 1 }), "⚑ 2 for you · ✓ 1 to approve");
assert.equal(pillText({ ready: 1 }), "✓ 1 to approve");
assert.equal(pillText({}), null);

const dec = (seq) => {
  const body = /^\x1b\]7501;(.*)\x1b\\$/.exec(seq)[1];
  return Object.fromEntries(body.split(":").map((p) => p.split("=").map((v, i) => v)).map(([k, ...v]) => [k, v.join("=")]));
};
let r = dec(statusSequence({ need: 1, ready: 0 }));
assert.equal(r.id, "orchestrate");
assert.equal(r.state, "blocked");
assert.equal(r.kind, "question");
assert.equal(Buffer.from(r.msg, "base64").toString(), "⚑ 1 for you");
assert.match(r.msg, /^[A-Za-z0-9+/=]+$/, "msg stays inside the OSC 7501 value charset");
assert.equal(dec(statusSequence({ ready: 2 })).kind, "permission");
assert.deepEqual(dec(statusSequence({ ready: 0, need: 0 })), { id: "orchestrate", state: "clear" });

const agents = [
  { address: "b1", space_name: "x", tab_index: 0 },
  { address: "b2", space_name: "x", tab_index: 1 },
  { address: "b3", space_name: "dev-rehearsal-orch", tab_index: 1 },
  { address: "b4", space_name: "dev-rehearsal-orch", tab_index: 0 },
];
const leads = leadsByRun(agents, { b1: { role: "lead", run: "2026-12-01-alpha" }, b2: { role: "worker", run: "2026-12-01-alpha" } },
  ["2026-12-01-alpha", "2026-11-06-dev-rehearsal", "2026-11-01-nobody"]);
assert.equal(leads["2026-12-01-alpha"].address, "b1", "lead from mapAgents");
assert.equal(leads["2026-11-06-dev-rehearsal"].address, "b4", "fallback: first agent of the session named after the run");
assert.equal(leads["2026-11-01-nobody"], undefined);
