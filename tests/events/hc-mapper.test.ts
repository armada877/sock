import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcEventMapper } from "../../src/events/hc-mapper.ts";
import { coreHolder, hcEvent, hcMapperSetup, hcTerminal, statusEvent } from "./hc-support.ts";

test("a status event makes agent_status_changed with from and to", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  const [first, second] = ownerEvents();
  assert.equal(first?.kind, "agent_status_changed");
  assert.equal(first?.payload.source, "hc event");
  assert.equal(first?.payload.agent, "worker");
  assert.equal(first?.payload.instance_id, "inst-worker");
  assert.equal(first?.payload.from, null);
  assert.equal(first?.payload.to, "working");
  assert.equal(second?.payload.from, "working");
  assert.equal(second?.payload.to, "idle");
});

test("the same state and kind makes no second event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "working"));
  assert.equal(ownerEvents().length, 1);
});

test("a blocked status carries its kind and a changed kind makes an event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "blocked", "permission"));
  mapper.applyEvent(statusEvent(2, "t2", "blocked", "question"));
  assert.deepEqual(ownerEvents().map((event) => event.payload.kind), ["permission", "question"]);
});

test("a status of null gives to null", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", null));
  assert.equal(ownerEvents()[1]?.payload.to, null);
});

test("a turn event makes no event and its number joins the next status event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  assert.equal(ownerEvents().length, 1);
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 3, state: "idle" }));
  assert.equal(ownerEvents().length, 2);
  assert.equal(ownerEvents()[1]?.payload.turn, 3);
});

test("finished, lost, and removed make agent_exited with their reason", () => {
  for (const [type, data, reason] of [
    ["finished", { reason: "killed" }, "killed"],
    ["lost", {}, "lost"],
    ["removed", {}, "removed"],
    ["restarted", {}, "restarted"],
  ] as const) {
    const { mapper, ownerEvents } = hcMapperSetup();
    mapper.applyEvent(hcEvent(1, type, "t2", data));
    assert.deepEqual(ownerEvents().map((event) => [event.kind, event.payload.reason]), [["agent_exited", reason]]);
  }
});

test("an exit makes one event for one instance", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(hcEvent(1, "finished", "t2", { reason: "exited" }));
  mapper.applyEvent(hcEvent(2, "removed", "t2"));
  assert.equal(ownerEvents().length, 1);
});

test("ignored event types make no event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  ["created", "labels", "title", "size", "foreground", "keep", "doc"].forEach((type, index) => mapper.applyEvent(hcEvent(index + 1, type, "t2")));
  assert.equal(ownerEvents().length, 0);
});

test("events for an unregistered address, a remote machine, or an agent without an owner make no event", () => {
  const { mapper, store, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t9", "working"));
  mapper.applyEvent({ ...statusEvent(2, "t2", "working"), machine: "box" });
  mapper.applyEvent(statusEvent(3, "t1", "working"));
  assert.equal(ownerEvents().length, 0);
  assert.equal(store.events.readAfter("agent-worker", 0, 10).length, 0);
});

test("an event with a seq that is not above the last seq is dropped", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.begin(5);
  mapper.applyEvent(statusEvent(5, "t2", "working"));
  mapper.applyEvent(statusEvent(4, "t2", "working"));
  assert.equal(ownerEvents().length, 0);
  mapper.applyEvent(statusEvent(6, "t2", "working"));
  assert.equal(ownerEvents().length, 1);
  mapper.applyEvent(statusEvent(6, "t2", "idle"));
  assert.equal(ownerEvents().length, 1);
});

test("begin takes a lower seq from a new core process", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(50, "t2", "working"));
  mapper.begin(0);
  mapper.applyEvent(statusEvent(1, "t2", "idle"));
  mapper.applyEvent(hcEvent(2, "turn", "t2", { turn: 1, state: "idle" }));
  assert.equal(ownerEvents().length, 2);
});

test("missed drops older events and reconciles with its snapshot", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyMissed(9, [hcTerminal("t2", { status: { state: "idle" } })]);
  mapper.applyEvent(statusEvent(8, "t2", "blocked"));
  const events = ownerEvents();
  assert.equal(events.length, 2);
  assert.equal(events[1]?.payload.source, "hc reconcile");
  assert.equal(events[1]?.payload.to, "idle");
});

test("reconcile with an empty cache records the state with no event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.reconcile([hcTerminal("t2", { status: { state: "working" } })]);
  assert.equal(ownerEvents().length, 0);
  mapper.reconcile([hcTerminal("t2", { status: { state: "working" } })]);
  assert.equal(ownerEvents().length, 0);
});

test("reconcile makes one agent_exited for a missing or finished terminal", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.reconcile([]);
  mapper.reconcile([hcTerminal("t2", { state: "finished", reason: "exited" })]);
  const events = ownerEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.payload.reason, "removed");
  assert.equal(events[0]?.payload.source, "hc reconcile");
});

