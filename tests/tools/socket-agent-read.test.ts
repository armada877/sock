import assert from "node:assert/strict";
import { test } from "node:test";
import { HcError } from "../../src/adapters/hc/link.ts";
import { makeSocketAgentRead } from "../../src/tools/socket-agent-read.ts";
import {
  allRecords, assistant, contextFor, directoryOf, hypervisor, liveTerminal, orchestrator, hostWith, record, worker,
} from "./support.ts";

const reader = (setup = {}, records = allRecords) => makeSocketAgentRead({ host: hostWith(setup), directory: directoryOf(records) });
const input = { request_id: "r1", target: "worker-a", expected_instance_id: "i-wk", source: "recent" as const, line_limit: 50 };

test("ok: the owner reads a worker", async () => {
  const result = await reader()(input, contextFor(orchestrator));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.text, "line one\nline two\nline three\n");
  assert.equal(result.data?.observed_state, "idle");
  assert.equal(result.data?.truncated, false);
  assert.deepEqual(result.evidence.map((item) => item.source), [
    "hc terminal.get worker-a",
    "hc terminal.read worker-a --lines 50",
  ]);
});

test("ok: a valid expected instance is reported as expected", async () => {
  const result = await reader()(input, contextFor(orchestrator));
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "expected");
});

test("ok: an absent expected instance is pinned to the live instance", async () => {
  const { expected_instance_id: _omitted, ...open } = input;
  const result = await reader()(open, contextFor(orchestrator));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.instance_id, worker.instance_id);
  assert.equal(result.data?.instance_source, "pinned");
  assert.equal(result.data?.text, "line one\nline two\nline three\n");
});

test("ok: an agent reads itself and the hypervisor reads any visible agent", async () => {
  assert.equal((await reader()(input, contextFor(worker))).status, "ok");
  assert.equal((await reader()(input, contextFor(hypervisor))).status, "ok");
});

test("truncated: lines past the limit are cut", async () => {
  const result = await reader()({ ...input, line_limit: 2 }, contextFor(orchestrator));
  assert.equal(result.data?.text, "line two\nline three\n");
  assert.equal(result.data?.truncated, true);
});

test("truncated: the host flag passes through", async () => {
  const result = await reader({ readTruncated: true })(input, contextFor(orchestrator));
  assert.equal(result.data?.truncated, true);
});

test("conflict: a live instance that is not expected", async () => {
  const result = await reader()({ ...input, expected_instance_id: "i-old" }, contextFor(orchestrator));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "instance_changed");
  assert.match(result.error?.message ?? "", new RegExp(`now instance ${worker.instance_id}\\. Nothing was read`));
  assert.equal(result.data, null);
});

test("conflict: another record now holds the terminal", async () => {
  const replaced = record({ agent_id: "wk-new", instance_id: "i-wk", name: "worker-new", core_id: "core-1", address: "t2", owner_id: "orch" });
  const records = [orchestrator, worker, replaced].map((item) => (item === worker ? { ...worker, address: "t99" } : item));
  const result = await reader({}, records)(input, contextFor(orchestrator));
  assert.equal(result.status, "conflict");
});

test("conflict: no record holds the live terminal", async () => {
  const records = [orchestrator, { ...worker, address: "t99" }];
  const result = await reader({}, records)(input, contextFor(orchestrator));
  assert.equal(result.error?.code, "instance_changed");
});

test("failed: a bad reply gives hc_reply_invalid", async () => {
  const result = await reader({ failRead: new HcError("hc_reply_invalid", "bad") })(input, contextFor(orchestrator));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "hc_reply_invalid");
});

test("failed: a caller cannot read an agent it does not own", async () => {
  const result = await reader()({ ...input, target: "worker-b", expected_instance_id: "i-wk2" }, contextFor(orchestrator));
  assert.equal(result.error?.code, "target_not_found");
  const visibleNotOwned = await reader()({ ...input, target: "orch-a", expected_instance_id: "i-orch" }, contextFor(worker));
  assert.equal(visibleNotOwned.error?.code, "read_not_permitted");
});

test("hidden: the assistant record looks absent", async () => {
  const result = await reader()({ ...input, target: "as", expected_instance_id: "i-as" }, contextFor(orchestrator));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "target_not_found");
  const own = await reader()({ ...input, target: "as", expected_instance_id: "i-as" }, contextFor(assistant));
  assert.notEqual(own.error?.code, "target_not_found");
});

test("ok: a status that is not known is reported as null", async () => {
  const unknown = [liveTerminal("t2", { status: null })];
  const result = await reader({ terminals: unknown })(input, contextFor(orchestrator));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.observed_state, null);
});
