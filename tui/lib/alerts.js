// alerts.js: which monitors newly alerted or recovered between two Datadog monitor searches.
// A monitor that re-triggers (a new last_triggered_ts) counts as newly alerting again.
// before: { "<id>": "<label>" } from the last pass, or null on the first pass ever (then what is
// already alerting is reported once, so nothing firing at install time is missed).
const keyOf = (m) => `${m.id}:${m.last_triggered_ts ?? ""}`;

export function describe(m, app) {
  const tags = (m.tags ?? []).filter((t) => /^(severity|env|service|team|priority):/.test(t)).join(",");
  return `${m.name} — ${m.status}${tags ? ` · ${tags}` : ""} · ${app}/monitors/${m.id} (monitor ${m.id})`;
}

// A muted monitor (muted_until_ts in the future; Datadog uses the largest int64 for "indefinitely")
// wakes no one.
export const muted = (m, nowMs = Date.now()) => m.muted_until_ts != null && m.muted_until_ts * 1000 > nowMs;

// now: the monitors alerting this pass, muted ones included. A muted one is neither reported
// nor counted as recovered; unmuted while still alerting, it is reported as new.
export function newAlerts(before, now, app = "https://app.datadoghq.com", nowMs = Date.now()) {
  const seen = {};
  for (const m of now) if (!muted(m, nowMs)) seen[keyOf(m)] = describe(m, app);
  const prev = before ?? {};
  const fired = Object.keys(seen).filter((k) => !(k in prev)).map((k) => seen[k]);
  const stillIds = new Set(now.map((m) => String(m.id))); // alerting, muted or not
  const recovered = Object.keys(prev).filter((k) => !(k in seen) && !stillIds.has(k.split(":")[0])).map((k) => prev[k]);
  return { fired, recovered, seen };
}
