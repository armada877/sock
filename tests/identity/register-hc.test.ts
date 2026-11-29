import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDisplayLabels, checkLocalAddress, labelSetterFor, resolveHcTerminal, ROLE_RANK } from "../../src/interfaces/cli/hc-register.ts";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import { registerAgent } from "../../src/interfaces/cli/register.ts";
import { openStore } from "../../src/store/index.ts";
import { makeFakeCore } from "../hc/fake-core.ts";

function setup() {
  const core = makeFakeCore({ id: "core-7" });
  const link = makeHcLink(core.connect());
  return { core, link, store: openStore(":memory:") };
}

async function registerOn(t: ReturnType<typeof setup>, address: string, extra: Record<string, unknown> = {}) {
  const found = await resolveHcTerminal(t.link, address);
  return registerAgent(t.store, { name: "worker-a", role: "worker", terminal: address, coreId: found.coreId, scope: ["/tmp/x"], ...extra });
}

test("hc register: stores the core id and address", async () => {
  const t = setup();
  const terminal = t.core.addTerminal();
  const record = await registerOn(t, String(terminal.address));
  assert.equal(record.core_id, "core-7");
  assert.equal(record.address, terminal.address);
  assert.equal(t.store.agents.byTerminal("core-7", String(terminal.address))?.agent_id, record.agent_id);
  t.link.close();
});

test("hc register: a terminal that is not found is refused", async () => {
  const t = setup();
  await assert.rejects(resolveHcTerminal(t.link, "t99"), /terminal t99 was not found/);
  t.link.close();
});

test("hc register: a finished terminal is refused", async () => {
  const t = setup();
  const terminal = t.core.addTerminal();
  t.core.finish(String(terminal.address));
  await assert.rejects(resolveHcTerminal(t.link, String(terminal.address)), /is not live/);
  t.link.close();
});

test("hc register: an address on another machine is refused before any call", async () => {
  const t = setup();
  await assert.rejects(resolveHcTerminal(t.link, "box/t1"), /another machine/);
  assert.throws(() => checkLocalAddress("box/t1"), /another machine/);
  t.link.close();
});

test("hc register: a terminal in use by another name fails, also with replace", async () => {
  const t = setup();
  const terminal = String(t.core.addTerminal().address);
  await registerOn(t, terminal);
  await assert.rejects(registerOn(t, terminal, { name: "worker-b" }), new RegExp(`terminal ${terminal} is already used by worker-a`));
  await assert.rejects(registerOn(t, terminal, { name: "worker-b", replace: true }), /already used by worker-a/);
  t.link.close();
});

test("hc register: replace keeps the agent id and gives a new instance and terminal", async () => {
  const t = setup();
  const first = String(t.core.addTerminal().address);
  const second = String(t.core.addTerminal().address);
  const one = await registerOn(t, first);
  const two = await registerOn(t, second, { replace: true });
  assert.equal(two.agent_id, one.agent_id);
  assert.notEqual(two.instance_id, one.instance_id);
  assert.equal(t.store.agents.byTerminal("core-7", first), undefined);
  assert.equal(t.store.agents.byTerminal("core-7", second)?.instance_id, two.instance_id);
  t.link.close();
});

test("hc register: labels set role and rank and keep other labels", async () => {
  const t = setup();
  const address = String(t.core.addTerminal({ labels: { team: "x" } }).address);
  await resolveHcTerminal(t.link, address);
  const warnings: string[] = [];
  await applyDisplayLabels(labelSetterFor(t.link, address), "orchestrator", (line) => warnings.push(line));
  const terminal = await t.link.call("terminal.get", { terminal: address });
  assert.deepEqual(terminal.labels, { team: "x", role: "orchestrator", rank: "3" });
  assert.deepEqual(warnings, []);
  t.link.close();
});

test("hc register: a label failure is only a warning", async () => {
  const t = setup();
  const address = String(t.core.addTerminal().address);
  t.core.failNext("terminal.label", "conflict");
  const warnings: string[] = [];
  await applyDisplayLabels(labelSetterFor(t.link, address), "worker", (line) => warnings.push(line));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] as string, /labels were not set/);
  t.link.close();
});

test("rank labels follow the plan", () => {
  assert.deepEqual(ROLE_RANK, { hypervisor: "1", assistant: "1.5", orchestrator: "3", worker: "4" });
});

test("hc register: an existing label such as herdr.space is left alone and not sent", async () => {
  const t = setup();
  const address = String(t.core.addTerminal({ labels: { "herdr.space": "x" } }).address);
  const sent: unknown[] = [];
  const spy = { ...t.link, call: ((method: string, params: unknown) => {
    if (method === "terminal.label") sent.push(params);
    return (t.link.call as (m: string, p: unknown) => Promise<unknown>)(method, params);
  }) } as typeof t.link;
  await applyDisplayLabels(labelSetterFor(spy, address), "worker", () => undefined);
  assert.deepEqual(sent, [{ terminal: address, labels: { role: "worker", rank: "4" } }]);
  const terminal = await t.link.call("terminal.get", { terminal: address });
  assert.deepEqual(terminal.labels, { "herdr.space": "x", role: "worker", rank: "4" });
  t.link.close();
});

test("fake core applies terminal.label as a patch and removes a key set to empty", async () => {
  const t = setup();
  const address = String(t.core.addTerminal({ labels: { a: "1", b: "2" } }).address);
  const result = await t.link.call("terminal.label", { terminal: address, labels: { b: "", c: "3" } });
  assert.deepEqual(result.labels, { a: "1", c: "3" });
  t.link.close();
});