test("reconcile uses the reason of a finished terminal", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.reconcile([hcTerminal("t2", { state: "finished", reason: "killed" })]);
  assert.equal(ownerEvents()[0]?.payload.reason, "killed");
});

test("a controller restart makes no second agent_exited", () => {
  const first = hcMapperSetup();
  first.mapper.reconcile([]);
  assert.equal(first.ownerEvents().length, 1);
  const again = makeHcEventMapper({
    core: coreHolder(),
    directory: first.store.agents,
    events: first.store.events,
    now: () => new Date("2026-10-31T05:01:00.000Z"),
  });
  again.begin(0);
  again.reconcile([]);
  again.applyEvent(hcEvent(1, "finished", "t2", { reason: "exited" }));
  assert.equal(first.ownerEvents().length, 1);
});

test("reconcile after a status gap makes agent_status_changed with source hc reconcile", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.reconcile([hcTerminal("t2", { status: { state: "idle" } })]);
  mapper.reconcile([hcTerminal("t2", { status: { state: "working" } })]);
  const [event] = ownerEvents();
  assert.equal(event?.payload.source, "hc reconcile");
  assert.equal(event?.payload.from, "idle");
  assert.equal(event?.payload.to, "working");
});

test("a changed core id exits each owned record of the old id once, then the new id matches", () => {
  const lines: string[] = [];
  const core = coreHolder();
  const { store } = hcMapperSetup();
  const mapper = makeHcEventMapper({ core, directory: store.agents, events: store.events, now: () => new Date("2026-10-31T05:00:00.000Z"), log: (line) => lines.push(line) });
  mapper.begin(0);
  mapper.coreChanged("core-2");
  mapper.coreChanged("core-2");
  const ownerEvents = () => store.events.readAfter("agent-orch", 0, 100);
  assert.deepEqual(ownerEvents().map((event) => [event.kind, event.payload.reason]), [["agent_exited", "core_changed"]]);
  assert.equal(lines.length, 1);
  assert.equal(core.coreId(), "core-2");
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  assert.equal(ownerEvents().length, 1);
  store.agents.replace({ ...store.agents.byTerminal("core-1", "t2")!, instance_id: "inst-worker-2", core_id: "core-2" });
  mapper.applyEvent(statusEvent(2, "t2", "working"));
  const events = ownerEvents();
  assert.equal(events.length, 2);
  assert.equal(events[1]?.kind, "agent_status_changed");
  assert.equal(events[1]?.payload.core_id, "core-2");
});

test("a status word outside the five gives null", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "stuck"));
  assert.equal(ownerEvents()[1]?.payload.to, null);
  mapper.reconcile([hcTerminal("t2", { status: { state: "stuck" } })]);
  assert.equal(ownerEvents().length, 2);
});

test("a turn alone makes no cache entry, so the first reconcile makes no event", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(hcEvent(1, "turn", "t2", { turn: 2, state: "idle" }));
  mapper.applyMissed(5, [hcTerminal("t2", { status: { state: "idle" }, turn: 2 })]);
  assert.equal(ownerEvents().length, 0);
});

test("a re-registered agent on the same address gets events after an exit", () => {
  const { mapper, store, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(hcEvent(2, "finished", "t2", { reason: "exited" }));
  store.agents.replace({ ...store.agents.byTerminal("core-1", "t2")!, instance_id: "inst-worker-2" });
  mapper.applyEvent(statusEvent(3, "t2", "working"));
  const events = ownerEvents();
  assert.deepEqual(events.map((event) => event.kind), ["agent_status_changed", "agent_exited", "agent_status_changed"]);
  assert.equal(events[2]?.payload.instance_id, "inst-worker-2");
  assert.equal(events[2]?.payload.from, null);
});

test("a re-registered agent is matched by reconcile after an exit", () => {
  const { mapper, store, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(hcEvent(1, "removed", "t2"));
  store.agents.replace({ ...store.agents.byTerminal("core-1", "t2")!, instance_id: "inst-worker-2" });
  mapper.reconcile([hcTerminal("t2", { status: { state: "idle" } })]);
  mapper.reconcile([hcTerminal("t2", { status: { state: "working" } })]);
  const events = ownerEvents();
  assert.equal(events.length, 2);
  assert.equal(events[1]?.payload.to, "working");
});

test("connection events go once to each owner of an hc record", () => {
  const { mapper, store } = hcMapperSetup();
  mapper.connectionLost();
  mapper.connectionRestored();
  assert.deepEqual(store.events.readAfter("agent-orch", 0, 10).map((event) => event.kind), ["connection_lost", "connection_restored"]);
});
