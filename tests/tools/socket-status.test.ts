import assert from "node:assert/strict";
import { test } from "node:test";
import { HcError } from "../../src/adapters/hc/link.ts";
import { makeSocketStatus } from "../../src/tools/socket-status.ts";
import { contextFor, hostWith, worker } from "./support.ts";

const input = { request_id: "r1" };

test("ok: reports a compatible server", async () => {
  const result = await makeSocketStatus({ host: hostWith() })(input, contextFor(worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.compatible, true);
  assert.equal(result.data?.connection_healthy, true);
  assert.equal(result.data?.caller_id, worker.agent_id);
  assert.equal(result.evidence[0]?.source, "hc server.status");
});

test("the output has no backend and no herdr_protocol field", async () => {
  const result = await makeSocketStatus({ host: hostWith() })(input, contextFor(worker));
  assert.equal("backend" in (result.data as object), false);
  assert.equal("herdr_protocol" in (result.data as object), false);
});

test("a server that is not compatible stays not compatible", async () => {
  const result = await makeSocketStatus({ host: hostWith({ compatible: false }) })(input, contextFor(worker));
  assert.equal(result.data?.compatible, false);
});

test("an unreachable hc gives an unhealthy connection", async () => {
  const failInfo = new HcError("hc_unavailable", "down");
  const result = await makeSocketStatus({ host: hostWith({ failInfo }) })(input, contextFor(worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.connection_healthy, false);
  assert.equal(result.data?.host_version, null);
});

test("an hc error with another code gives hc_reply_invalid", async () => {
  const failInfo = new HcError("hc_not_found", "no terminal");
  const result = await makeSocketStatus({ host: hostWith({ failInfo }) })(input, contextFor(worker));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "hc_reply_invalid");
  assert.equal(result.error?.message, "hc gave a reply that Socket cannot read.");
});

test("an error that is not an hc error gives hc_reply_invalid", async () => {
  const result = await makeSocketStatus({ host: hostWith({ failInfo: new Error("boom") }) })(input, contextFor(worker));
  assert.equal(result.error?.code, "hc_reply_invalid");
});
