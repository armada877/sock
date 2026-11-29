import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { toolResultSchemas, toolSchemas, type ToolName } from "../../src/contracts/index.ts";
import { now, validInputs, validOutputs } from "./fixtures.ts";

const names = Object.keys(toolSchemas) as ToolName[];

test("there are ten tools", () => {
  assert.equal(names.length, 10);
  assert.deepEqual(Object.keys(validInputs).sort(), [...names].sort());
});

for (const tool of names) {
  test(`${tool}: valid input and output pass`, () => {
    assert.ok(toolSchemas[tool].input.safeParse(validInputs[tool]).success);
    assert.ok(toolSchemas[tool].output.safeParse(validOutputs[tool]).success);
  });

  test(`${tool}: input needs request_id and rejects unknown fields`, () => {
    const input = validInputs[tool] as Record<string, unknown>;
    const { request_id: _omitted, ...withoutId } = input;
    assert.equal(toolSchemas[tool].input.safeParse(withoutId).success, false);
    assert.equal(toolSchemas[tool].input.safeParse({ ...input, approved: true }).success, false);
  });

  test(`${tool}: result envelope wraps the output`, () => {
    const result = {
      operation_id: "op-1",
      status: "ok",
      data: validOutputs[tool],
      error: null,
      evidence: [{ source: "controller", observed_at: now }],
    };
    assert.ok(toolResultSchemas[tool].safeParse(result).success);
    assert.equal(toolResultSchemas[tool].safeParse({ ...result, data: { bad: 1 } }).success, false);
  });
}

const mutations: ToolName[] = ["socket_agent_read", "socket_task_dispatch", "socket_message_send"];
for (const tool of mutations) {
  test(`${tool}: expected_instance_id is optional`, () => {
    const { expected_instance_id: _omitted, ...input } = validInputs[tool] as Record<string, unknown>;
    assert.equal(toolSchemas[tool].input.safeParse(input).success, true);
    const schema = z.toJSONSchema(toolSchemas[tool].input) as { required: string[]; properties: Record<string, unknown> };
    assert.ok("expected_instance_id" in schema.properties);
    assert.ok(!schema.required.includes("expected_instance_id"));
  });
}

test("expected_instance_id is in no other tool input", () => {
  for (const tool of names.filter((name) => !mutations.includes(name))) {
    const schema = z.toJSONSchema(toolSchemas[tool].input) as { properties: Record<string, unknown> };
    assert.ok(!("expected_instance_id" in schema.properties));
  }
});

test("task dispatch rejects relative report and plan paths", () => {
  const input = validInputs.socket_task_dispatch as Record<string, unknown>;
  assert.equal(toolSchemas.socket_task_dispatch.input.safeParse({ ...input, report_path: "report.md" }).success, false);
  assert.equal(toolSchemas.socket_task_dispatch.input.safeParse({ ...input, plan_path: "plan.md" }).success, false);
});

test("report submit rejects relative path, long summary, and bad status", () => {
  const input = validInputs.socket_report_submit as Record<string, unknown>;
  const schema = toolSchemas.socket_report_submit.input;
  assert.equal(schema.safeParse({ ...input, report_path: "r.md" }).success, false);
  assert.equal(schema.safeParse({ ...input, summary: "s".repeat(513) }).success, false);
  assert.equal(schema.safeParse({ ...input, status: "approved" }).success, false);
});

test("message send rejects empty and oversized text", () => {
  const input = validInputs.socket_message_send as Record<string, unknown>;
  const schema = toolSchemas.socket_message_send.input;
  assert.equal(schema.safeParse({ ...input, text: "" }).success, false);
  assert.equal(schema.safeParse({ ...input, text: "t".repeat(8193) }).success, false);
});

test("agent read bounds the line limit and source", () => {
  const input = validInputs.socket_agent_read as Record<string, unknown>;
  const schema = toolSchemas.socket_agent_read.input;
  assert.equal(schema.safeParse({ ...input, line_limit: 0 }).success, false);
  assert.equal(schema.safeParse({ ...input, line_limit: 501 }).success, false);
  assert.equal(schema.safeParse({ ...input, source: "keys" }).success, false);
  assert.equal(schema.safeParse({ ...input, source: "screen" }).success, false);
  for (const source of ["visible", "recent", "recent-unwrapped", "detection"]) {
    assert.ok(schema.safeParse({ ...input, source }).success);
  }
});

test("events read bounds the wait and the limit", () => {
  const input = validInputs.socket_events_read as Record<string, unknown>;
  const schema = toolSchemas.socket_events_read.input;
  assert.equal(schema.safeParse({ ...input, wait_seconds: 61 }).success, false);
  assert.equal(schema.safeParse({ ...input, limit: 0 }).success, false);
  assert.equal(schema.safeParse({ ...input, cursor: -1 }).success, false);
});

type JsonSchemaNode = { properties?: Record<string, JsonSchemaNode & { description?: string }>; items?: JsonSchemaNode };

function undescribedFields(node: JsonSchemaNode, path: string): string[] {
  const missing: string[] = [];
  for (const [field, child] of Object.entries(node.properties ?? {})) {
    if (!child.description) missing.push(`${path}.${field}`);
    missing.push(...undescribedFields(child, `${path}.${field}`));
    if (child.items) missing.push(...undescribedFields(child.items, `${path}.${field}[]`));
  }
  return missing;
}

test("every input field of every tool has a description in the JSON schema", () => {
  const missing = names.flatMap((tool) => undescribedFields(z.toJSONSchema(toolSchemas[tool].input) as JsonSchemaNode, tool));
  assert.deepEqual(missing, []);
});

test("the cursor description does not tell a model to leave out the required field", () => {
  const schema = z.toJSONSchema(toolSchemas.socket_events_read.input) as { properties: Record<string, { description?: string }> };
  const description = schema.properties.cursor?.description ?? "";
  assert.doesNotMatch(description, /Leave it out/);
  assert.match(description, /Use 0 for the first call/);
});

test("socket_status: backend and herdr_protocol are not fields", () => {
  const output = validOutputs.socket_status as Record<string, unknown>;
  assert.ok(toolSchemas.socket_status.output.safeParse(output).success);
  assert.equal(toolSchemas.socket_status.output.safeParse({ ...output, backend: "hc" }).success, false);
  assert.equal(toolSchemas.socket_status.output.safeParse({ ...output, herdr_protocol: null }).success, false);
});

test("socket_roster: blocked_kind is optional text", () => {
  const output = validOutputs.socket_roster as { agents: Array<Record<string, unknown>> };
  const withKind = { agents: output.agents.map((entry) => ({ ...entry, observed_state: "blocked", blocked_kind: "permission" })) };
  assert.ok(toolSchemas.socket_roster.output.safeParse(withKind).success);
  const empty = { agents: output.agents.map((entry) => ({ ...entry, blocked_kind: "" })) };
  assert.equal(toolSchemas.socket_roster.output.safeParse(empty).success, false);
});
