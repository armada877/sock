import assert from "node:assert/strict";
import { test } from "node:test";
import { connectController, type ControllerClient } from "../../src/controller/client.ts";
import { makeControllerLink } from "../../src/interfaces/mcp/link.ts";
import { agentFor, startTestController, tempDirectory } from "./helpers.ts";

const eventsRead = (requestId: string) => ({ request_id: requestId, cursor: 0, limit: 1, wait_seconds: 0 });

const withinTime = <T>(promise: Promise<T>, milliseconds: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no result in ${milliseconds} ms`)), milliseconds).unref()),
  ]);

test("the link connects again after the controller restarts", async (t) => {
  const dir = tempDirectory(t);
  const first = await startTestController(dir);
  t.after(() => first.close());
  first.store.agents.add(agentFor("a", "t1"));
  const link = makeControllerLink(first.socketPath, { terminal: "t1" });
  t.after(() => link.close());
  const before = await link.call("socket_events_read", eventsRead("r1"));
  assert.equal((before as { status: string }).status, "failed");
  await first.close();
  await new Promise((resolve) => setTimeout(resolve, 100));

  const second = await startTestController(dir);
  t.after(() => second.close());
  const after = await withinTime(link.call("socket_events_read", eventsRead("r2")), 2000);
  assert.equal((after as { status: string }).status, "failed");
});

test("client call rejects at once after the controller closes the connection", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  await running.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(withinTime(client.call("socket_events_read", eventsRead("r3")), 1000), { code: "connection_closed" });
  assert.equal(client.isClosed(), true);
});

const fakeClient = (): ControllerClient => ({
  callerId: "agent-a",
  call: async () => ({ operation_id: "op", status: "ok", data: null, error: null, evidence: [] }),
  isClosed: () => false,
  close: () => undefined,
});

test("two parallel first calls open one connection", async () => {
  let opened = 0;
  const link = makeControllerLink("/none", { terminal: "t1" }, async () => {
    opened++;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return fakeClient();
  });
  await Promise.all([link.call("socket_status", {}), link.call("socket_status", {})]);
  assert.equal(opened, 1);
});

test("a failed connect is cleared so the next call connects again", async () => {
  let opened = 0;
  const link = makeControllerLink("/none", { terminal: "t1" }, async () => {
    opened++;
    if (opened === 1) throw new Error("refused");
    return fakeClient();
  });
  await assert.rejects(link.call("socket_status", {}), /refused/);
  await link.call("socket_status", {});
  assert.equal(opened, 2);
});
