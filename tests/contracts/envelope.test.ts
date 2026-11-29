import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { evidence, resultEnvelope, status, toolError } from "../../src/contracts/index.ts";
import { now } from "./fixtures.ts";

const envelope = resultEnvelope(z.strictObject({ value: z.number() }));

const valid = {
  operation_id: "op-1",
  status: "ok",
  data: { value: 1 },
  error: null,
  evidence: [{ source: "hc terminal.get", observed_at: now }],
};

test("envelope accepts a valid result", () => {
  assert.ok(envelope.safeParse(valid).success);
});

test("envelope accepts a failed result with an error", () => {
  const failed = {
    ...valid,
    status: "failed",
    data: null,
    error: { code: "target_changed", message: "Target changed", retry_needs_reconcile: true },
  };
  assert.ok(envelope.safeParse(failed).success);
});

test("envelope rejects missing fields and unknown fields", () => {
  const { operation_id: _omitted, ...missing } = valid;
  assert.equal(envelope.safeParse(missing).success, false);
  assert.equal(envelope.safeParse({ ...valid, extra: 1 }).success, false);
});

test("envelope rejects invalid data", () => {
  assert.equal(envelope.safeParse({ ...valid, data: { value: "x" } }).success, false);
});

test("status accepts the six values only", () => {
  for (const value of ["ok", "pending", "needs_user", "conflict", "uncertain", "failed"]) {
    assert.ok(status.safeParse(value).success);
  }
  assert.equal(status.safeParse("done").success, false);
});

test("error requires a stable code and the reconcile flag", () => {
  assert.equal(toolError.safeParse({ code: "Bad Code", message: "m", retry_needs_reconcile: false }).success, false);
  assert.equal(toolError.safeParse({ code: "bad", message: "m" }).success, false);
  assert.ok(toolError.safeParse({ code: "bad", message: "m", retry_needs_reconcile: false }).success);
});

test("evidence requires a source and an ISO time", () => {
  assert.ok(evidence.safeParse({ source: "hc", observed_at: now }).success);
  assert.equal(evidence.safeParse({ source: "hc", observed_at: "yesterday" }).success, false);
  assert.equal(evidence.safeParse({ observed_at: now }).success, false);
});
