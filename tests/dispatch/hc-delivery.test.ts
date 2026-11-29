import assert from "node:assert/strict";
import { test } from "node:test";
import { HcError } from "../../src/adapters/hc/link.ts";
import { makeHcSender } from "../../src/adapters/hc/sender.ts";
import { buildHc, hcOrch, hcWorker } from "./hc-support.ts";
import { messageInput, taskInput } from "./support.ts";

const hcTaskInput = () => taskInput({ target: hcWorker.name, expected_instance_id: hcWorker.instance_id });
const hcMessageInput = () => messageInput({ target: hcWorker.name, expected_instance_id: hcWorker.instance_id });

test("hc sender: started true gives activity_seen and stores the turn", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.delivery_state, "activity_seen");
  assert.equal(h.fake.sends.length, 1);
  assert.equal(h.store.messages.get(String(result.data?.message_id))?.turn_at_send, 0);
});

test("hc sender: started false or null gives uncertain", async (t) => {
  for (const started of [false, null]) {
    const h = await buildHc();
    t.after(h.stop);
    h.dedicate();
    h.fake.startedAnswer("t2", started);
    const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
    assert.equal(result.status, "uncertain", String(started));
    assert.equal(result.error?.code, "delivery_uncertain");
    assert.equal(result.data?.delivery_state, "uncertain");
  }
});

test("hc sender: an unavailable refusal means nothing was typed and keeps the message queued", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  h.fake.failNext("terminal.send", "unavailable");
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "pending");
  assert.equal(h.fake.sends.length, 0);
  assert.equal(h.store.messages.queuedHead(hcWorker.agent_id)?.state, "queued");
});

test("hc gate: blocked gives needs_user and sends nothing", async (t) => {
  const h = await buildHc({ state: "blocked", kind: "permission" });
  t.after(h.stop);
  h.dedicate();
  const result = await h.dispatch(hcTaskInput() as never, h.context(hcOrch));
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "target_blocked");
  assert.equal(result.data?.task_state, "needs_user");
  assert.equal(h.fake.sends.length, 0);
});

test("hc gate: working and error wait as busy", async (t) => {
  for (const state of ["working", "error"]) {
    const h = await buildHc({ state });
    t.after(h.stop);
    h.dedicate();
    const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
    assert.equal(result.status, "pending", state);
    assert.equal(h.fake.sends.length, 0, state);
    const next = await h.delivery.deliverNext(hcWorker.agent_id);
    assert.equal(next.kind === "waiting" && next.reason, "busy", state);
  }
});

test("hc gate: a status that was never reported waits as no_status", async (t) => {
  const h = await buildHc(null);
  t.after(h.stop);
  h.dedicate();
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "pending");
  assert.equal(h.fake.sends.length, 0);
  const next = await h.delivery.deliverNext(hcWorker.agent_id);
  assert.equal(next.kind === "waiting" && next.reason, "no_status");
});

test("hc gate: idle and done may receive, and idle is sent with if idle", async (t) => {
  for (const state of ["idle", "done"]) {
    const h = await buildHc({ state });
    t.after(h.stop);
    h.dedicate();
    const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
    assert.equal(result.status, "ok", state);
    assert.equal(h.fake.sends.length, 1, state);
    assert.equal(h.fake.sends[0]?.if, state === "idle" ? "idle" : undefined);
  }
});

test("hc: a status change between the check and the send keeps the message queued as busy", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const live = h.core.link.call.bind(h.core.link);
  h.core.link.call = (async (method: never, params: never, timeout?: number) => {
    const reply = await live(method, params, timeout);
    if (method === "terminal.get") h.fake.report("t2", { state: "working" });
    return reply;
  }) as typeof h.core.link.call;
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "pending");
  assert.equal(h.fake.sends.length, 0);
  assert.equal(h.store.messages.queuedHead(hcWorker.agent_id)?.state, "queued");
  const next = await h.delivery.deliverNext(hcWorker.agent_id);
  assert.equal(next.kind === "waiting" && next.reason, "busy");
});

test("hc: blocked, then a drain while still blocked sends nothing, then idle sends once", async (t) => {
  const h = await buildHc({ state: "blocked", kind: "permission" });
  t.after(h.stop);
  h.dedicate();
  await h.send(hcMessageInput() as never, h.context(hcOrch));
  await h.delivery.drainTargets();
  assert.equal(h.fake.sends.length, 0);
  h.fake.report("t2", { state: "idle" });
  await h.delivery.drainTargets();
  assert.equal(h.fake.sends.length, 1);
  await h.delivery.drainTargets();
  assert.equal(h.fake.sends.length, 1);
});

