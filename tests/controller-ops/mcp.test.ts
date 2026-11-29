import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { toolSchemas } from "../../src/contracts/index.ts";
import { connectController } from "../../src/controller/client.ts";
import { createMcpServer } from "../../src/interfaces/mcp/server.ts";
import { agentFor, startTestController, tempDirectory } from "./helpers.ts";

test("MCP lists the ten tools with input schemas", async (t) => {
  const server = createMcpServer(async () => ({}));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  t.after(() => client.close());
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(toolSchemas).sort());
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.inputSchema.properties?.request_id);
  }
});

test("MCP call reaches the controller and returns the envelope", async (t) => {
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  running.store.agents.add(agentFor("a", "t1"));
  const controllerClient = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => controllerClient.close());
  const server = createMcpServer((tool, input) => controllerClient.call(tool, input));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  t.after(() => client.close());
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const result = await client.callTool({ name: "socket_events_read", arguments: { request_id: "r1", cursor: 0, limit: 1, wait_seconds: 0 } });
  const envelope = result.structuredContent as { status: string; error: { code: string } };
  assert.equal(envelope.status, "failed");
  assert.equal(envelope.error.code, "not_implemented");
});
