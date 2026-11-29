import assert from "node:assert/strict";
import { test } from "node:test";
import { canDispatch, sendRoute } from "../../src/policy/routes.ts";
import { insideScope } from "../../src/policy/scope.ts";
import { orch, otherWorker, worker } from "./support.ts";

const ownerOfOrch = { ...otherWorker, agent_id: "hv", role: "hypervisor" as const, owner_id: null };
const ownedOrch = { ...orch, owner_id: ownerOfOrch.agent_id };

test("send: the owner reaches its worker and a non-worker reaches its owner", () => {
  assert.equal(sendRoute(orch, worker), "caller_owns_target");
  assert.equal(sendRoute(ownedOrch, ownerOfOrch), "target_owns_caller");
});

test("send: other pairs are denied", () => {
  assert.equal(sendRoute(orch, otherWorker), undefined);
  assert.equal(sendRoute(worker, otherWorker), undefined);
  assert.equal(sendRoute(worker, ownerOfOrch), undefined);
});

test("send: a worker has no route, also to its owner", () => {
  assert.equal(sendRoute(worker, orch), undefined);
  const ownsWorker = { ...worker, owner_id: orch.agent_id };
  const ownedByWorker = { ...otherWorker, owner_id: ownsWorker.agent_id };
  assert.equal(sendRoute(ownsWorker, ownedByWorker), undefined);
});

test("dispatch: only a non-worker that owns the target", () => {
  assert.equal(canDispatch(orch, worker), true);
  assert.equal(canDispatch(worker, orch), false);
  assert.equal(canDispatch(orch, otherWorker), false);
  assert.equal(canDispatch(ownedOrch, ownerOfOrch), false);
});

test("scope: paths inside pass and paths outside fail", () => {
  assert.equal(insideScope("/tmp/scope-x/a/b.md", ["/tmp/scope-x"]), true);
  assert.equal(insideScope("/tmp/scope-x", ["/tmp/scope-x"]), true);
  assert.equal(insideScope("/tmp/scope-xy/a.md", ["/tmp/scope-x"]), false);
  assert.equal(insideScope("/etc/passwd", ["/tmp/scope-x"]), false);
});
