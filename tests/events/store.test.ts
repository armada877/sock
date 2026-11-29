import assert from "node:assert/strict";
import { test } from "node:test";
import { SCHEMA_VERSION } from "../../src/store/database.ts";
import { argsHash } from "../../src/operations/canonical.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { markLostOperationsUncertain } from "../../src/operations/recovery.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor } from "../controller-ops/helpers.ts";

const at = "2026-10-26T05:00:00.000Z";

test("schema version is 13 and there is no observations table", () => {
  const store = openStore(":memory:");
  assert.equal(SCHEMA_VERSION, 13);
  assert.throws(() => store.db.prepare("SELECT * FROM observations").all(), /no such table/);
  store.close();
});

test("readAfter returns only the owner's rows after the cursor", () => {
  const store = openStore(":memory:");
  const first = store.events.append("agent_exited", "a", { summary: "one" }, at);
  store.events.append("agent_exited", "b", { summary: "other" }, at);
  const third = store.events.append("agent_exited", "a", { summary: "two" }, at);
  assert.deepEqual(store.events.readAfter("a", 0, 10).map((event) => event.seq), [first, third]);
  assert.deepEqual(store.events.readAfter("a", first, 10).map((event) => event.seq), [third]);
  assert.equal(store.events.readAfter("a", 0, 1).length, 1);
});

test("waitForAppend resolves on an append and on timeout", async () => {
  const store = openStore(":memory:");
  const woken = store.events.waitForAppend(5000);
  store.events.append("x", "a", {}, at);
  await woken;
  const started = Date.now();
  await store.events.waitForAppend(30);
  assert.ok(Date.now() - started >= 20);
});

test("start recovery makes unfinished operations uncertain with controller_restarted", async () => {
  const store = openStore(":memory:");
  const caller = agentFor("a", "t1");
  store.agents.add(caller);
  const operations = createOperations(store.db, () => new Date());
  await operations.execute({
    caller,
    tool: "socket_message_send",
    requestId: "done",
    input: { request_id: "done" },
    run: async (context) => ({ operation_id: context.operationId, status: "ok", data: null, error: null, evidence: [] }),
  });
  const insert = store.db.prepare(
    "INSERT INTO operations (operation_id, request_id, caller_id, tool, args_hash, state, created_at, updated_at) VALUES (?, ?, ?, 'socket_message_send', ?, ?, ?, ?)",
  );
  for (const state of ["recorded", "checked", "submitted"]) insert.run(`op-${state}`, `req-${state}`, caller.agent_id, argsHash({}), state, at, at);

  assert.equal(markLostOperationsUncertain(store.db, () => new Date(at)), 3);
  for (const state of ["recorded", "checked", "submitted"]) {
    const view = operations.get(caller.agent_id, `op-${state}`);
    assert.equal(view?.state, "uncertain");
  }
  const replay = await operations.execute({ caller, tool: "socket_message_send", requestId: "req-checked", input: {}, run: async () => assert.fail("must not run") });
  assert.equal(replay.status, "uncertain");
  assert.equal(replay.error?.code, "controller_restarted");
  assert.equal(markLostOperationsUncertain(store.db, () => new Date(at)), 0);
});
