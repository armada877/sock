import assert from "node:assert/strict";
import { test } from "node:test";
import { registerAgent } from "../../src/interfaces/cli/register.ts";
import { openStore } from "../../src/store/index.ts";
import { build, liveAgent, messageInput, orch } from "../dispatch/support.ts";

const base = { name: "worker-a", role: "worker", terminal: "t2", coreId: "core-1", scope: ["/tmp/x"] };

test("replace keeps agent_id and owner edges, and sets a new instance and pane", () => {
  const store = openStore(":memory:");
  const owner = registerAgent(store, { ...base, name: "orch-a", role: "orchestrator", terminal: "t1", coreId: "core-1" });
  const first = registerAgent(store, { ...base, owner: "orch-a" });
  const second = registerAgent(store, { ...base, owner: "orch-a", terminal: "t9", coreId: "core-1", replace: true });
  assert.equal(second.agent_id, first.agent_id);
  assert.equal(second.owner_id, owner.agent_id);
  assert.notEqual(second.instance_id, first.instance_id);
  assert.equal(store.agents.byName("worker-a")?.address, "t9");
  assert.equal(store.agents.byTerminal("core-1", "t2"), undefined);
  assert.equal(store.agents.list().length, 2);
});

test("without replace a used name or pane fails with a clear message", () => {
  const store = openStore(":memory:");
  registerAgent(store, base);
  assert.throws(() => registerAgent(store, { ...base, terminal: "t9", coreId: "core-1" }), /name worker-a is already registered.*--replace/);
  assert.throws(() => registerAgent(store, { ...base, name: "worker-b" }), /terminal t2 is already used by worker-a/);
  assert.throws(() => registerAgent(store, { ...base, name: "worker-b", replace: true }), /terminal t2 is already used by worker-a/);
});

test("a queued message for the old instance gets instance_changed after replace", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const queued = await t.send(messageInput() as never, t.context(orch));
  assert.equal(queued.status, "pending");
  const old = t.store.agents.byName("worker-a")!;
  t.store.agents.replace({ ...old, instance_id: "inst-new", address: "t9" });
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  const message = t.store.messages.get(queued.data?.message_id as string);
  assert.equal(message?.state, "rejected");
  assert.equal(message?.error, "instance_changed");
});

test("replace with only name and pane keeps owner, scope, role, repo, and model", () => {
  const store = openStore(":memory:");
  const owner = registerAgent(store, { ...base, name: "orch-a", role: "orchestrator", terminal: "t1", coreId: "core-1" });
  const first = registerAgent(store, { ...base, owner: "orch-a", repo: "socket", model: "opus" });
  const second = registerAgent(store, { name: "worker-a", terminal: "t9", coreId: "core-1", replace: true });
  assert.equal(second.owner_id, owner.agent_id);
  assert.deepEqual(second.scope, first.scope);
  assert.equal(second.role, "worker");
  assert.equal(second.repo_id, "socket");
  assert.equal(second.model, "opus");
  assert.equal(second.provider, first.provider);
  assert.equal(second.address, "t9");
  assert.notEqual(second.instance_id, first.instance_id);
});

test("replace changes only the fields that the command gives", () => {
  const store = openStore(":memory:");
  registerAgent(store, { ...base, owner: undefined, repo: "socket" });
  const second = registerAgent(store, { name: "worker-a", terminal: "t9", coreId: "core-1", replace: true, scope: ["/tmp/y"] });
  assert.deepEqual(second.scope, ["/tmp/y"]);
  assert.equal(second.repo_id, "socket");
});

test("replace on an unknown name registers a new agent and needs a role", () => {
  const store = openStore(":memory:");
  const record = registerAgent(store, { ...base, replace: true });
  assert.equal(store.agents.byName("worker-a")?.agent_id, record.agent_id);
  assert.throws(() => registerAgent(store, { name: "worker-b", terminal: "t8", coreId: "core-1", replace: true }), /--role is required/);
});
