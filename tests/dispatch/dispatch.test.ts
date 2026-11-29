import assert from "node:assert/strict";
import { test } from "node:test";
import { build, liveAgent, messageInput, orch, otherWorker, taskInput, worker } from "./support.ts";

test("ok: a dedicated idle target gets the task prompt once", async () => {
  const t = build();
  t.dedicate();
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.delivery_state, "activity_seen");
  assert.equal(result.data?.task_state, "running");
  assert.equal(t.fakes.sent.length, 1);
  const { text } = t.fakes.sent[0];
  assert.match(text, /Goal: Write the thing/);
  assert.match(text, /Report: \/tmp\/socket-dispatch-test\/report\.md/);
  assert.match(text, /Plan: \/tmp\/socket-dispatch-test\/plan\.md/);
  assert.match(text, /^status: done \| needs-input \| failed \| in-progress$/m);
  for (const section of ["Summary", "Changes", "Checks", "Decisions", "Questions", "Follow-ups"]) {
    assert.match(text, new RegExp(`^## ${section}$`, "m"));
  }
  assert.match(text, new RegExp(`call socket_report_submit with task_id ${result.data?.task_id},`));
  assert.match(text, /report_path \/tmp\/socket-dispatch-test\/report\.md/);
  assert.match(text, /^Do not close the task\. The owner closes it\.$/m);
  assert.match(text, /List it under Decisions\. Use needs-input only for the goal, the scope,/);
  assert.equal(t.store.tasks.get(result.data?.task_id as string)?.state, "running");
});

test("a task with no plan gets the no-plan line", async () => {
  const t = build();
  t.dedicate();
  await t.dispatch(taskInput({ plan_path: undefined }) as never, t.context(orch));
  assert.match(t.fakes.sent[0].text, /^Plan: none\. The goal above is your task\.$/m);
});

test("idle and done targets can receive text", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "done" });
  assert.equal((await t.dispatch(taskInput() as never, t.context(orch))).status, "ok");
});

test("busy: a working or unknown target gets nothing until it is idle", async () => {
  for (const agent_status of ["working", "unknown"] as const) {
    const t = build();
    t.dedicate();
    t.fakes.live = liveAgent({ agent_status });
    const result = await t.dispatch(taskInput() as never, t.context(orch));
    assert.equal(result.status, "pending");
    assert.match(result.error?.message ?? "", /task_id task-id1, message_id msg-id2/);
    assert.equal(t.fakes.sent.length, 0);
    await t.delivery.drainTargets();
    assert.equal(t.fakes.sent.length, 0);

    t.fakes.live = liveAgent();
    await t.delivery.drainTargets();
    assert.equal(t.fakes.sent.length, 1);
    assert.equal(t.store.tasks.get("task-id1")?.state, "running");
  }
});

test("busy: a later message waits behind the first queued one", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  await t.dispatch(taskInput() as never, t.context(orch));
  t.fakes.live = liveAgent();
  const second = await t.send(messageInput() as never, t.context(orch));
  assert.equal(second.status, "pending");
  assert.equal(t.fakes.sent.length, 1);
  assert.match(t.fakes.sent[0].text, /Socket task/);
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 2);
  assert.equal(t.fakes.sent[1].text, "Please continue.");
});

test("replaced: a changed terminal rejects and sends nothing", async () => {
  const changes = [{ address: "t77" }];
  for (const change of changes) {
    const t = build();
    t.dedicate();
    t.fakes.live = liveAgent(change);
    const result = await t.dispatch(taskInput() as never, t.context(orch));
    assert.equal(result.status, "conflict");
    assert.equal(result.error?.code, "target_replaced");
    assert.equal(t.fakes.sent.length, 0);
    assert.equal(t.store.tasks.get("task-id1")?.state, "failed");
    await t.delivery.drainTargets();
    assert.equal(t.fakes.sent.length, 0);
  }
});

test("replaced: a missing live agent rejects", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = "missing";
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.error?.code, "target_not_live");
  assert.equal(t.fakes.sent.length, 0);
});

