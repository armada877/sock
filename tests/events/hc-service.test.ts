import assert from "node:assert/strict";
import type { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { makeHcLink, type HcLink, type HcTransport } from "../../src/adapters/hc/link.ts";
import { DEFAULT_WATCHDOG_MS, makeHcEventService } from "../../src/events/hc-service.ts";
import { makeFakeCore } from "../hc/fake-core.ts";
import { CORE_ID, coreHolder, hcStore, hcTerminal } from "./hc-support.ts";

const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The condition did not become true.");
    await settle(5);
  }
}

function setup(t: TestContext, options: { coreId?: string; watchdogMs?: number; lines?: string[] } = {}) {
  const store = hcStore();
  const core = makeFakeCore({ id: CORE_ID });
  const links: HcLink[] = [];
  const transports: HcTransport[] = [];
  const holder = coreHolder(options.coreId ?? CORE_ID);
  let opens = 0;
  let refuse = false;
  const service = makeHcEventService({
    core: holder,
    openLink: () => {
      opens += 1;
      if (refuse) throw new Error("refused");
      const transport = core.connect();
      transports.push(transport);
      const link = makeHcLink(transport, { timeoutMs: 200 });
      links.push(link);
      return link;
    },
    directory: store.agents,
    events: store.events,
    now: () => new Date("2026-10-31T05:00:00.000Z"),
    watchdogMs: options.watchdogMs ?? 60_000,
    log: (line) => options.lines?.push(line),
  });
  t.after(() => service.close());
  return {
    store,
    core,
    service,
    links,
    transports,
    holder,
    opens: () => opens,
    refuse: (value: boolean) => {
      refuse = value;
    },
    kinds: () => store.events.readAfter("agent-orch", 0, 100).map((event) => event.kind),
    events: () => store.events.readAfter("agent-orch", 0, 100),
  };
}

test("events from the core reach the owner in order", async (t) => {
  const ctx = setup(t);
  const terminal = ctx.core.addTerminal({ address: "t2" });
  ctx.core.addTerminal({ address: "t1" });
  ctx.service.start();
  await settle();
  ctx.core.report(String(terminal.address), { state: "working" });
  ctx.core.report("t2", { state: "idle" });
  ctx.core.finish("t2", { reason: "exited" });
  await until(() => ctx.kinds().includes("agent_exited"));
  const events = ctx.events();
  assert.deepEqual(events.map((event) => event.kind), ["agent_status_changed", "agent_status_changed", "agent_status_changed", "agent_exited"]);
  assert.deepEqual(events.map((event) => event.payload.to), ["working", "idle", null, undefined]);
  assert.equal(events[1]?.payload.turn, 1);
  assert.equal(events[3]?.payload.reason, "exited");
});

test("a status in the snapshot is the base for the next event", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2", status: { state: "working" } });
  ctx.service.start();
  await settle();
  assert.equal(ctx.kinds().length, 0);
  ctx.core.report("t2", { state: "working" });
  ctx.core.report("t2", { state: "idle" });
  await until(() => ctx.kinds().length === 1);
  assert.equal(ctx.events()[0]?.payload.from, "working");
});

test("a missed notification reconciles with the snapshot", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  ctx.core.dropEvents(2);
  ctx.core.report("t2", { state: "working" });
  ctx.core.report("t2", { state: "idle" });
  await until(() => ctx.kinds().length === 1);
  assert.equal(ctx.events()[0]?.payload.source, "hc reconcile");
  assert.equal(ctx.events()[0]?.payload.to, "idle");
});

test("a lost link makes connection_lost once and no retry runs", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  ctx.links[0]?.close();
  await until(() => ctx.kinds().includes("connection_lost"));
  await settle(300);
  assert.equal(ctx.opens(), 1);
  assert.deepEqual(ctx.kinds(), ["connection_lost"]);
  assert.equal(ctx.service.isLost(), true);
});

test("reconnect after a loss reconciles and makes connection_restored once", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  ctx.links[0]?.close();
  await until(() => ctx.kinds().includes("connection_lost"));
  ctx.core.report("t2", { state: "working" });
  await ctx.service.reconnect();
  assert.deepEqual(ctx.kinds(), ["connection_lost", "agent_status_changed", "connection_restored"]);
  assert.equal(ctx.events()[1]?.payload.source, "hc reconcile");
  assert.equal(ctx.service.isLost(), false);
  assert.equal(ctx.opens(), 2);
  ctx.core.report("t2", { state: "idle" });
  await until(() => ctx.kinds().length === 4);
});

test("reconnect with a refused link rejects and writes no second connection_lost", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  ctx.links[0]?.close();
  await until(() => ctx.kinds().includes("connection_lost"));
  ctx.refuse(true);
  await assert.rejects(ctx.service.reconnect());
  assert.deepEqual(ctx.kinds(), ["connection_lost"]);
  ctx.refuse(false);
  await ctx.service.reconnect();
  assert.deepEqual(ctx.kinds(), ["connection_lost", "connection_restored"]);
});

test("reconnect to a core with a new id exits each owned record once", async (t) => {
  const ctx = setup(t, { coreId: "core-old" });
  ctx.store.agents.replace({ ...ctx.store.agents.byTerminal(CORE_ID, "t2")!, core_id: "core-old" });
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await until(() => ctx.kinds().includes("agent_exited"));
  ctx.links[0]?.close();
  await until(() => ctx.kinds().includes("connection_lost"));
  await ctx.service.reconnect();
  assert.equal(ctx.kinds().filter((kind) => kind === "agent_exited").length, 1);
  assert.equal(ctx.kinds().filter((kind) => kind === "connection_restored").length, 1);
});

