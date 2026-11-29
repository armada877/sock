import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcHost } from "../../src/adapters/hc/host.ts";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { makeSocketAgentRead } from "../../src/tools/socket-agent-read.ts";
import { makeSocketRoster } from "../../src/tools/socket-roster.ts";
import { agentFor } from "../controller-ops/helpers.ts";
import { buildHc, CORE_ID, hcOrch } from "./hc-support.ts";
import { messageInput, taskInput } from "./support.ts";

const extra = (name: string, address: string, role: AgentRecord["role"], repo: string | null, owner: string | null): AgentRecord =>
  agentFor(name, address, { role, repo_id: repo, owner_id: owner, core_id: CORE_ID, address });

const hypervisor = extra("hv", "t3", "hypervisor", null, null);
const otherOrchestrator = extra("orch-other", "t5", "orchestrator", "other", null);
const peerOrchestrator = extra("orch-peer", "t6", "orchestrator", "socket", null);
const assistant = extra("asst", "t7", "assistant", null, hypervisor.agent_id);
const added = [hypervisor, otherOrchestrator, peerOrchestrator, assistant];

async function build() {
  const h = await buildHc();
  for (let count = 0; count < added.length; count += 1) h.fake.addTerminal({ status: { state: "idle" } });
  h.fake.report("t1", { state: "idle" });
  for (const record of added) h.store.agents.add(record);
  h.store.agents.replace({ ...hcOrch, owner_id: null });
  return h;
}

const sendTo = (target: AgentRecord) => messageInput({ target: target.name, expected_instance_id: target.instance_id });
const orchestrator = () => ({ ...hcOrch, owner_id: null });

const allowed: [string, AgentRecord, AgentRecord, string][] = [
  ["orchestrator to the hypervisor", orchestrator(), hypervisor, "orchestrator_to_hypervisor"],
  ["hypervisor to an orchestrator", hypervisor, orchestrator(), "hypervisor_to_orchestrator"],
  ["hypervisor to an orchestrator of another repo", hypervisor, otherOrchestrator, "hypervisor_to_orchestrator"],
];

for (const [label, from, to, route] of allowed) {
  test(`send: ${label} records route ${route}`, async (t) => {
    const h = await build();
    t.after(h.stop);
    h.store.targets.add(to.agent_id, new Date());
    const result = await h.send(sendTo(to) as never, h.context(from));
    assert.equal(result.status, "ok", JSON.stringify(result.error));
    assert.equal(result.data?.route, route);
    assert.equal(h.store.messages.get(String(result.data?.message_id))?.route, route);
    assert.equal(h.fake.sends.length, 1);
  });
}

const refused: [string, AgentRecord, AgentRecord][] = [
  ["orchestrator to a peer orchestrator", orchestrator(), peerOrchestrator],
  ["orchestrator to an orchestrator of another repo", orchestrator(), otherOrchestrator],
  ["assistant to an orchestrator", assistant, orchestrator()],
  ["orchestrator to the assistant", orchestrator(), assistant],
];

for (const [label, from, to] of refused) {
  test(`send refused: ${label}`, async (t) => {
    const h = await build();
    t.after(h.stop);
    h.store.targets.add(to.agent_id, new Date());
    const result = await h.send(sendTo(to) as never, h.context(from));
    assert.equal(result.status, "failed");
    assert.equal(result.error?.code, "target_not_found");
    assert.equal(h.fake.sends.length, 0);
  });
}

test("send refused: a worker has no route", async (t) => {
  const h = await build();
  t.after(h.stop);
  h.store.targets.add(hypervisor.agent_id, new Date());
  const worker = h.store.agents.list().find((record) => record.role === "worker") as AgentRecord;
  const result = await h.send(sendTo(hypervisor) as never, h.context(worker));
  assert.equal(result.error?.code, "target_not_found");
  assert.equal(h.fake.sends.length, 0);
});

