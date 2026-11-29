import { parseRefusedLines } from "../integration/eval-measures.ts";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { connectController, ControllerError } from "../../src/controller/client.ts";
import { agentFor, startTestController, tempDirectory } from "./helpers.ts";

test("socket and directory have private modes", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  assert.equal(statSync(running.socketPath).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(running.socketPath)).mode & 0o777, 0o700);
});

test("unknown pane is refused with caller_unknown", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  await assert.rejects(
    connectController(running.socketPath, { terminal: "t9" }),
    (error: unknown) => error instanceof ControllerError && error.code === "caller_unknown",
  );
});

test("tool without a handler fails with not_implemented", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const result = await client.call("socket_status", { request_id: "r1" });
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "not_implemented");
});

test("repeated read over the socket runs again with the same operation_id", async (t) => {
  let runs = 0;
  const running = await startTestController(tempDirectory(t), {
    socket_status: async (_input, context) => {
      runs++;
      return { operation_id: context.operationId, status: "ok", data: null, error: null, evidence: [] };
    },
  });
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const first = await client.call("socket_status", { request_id: "r1" });
  const second = await client.call("socket_status", { request_id: "r1" });
  assert.equal(second.operation_id, first.operation_id);
  assert.equal(runs, 2);
  const reused = await client.call("socket_status", { request_id: "r1", repo_id: "other" });
  assert.equal(reused.error?.code, "request_id_reused");
});

async function invalidInput(t: TestContext, tool: string, input: unknown) {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const result = await client.call(tool, input);
  return result;
}

test("invalid input is a failed envelope that names the field", async (t) => {
  const result = await invalidInput(t, "socket_status", {});
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "invalid_input");
  assert.match(result.operation_id, /^rejected-/);
  assert.match(result.error?.message ?? "", /^request_id: /);
});

test("a bad enum lists the allowed values", async (t) => {
  const result = await invalidInput(t, "socket_agent_read", {
    request_id: "r1",
    target: "w",
    expected_instance_id: "i",
    source: "everything",
    line_limit: 5,
  });
  assert.equal(result.error?.code, "invalid_input");
  assert.match(result.error?.message ?? "", /source: .*\(allowed: visible, recent, recent-unwrapped, detection\)/);
});

test("a too-long string is named and the message stays under 500 characters", async (t) => {
  const result = await invalidInput(t, "socket_status", { request_id: "x".repeat(5000), repo_id: "y".repeat(5000) });
  assert.match(result.error?.message ?? "", /request_id: /);
  assert.ok((result.error?.message.length ?? 0) <= 500);
});

test("socket_operation_get hides operations of another caller", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  running.store.agents.add(agentFor("b", "t2"));
  const clientA = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => clientA.close());
  const clientB = await connectController(running.socketPath, { terminal: "t2" });
  t.after(() => clientB.close());
  const made = await clientA.call("socket_status", { request_id: "ra" });

  const own = await clientA.call("socket_operation_get", { request_id: "ga", operation_id: made.operation_id });
  assert.equal(own.status, "ok");
  assert.equal((own.data as { state: string }).state, "rejected");

  const other = await clientB.call("socket_operation_get", { request_id: "gb", operation_id: made.operation_id });
  assert.equal(other.status, "failed");
  assert.equal(other.error?.code, "operation_not_found");

});

test("refused calls write one log line with tool, code, and caller and no arguments", async (t) => {
  const lines: string[] = [];
  const running = await startTestController(tempDirectory(t), {}, (line) => lines.push(line));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const refused = await client.call("socket_status", { secret: "value" });
  assert.equal(refused.error?.code, "invalid_input");
  await assert.rejects(client.call("socket_unknown", { secret: "value" }), ControllerError);
  assert.deepEqual(lines, ["refused tool=socket_status code=invalid_input caller=a shape=secret:string", "refused tool=socket_unknown code=unknown_tool caller=a shape=secret:string"]);
});

test("executed calls write one call line with tool, caller, status, code, and milliseconds", async (t) => {
  const lines: string[] = [];
  const running = await startTestController(tempDirectory(t), {}, (line) => lines.push(line));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const missing = await client.call("socket_operation_get", { request_id: "g1", operation_id: "op-missing" });
  assert.equal(missing.error?.code, "operation_not_found");
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^call tool=socket_operation_get caller=a status=failed code=operation_not_found ms=\d+ shape=operation_id:string,request_id:string$/);
});

