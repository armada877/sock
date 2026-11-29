import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { canRead, canSee } from "../../src/policy/visibility.ts";
import {
  allRecords, assistant, hypervisor, orchestrator, otherOrchestrator, otherWorker, worker,
} from "../tools/support.ts";

const seenBy = (caller: AgentRecord) => allRecords.filter((record) => canSee(caller, record)).map((record) => record.agent_id).sort();

test("hypervisor sees all but the assistant", () => {
  assert.deepEqual(seenBy(hypervisor), ["hv", "orch", "orch2", "wk", "wk2"]);
});

test("assistant sees itself and the hypervisor", () => {
  assert.deepEqual(seenBy(assistant), ["as", "hv"]);
});

test("orchestrator sees itself, its owner, and records it owns", () => {
  assert.deepEqual(seenBy(orchestrator), ["orch", "wk"]);
});

test("worker sees itself and its owner", () => {
  assert.deepEqual(seenBy(worker), ["orch", "wk"]);
});

test("read: self, owned, and hypervisor-visible", () => {
  assert.equal(canRead(worker, worker), true);
  assert.equal(canRead(orchestrator, worker), true);
  assert.equal(canRead(orchestrator, otherWorker), false);
  assert.equal(canRead(orchestrator, hypervisor), false);
  assert.equal(canRead(worker, orchestrator), false);
  assert.equal(canRead(hypervisor, otherWorker), true);
  assert.equal(canRead(hypervisor, assistant), false);
  assert.equal(canRead(hypervisor, otherOrchestrator), true);
});
