import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { agentRecord } from "../../src/contracts/index.ts";
import { createAgentStore } from "../../src/store/agents.ts";
import { migrate } from "../../src/store/database.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor } from "../controller-ops/helpers.ts";

const oldRecord = { ...agentFor("old", "t1"), turn_id: "turn-1" };

function versionTenDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db, 10);
  db.prepare("INSERT INTO agents (agent_id, name, pane_id, record_json) VALUES (?, ?, ?, ?)").run("agent-old", "old", "t1", JSON.stringify(oldRecord));
  const fields = JSON.stringify({ role: "worker", scope: ["/a"], allowed_writes: [], required_checks: [] });
  db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES ('task-old', 'o', 't', 'i', ?, '/r', 'running', 'x', 'x')",
  ).run(fields);
  return db;
}

test("migration 11: version 10 rows survive with null terminal and turn columns", () => {
  const db = versionTenDatabase();
  const messageColumns = (db.prepare("PRAGMA table_info(messages)").all() as { name: string; notnull: number; dflt_value: unknown }[]).filter(
    (column) => column.notnull === 1 && column.dflt_value === null,
  );
  const values = messageColumns.map((column) => (column.name.endsWith("_at") ? "'x'" : "'m'"));
  db.exec(`INSERT INTO messages (${messageColumns.map((column) => column.name).join(",")}) VALUES (${values.join(",")})`);
  migrate(db);
  const agent = db.prepare("SELECT name, pane_id, core_id, address, record_json FROM agents").get() as Record<string, string | null>;
  assert.equal(agent.name, "old");
  assert.equal(agent.pane_id, "t1");
  assert.equal(agent.core_id, null);
  assert.equal(agent.address, null);
  assert.equal("turn_id" in JSON.parse(agent.record_json as string), false);
  assert.ok(agentRecord.safeParse(JSON.parse(agent.record_json as string)).success);
  assert.deepEqual({ ...(db.prepare("SELECT turn_at_send FROM tasks").get() as object) }, { turn_at_send: null });
  assert.deepEqual({ ...(db.prepare("SELECT turn_at_send FROM messages").get() as object) }, { turn_at_send: null });
  assert.equal((db.prepare("SELECT count(*) AS n FROM tasks").get() as { n: number }).n, 1);
});

test("migration 11: two rows with the same core and address fail", () => {
  const db = versionTenDatabase();
  migrate(db);
  const insert = db.prepare("INSERT INTO agents (agent_id, name, core_id, address, record_json) VALUES (?, ?, 'core-1', 't1', '{}')");
  insert.run("a1", "n1");
  assert.throws(() => insert.run("a2", "n2"), /UNIQUE/);
});

