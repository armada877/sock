import assert from "node:assert/strict";
import { test } from "node:test";
import type { JsonSchema } from "../hc/openrpc.ts";
import { hcMethods, hcNotifications } from "../../src/adapters/hc/schemas.ts";
import { compareSchemas, findMethod, loadOpenRpc, methodParamsSchema, methodResultSchema, resolve, toJsonSchema } from "../hc/openrpc.ts";

for (const [name, schemas] of Object.entries(hcMethods)) {
  test(`${name} exists in the pinned OpenRPC file`, () => {
    assert.ok(findMethod(name), `${name} is missing`);
  });

  test(`${name} params fit the pinned OpenRPC params`, () => {
    const problems = compareSchemas(toJsonSchema(schemas.params, "input"), methodParamsSchema(name), `${name}.params`, false);
    assert.deepEqual(problems, []);
  });

  test(`${name} result fits the pinned OpenRPC result`, () => {
    const problems = compareSchemas(toJsonSchema(schemas.result, "output"), methodResultSchema(name), `${name}.result`, true);
    assert.deepEqual(problems, []);
  });
}

test("a missing required field is reported", () => {
  const ours = { type: "object", properties: { state: { type: "string" } }, required: [] } satisfies JsonSchema;
  const theirs = { type: "object", properties: { state: { type: "string" } }, required: ["state"] } satisfies JsonSchema;
  assert.equal(compareSchemas(ours, theirs, "x", true).length, 1);
});

test("a type that does not fit is reported", () => {
  const ours = { type: "object", properties: { state: { type: "string" } } } satisfies JsonSchema;
  const theirs = { type: "object", properties: { state: { type: "integer" } } } satisfies JsonSchema;
  assert.equal(compareSchemas(ours, theirs, "x", true).length, 1);
});

test("a field that OpenRPC lacks is reported", () => {
  const ours = { type: "object", properties: { extra: { type: "string" } } } satisfies JsonSchema;
  const theirs = { type: "object", properties: {} } satisfies JsonSchema;
  assert.equal(compareSchemas(ours, theirs, "x", true).length, 1);
});

test("notification schemas name the three notifications of the README", () => {
  assert.deepEqual(Object.keys(hcNotifications).sort(), ["event", "heartbeat", "missed"]);
});

test("the missed snapshot uses the pinned Terminal record", () => {
  const terminal = resolve({ $ref: "#/components/schemas/Terminal" });
  const missed = toJsonSchema(hcNotifications.missed, "output");
  const problems = compareSchemas(
    { type: "object", properties: { terminals: missed.properties?.terminals ?? {} } },
    { type: "object", properties: { terminals: { type: "array", items: terminal } } },
    "missed",
    true,
  );
  assert.deepEqual(problems, []);
});

test("the pinned OpenRPC file lists the same 32 method names as before", () => {
  const names = loadOpenRpc().methods.map((method) => method.name);
  assert.deepEqual([...names].sort(), [
    "doc.get", "doc.set", "events.subscribe", "file.edit", "file.read", "file.write", "hello",
    "machine.add", "machine.connect", "machine.exec", "machine.list", "machine.rename", "machine.rm",
    "rpc.discover", "server.restart", "server.status", "server.stop", "templates.list",
    "terminal.attach", "terminal.get", "terminal.interrupt", "terminal.keep", "terminal.keys",
    "terminal.kill", "terminal.label", "terminal.list", "terminal.put", "terminal.read", "terminal.rm",
    "terminal.run", "terminal.send", "terminal.wait",
  ]);
  assert.equal(names.length, 32);
});