test("hc: Socket never sends with force", async (t) => {
  const h = await buildHc({ state: "blocked", kind: "permission" });
  t.after(h.stop);
  h.dedicate();
  await h.send(hcMessageInput() as never, h.context(hcOrch));
  h.fake.report("t2", { state: "idle" });
  await h.delivery.drainTargets();
  const dispatched = await h.dispatch(hcTaskInput() as never, h.context(hcOrch));
  assert.ok(dispatched.data);
  assert.ok(h.fake.sends.length > 0);
  for (const call of h.fake.sends) assert.equal("force" in call, false);
});

test("hc: a dispatch stores the turn on the message and the task", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const result = await h.dispatch(hcTaskInput() as never, h.context(hcOrch));
  assert.equal(result.status, "ok");
  const taskId = String(result.data?.task_id);
  assert.equal(h.store.tasks.get(taskId)?.turn_at_send, 0);
  assert.equal(h.store.messages.dispatchFor(taskId)?.turn_at_send, 0);
});

test("hc: the turn at send is the core turn when the text went in", async (t) => {
  const h = await buildHc({ state: "working" });
  t.after(h.stop);
  h.fake.report("t2", { state: "idle" });
  h.dedicate();
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(h.store.messages.get(String(result.data?.message_id))?.turn_at_send, 1);
});

test("hc: a record for another core gives target_not_live", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  h.core.setCoreId("core-2");
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.error?.code, "target_not_live");
  assert.equal(h.fake.sends.length, 0);
});

test("hc: a finished terminal gives target_not_live", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  h.fake.finish("t2");
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "target_not_live");
  assert.equal(h.fake.sends.length, 0);
});

test("hc: the evidence names hc terminal.send", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.match(JSON.stringify(result.evidence), /hc terminal\.send worker-a/);
});

test("hc: task close sends the stop text to the terminal", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const dispatched = await h.dispatch(hcTaskInput() as never, h.context(hcOrch));
  const closed = await h.close(
    { request_id: "c1", task_id: String(dispatched.data?.task_id), outcome: "cancelled", reason: "Changed." } as never,
    h.context(hcOrch),
  );
  assert.equal(closed.status, "ok");
  assert.equal(h.fake.sends.length, 2);
  assert.match(String(h.fake.sends[1]?.text), /is cancelled by orch-a/);
});

test("hc: the dispatch task goes back to queued after a status change", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const live = h.core.link.call.bind(h.core.link);
  h.core.link.call = (async (method: never, params: never, timeout?: number) => {
    const reply = await live(method, params, timeout);
    if (method === "terminal.get") h.fake.report("t2", { state: "working" });
    return reply;
  }) as typeof h.core.link.call;
  const result = await h.dispatch(hcTaskInput() as never, h.context(hcOrch));
  assert.equal(result.status, "pending");
  assert.equal(result.data?.task_state, "queued");
});

test("hc: an uncertain send still stores the turn", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  h.fake.startedAnswer("t2", false);
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "uncertain");
  assert.equal(h.store.messages.get(String(result.data?.message_id))?.turn_at_send, 0);
});

test("hc: a finished error on send gives uncertain", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  h.fake.failNext("terminal.send", "finished");
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "uncertain");
});

test("hc: a send timeout gives uncertain", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  h.dedicate();
  const live = h.core.link.call.bind(h.core.link);
  h.core.link.call = (async (method: never, params: never, timeout?: number) => {
    if (method === "terminal.send") throw new HcError("hc_unavailable", "hc terminal.send timed out after 20000 ms");
    return live(method, params, timeout);
  }) as typeof h.core.link.call;
  const result = await h.send(hcMessageInput() as never, h.context(hcOrch));
  assert.equal(result.status, "uncertain");
});

test("hc sender: a record of another core is not sent", async (t) => {
  const h = await buildHc();
  t.after(h.stop);
  const sender = makeHcSender(h.core);
  assert.deepEqual(await sender.submit({ ...hcWorker, core_id: "core-2" }, "x", "idle"), { outcome: "not_sent", turn: null });
  assert.deepEqual(await sender.submit({ ...hcWorker, address: undefined }, "x", "idle"), { outcome: "not_sent", turn: null });
  assert.equal(h.fake.sends.length, 0);
});
