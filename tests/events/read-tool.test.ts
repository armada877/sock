import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connectController } from "../../src/controller/client.ts";
import { startController } from "../../src/controller/controller.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { makeSocketEventsRead, makeSocketRoster } from "../../src/tools/index.ts";
import { agentFor, tempDirectory } from "../controller-ops/helpers.ts";
import { hostWith, liveTerminal } from "../tools/support.ts";

const at = "2026-10-26T05:00:00.000Z";

async function startWired(t: TestContext) {
  const dir = tempDirectory(t);
  const store = openStore(join(dir, "state", "test.db"));
  const controller = await startController({
    socketPath: join(dir, "run", "test.sock"),
    directory: store.agents,
    operations: createOperations(store.db, () => new Date()),
    hc: { coreId: () => "core-1" },
    handlers: {
      socket_roster: makeSocketRoster({ host: hostWith({ terminals: [liveTerminal("t2", { status: "working" })] }), directory: store.agents }),
      socket_events_read: makeSocketEventsRead({ events: store.events }),
    },
  });
  store.agents.add(agentFor("orch", "t1", { role: "orchestrator" }));
  store.agents.add(agentFor("worker", "t2", { owner_id: "agent-orch" }));
  store.agents.add(agentFor("other", "t3", { role: "orchestrator" }));
  t.after(async () => {
    await controller.close();
    store.close();
  });
  return { store, socketPath: join(dir, "run", "test.sock") };
}

test("socket_roster works through the controller socket with a fake host", async (t) => {
  const running = await startWired(t);
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const result = await client.call("socket_roster", { request_id: "r1" });
  assert.equal(result.status, "ok");
  const data = result.data as { agents: { agent: { name: string }; observed_state: string }[] };
  assert.deepEqual(
    data.agents.map((entry) => [entry.agent.name, entry.observed_state]),
    [["orch", null], ["worker", "working"]],
  );
});

test("socket_events_read returns only the caller's events and moves the cursor", async (t) => {
  const running = await startWired(t);
  const { events } = running.store;
  const first = events.append("agent_exited", "agent-orch", { summary: "worker exited." }, at);
  events.append("agent_exited", "agent-other", { summary: "not yours." }, at);
  const third = events.append("agent_replaced", "agent-orch", { summary: "worker replaced." }, at);
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());

  const all = await client.call("socket_events_read", { request_id: "r1", cursor: 0, limit: 10, wait_seconds: 0 });
  const data = all.data as { events: { sequence: number; kind: string; owner_id: string }[]; next_cursor: number };
  assert.deepEqual(data.events.map((event) => event.sequence), [first, third]);
  assert.ok(data.events.every((event) => event.owner_id === "agent-orch"));
  assert.equal(data.next_cursor, third);

  const rest = await client.call("socket_events_read", { request_id: "r2", cursor: first, limit: 10, wait_seconds: 0 });
  assert.deepEqual((rest.data as { events: unknown[] }).events.length, 1);

  const empty = await client.call("socket_events_read", { request_id: "r3", cursor: third, limit: 10, wait_seconds: 0 });
  assert.deepEqual(empty.data, { events: [], next_cursor: third });

  const foreign = await client.call("socket_events_read", { request_id: "r4", cursor: 0, limit: 10, wait_seconds: 0, owner_id: "agent-other" });
  assert.equal(foreign.status, "failed");
  assert.equal(foreign.error?.code, "owner_not_permitted");
});

test("socket_events_read waits for a new row", async (t) => {
  const running = await startWired(t);
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const pending = client.call("socket_events_read", { request_id: "w1", cursor: 0, limit: 10, wait_seconds: 5 });
  setTimeout(() => {
    running.store.events.append("agent_status_changed", "agent-other", { summary: "noise." }, at);
    running.store.events.append("agent_exited", "agent-orch", { summary: "worker exited." }, at);
  }, 50);
  const result = await pending;
  assert.equal((result.data as { events: unknown[] }).events.length, 1);
});

test("socket_events_read returns ok with an empty list at the timeout", async (t) => {
  const running = await startWired(t);
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const started = Date.now();
  const result = await client.call("socket_events_read", { request_id: "t1", cursor: 0, limit: 10, wait_seconds: 1 });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.data, { events: [], next_cursor: 0 });
  assert.ok(Date.now() - started >= 900);
});
