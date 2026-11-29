import assert from "node:assert/strict";
import { test } from "node:test";
import { HcError } from "../../src/adapters/hc/link.ts";
import { makeSocketRoster } from "../../src/tools/socket-roster.ts";
import {
  allRecords, assistant, contextFor, directoryOf, hypervisor, orchestrator, hostWith, worker,
} from "./support.ts";

const roster = (setup = {}) => makeSocketRoster({ host: hostWith(setup), directory: directoryOf(allRecords) });
const input = { request_id: "r1" };
const ids = (result: Awaited<ReturnType<ReturnType<typeof roster>>>) => result.data?.agents.map((entry) => entry.agent.agent_id);

test("ok: joins live agents by terminal and marks missing ones null", async () => {
  const result = await roster()(input, contextFor(hypervisor));
  assert.equal(result.status, "ok");
  const byId = new Map(result.data?.agents.map((entry) => [entry.agent.agent_id, entry]));
  assert.equal(byId.get("wk")?.observed_state, "idle");
  assert.equal(byId.get("wk")?.worktree_path, "/work/socket");
  assert.equal(byId.get("orch")?.observed_state, "working");
  assert.equal(byId.get("orch2")?.observed_state, null);
  assert.equal(byId.get("orch2")?.worktree_path, undefined);
  assert.equal(result.evidence[0]?.source, "hc terminal.list");
});

test("hidden: the assistant is only in the hypervisor roster and its own", async () => {
  for (const caller of allRecords) {
    const result = await roster()(input, contextFor(caller));
    const present = ids(result)?.includes(assistant.agent_id);
    assert.equal(present, caller === hypervisor ? false : caller === assistant, `caller ${caller.agent_id}`);
  }
});

test("filters by repo_id and owner_id", async () => {
  const byOwner = await roster()({ ...input, owner_id: "orch" }, contextFor(orchestrator));
  assert.deepEqual(ids(byOwner), ["wk"]);
  const byRepo = await roster()({ ...input, repo_id: "other" }, contextFor(hypervisor));
  assert.deepEqual(ids(byRepo), ["orch2"]);
});

test("worker sees itself and its owner", async () => {
  const result = await roster()(input, contextFor(worker));
  assert.deepEqual(ids(result)?.sort(), ["orch", "wk"]);
});

test("failed: a bad reply gives hc_reply_invalid", async () => {
  const result = await roster({ failList: new HcError("hc_reply_invalid", "bad") })(input, contextFor(worker));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "hc_reply_invalid");
  assert.equal(result.data, null);
});
