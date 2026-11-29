import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { makeHcLink, type HcLink } from "../../src/adapters/hc/link.ts";
import { connectController, requestReconnect } from "../../src/controller/client.ts";
import { startControllerRun } from "../../src/interfaces/cli/controller-run.ts";
import { controllerSocketPath, databasePath } from "../../src/paths.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor, tempDirectory } from "../controller-ops/helpers.ts";
import { makeFakeCore } from "../hc/fake-core.ts";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The condition did not become true.");
    await settle(10);
  }
}

async function setup(t: TestContext) {
  const dir = tempDirectory(t);
  const env = { ...process.env, XDG_STATE_HOME: join(dir, "state"), XDG_RUNTIME_DIR: join(dir, "run") };
  mkdirSync(dirname(databasePath("default", env)), { recursive: true });
  const seed = openStore(databasePath("default", env));
  seed.agents.add(agentFor("orch", "t1", { role: "orchestrator", core_id: "core-9", address: "t1" }));
  seed.agents.add(agentFor("worker", "t1", { owner_id: "agent-orch", core_id: "core-9", address: "t2" }));
  seed.close();
  let fake = makeFakeCore({ id: "core-9" });
  fake.addTerminal({ address: "t1" });
  fake.addTerminal({ address: "t2" });
  const links: HcLink[] = [];
  let opens = 0;
  const run = await startControllerRun({
    session: "default",
    env,
    log: () => undefined,
    openLink: () => {
      opens += 1;
      const link = makeHcLink(fake.connect(), { timeoutMs: 300 });
      links.push(link);
      return link;
    },
  });
  t.after(() => run.stop());
  const socketPath = controllerSocketPath("default", env);
  const client = await connectController(socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const healthy = async () => {
    const status = await client.call("socket_status", { request_id: `s${Math.random()}` });
    return (status.data as { connection_healthy: boolean }).connection_healthy;
  };
  const events = () => {
    const reader = openStore(databasePath("default", env));
    try {
      return reader.events.readAfter("agent-orch", 0, 100).map((event) => event.kind);
    } finally {
      reader.close();
    }
  };
  return {
    socketPath,
    healthy,
    events,
    links,
    opens: () => opens,
    newCore: (id: string) => {
      fake = makeFakeCore({ id });
      fake.addTerminal({ address: "t1" });
      fake.addTerminal({ address: "t2" });
    },
  };
}

test("after the links close, no link opens and socket_status shows unhealthy", async (t) => {
  const ctx = await setup(t);
  await until(() => ctx.opens() === 2);
  assert.equal(await ctx.healthy(), true);
  for (const link of ctx.links) link.close();
  await until(() => ctx.events().includes("connection_lost"));
  await settle(600);
  assert.equal(ctx.opens(), 2);
  assert.equal(await ctx.healthy(), false);
  assert.deepEqual(ctx.events(), ["connection_lost"]);
});

test("socket_status after a close does not open a link", async (t) => {
  const ctx = await setup(t);
  await until(() => ctx.opens() === 2);
  for (const link of ctx.links) link.close();
  await until(() => ctx.events().includes("connection_lost"));
  assert.equal(await ctx.healthy(), false);
  assert.equal(await ctx.healthy(), false);
  assert.equal(ctx.opens(), 2);
});

test("reconnect opens both links and tools work again", async (t) => {
  const ctx = await setup(t);
  await until(() => ctx.opens() === 2);
  for (const link of ctx.links) link.close();
  await until(() => ctx.events().includes("connection_lost"));
  await requestReconnect(ctx.socketPath);
  assert.equal(ctx.opens(), 4);
  assert.equal(await ctx.healthy(), true);
  assert.deepEqual(ctx.events(), ["connection_lost", "connection_restored"]);
});

test("reconnect to a core with a new id writes core_changed exits", async (t) => {
  const ctx = await setup(t);
  await until(() => ctx.opens() === 2);
  for (const link of ctx.links) link.close();
  await until(() => ctx.events().includes("connection_lost"));
  ctx.newCore("core-10");
  await requestReconnect(ctx.socketPath);
  assert.equal(await ctx.healthy(), true);
  assert.deepEqual(ctx.events(), ["connection_lost", "agent_exited", "connection_restored"]);
});

test("reconnect on a missing controller socket gives an error", async (t) => {
  const ctx = await setup(t);
  await until(() => ctx.opens() === 2);
  for (const link of ctx.links) link.close();
  await until(() => ctx.events().includes("connection_lost"));
  await assert.rejects(requestReconnect("/nonexistent/socket.sock"));
  await requestReconnect(ctx.socketPath);
  assert.equal(await ctx.healthy(), true);
});
