import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcHost } from "../../src/adapters/hc/host.ts";
import { openHcCore } from "../../src/adapters/hc/core.ts";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { makeSocketAgentRead } from "../../src/tools/socket-agent-read.ts";
import { makeSocketRoster } from "../../src/tools/socket-roster.ts";
import { makeSocketStatus } from "../../src/tools/socket-status.ts";
import { makeFakeCore } from "../hc/fake-core.ts";
import { contextFor, directoryOf, orchestrator, record, worker } from "./support.ts";

const onHc = (base: AgentRecord, address: string): AgentRecord => record({ ...base, core_id: "core-1", address });

const setup = async (t: { after(fn: () => void): void }) => {
  const fake = makeFakeCore();
  const core = await openHcCore(() => makeHcLink(fake.connect()));
  t.after(() => core.link.close());
  return { fake, host: makeHcHost(core) };
};

const input = { request_id: "r1" };
const readInput = { request_id: "r1", target: "worker-a", expected_instance_id: "i-wk", source: "recent" as const, line_limit: 50 };

test("status: reports the hc backend", async (t) => {
  const { host } = await setup(t);
  const result = await makeSocketStatus({ host })(input, contextFor(worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.host_version, "0.1.15");
  assert.equal(result.data?.compatible, true);
  assert.equal(result.data?.connection_healthy, true);
  assert.equal(result.evidence[0]?.source, "hc server.status");
});

test("status: a closed link gives an unhealthy connection", async (t) => {
  const fake = makeFakeCore();
  const core = await openHcCore(() => makeHcLink(fake.connect()));
  core.link.close();
  t.after(() => undefined);
  const result = await makeSocketStatus({ host: makeHcHost(core) })(input, contextFor(worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.connection_healthy, false);
  assert.equal(result.data?.compatible, false);
});

test("roster: joins by core and address and shows the blocked kind", async (t) => {
  const { fake, host } = await setup(t);
  const one = fake.addTerminal({ cwd: "/work/one" });
  const two = fake.addTerminal({});
  fake.report(String(one.address), { state: "working" });
  fake.report(String(two.address), { state: "blocked", kind: "permission" });
  const records = [onHc(orchestrator, "t1"), onHc(worker, "t2"), onHc({ ...worker, agent_id: "wk9", name: "gone" } as AgentRecord, "t9")];
  const result = await makeSocketRoster({ host, directory: directoryOf(records) })(input, contextFor(orchestrator));
  assert.equal(result.status, "ok");
  const byId = new Map(result.data?.agents.map((entry) => [entry.agent.agent_id, entry]));
  assert.equal(byId.get("orch")?.observed_state, "working");
  assert.equal(byId.get("orch")?.worktree_path, "/work/one");
  assert.equal(byId.get("orch")?.blocked_kind, undefined);
  assert.equal(byId.get("wk")?.observed_state, "blocked");
  assert.equal(byId.get("wk")?.blocked_kind, "permission");
  assert.equal(result.evidence[0]?.source, "hc terminal.list");
});

test("roster: a record on another core is not live", async (t) => {
  const { fake, host } = await setup(t);
  fake.addTerminal({});
  const other = record({ ...orchestrator, core_id: "core-2", address: "t1" });
  const result = await makeSocketRoster({ host, directory: directoryOf([other]) })(input, contextFor(orchestrator));
  assert.equal(result.data?.agents[0]?.observed_state, null);
});

test("agent read: the owner reads a worker", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({ screen: "one\ntwo\nthree\n" });
  fake.report(String(added.address), { state: "idle" });
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })({ ...readInput, line_limit: 2 }, contextFor(orchestrator));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.text, "two\nthree\n");
  assert.equal(result.data?.truncated, true);
  assert.equal(result.data?.observed_state, "idle");
  assert.equal(result.data?.instance_source, "expected");
  assert.deepEqual(result.evidence.map((item) => item.source), [`hc terminal.get worker-a`, `hc terminal.read worker-a --lines 2`]);
});

test("agent read: a finished terminal is not live", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({});
  fake.finish(String(added.address));
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })(readInput, contextFor(orchestrator));
  assert.equal(result.error?.code, "target_not_live");
});

test("agent read: instance_changed after a replace", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({ screen: "text\n" });
  const address = String(added.address);
  const old = onHc(worker, address);
  const replacement = record({ ...old, agent_id: "wk-new", instance_id: "i-new" });
  const directory = {
    ...directoryOf([orchestrator, old]),
    byTerminal: (coreId: string, at: string) => (coreId === "core-1" && at === address ? replacement : undefined),
  };
  const result = await makeSocketAgentRead({ host, directory })(readInput, contextFor(orchestrator));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "instance_changed");
  assert.equal(result.data, null);
});

test("agent read: a stale expected instance conflicts", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({});
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })(
    { ...readInput, expected_instance_id: "i-old" },
    contextFor(orchestrator),
  );
  assert.equal(result.error?.code, "instance_changed");
});

test("agent read: an hc failure keeps the hc code", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({});
  fake.failNext("terminal.read", "conflict");
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })(readInput, contextFor(orchestrator));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "hc_conflict");
});

test("status: an hc reply error gives hc_reply_invalid", async (t) => {
  const { fake, host } = await setup(t);
  fake.failNext("server.status", "conflict");
  const result = await makeSocketStatus({ host })(input, contextFor(worker));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "hc_reply_invalid");
  assert.equal(result.error?.message, "hc gave a reply that Socket cannot read.");
});

test("agent read: hc_finished on get gives target_not_live", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({});
  fake.failNext("terminal.get", "finished");
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })(readInput, contextFor(orchestrator));
  assert.equal(result.error?.code, "target_not_live");
});

test("agent read: hc_finished on read gives target_not_live", async (t) => {
  const { fake, host } = await setup(t);
  const added = fake.addTerminal({});
  fake.failNext("terminal.read", "finished");
  const records = [orchestrator, onHc(worker, String(added.address))];
  const result = await makeSocketAgentRead({ host, directory: directoryOf(records) })(readInput, contextFor(orchestrator));
  assert.equal(result.error?.code, "target_not_live");
});
