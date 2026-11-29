import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcEventMapper, TURN_WAIT_MS } from "../../src/events/hc-mapper.ts";
import { coreHolder, hcEvent, hcStore, hcTerminal, statusEvent } from "./hc-support.ts";

function setup() {
  const store = hcStore();
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const mapper = makeHcEventMapper({
    core: coreHolder(),
    directory: store.agents,
    events: store.events,
    now: () => new Date("2026-10-31T05:00:00.000Z"),
    latestTurnAtSend: store.messages.latestTurnAtSend,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  mapper.begin(0);
  const sendAt = (turn: number, instanceId = "inst-worker") => {
    const id = `m${turn}-${instanceId}`;
    store.messages.insert({ message_id: id, target_id: "agent-worker", instance_id: instanceId, task_id: null, route: "message", text: "hi" }, new Date());
    store.messages.setTurnAtSend(id, turn);
  };
  const fire = () => timers.filter((timer) => timer.live).forEach((timer) => timer.run());
  return { store, mapper, timers, sendAt, fire, events: () => store.events.readAfter("agent-orch", 0, 100) };
}

test("a leave-working status waits for the turn event and gives one event", () => {
  const { mapper, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  assert.equal(events().length, 1);
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  assert.equal(events().length, 2);
  assert.equal(events()[1]?.payload.to, "idle");
  assert.equal(events()[1]?.payload.turn, 1);
});

test("a turn at or below turn_at_send gives no event", () => {
  const { mapper, sendAt, events } = setup();
  sendAt(2);
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 2, state: "idle" }));
  assert.equal(events().length, 1);
  mapper.applyEvent(statusEvent(4, "t2", "working"));
  mapper.applyEvent(statusEvent(5, "t2", "idle"));
  mapper.applyEvent(hcEvent(6, "turn", "t2", { turn: 3, state: "idle" }));
  assert.equal(events().length, 3);
  assert.equal(events()[1]?.payload.to, "working");
  assert.equal(events()[2]?.payload.from, "working");
});

test("blocked and error are never stale", () => {
  const { mapper, sendAt, events } = setup();
  sendAt(5);
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "blocked", "permission"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "blocked" }));
  mapper.applyEvent(statusEvent(4, "t2", "working"));
  mapper.applyEvent(statusEvent(5, "t2", "error"));
  mapper.applyEvent(hcEvent(6, "turn", "t2", { turn: 2, state: "error" }));
  assert.deepEqual(events().map((event) => event.payload.to), ["working", "blocked", "working", "error"]);
  assert.equal(events()[1]?.payload.kind, "permission");
});

test("a missing turn event writes the event after the wait", () => {
  const { mapper, timers, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "done"));
  assert.equal(events().length, 1);
  assert.equal(timers.at(-1)?.ms, TURN_WAIT_MS);
  fire();
  assert.equal(events().length, 2);
  assert.equal(events()[1]?.payload.to, "done");
});

test("a turn event cancels the wait", () => {
  const { mapper, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  fire();
  assert.equal(events().length, 2);
});

test("a new status flushes the held status", () => {
  const { mapper, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(statusEvent(3, "t2", "working"));
  assert.deepEqual(events().map((event) => event.payload.to), ["working", "idle", "working"]);
});

test("reconcile after missed applies the stale check with the snapshot turn", () => {
  const { mapper, sendAt, events } = setup();
  sendAt(4);
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyMissed(9, [hcTerminal("t2", { status: { state: "idle" }, turn: 4 })]);
  assert.equal(events().length, 1);
  mapper.applyEvent(statusEvent(10, "t2", "working"));
  mapper.applyMissed(20, [hcTerminal("t2", { status: { state: "idle" }, turn: 5 })]);
  assert.deepEqual(events().map((event) => event.payload.to), ["working", "working", "idle"]);
});

test("reconcile drops a held status", () => {
  const { mapper, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.reconcile([hcTerminal("t2", { status: { state: "idle" }, turn: 1 })]);
  fire();
  assert.equal(events().length, 2);
});

test("a late turn after a flush by a new status makes no event", () => {
  const { mapper, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(statusEvent(3, "t2", "working"));
  mapper.applyEvent(hcEvent(4, "turn", "t2", { turn: 1, state: "idle" }));
  assert.deepEqual(events().map((event) => event.payload.to), ["working", "idle", "working"]);
});

test("a late turn after a flush by the timer makes no event", () => {
  const { mapper, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  fire();
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  assert.equal(events().length, 2);
});

test("a held status of a replaced instance still reaches the owner", () => {
  const { mapper, store, sendAt, events } = setup();
  sendAt(9, "inst-worker-2");
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  store.agents.replace({ ...store.agents.byTerminal("core-1", "t2")!, instance_id: "inst-worker-2" });
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 3, state: "idle" }));
  const written = events();
  assert.equal(written.length, 2);
  assert.equal(written[1]?.payload.to, "idle");
  assert.equal(written[1]?.payload.instance_id, "inst-worker");
});

test("the stale check of a new instance does not use the old instance", () => {
  const { mapper, store, sendAt, events } = setup();
  sendAt(7);
  store.agents.replace({ ...store.agents.byTerminal("core-1", "t2")!, instance_id: "inst-worker-2" });
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  assert.deepEqual(events().map((event) => event.payload.to), ["working", "idle"]);
});

test("an exit cancels the wait", () => {
  const { mapper, timers, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "finished", "t2", { reason: "exited" }));
  assert.equal(timers.at(-1)?.live, false);
  fire();
  assert.deepEqual(events().map((event) => event.kind), ["agent_status_changed", "agent_exited"]);
});

test("a change of core id cancels the wait", () => {
  const { mapper, timers, fire, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.coreChanged("core-2");
  assert.equal(timers.at(-1)?.live, false);
  fire();
  assert.equal(events().filter((event) => event.kind === "agent_status_changed").length, 1);
});

test("latestTurnAtSend gives the newest turn of the instance and skips null", () => {
  const { store, sendAt } = setup();
  assert.equal(store.messages.latestTurnAtSend("inst-worker"), undefined);
  sendAt(2);
  sendAt(5);
  store.messages.insert({ message_id: "m-null", target_id: "agent-worker", instance_id: "inst-worker", task_id: null, route: "message", text: "x" }, new Date());
  sendAt(4, "inst-other");
  assert.equal(store.messages.latestTurnAtSend("inst-worker"), 5);
  assert.equal(store.messages.latestTurnAtSend("inst-other"), 4);
});
