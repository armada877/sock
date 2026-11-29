import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor, tempDirectory } from "./helpers.ts";

test("reopening the store keeps agents and operations", async (t) => {
  const path = join(tempDirectory(t), "keep.db");
  const first = openStore(path);
  const caller = agentFor("a", "t1");
  first.agents.add(caller);
  const operations = createOperations(first.db, () => new Date());
  const result = await operations.execute({
    caller,
    tool: "socket_message_send",
    requestId: "r1",
    input: { request_id: "r1" },
    run: async (context) => ({ operation_id: context.operationId, status: "ok", data: { n: 1 }, error: null, evidence: [] }),
  });
  first.close();

  const second = openStore(path);
  t.after(() => second.close());
  assert.equal(second.agents.byTerminal("core-1", "t1")?.name, "a");
  const reopened = createOperations(second.db, () => new Date());
  assert.equal(reopened.get(caller.agent_id, result.operation_id)?.state, "finished");
  let ran = false;
  const again = await reopened.execute({
    caller,
    tool: "socket_message_send",
    requestId: "r1",
    input: { request_id: "r1" },
    run: async (context) => {
      ran = true;
      return { operation_id: context.operationId, status: "ok", data: null, error: null, evidence: [] };
    },
  });
  assert.equal(ran, false);
  assert.deepEqual(again, result);
});

test("unknown pane has no agent", () => {
  const store = openStore(":memory:");
  assert.equal(store.agents.byTerminal("core-1", "nope"), undefined);
});
