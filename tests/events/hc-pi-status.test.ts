import assert from "node:assert/strict";
import { test } from "node:test";
import { openHcCore } from "../../src/adapters/hc/core.ts";
import { makeHcHost } from "../../src/adapters/hc/host.ts";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import { makeSocketRoster } from "../../src/tools/socket-roster.ts";
import { makeFakeCore } from "../hc/fake-core.ts";
import { contextFor, directoryOf, orchestrator, record, worker } from "../tools/support.ts";
import { hcEvent, hcMapperSetup, statusEvent } from "./hc-support.ts";

test("pi on hc: working, done, and turn give one owner event with the turn", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "done"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "done" }));
  const done = ownerEvents().filter((event) => event.payload.to === "done");
  assert.equal(done.length, 1);
  assert.equal(done[0]?.payload.turn, 1);
});

test("pi on hc: blocked gives an event with no kind", () => {
  const { mapper, ownerEvents } = hcMapperSetup();
  mapper.applyEvent(statusEvent(1, "t2", "working"));
  mapper.applyEvent(statusEvent(2, "t2", "blocked"));
  mapper.applyEvent(hcEvent(3, "turn", "t2", { turn: 1, state: "blocked" }));
  const blocked = ownerEvents().find((event) => event.payload.to === "blocked");
  assert.ok(blocked);
  assert.equal(blocked.payload.kind ?? null, null);
});

test("pi on hc: the roster shows observed_state and no blocked_kind", async (t) => {
  const fake = makeFakeCore();
  const core = await openHcCore(() => makeHcLink(fake.connect()));
  t.after(() => core.link.close());
  fake.addTerminal({});
  const pi = fake.addTerminal({ argv: ["pi"] });
  fake.report(String(pi.address), { state: "blocked", app: "pi" });
  const records = [
    record({ ...orchestrator, core_id: "core-1", address: "t1" }),
    record({ ...worker, core_id: "core-1", address: "t2" }),
  ];
  const result = await makeSocketRoster({ host: makeHcHost(core), directory: directoryOf(records) })({ request_id: "r1" }, contextFor(orchestrator));
  const entry = result.data?.agents.find((item) => item.agent.agent_id === worker.agent_id);
  assert.equal(entry?.observed_state, "blocked");
  assert.equal(entry?.blocked_kind, undefined);
});
