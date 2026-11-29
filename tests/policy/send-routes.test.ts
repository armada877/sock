import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { canDispatch, sendRoute } from "../../src/policy/routes.ts";
import { canAddress, canSee } from "../../src/policy/visibility.ts";
import { agentFor } from "../controller-ops/helpers.ts";

const make = (name: string, role: AgentRecord["role"], repo: string | null, owner: string | null = null) =>
  agentFor(name, "t1", { role, repo_id: repo, owner_id: owner, agent_id: name });

const hypervisor = make("hv", "hypervisor", null);
const assistant = make("as", "assistant", null, "hv");
const orchA = make("orchA", "orchestrator", "a", null);
const orchA2 = make("orchA2", "orchestrator", "a", null);
const orchB = make("orchB", "orchestrator", "b", null);
const orchLone = make("orchLone", "orchestrator", null, null);
const orchOwned = make("orchOwned", "orchestrator", "a", "hv");
const workerA = make("wkA", "worker", "a", "orchA");
const workerB = make("wkB", "worker", "b", "orchB");

const table: [string, AgentRecord, AgentRecord, string | undefined][] = [
  ["orchestrator to its owner", orchOwned, hypervisor, "target_owns_caller"],
  ["hypervisor to its orchestrator", hypervisor, orchOwned, "caller_owns_target"],
  ["orchestrator to its worker", orchA, workerA, "caller_owns_target"],
  ["orchestrator to the hypervisor", orchA, hypervisor, "orchestrator_to_hypervisor"],
  ["orchestrator in another repo to the hypervisor", orchB, hypervisor, "orchestrator_to_hypervisor"],
  ["hypervisor to an orchestrator", hypervisor, orchA, "hypervisor_to_orchestrator"],
  ["hypervisor to an orchestrator of another repo", hypervisor, orchB, "hypervisor_to_orchestrator"],
  ["hypervisor to an orchestrator with no repo", hypervisor, orchLone, "hypervisor_to_orchestrator"],
  ["orchestrator to a same repo orchestrator", orchA, orchA2, undefined],
  ["orchestrator to an orchestrator of another repo", orchA, orchB, undefined],
  ["hypervisor to a worker", hypervisor, workerA, undefined],
  ["hypervisor to the assistant", hypervisor, assistant, "caller_owns_target"],
  ["assistant to the hypervisor", assistant, hypervisor, "target_owns_caller"],
  ["assistant to an orchestrator", assistant, orchA, undefined],
  ["orchestrator to the assistant", orchA, assistant, undefined],
  ["worker to its owner", workerA, orchA, undefined],
  ["worker to the hypervisor", workerA, hypervisor, undefined],
  ["worker to a worker", workerA, workerB, undefined],
];

for (const [label, caller, target, expected] of table) {
  test(`route: ${label}`, () => {
    assert.equal(sendRoute(caller, target), expected);
  });
}

test("dispatch stays owner only for every pair", () => {
  for (const [label, caller, target] of table) {
    const owns = caller.role !== "worker" && target.owner_id === caller.agent_id;
    assert.equal(canDispatch(caller, target), owns, label);
  }
});

test("address: sees the record or has a route", () => {
  for (const [label, caller, target, expected] of table) {
    assert.equal(canAddress(caller, target), canSee(caller, target) || expected !== undefined, label);
  }
  assert.equal(canAddress(orchA, hypervisor), true);
  assert.equal(canSee(orchA, hypervisor), false);
  assert.equal(canAddress(orchA, orchB), false);
});