test("pending: an unreachable hc keeps the message queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = "unavailable";
  assert.equal((await t.dispatch(taskInput() as never, t.context(orch))).status, "pending");
  assert.equal(t.store.messages.get("msg-id2")?.state, "queued");
});

test("blocked: a blocked target returns needs_user and keeps the message queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "blocked" });
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "target_blocked");
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.messages.get("msg-id2")?.state, "queued");
});

test("blocked: agent_blocked from the prompt keeps the message queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.outcome = "not_sent";
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.error?.code, "target_blocked");
  assert.equal(t.store.messages.get("msg-id2")?.state, "queued");
  assert.equal(t.store.tasks.get("task-id1")?.state, "needs_user");
  t.fakes.outcome = "activity_seen";
  await t.delivery.drainTargets();
  assert.equal(t.store.messages.get("msg-id2")?.state, "activity_seen");
  assert.equal(t.store.tasks.get("task-id1")?.state, "running");
});

test("unapproved: a target that is not dedicated gets nothing", async () => {
  const t = build();
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "target_not_dedicated");
  assert.equal(t.fakes.sent.length, 0);
  assert.equal((await t.send(messageInput() as never, t.context(orch))).error?.code, "target_not_dedicated");
});

test("unapproved: removing the target stops a queued message", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  await t.dispatch(taskInput() as never, t.context(orch));
  t.store.targets.remove(worker.agent_id);
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.messages.get("msg-id2")?.state, "rejected");
});

test("uncertain: a stalled prompt gives uncertain and is never resent", async () => {
  const t = build();
  t.dedicate();
  t.fakes.outcome = "uncertain";
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "uncertain");
  assert.equal(result.error?.retry_needs_reconcile, true);
  assert.equal(t.store.tasks.get("task-id1")?.state, "uncertain");
  t.fakes.outcome = "activity_seen";
  await t.delivery.drainTargets();
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 1);
});

test("uncertain: a message left submitted by a crash is not resent", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  await t.dispatch(taskInput() as never, t.context(orch));
  t.store.messages.setState("msg-id2", "submitted", new Date());
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.messages.get("msg-id2")?.state, "uncertain");
});

test("request_id: a repeated request sends once", async () => {
  const t = build();
  t.dedicate();
  const params = {
    caller: orch,
    tool: "socket_task_dispatch",
    requestId: "r1",
    input: taskInput(),
    run: (context: Parameters<typeof t.dispatch>[1]) => t.dispatch(taskInput() as never, context),
  };
  const first = await t.operations.execute(params);
  const second = await t.operations.execute(params);
  assert.equal(first.status, "ok");
  assert.deepEqual(second, first);
  assert.equal(t.fakes.sent.length, 1);
});

test("route: a worker cannot dispatch", async () => {
  const t = build();
  t.dedicate(orch);
  const result = await t.dispatch({ ...taskInput(), target: orch.name, expected_instance_id: orch.instance_id } as never, t.context(worker));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "route_denied");
  assert.equal(t.fakes.sent.length, 0);
});

test("route: a worker owned by another owner is hidden", async () => {
  const t = build();
  t.dedicate(otherWorker);
  const input = { ...taskInput(), target: otherWorker.name, expected_instance_id: otherWorker.instance_id };
  const result = await t.dispatch(input as never, t.context(orch));
  assert.equal(result.error?.code, "target_not_found");
});

test("instance: a changed instance conflicts", async () => {
  const t = build();
  t.dedicate();
  const result = await t.dispatch(taskInput({ expected_instance_id: "inst-old" }) as never, t.context(orch));
  assert.equal(result.error?.code, "instance_changed");
  assert.match(result.error?.message ?? "", new RegExp(`now instance ${worker.instance_id}\\. No text was sent`));
  assert.equal(t.fakes.sent.length, 0);
});

test("scope: a plan or report path outside the target scope conflicts", async () => {
  const t = build();
  t.dedicate();
  for (const override of [{ report_path: "/etc/report.md" }, { plan_path: "/etc/plan.md" }]) {
    const result = await t.dispatch(taskInput(override) as never, t.context(orch));
    assert.equal(result.status, "conflict");
    assert.equal(result.error?.code, "path_out_of_scope");
  }
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.tasks.get("task-id1"), undefined);
});

