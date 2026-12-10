import { test } from "node:test";
import assert from "node:assert/strict";
import { newAlerts } from "../tui/lib/alerts.js";

const m = (id, ts, extra = {}) => ({ id, name: `m${id}`, status: "Alert", last_triggered_ts: ts, tags: ["severity:page", "other:x"], ...extra });

test("the first pass ever reports what is already alerting", () => {
  const { fired, recovered } = newAlerts(null, [m(1, 100)], "https://app");
  assert.deepEqual(fired, ["m1 — Alert · severity:page · https://app/monitors/1 (monitor 1)"]);
  assert.deepEqual(recovered, []);
});

test("an alert is reported once, its recovery once, and a re-trigger again", () => {
  const a = newAlerts(null, [m(1, 100)]);
  const b = newAlerts(a.seen, [m(1, 100)]);
  assert.deepEqual([b.fired, b.recovered], [[], []]);
  const c = newAlerts(b.seen, []);
  assert.equal(c.recovered.length, 1);
  const d = newAlerts(c.seen, [m(1, 300)]);
  assert.equal(d.fired.length, 1);
});

test("a re-trigger of a monitor still alerting is new, not a recovery", () => {
  const a = newAlerts(null, [m(2, 100)]);
  const b = newAlerts(a.seen, [m(2, 200)]);
  assert.equal(b.fired.length, 1);
  assert.deepEqual(b.recovered, []);
});

test("a muted monitor wakes no one, isn't a recovery when muted mid-alert, and is new when unmuted", () => {
  const forever = 9223372036854775807;
  assert.deepEqual(newAlerts(null, [m(3, 100, { muted_until_ts: forever })]).fired, []);
  const a = newAlerts(null, [m(4, 100)]);
  const b = newAlerts(a.seen, [m(4, 100, { muted_until_ts: forever })]);
  assert.deepEqual([b.fired, b.recovered], [[], []]);
  const c = newAlerts(b.seen, [m(4, 100, { muted_until_ts: null })]);
  assert.equal(c.fired.length, 1);
  assert.deepEqual(newAlerts(null, [m(5, 100, { muted_until_ts: 1 })]).fired.length, 1); // a mute that has ended
});