test("send: an address the caller may not use looks like an unknown name", async (t) => {
  const h = await build();
  t.after(h.stop);
  h.store.targets.add(peerOrchestrator.agent_id, new Date());
  const hidden = await h.send(sendTo(peerOrchestrator) as never, h.context(orchestrator()));
  const unknown = await h.send(messageInput({ target: "no-such-agent", expected_instance_id: "x" }) as never, h.context(orchestrator()));
  assert.equal(hidden.status, unknown.status);
  assert.equal(hidden.error?.code, "target_not_found");
  assert.equal(hidden.error?.code, unknown.error?.code);
  assert.equal(hidden.error?.message, unknown.error?.message);
  assert.equal(hidden.data, unknown.data);
});

test("send: a new route to a target that is not dedicated gives target_not_dedicated", async (t) => {
  const h = await build();
  t.after(h.stop);
  const result = await h.send(sendTo(hypervisor) as never, h.context(orchestrator()));
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "target_not_dedicated");
  assert.equal(h.fake.sends.length, 0);
});

test("send: an address the caller may not use gives no dedicated answer", async (t) => {
  const h = await build();
  t.after(h.stop);
  const result = await h.send(sendTo(otherOrchestrator) as never, h.context(orchestrator()));
  assert.equal(result.error?.code, "target_not_found");
});

test("send: a refusal holds no field of a hidden record", async (t) => {
  const h = await build();
  t.after(h.stop);
  const result = await h.send(sendTo(otherOrchestrator) as never, h.context(orchestrator()));
  const text = JSON.stringify(result);
  for (const secret of [otherOrchestrator.instance_id, otherOrchestrator.agent_id, otherOrchestrator.address as string]) {
    assert.equal(text.includes(secret), false, secret);
  }
});

test("roster: an orchestrator does not list the hypervisor", async (t) => {
  const h = await build();
  t.after(h.stop);
  const roster = makeSocketRoster({ host: makeHcHost(h.core), directory: h.store.agents });
  const result = await roster({ request_id: "r1" } as never, h.context(orchestrator()));
  const names = (result.data?.agents ?? []).map((item: { agent: AgentRecord }) => item.agent.name);
  assert.equal(names.includes(hypervisor.name), false);
  assert.equal(names.includes(otherOrchestrator.name), false);
});

test("agent read: an orchestrator cannot read the hypervisor or an orchestrator of another repo", async (t) => {
  const h = await build();
  t.after(h.stop);
  const read = makeSocketAgentRead({ host: makeHcHost(h.core), directory: h.store.agents });
  for (const target of [hypervisor, otherOrchestrator]) {
    const result = await read(
      { request_id: "r1", target: target.name, expected_instance_id: target.instance_id, source: "recent", line_limit: 10 } as never,
      h.context(orchestrator()),
    );
    assert.equal(result.status, "failed", target.name);
    assert.equal(result.error?.code, "target_not_found", target.name);
  }
});

test("dispatch: an orchestrator cannot dispatch to the hypervisor or an orchestrator of another repo", async (t) => {
  const h = await build();
  t.after(h.stop);
  for (const target of [hypervisor, otherOrchestrator]) {
    h.store.targets.add(target.agent_id, new Date());
    const input = taskInput({ target: target.name, expected_instance_id: target.instance_id });
    const result = await h.dispatch(input as never, h.context(orchestrator()));
    assert.notEqual(result.status, "ok", target.name);
    assert.equal(result.error?.code, "target_not_found", target.name);
  }
  assert.equal(h.fake.sends.length, 0);
});

test("dispatch: the hypervisor cannot dispatch to an orchestrator it does not own", async (t) => {
  const h = await build();
  t.after(h.stop);
  h.store.targets.add(hcOrch.agent_id, new Date());
  const input = taskInput({ target: hcOrch.name, expected_instance_id: hcOrch.instance_id });
  const result = await h.dispatch(input as never, h.context(hypervisor));
  assert.equal(result.error?.code, "route_denied");
  assert.equal(h.fake.sends.length, 0);
});