test("the watchdog treats a silent link as lost and does not reconnect", async (t) => {
  const ctx = setup(t, { watchdogMs: 50 });
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await until(() => ctx.kinds().includes("connection_lost"), 2000);
  await settle(300);
  assert.equal(ctx.opens(), 1);
  assert.deepEqual(ctx.kinds(), ["connection_lost"]);
});

test("a heartbeat resets the watchdog", async (t) => {
  const ctx = setup(t, { watchdogMs: 120 });
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  for (let index = 0; index < 5; index += 1) {
    await settle(50);
    ctx.core.heartbeat();
  }
  assert.equal(ctx.opens(), 1);
  assert.deepEqual(ctx.kinds(), []);
});

test("a core with a new id exits each owned record once, then events match the new id", async (t) => {
  const lines: string[] = [];
  const ctx = setup(t, { coreId: "core-old", lines });
  ctx.store.agents.replace({ ...ctx.store.agents.byTerminal(CORE_ID, "t2")!, core_id: "core-old" });
  ctx.core.addTerminal({ address: "t2", status: { state: "working" } });
  ctx.service.start();
  await until(() => ctx.kinds().includes("agent_exited"));
  assert.equal(ctx.holder.coreId(), CORE_ID);
  assert.deepEqual(ctx.events().map((event) => [event.kind, event.payload.reason]), [["agent_exited", "core_changed"]]);
  assert.equal(lines.length, 1);
  ctx.store.agents.add({ ...ctx.store.agents.byTerminal("core-old", "t2")!, agent_id: "agent-w2", name: "worker2", instance_id: "inst-w2", core_id: CORE_ID, address: "t3" });
  ctx.core.addTerminal({ address: "t3" });
  ctx.core.report("t3", { state: "working" });
  await until(() => ctx.kinds().length === 2);
  assert.equal(ctx.events()[1]?.payload.agent, "worker2");
});

test("close then reconnect makes no link", async (t) => {
  const ctx = setup(t);
  ctx.service.start();
  await settle();
  ctx.service.close();
  const opens = ctx.opens();
  await assert.rejects(ctx.service.reconnect());
  assert.equal(ctx.opens(), opens);
});

test("a closed stream makes connection_lost at once, with a long watchdog", async (t) => {
  const ctx = setup(t, { watchdogMs: 600_000 });
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle();
  ctx.refuse(true);
  (ctx.transports[0]?.input as PassThrough).end();
  await until(() => ctx.kinds().includes("connection_lost"), 500);
});

test("the default watchdog is 45 seconds", () => {
  assert.equal(DEFAULT_WATCHDOG_MS, 45_000);
});

test("a failed first connect makes connection_lost once and stops, for openLink and for hello", async (t) => {
  const refused = setup(t);
  refused.refuse(true);
  refused.service.start();
  await until(() => refused.kinds().includes("connection_lost"));
  await settle(300);
  assert.equal(refused.opens(), 1);
  assert.deepEqual(refused.kinds(), ["connection_lost"]);

  const helloFails = setup(t);
  helloFails.core.addTerminal({ address: "t2" });
  helloFails.core.failNext("hello", "rejected");
  helloFails.service.start();
  await until(() => helloFails.kinds().includes("connection_lost"));
  await settle(300);
  assert.equal(helloFails.opens(), 1);
  await helloFails.service.reconnect();
  assert.deepEqual(helloFails.kinds(), ["connection_lost", "connection_restored"]);
});

test("notifications with a seq at or below the subscribe seq are dropped", async (t) => {
  const store = hcStore();
  let notify: ((notification: Parameters<Parameters<HcLink["onNotification"]>[0]>[0]) => void) | undefined;
  const link = {
    onNotification: (handler: typeof notify) => {
      notify = handler;
    },
    onClose: () => undefined,
    close: () => undefined,
    call: async (method: string) => {
      if (method === "events.subscribe") {
        notify?.({ method: "event", params: { seq: 4, type: "status", terminal: "t2", data: { status: { state: "working" } } } });
        notify?.({ method: "event", params: { seq: 5, type: "status", terminal: "t2", data: { status: { state: "blocked" } } } });
        notify?.({ method: "event", params: { seq: 6, type: "status", terminal: "t2", data: { status: { state: "idle" } } } });
        return { seq: 5, terminals: [hcTerminal("t2", { status: { state: "blocked" } })] };
      }
      if (method === "hello") return { core: { id: CORE_ID, name: "fake" } };
      return {};
    },
  } as unknown as HcLink;
  const service = makeHcEventService({
    core: coreHolder(),
    openLink: () => link,
    directory: store.agents,
    events: store.events,
    now: () => new Date("2026-10-31T05:00:00.000Z"),
  });
  t.after(() => service.close());
  service.start();
  await until(() => store.events.readAfter("agent-orch", 0, 10).length >= 1);
  await settle();
  const events = store.events.readAfter("agent-orch", 0, 10);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.payload.from, "blocked");
  assert.equal(events[0]?.payload.to, "idle");
});

test("the event link makes no call after events.subscribe", async (t) => {
  const ctx = setup(t);
  ctx.core.addTerminal({ address: "t2" });
  ctx.service.start();
  await settle(300);
  assert.equal(ctx.opens(), 1);
  assert.deepEqual(ctx.kinds(), []);
  ctx.core.report("t2", { state: "working" });
  await until(() => ctx.kinds().includes("agent_status_changed"));
  assert.equal(ctx.opens(), 1);
});