test("a version 11 row with Herdr fields loads with the fields stripped and has no terminal", () => {
  const { core_id: _core, address: _address, ...bare } = agentFor("legacy", "t1");
  const legacy = { ...bare, pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", herdr_session_id: "h1", provider_session_id: "sess-1" };
  const { core_id: _c, address: _a, ...bareTwo } = agentFor("legacy-two", "t2");
  const legacyTwo = { ...bareTwo, pane_id: "w1:p2" };
  const db = new DatabaseSync(":memory:");
  migrate(db, 11);
  db.prepare("INSERT INTO agents (agent_id, name, pane_id, record_json) VALUES (?, ?, ?, ?)").run("agent-legacy", "legacy", "w1:p1", JSON.stringify(legacy));
  db.prepare("INSERT INTO agents (agent_id, name, pane_id, record_json) VALUES (?, ?, ?, ?)").run("agent-legacy-two", "legacy-two", "w1:p2", JSON.stringify(legacyTwo));
  migrate(db);
  const store = createAgentStore(db);
  const loaded = store.byName("legacy");
  assert.equal(loaded?.agent_id, "agent-legacy");
  assert.equal(loaded?.address, undefined);
  assert.equal("pane_id" in (loaded as object), false);
  assert.equal("provider_session_id" in (loaded as object), false);
  assert.equal(store.byName("legacy-two")?.agent_id, "agent-legacy-two");
  assert.equal(store.list().length, 2);
  assert.equal(store.byTerminal("core-1", "t1"), undefined);
  db.close();
});

test("byTerminal finds an hc agent by core and address only", () => {
  const store = openStore(":memory:");
  const base = agentFor("hc-a", "t1");
  store.agents.add(base);
  assert.equal(store.agents.byTerminal("core-1", "t1")?.name, "hc-a");
  assert.equal(store.agents.byTerminal("core-2", "t1"), undefined);
  assert.equal(store.agents.byTerminal("core-1", "t2"), undefined);
  store.close();
});

test("replace writes the terminal columns", () => {
  const store = openStore(":memory:");
  const base = agentFor("hc-a", "t1");
  store.agents.add(base);
  store.agents.replace({ ...base, instance_id: "inst-2", core_id: "core-1", address: "t2" });
  assert.equal(store.agents.byTerminal("core-1", "t1"), undefined);
  assert.equal(store.agents.byTerminal("core-1", "t2")?.instance_id, "inst-2");
  store.close();
});

test("the agent record rejects a bad address and a turn_id", () => {
  const base = agentFor("x", "t1");
  assert.equal(agentRecord.safeParse({ ...base, address: "x1" }).success, false);
  assert.equal(agentRecord.safeParse({ ...base, address: "t1", core_id: "core-1" }).success, true);
  assert.equal(agentRecord.safeParse({ ...base, turn_id: "turn-1" }).success, false);
});

test("migration 12: codex rows move to retired_agents and their targets go", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 11);
  const insert = db.prepare("INSERT INTO agents (agent_id, name, core_id, address, record_json) VALUES (?, ?, 'core-1', ?, ?)");
  const claude = { ...agentFor("claude-a", "t1") };
  const codex = { ...agentFor("codex-a", "t2"), provider: "codex" };
  insert.run(claude.agent_id, claude.name, "t1", JSON.stringify(claude));
  insert.run(codex.agent_id, codex.name, "t2", JSON.stringify(codex));
  const target = db.prepare("INSERT INTO targets (agent_id, added_at) VALUES (?, 'x')");
  target.run(claude.agent_id);
  target.run(codex.agent_id);
  migrate(db);
  const store = createAgentStore(db);
  assert.equal(store.byName("claude-a")?.agent_id, "agent-claude-a");
  assert.equal(store.byName("codex-a"), undefined);
  assert.deepEqual(store.list().map((record) => record.name), ["claude-a"]);
  const retired = db.prepare("SELECT agent_id, name, reason, record_json FROM retired_agents").all() as Record<string, string>[];
  assert.equal(retired.length, 1);
  assert.equal(retired[0]?.agent_id, "agent-codex-a");
  assert.equal(retired[0]?.name, "codex-a");
  assert.equal(retired[0]?.reason, "codex_removed");
  assert.equal(JSON.parse(retired[0]?.record_json as string).provider, "codex");
  const targets = db.prepare("SELECT agent_id FROM targets").all() as { agent_id: string }[];
  assert.deepEqual(targets.map((row) => row.agent_id), ["agent-claude-a"]);
  db.close();
});

test("migration 13: supervisor rows move to retired_agents and their orchestrators go to the supervisor owner", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 12);
  const insert = db.prepare("INSERT INTO agents (agent_id, name, core_id, address, record_json) VALUES (?, ?, 'core-1', ?, ?)");
  const supervisor = { ...agentFor("sup-a", "t1"), role: "supervisor", owner_id: "hv" };
  const orchestrator = { ...agentFor("orch-a", "t2"), role: "orchestrator", owner_id: supervisor.agent_id };
  const worker = { ...agentFor("worker-a", "t3"), role: "worker", owner_id: orchestrator.agent_id };
  for (const record of [supervisor, orchestrator, worker]) {
    insert.run(record.agent_id, record.name, String(record.address), JSON.stringify(record));
  }
  const target = db.prepare("INSERT INTO targets (agent_id, added_at) VALUES (?, 'x')");
  target.run(supervisor.agent_id);
  target.run(orchestrator.agent_id);
  migrate(db);
  const store = createAgentStore(db);
  assert.equal(store.byName("sup-a"), undefined);
  assert.deepEqual(store.list().map((record) => record.name).sort(), ["orch-a", "worker-a"]);
  assert.equal(store.byName("orch-a")?.owner_id, "hv");
  assert.equal(store.byName("worker-a")?.owner_id, orchestrator.agent_id);
  const retired = db.prepare("SELECT agent_id, reason FROM retired_agents").all() as Record<string, string>[];
  assert.equal(retired.length, 1);
  assert.equal(retired[0]?.agent_id, supervisor.agent_id);
  assert.equal(retired[0]?.reason, "supervisor_removed");
  const targets = db.prepare("SELECT agent_id FROM targets").all() as { agent_id: string }[];
  assert.deepEqual(targets.map((row) => row.agent_id), [orchestrator.agent_id]);
  db.close();
});