test("an oversize frame closes the connection with a logged frame_too_large and the controller keeps serving", async (t) => {
  const logged: string[] = [];
  const running = await startTestController(tempDirectory(t), {}, (line) => logged.push(line));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const raw = createConnection(running.socketPath);
  await new Promise<void>((resolve) => raw.once("connect", () => resolve()));
  const closed = new Promise<void>((resolve) => raw.once("close", () => resolve()));
  raw.on("error", () => undefined);
  raw.write(Buffer.alloc(2 * 1024 * 1024, 97));
  await closed;
  assert.ok(logged.includes("frame_too_large side=controller"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const result = await client.call("socket_status", { request_id: "r1" });
  assert.equal(result.error?.code, "not_implemented");
});

test("the client logs frame_too_large and reports a closed connection when the reply is oversize", async (t) => {
  const written: string[] = [];
  t.mock.method(process.stderr, "write", (text: string) => {
    written.push(String(text));
    return true;
  });
  const dir = tempDirectory(t);
  const socketPath = join(dir, "fake.sock");
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", () => socket.write(Buffer.alloc(2 * 1024 * 1024, 97)));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
  t.after(() => server.close());
  await assert.rejects(connectController(socketPath, { terminal: "t1" }), (error: unknown) => error instanceof ControllerError && error.code === "connection_closed");
  assert.ok(written.includes("frame_too_large side=client\n"));
});

test("the controller log holds tool names, caller names, and codes but no input text", async (t) => {
  const logged: string[] = [];
  const running = await startTestController(
    tempDirectory(t),
    {
      socket_status: async (_input, context) => ({ operation_id: context.operationId, status: "ok", data: null, error: null, evidence: [] }),
    },
    (line) => logged.push(line),
  );
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  await client.call("socket_status", { request_id: "r1" });
  await client.call("socket_status", { request_id: "r2", note: "SECRET-MESSAGE-TEXT" }).catch(() => undefined);
  assert.equal(logged.length, 2);
  assert.equal(logged.some((line) => line.includes("SECRET-MESSAGE-TEXT")), false);
  assert.match(logged[0]!, /^call tool=socket_status caller=a status=ok code=- ms=\d+$/);
});

test("a failed call logs the shape of its input and an ok call does not", async (t) => {
  const logged: string[] = [];
  const running = await startTestController(
    tempDirectory(t),
    { socket_status: async (_input, context) => ({ operation_id: context.operationId, status: "failed", data: null, error: { code: "owner_not_permitted", message: "no", retry_needs_reconcile: false }, evidence: [] }) },
    (line) => logged.push(line),
  );
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  await client.call("socket_status", { request_id: "r1" });
  assert.match(logged[0]!, /^call tool=socket_status caller=a status=failed code=owner_not_permitted ms=\d+ shape=request_id:string$/);
});

test("a hostile input keeps the log line on one line with no value text", async (t) => {
  const logged: string[] = [];
  const running = await startTestController(tempDirectory(t), {}, (line) => logged.push(line));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const hostile = {
    ["k".repeat(200)]: 1,
    "bad\nkey": "SECRET-TOKEN-VALUE",
    "a=b": ["/home/someone/.ssh/id_ed25519"],
    nested: { path: "/etc/passwd" },
  };
  await client.call("socket_status", hostile).catch(() => undefined);
  assert.equal(logged.length, 1);
  assert.equal(logged[0]!.includes("\n"), false);
  assert.equal(/SECRET|passwd|ssh|bad|a=b|kkkk/.test(logged[0]!), false);
  assert.match(logged[0]!, / shape=\?:array,\?:string,\?:number,nested:object$/);
  assert.equal(parseRefusedLines(logged[0]!).length, 1);
});

test("an unknown tool name that is not a plain name gives tool=? on one line", async (t) => {
  const lines: string[] = [];
  const running = await startTestController(tempDirectory(t), {}, (line) => lines.push(line));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  const hostileNames = ["bad\nname", "a=b", "x".repeat(64), "has space code=ok"];
  for (const name of hostileNames) {
    await assert.rejects(client.call(name as never, {}), ControllerError);
  }
  assert.equal(lines.length, hostileNames.length);
  for (const line of lines) {
    assert.equal(line, "refused tool=? code=unknown_tool caller=a shape=");
    assert.equal(parseRefusedLines(line).length, 1);
  }
});
