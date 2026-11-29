import assert from "node:assert/strict";
import { test } from "node:test";
import { registerAgent, setTarget } from "../../src/interfaces/cli/register.ts";
import { openStore } from "../../src/store/index.ts";

test("migrations: the schema is at version 13 with the new tables", () => {
  const store = openStore(":memory:");
  const version = store.db.prepare("PRAGMA user_version").get() as { user_version: number };
  assert.equal(version.user_version, 13);
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => (row as { name: string }).name);
  for (const name of ["targets", "tasks", "messages", "reports", "retired_agents"]) assert.ok(tables.includes(name));
});

test("target: add and remove by name", () => {
  const store = openStore(":memory:");
  const record = registerAgent(store, { name: "worker-a", role: "worker", terminal: "t2", coreId: "core-1", scope: ["/tmp/x"] });
  setTarget(store, "worker-a", true);
  assert.equal(store.targets.has(record.agent_id), true);
  setTarget(store, "worker-a", false);
  assert.equal(store.targets.has(record.agent_id), false);
  assert.throws(() => setTarget(store, "nobody", true), /not registered/);
});
