import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHc, hcOrch, hcWorker } from "./hc-support.ts";
import { messageInput, taskInput } from "./support.ts";

const piStatus = (state: string) => ({ state, app: "pi" });
const messageFor = () => messageInput({ target: hcWorker.name, expected_instance_id: hcWorker.instance_id });
const taskFor = () => taskInput({ target: hcWorker.name, expected_instance_id: hcWorker.instance_id });

test("pi on hc: idle and done send", async (t) => {
  for (const state of ["idle", "done"]) {
    const h = await buildHc(piStatus(state));
    t.after(h.stop);
    h.dedicate();
    const result = await h.send(messageFor() as never, h.context(hcOrch));
    assert.equal(result.status, "ok", state);
    assert.equal(h.fake.sends.length, 1, state);
  }
});

test("pi on hc: working and error wait as busy", async (t) => {
  for (const state of ["working", "error"]) {
    const h = await buildHc(piStatus(state));
    t.after(h.stop);
    h.dedicate();
    const result = await h.send(messageFor() as never, h.context(hcOrch));
    assert.equal(result.status, "pending", state);
    assert.equal(h.fake.sends.length, 0, state);
    const next = await h.delivery.deliverNext(hcWorker.agent_id);
    assert.equal(next.kind === "waiting" && next.reason, "busy", state);
  }
});

test("pi on hc: blocked gives needs_user", async (t) => {
  const h = await buildHc(piStatus("blocked"));
  t.after(h.stop);
  h.dedicate();
  const result = await h.dispatch(taskFor() as never, h.context(hcOrch));
  assert.equal(result.status, "needs_user");
  assert.equal(result.data?.task_state, "needs_user");
  assert.equal(h.fake.sends.length, 0);
});

test("pi on hc: a status never reported stays queued as no_status", async (t) => {
  const h = await buildHc(null);
  t.after(h.stop);
  h.dedicate();
  const result = await h.send(messageFor() as never, h.context(hcOrch));
  assert.equal(result.status, "pending");
  const next = await h.delivery.deliverNext(hcWorker.agent_id);
  assert.equal(next.kind === "waiting" && next.reason, "no_status");
  assert.equal(h.fake.sends.length, 0);
});
