import { test } from "node:test";
import assert from "node:assert/strict";
import { agentRecord, operationState, taskFields, taskState } from "../../src/contracts/index.ts";
import { agent, task } from "./fixtures.ts";

test("agent record accepts a valid record", () => {
  assert.ok(agentRecord.safeParse(agent).success);
});

test("agent record rejects wrong role, provider, and transport", () => {
  for (const patch of [{ role: "admin" }, { provider: "gemini" }, { transport: "raw_keys" }]) {
    assert.equal(agentRecord.safeParse({ ...agent, ...patch }).success, false);
  }
});

test("agent record rejects relative scope paths and long names", () => {
  assert.equal(agentRecord.safeParse({ ...agent, scope: ["relative"] }).success, false);
  assert.equal(agentRecord.safeParse({ ...agent, name: "a".repeat(65) }).success, false);
});

test("task fields accept a valid task", () => {
  assert.ok(taskFields.safeParse(task).success);
});

test("task fields reject empty scope, relative writes, and long goals", () => {
  assert.equal(taskFields.safeParse({ ...task, scope: [] }).success, false);
  assert.equal(taskFields.safeParse({ ...task, allowed_writes: ["docs"] }).success, false);
  assert.equal(taskFields.safeParse({ ...task, goal: "g".repeat(8193) }).success, false);
  assert.equal(taskFields.safeParse({ ...task, role: "root" }).success, false);
});

test("task state enum has the ten design states", () => {
  assert.deepEqual([...taskState.options].sort(), [
    "complete", "failed", "needs_user", "queued", "review", "running", "starting", "stopped", "stopping", "uncertain",
  ]);
});

test("operation state enum has the eight design states", () => {
  assert.deepEqual([...operationState.options].sort(), [
    "accepted", "awaiting_user", "checked", "finished", "recorded", "rejected", "submitted", "uncertain",
  ]);
});
