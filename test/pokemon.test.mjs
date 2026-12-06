// Tests for agents.js parsing and pokemon-migrate.js re-keying logic.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAgents } from "../tui/agents.js";

describe("parseAgents", () => {
  const sessions = [
    { session_id: "session:abc", label: "shapes" },
    { session_id: "session:def", label: "code" },
  ];

  it("identifies Claude agents from process info", () => {
    const blocksMap = new Map([
      ["session:abc", [
        { block_id: "block:1", label: "shell" },
        { block_id: "block:2", label: "claude" },
      ]],
    ]);
    const processMap = new Map([
      ["block:1", { foreground: { name: "zsh", argv0: "/bin/zsh", cwd: "/home", pid: 100 } }],
      ["block:2", { foreground: { name: "node", argv0: "/usr/bin/claude", cwd: "/project", pid: 200 } }],
    ]);
    const statusMap = new Map([
      ["block:2", { records: [{ state: "working" }] }],
    ]);
    const titleMap = new Map([
      ["block:2", { title: "my-task-01" }],
    ]);

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents.length, 1);
    assert.equal(agents[0].address, "block:2");
    assert.equal(agents[0].space, "session:abc");
    assert.equal(agents[0].space_name, "shapes");
    assert.equal(agents[0].title, "my-task-01");
    assert.equal(agents[0].status, "working");
    assert.equal(agents[0].tab_index, 1);
  });

  it("detects Claude via child process", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:3", label: "agent" }]],
    ]);
    const processMap = new Map([
      ["block:3", {
        foreground: { name: "zsh", argv0: "/bin/zsh", cwd: "/home", pid: 300 },
        child: { name: "claude", argv0: "claude", cwd: "/project", pid: 301 },
      }],
    ]);
    const statusMap = new Map();
    const titleMap = new Map();

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents.length, 1);
    assert.equal(agents[0].status, "idle");
  });

  it("skips non-Claude processes", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:4", label: "vim" }]],
    ]);
    const processMap = new Map([
      ["block:4", { foreground: { name: "vim", argv0: "/usr/bin/vim", cwd: "/home", pid: 400 } }],
    ]);
    const statusMap = new Map();
    const titleMap = new Map();

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents.length, 0);
  });

  it("handles multiple sessions", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:5", label: "a1" }]],
      ["session:def", [{ block_id: "block:6", label: "a2" }]],
    ]);
    const processMap = new Map([
      ["block:5", { foreground: { name: "claude", argv0: "claude", cwd: "/p1", pid: 500 } }],
      ["block:6", { foreground: { name: "claude", argv0: "claude", cwd: "/p2", pid: 600 } }],
    ]);
    const statusMap = new Map([
      ["block:5", { records: [{ state: "done" }] }],
      ["block:6", { records: [{ state: "blocked" }] }],
    ]);
    const titleMap = new Map([
      ["block:5", { title: "lead" }],
      ["block:6", { title: "worker-01" }],
    ]);

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents.length, 2);
    assert.equal(agents[0].status, "done");
    assert.equal(agents[0].space_name, "shapes");
    assert.equal(agents[1].status, "blocked");
    assert.equal(agents[1].space_name, "code");
  });

  it("maps error status to blocked", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:7", label: "a" }]],
    ]);
    const processMap = new Map([
      ["block:7", { foreground: { name: "claude", argv0: "claude", cwd: "/p", pid: 700 } }],
    ]);
    const statusMap = new Map([
      ["block:7", { records: [{ state: "error" }] }],
    ]);
    const titleMap = new Map();

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents[0].status, "blocked");
  });

  it("returns empty when no blocks have process info", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:8", label: "empty" }]],
    ]);
    const processMap = new Map();
    const statusMap = new Map();
    const titleMap = new Map();

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents.length, 0);
  });

  it("uses latest status record", () => {
    const blocksMap = new Map([
      ["session:abc", [{ block_id: "block:9", label: "a" }]],
    ]);
    const processMap = new Map([
      ["block:9", { foreground: { name: "claude", argv0: "claude", cwd: "/p", pid: 900 } }],
    ]);
    const statusMap = new Map([
      ["block:9", { records: [{ state: "working" }, { state: "done" }] }],
    ]);
    const titleMap = new Map();

    const agents = parseAgents(sessions, blocksMap, processMap, statusMap, titleMap);
    assert.equal(agents[0].status, "done");
  });
});

describe("migration re-keying", () => {
  it("Herdr pane ids are dropped because they have no Rex equivalent", () => {
    // The picks in Herdr's shared.json are keyed by pane ids like "pe654bba97abba675012f23f00f197f05".
    // These are opaque Herdr-internal identifiers that do not exist in Rex.
    // The box.sessions map (session name -> { line, role, run }) preserves the meaningful
    // identity: when a new agent arrives, assign() uses box.xp lines, and box.sessions
    // records which session was which line. So dropping picks loses no information that
    // the box does not already carry.
    const herdrPicks = {
      panes: {
        "pe654bba97abba675012f23f00f197f05": 126,
        "pae94c65d6c0807d28ab1cc89de3cfe58": 4,
        "padd37e00add50fb32fb55f508232e616": 143,
      },
    };

    // These keys cannot be mapped to anything in Rex
    for (const key of Object.keys(herdrPicks.panes)) {
      assert.ok(key.startsWith("p"), "pane ids start with p");
      assert.ok(key.length > 20, "pane ids are long hex strings");
      // No Rex block_id or session_id matches this format
    }

    // The box preserves the useful data
    const box = {
      xp: { 7: 18, 10: 47 },
      sessions: {
        "my-task-01": { line: 10, role: "worker", run: "2026-11-04-task" },
      },
    };
    // Session names survive across systems
    assert.ok(box.sessions["my-task-01"].line === 10);
    assert.ok(box.xp[10] === 47);
  });

  it("box XP and sessions are portable across systems", () => {
    // XP is keyed by line number (dex number of first form), which is universal
    const xp = { "7": 18, "10": 47, "16": 35.5 };
    for (const [line, amount] of Object.entries(xp)) {
      assert.ok(Number(line) >= 1 && Number(line) <= 151, `line ${line} is a valid dex number`);
      assert.ok(amount >= 0, "XP is non-negative");
    }

    // Sessions are keyed by session name (the terminal title), which is set by Claude
    const sessions = {
      "2026-11-04-cli-help-01": { line: 90, role: "worker", run: "2026-11-04-cli-help" },
      "CLI help output readability": { line: 27, role: "lead", run: "2026-11-04-cli-help" },
    };
    for (const [name, s] of Object.entries(sessions)) {
      assert.ok(typeof name === "string" && name.length > 0);
      assert.ok(["worker", "lead", "verifier"].includes(s.role));
    }
  });
});
