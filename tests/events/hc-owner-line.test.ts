import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcEventMapper, TURN_WAIT_MS } from "../../src/events/hc-mapper.ts";
import { coreHolder, hcEvent, hcStore, statusEvent } from "./hc-support.ts";

function setup() {
  const store = hcStore();
  let time = Date.parse("2026-11-02T05:00:00.000Z");
  const lines: string[] = [];
  const timers: Array<() => void> = [];
  const mapper = makeHcEventMapper({
    core: coreHolder(),
    directory: store.agents,
    events: store.events,
    now: () => new Date(time),
    latestTurnAtSend: store.messages.latestTurnAtSend,
    schedule: (run) => {
      timers.push(run);
      return () => undefined;
    },
    log: (line) => lines.push(line),
  });
  mapper.begin(0);
  return {
    store,
    mapper,
    lines: () => lines.filter((line) => line.startsWith("hc owner event")),
    advance: (ms: number) => {
      time += ms;
    },
    fire: () => timers.splice(0).forEach((run) => run()),
    events: () => store.events.readAfter("agent-orch", 0, 100),
  };
}

test("an owner event from a turn event logs via=turn with the gap", () => {
  const { mapper, lines, advance } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  advance(40);
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  assert.deepEqual(lines(), ["hc owner event via=turn agent=worker turn=1 gap_ms=40"]);
});

test("an owner event from the timer logs via=fallback with the gap to the timer", () => {
  const { mapper, lines, advance, fire } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  advance(TURN_WAIT_MS);
  fire();
  assert.deepEqual(lines(), [`hc owner event via=fallback agent=worker turn=none gap_ms=${TURN_WAIT_MS}`]);
});

test("a stale turn writes only the dropped=stale line and no via line", () => {
  const { mapper, lines, store } = setup();
  store.messages.insert({ message_id: "m1", target_id: "agent-worker", instance_id: "inst-worker", task_id: null, route: "message", text: "hi" }, new Date());
  store.messages.setTurnAtSend("m1", 2);
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 2, state: "idle" }));
  assert.deepEqual(lines(), ["hc owner event dropped=stale agent=worker turn=2 sent=2"]);
});

test("a turn newer than the send turn is not dropped", () => {
  const { mapper, lines, store } = setup();
  store.messages.insert({ message_id: "m1", target_id: "agent-worker", instance_id: "inst-worker", task_id: null, route: "message", text: "hi" }, new Date());
  store.messages.setTurnAtSend("m1", 2);
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 3, state: "idle" }));
  assert.deepEqual(lines(), ["hc owner event via=turn agent=worker turn=3 gap_ms=0"]);
});

test("the log line holds no payload text and the journal event is unchanged", () => {
  const { mapper, lines, events } = setup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "idle"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "idle" }));
  assert.match(lines()[0] ?? "", /^hc owner event via=(turn|fallback) agent=[a-z0-9-]+ turn=(\d+|none) gap_ms=\d+$/);
  assert.deepEqual(Object.keys(events().at(-1)?.payload ?? {}).sort(), ["address", "agent", "core_id", "from", "instance_id", "source", "summary", "to", "turn"]);
});
