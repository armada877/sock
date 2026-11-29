import assert from "node:assert/strict";
import { test } from "node:test";
import { createOperations } from "../../src/operations/operations.ts";
import { pruneOperationSteps } from "../../src/operations/prune.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor } from "./helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const start = new Date("2026-10-01T00:00:00.000Z");

const stepCount = (db: ReturnType<typeof openStore>["db"], operationId: string) =>
  (db.prepare("SELECT COUNT(*) AS n FROM operation_steps WHERE operation_id = ?").get(operationId) as { n: number }).n;

test("prune deletes steps of old finished and rejected operations and keeps the operation rows", async () => {
  const store = openStore(":memory:");
  let clock = start;
  const operations = createOperations(store.db, () => clock);
  const caller = agentFor("a", "t1");
  const run = (requestId: string, status: "ok" | "failed") =>
    operations.execute({
      caller,
      tool: "socket_task_dispatch",
      requestId,
      input: { request_id: requestId },
      run: async (context) => ({ operation_id: context.operationId, status, data: null, error: null, evidence: [] }),
    });
  const finished = await run("r1", "ok");
  const rejected = await run("r2", "failed");
  const pending = await operations.execute({
    caller,
    tool: "socket_task_dispatch",
    requestId: "r3",
    input: { request_id: "r3" },
    run: async (context) => ({ operation_id: context.operationId, status: "pending", data: null, error: null, evidence: [] }),
  });

  clock = new Date(start.getTime() + 6 * DAY_MS);
  assert.equal(pruneOperationSteps(store.db, () => clock), 0);
  assert.ok(stepCount(store.db, finished.operation_id) > 0);

  clock = new Date(start.getTime() + 8 * DAY_MS);
  assert.ok(pruneOperationSteps(store.db, () => clock) > 0);
  assert.equal(stepCount(store.db, finished.operation_id), 0);
  assert.equal(stepCount(store.db, rejected.operation_id), 0);
  assert.ok(stepCount(store.db, pending.operation_id) > 0);

  const replay = await run("r1", "ok");
  assert.equal(replay.operation_id, finished.operation_id);
  assert.equal(operations.get(caller.agent_id, finished.operation_id)?.state, "finished");
});
