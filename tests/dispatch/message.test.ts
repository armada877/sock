import assert from "node:assert/strict";
import { test } from "node:test";
import { agentFor } from "../controller-ops/helpers.ts";
import { build, liveAgent, messageInput, orch, otherWorker, taskInput, worker } from "./support.ts";

test("ok: the owner sends text to its worker", async () => {
  const t = build();
  t.dedicate();
  const result = await t.send(messageInput() as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.route, "caller_owns_target");
  assert.equal(result.data?.delivery_state, "activity_seen");
  assert.deepEqual(t.fakes.sent, [{ name: worker.name, text: "Please continue." }]);
});

test("worker_must_report: a worker cannot send to its owner and nothing is stored or sent", async () => {
  const t = build();
  t.dedicate(orch);
  t.fakes.live = liveAgent({ name: orch.name, address: orch.address as string });
  const input = messageInput({ target: orch.name, expected_instance_id: orch.instance_id });
  const result = await t.send(input as never, t.context(worker));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "worker_must_report");
  assert.equal(
    result.error?.message,
    "A worker does not send messages to its owner. Write needs-input in your report and call socket_report_submit.",
  );
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.db.prepare("SELECT COUNT(*) AS n FROM messages").get()?.n, 0);
});

test("ok: an orchestrator sends text to its own owner", async () => {
  const t = build();
  const owner = agentFor("hv", "t9", { role: "hypervisor", agent_id: "hv", owner_id: null });
  const ownedOrch = { ...orch, owner_id: owner.agent_id };
  t.store.agents.add(owner);
  t.store.agents.replace(ownedOrch);
  t.dedicate(owner);
  t.fakes.live = liveAgent({ name: owner.name, address: owner.address as string });
  const input = messageInput({ target: owner.name, expected_instance_id: owner.instance_id });
  const result = await t.send(input as never, t.context(ownedOrch));
  assert.equal(result.data?.route, "target_owns_caller");
});

test("route: a worker cannot send to a peer", async () => {
  const t = build();
  t.dedicate(otherWorker);
  const input = messageInput({ target: otherWorker.name, expected_instance_id: otherWorker.instance_id });
  const result = await t.send(input as never, t.context(worker));
  assert.equal(result.status, "failed");
  assert.equal(t.fakes.sent.length, 0);
});

test("route: an owner cannot send to a worker of another owner", async () => {
  const t = build();
  t.dedicate(otherWorker);
  const input = messageInput({ target: otherWorker.name, expected_instance_id: otherWorker.instance_id });
  assert.equal((await t.send(input as never, t.context(orch))).status, "failed");
  assert.equal(t.fakes.sent.length, 0);
});

test("instance: a changed instance conflicts", async () => {
  const t = build();
  t.dedicate();
  const result = await t.send(messageInput({ expected_instance_id: "inst-old" }) as never, t.context(orch));
  assert.equal(result.error?.code, "instance_changed");
  assert.match(result.error?.message ?? "", new RegExp(`now instance ${worker.instance_id}\\. No text was sent`));
});

test("task: an unknown task or a task of another target is refused", async () => {
  const t = build();
  t.dedicate();
  assert.equal((await t.send(messageInput({ task_id: "task-none" }) as never, t.context(orch))).error?.code, "task_not_found");
  const dispatched = await t.dispatch(taskInput() as never, t.context(orch));
  const ok = await t.send(messageInput({ task_id: dispatched.data?.task_id }) as never, t.context(orch));
  assert.equal(ok.status, "ok");
  t.store.tasks.insert(
    { task_id: "task-x", owner_id: orch.agent_id, target_id: "agent-other", instance_id: "i", instance_source: "expected", fields: taskInput().task as never, plan_path: null, report_path: "/tmp/r", state: "queued" },
    new Date(),
  );
  const result = await t.send(messageInput({ request_id: "m2", task_id: "task-x" }) as never, t.context(orch));
  assert.equal(result.error?.code, "task_mismatch");
});

test("rejected message keeps the running task state", async () => {
  const t = build();
  t.dedicate();
  const dispatched = await t.dispatch(taskInput() as never, t.context(orch));
  t.fakes.live = liveAgent({ address: "t77" });
  const result = await t.send(messageInput({ task_id: dispatched.data?.task_id }) as never, t.context(orch));
  assert.equal(result.error?.code, "target_replaced");
  assert.equal(t.store.tasks.get(dispatched.data?.task_id as string)?.state, "running");
});

test("data: every recorded status carries the message ID, route, and state", async () => {
  const cases: { setup: (t: ReturnType<typeof build>) => void; status: string; delivery_state: string }[] = [
    { setup: () => {}, status: "ok", delivery_state: "activity_seen" },
    { setup: (t) => (t.fakes.live = liveAgent({ agent_status: "working" })), status: "pending", delivery_state: "queued" },
    { setup: (t) => (t.fakes.live = liveAgent({ agent_status: "blocked" })), status: "needs_user", delivery_state: "queued" },
    { setup: (t) => (t.fakes.outcome = "uncertain"), status: "uncertain", delivery_state: "uncertain" },
    { setup: (t) => (t.fakes.live = liveAgent({ address: "t77" })), status: "conflict", delivery_state: "rejected" },
  ];
  for (const item of cases) {
    const t = build();
    t.dedicate();
    item.setup(t);
    const result = await t.send(messageInput() as never, t.context(orch));
    assert.equal(result.status, item.status);
    assert.deepEqual(result.data, { message_id: "msg-id1", route: "caller_owns_target", delivery_state: item.delivery_state, instance_id: worker.instance_id, instance_source: "expected" });
    assert.equal(result.error === null, item.status === "ok");
  }
});

test("blocked: a message to a blocked target does not change the task state", async () => {
  const t = build();
  t.dedicate();
  const dispatched = await t.dispatch(taskInput() as never, t.context(orch));
  t.fakes.live = liveAgent({ agent_status: "blocked" });
  await t.send(messageInput({ task_id: dispatched.data?.task_id }) as never, t.context(orch));
  assert.equal(t.store.tasks.get(dispatched.data?.task_id as string)?.state, "running");
});

test("instance: a valid expected instance is reported as expected", async () => {
  const t = build();
  t.dedicate();
  const result = await t.send(messageInput() as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "expected");
});

test("instance: a stale expected instance sends nothing", async () => {
  const t = build();
  t.dedicate();
  const result = await t.send(messageInput({ expected_instance_id: "inst-old" }) as never, t.context(orch));
  assert.equal(result.error?.code, "instance_changed");
  assert.match(result.error?.message ?? "", /No text was sent/);
  assert.equal(t.fakes.sent.length, 0);
});

test("instance: an absent expected instance is pinned to the live instance", async () => {
  const t = build();
  t.dedicate();
  const { expected_instance_id: _omitted, ...input } = messageInput();
  const result = await t.send(input as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "pinned");
  assert.equal(t.fakes.sent.length, 1);
});

test("instance: a replaced instance after an absent field refuses the queued message", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const { expected_instance_id: _omitted, ...input } = messageInput();
  const pending = await t.send(input as never, t.context(orch));
  assert.equal(pending.status, "pending");
  assert.equal(pending.data?.instance_source, "pinned");
  t.store.agents.replace({ ...worker, instance_id: "other" });
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 0);
});