test("data: every recorded status carries the IDs and states", async () => {
  const ids = { task_id: "task-id1", message_id: "msg-id2" };
  const cases: { setup: (t: ReturnType<typeof build>) => void; status: string; delivery_state: string; task_state: string }[] = [
    { setup: () => {}, status: "ok", delivery_state: "activity_seen", task_state: "running" },
    { setup: (t) => (t.fakes.live = liveAgent({ agent_status: "working" })), status: "pending", delivery_state: "queued", task_state: "queued" },
    { setup: (t) => (t.fakes.live = liveAgent({ agent_status: "blocked" })), status: "needs_user", delivery_state: "queued", task_state: "needs_user" },
    { setup: (t) => (t.fakes.outcome = "uncertain"), status: "uncertain", delivery_state: "uncertain", task_state: "uncertain" },
    { setup: (t) => (t.fakes.live = liveAgent({ address: "t77" })), status: "conflict", delivery_state: "rejected", task_state: "failed" },
  ];
  for (const item of cases) {
    const t = build();
    t.dedicate();
    item.setup(t);
    const result = await t.dispatch(taskInput() as never, t.context(orch));
    assert.equal(result.status, item.status);
    assert.deepEqual(result.data, { ...ids, delivery_state: item.delivery_state, task_state: item.task_state, instance_id: worker.instance_id, instance_source: "expected" });
    assert.equal(result.error === null, item.status === "ok");
  }
});

test("data: a request refused before it is recorded has no data", async () => {
  const t = build();
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.data, null);
  assert.equal(t.store.tasks.get("task-id1"), undefined);
});

const withoutInstance = (input: Record<string, unknown>) => {
  const { expected_instance_id: _omitted, ...rest } = input;
  return rest;
};

test("instance: a valid expected instance is reported as expected", async () => {
  const t = build();
  t.dedicate();
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "expected");
  assert.equal(t.store.tasks.get("task-id1")?.instance_source, "expected");
});

test("instance: a stale expected instance sends nothing and stores nothing", async () => {
  const t = build();
  t.dedicate();
  const result = await t.dispatch(taskInput({ expected_instance_id: "inst-old" }) as never, t.context(orch));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "instance_changed");
  assert.match(result.error?.message ?? "", new RegExp(`now instance ${worker.instance_id}\\. No text was sent`));
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.tasks.get("task-id1"), undefined);
});

test("instance: an absent expected instance is pinned to the live instance", async () => {
  const t = build();
  t.dedicate();
  const result = await t.dispatch(withoutInstance(taskInput()) as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "pinned");
  assert.equal(t.store.tasks.get("task-id1")?.instance_source, "pinned");
  assert.equal(t.store.tasks.get("task-id1")?.instance_id, worker.instance_id);
});

test("instance: a pending result also reports the instance", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const result = await t.dispatch(withoutInstance(taskInput()) as never, t.context(orch));
  assert.equal(result.status, "pending");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "pinned");
});

for (const [label, build_input] of [
  ["absent", () => withoutInstance(taskInput())],
  ["present", () => taskInput()],
] as const) {
  test(`instance: a replaced instance after a ${label} field refuses the queued task`, async () => {
    const t = build();
    t.dedicate();
    t.fakes.live = liveAgent({ agent_status: "working" });
    const pending = await t.dispatch(build_input() as never, t.context(orch));
    assert.equal(pending.status, "pending");
    t.store.agents.replace({ ...worker, instance_id: "other" });
    t.fakes.live = liveAgent();
    await t.delivery.drainTargets();
    assert.equal(t.fakes.sent.length, 0);
    const message = t.store.messages.get("msg-id2");
    assert.equal(message?.state, "rejected");
    assert.equal(message?.error, "instance_changed");
  });
}

test("a bad hc reply keeps the message queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = "invalid";
  const result = await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(result.status, "pending");
  assert.equal(t.fakes.sent.length, 0);
});
