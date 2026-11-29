import assert from "node:assert/strict";
import { test } from "node:test";
import { build, liveAgent, messageInput, orch, taskInput, worker } from "./support.ts";
import { makeSocketOperationGet } from "../../src/tools/operation-get.ts";

async function runDispatch(t: ReturnType<typeof build>) {
  const input = taskInput();
  return t.operations.execute({
    caller: orch,
    tool: "socket_task_dispatch",
    requestId: "r1",
    input,
    run: (context) => t.dispatch(input as never, context),
  });
}

test("busy, then delivered: the operation finishes with the final result", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const pending = await runDispatch(t);
  assert.equal(pending.status, "pending");
  assert.equal(t.operations.get(orch.agent_id, pending.operation_id)?.state, "submitted");

  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();

  const view = t.operations.get(orch.agent_id, pending.operation_id);
  assert.equal(view?.state, "finished");
  assert.deepEqual(view?.steps.map((step) => step.state), ["recorded", "checked", "submitted", "accepted", "finished"]);
  const replay = await runDispatch(t);
  assert.equal(replay.status, "ok");
  assert.equal(replay.operation_id, pending.operation_id);
  assert.equal((replay.data as { delivery_state: string }).delivery_state, "activity_seen");
  assert.equal((replay.data as { task_state: string }).task_state, "running");
});

test("busy, then rejected: the operation is rejected with the code", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const pending = await runDispatch(t);

  t.fakes.live = liveAgent({ address: "t77" });
  await t.delivery.drainTargets();

  assert.equal(t.operations.get(orch.agent_id, pending.operation_id)?.state, "rejected");
  const replay = await runDispatch(t);
  assert.equal(replay.status, "conflict");
  assert.equal(replay.error?.code, "target_replaced");
  assert.equal((replay.data as { delivery_state: string }).delivery_state, "rejected");
});

test("busy, then uncertain: the operation is uncertain and needs reconcile", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const pending = await runDispatch(t);

  t.fakes.live = liveAgent();
  t.fakes.outcome = "uncertain";
  await t.delivery.drainTargets();

  assert.equal(t.operations.get(orch.agent_id, pending.operation_id)?.state, "uncertain");
  const replay = await runDispatch(t);
  assert.equal(replay.status, "uncertain");
  assert.equal(replay.error?.retry_needs_reconcile, true);
});

test("socket_operation_get shows finished after a queued send is delivered", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const input = messageInput();
  const pending = await t.operations.execute({
    caller: orch,
    tool: "socket_message_send",
    requestId: "m1",
    input,
    run: (context) => t.send(input as never, context),
  });
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();

  const get = makeSocketOperationGet(t.operations);
  const result = await get({ request_id: "g1", operation_id: pending.operation_id } as never, t.context(orch));
  assert.equal(result.data?.state, "finished");
});

for (const mode of ["blocked", "not_sent"] as const) {
  test(`${mode}, then delivered: the operation finishes and a replay returns ok`, async () => {
    const t = build();
    t.dedicate();
    if (mode === "blocked") t.fakes.live = liveAgent({ agent_status: "blocked" });
    else t.fakes.outcome = "not_sent";
    const first = await runDispatch(t);
    assert.equal(first.status, "needs_user");
    assert.equal(t.operations.get(orch.agent_id, first.operation_id)?.state, "awaiting_user");

    t.fakes.live = liveAgent();
    t.fakes.outcome = "activity_seen";
    await t.delivery.drainTargets();

    const view = t.operations.get(orch.agent_id, first.operation_id);
    assert.equal(view?.state, "finished");
    assert.deepEqual(view?.steps.map((step) => step.state), [
      "recorded", "checked", "awaiting_user", "checked", "submitted", "accepted", "finished",
    ]);
    const replay = await runDispatch(t);
    assert.equal(replay.status, "ok");
    assert.equal((replay.data as { delivery_state: string }).delivery_state, "activity_seen");
  });
}

test("blocked, then rejected: the operation is rejected", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "blocked" });
  const first = await runDispatch(t);
  t.fakes.live = liveAgent({ address: "t77" });
  await t.delivery.drainTargets();
  assert.equal(t.operations.get(orch.agent_id, first.operation_id)?.state, "rejected");
});

test("crash during a queued send: the operation is uncertain and nothing is sent again", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const pending = await runDispatch(t);
  const [targetId] = t.store.messages.targetsWithPending();
  const head = t.store.messages.queuedHead(targetId as string);
  t.store.messages.setState(head?.message_id as string, "submitted", new Date());

  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();

  assert.equal(t.operations.get(orch.agent_id, pending.operation_id)?.state, "uncertain");
  assert.deepEqual(t.fakes.sent, []);
  const replay = await runDispatch(t);
  assert.equal(replay.status, "uncertain");
  assert.equal(replay.error?.code, "interrupted");
  assert.equal(replay.error?.retry_needs_reconcile, true);
});

for (const [code, status] of [
  ["target_replaced", "conflict"],
  ["target_not_live", "conflict"],
  ["instance_changed", "conflict"],
  ["target_not_dedicated", "needs_user"],
  ["message_text_missing", "failed"],
] as const) {
  test(`busy, then ${code}: the stored status is ${status} and the operation is rejected`, async () => {
    const t = build();
    t.dedicate();
    t.fakes.live = liveAgent({ agent_status: "working" });
    const pending = await runDispatch(t);
    if (code === "target_replaced") t.fakes.live = liveAgent({ address: "t77" });
    if (code === "target_not_live") t.fakes.live = "missing";
    if (code === "instance_changed") t.store.agents.replace({ ...worker, instance_id: "other" });
    if (code === "target_not_dedicated") t.store.targets.remove(worker.agent_id);
    if (code === "message_text_missing") {
      t.fakes.live = liveAgent();
      t.store.db.exec("UPDATE messages SET text = NULL");
    }
    await t.delivery.drainTargets();
    assert.equal(t.operations.get(orch.agent_id, pending.operation_id)?.state, "rejected");
    const replay = await runDispatch(t);
    assert.equal(replay.status, status);
    assert.equal(replay.error?.code, code);
  });
}
