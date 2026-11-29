import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResultEnvelope } from "../../src/contracts/index.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { argsHash } from "../../src/operations/canonical.ts";
import { canTransition } from "../../src/operations/states.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor } from "./helpers.ts";

function setup() {
  const store = openStore(":memory:");
  let runs = 0;
  const operations = createOperations(store.db, () => new Date());
  const run = async (context: { operationId: string }): Promise<ResultEnvelope<unknown>> => {
    runs++;
    return { operation_id: context.operationId, status: "ok", data: { runs }, error: null, evidence: [] };
  };
  return { operations, run, runs: () => runs };
}

test("repeated request runs once and returns the recorded result", async () => {
  const { operations, run, runs } = setup();
  const caller = agentFor("a", "t1");
  const params = { caller, tool: "socket_message_send", requestId: "r1", input: { b: 1, a: 2 }, run };
  const first = await operations.execute(params);
  const second = await operations.execute({ ...params, input: { a: 2, b: 1 } });
  assert.equal(runs(), 1);
  assert.deepEqual(second, first);
});

test("reused request_id with other arguments is a conflict", async () => {
  const { operations, run, runs } = setup();
  const caller = agentFor("a", "t1");
  await operations.execute({ caller, tool: "socket_status", requestId: "r1", input: { a: 1 }, run });
  const result = await operations.execute({ caller, tool: "socket_status", requestId: "r1", input: { a: 2 }, run });
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "request_id_reused");
  assert.equal(runs(), 1);
});

test("a handler that throws leaves the operation uncertain", async () => {
  const { operations } = setup();
  const caller = agentFor("a", "t1");
  const result = await operations.execute({
    caller,
    tool: "socket_status",
    requestId: "r1",
    input: {},
    run: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(result.status, "uncertain");
  assert.equal(result.error?.code, "handler_error");
  assert.equal(result.error?.retry_needs_reconcile, true);
  assert.equal(operations.get(caller.agent_id, result.operation_id)?.state, "uncertain");
});

test("replay of a thrown handler returns the same uncertain envelope", async () => {
  const { operations, run, runs } = setup();
  const caller = agentFor("a", "t1");
  const params = {
    caller,
    tool: "socket_message_send",
    requestId: "r1",
    input: {},
    run: async (): Promise<never> => {
      throw new Error("boom");
    },
  };
  const first = await operations.execute(params);
  const second = await operations.execute({ ...params, run });
  assert.equal(runs(), 0);
  assert.deepEqual(second, first);
  assert.equal(second.status, "uncertain");
});

test("steps follow the state diagram", async () => {
  const { operations, run } = setup();
  const caller = agentFor("a", "t1");
  const result = await operations.execute({ caller, tool: "socket_status", requestId: "r1", input: {}, run });
  const states = operations.get(caller.agent_id, result.operation_id)?.steps.map((step) => step.state);
  assert.deepEqual(states, ["recorded", "checked", "finished"]);
  assert.equal(canTransition("finished", "checked"), false);
  assert.equal(canTransition("submitted", "accepted"), true);
});

test("canonical hash ignores key order", () => {
  assert.equal(argsHash({ a: 1, b: { c: 2, d: 3 } }), argsHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(argsHash({ a: 1 }), argsHash({ a: 2 }));
});

test("the operations table keeps no call arguments, so assistant content does not stay there", async () => {
  const store = openStore(":memory:");
  const operations = createOperations(store.db, () => new Date());
  const assistant = agentFor("assistant", "t9", { role: "assistant" });
  const secret = "assistant-private-summary-7f3a";
  const input = { request_id: "r-assistant", text: secret, summary: secret };
  const run = async (context: { operationId: string }): Promise<ResultEnvelope<unknown>> => ({
    operation_id: context.operationId,
    status: "ok",
    data: null,
    error: null,
    evidence: [],
  });
  const first = await operations.execute({ caller: assistant, tool: "socket_message_send", requestId: "r-assistant", input, run });
  const columns = store.db.prepare("SELECT name FROM pragma_table_info('operations')").all().map((row) => (row as { name: string }).name);
  assert.ok(!columns.includes("args_json"));
  const rows = store.db.prepare("SELECT * FROM operations").all();
  const steps = store.db.prepare("SELECT * FROM operation_steps").all();
  assert.ok(!JSON.stringify([rows, steps]).includes(secret));
  const replay = await operations.execute({ caller: assistant, tool: "socket_message_send", requestId: "r-assistant", input, run });
  assert.deepEqual(replay, first);
});

test("a read result keeps no data in the operations table, and a repeated read runs again", async () => {
  const store = openStore(":memory:");
  const operations = createOperations(store.db, () => new Date());
  const assistant = agentFor("assistant", "t9", { role: "assistant" });
  const secret = "assistant-pane-text-91c2";
  let reads = 0;
  const run = async (context: { operationId: string }): Promise<ResultEnvelope<unknown>> => {
    reads++;
    return { operation_id: context.operationId, status: "ok", data: { text: `${secret}-${reads}` }, error: null, evidence: [] };
  };
  const params = { caller: assistant, tool: "socket_agent_read", requestId: "r-read", input: { request_id: "r-read" }, run };
  const first = await operations.execute(params);
  const second = await operations.execute(params);
  assert.deepEqual(first.data, { text: `${secret}-1` });
  assert.deepEqual(second.data, { text: `${secret}-2` });
  assert.equal(second.operation_id, first.operation_id);
  const rows = store.db.prepare("SELECT * FROM operations").all();
  const steps = store.db.prepare("SELECT * FROM operation_steps").all();
  assert.ok(!JSON.stringify([rows, steps]).includes(secret));
});
