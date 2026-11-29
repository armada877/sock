import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_HC_CONNECT, hcConnectArgv, refuseBackendOption } from "../../src/backend.ts";
import { connectController, ControllerError } from "../../src/controller/client.ts";
import { startController } from "../../src/controller/controller.ts";
import { callerFromEnv } from "../../src/interfaces/mcp/stdio.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor, tempDirectory } from "../controller-ops/helpers.ts";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";

async function startHc(t: TestContext) {
  const dir = tempDirectory(t);
  const store = openStore(join(dir, "state", "test.db"));
  const socketPath = join(dir, "run", "test.sock");
  const controller = await startController({
    socketPath,
    directory: store.agents,
    operations: createOperations(store.db, () => new Date()),
    handlers: {},
    hc: { coreId: () => "core-7" },
  });
  t.after(async () => {
    await controller.close();
    store.close();
  });
  store.agents.add({ ...agentFor("hc-a", "t1"), core_id: "core-7" });
  return { socketPath, store };
}

const refused = (code: string) => (error: unknown) => error instanceof ControllerError && error.code === code;

test("hc controller: hello with a registered terminal gives the caller", async (t) => {
  const running = await startHc(t);
  const client = await connectController(running.socketPath, { terminal: "t1" });
  t.after(() => client.close());
  assert.equal(client.callerId, "agent-hc-a");
});

test("hc controller: an unknown terminal is caller_unknown", async (t) => {
  const running = await startHc(t);
  await assert.rejects(connectController(running.socketPath, { terminal: "t2" }), refused("caller_unknown"));
});

test("mcp env selection: the caller is the HC_TERMINAL_ID terminal", () => {
  assert.deepEqual(callerFromEnv({ HC_TERMINAL_ID: "t1" }), { terminal: "t1" });
  assert.throws(() => callerFromEnv({}), /HC_TERMINAL_ID is not set/);
});

test("the --backend option is refused with a clear message", () => {
  assert.doesNotThrow(() => refuseBackendOption(undefined));
  assert.throws(() => refuseBackendOption("hc"), /Socket has one backend: hc\./);
  assert.throws(() => refuseBackendOption("herdr"), /Socket has one backend: hc\./);
});

test("SOCKET_HC_CONNECT: default, a JSON array, and clear rejections", () => {
  assert.deepEqual(hcConnectArgv({}), DEFAULT_HC_CONNECT);
  assert.deepEqual(hcConnectArgv({ SOCKET_HC_CONNECT: '["node","x.ts","s.json"]' }), ["node", "x.ts", "s.json"]);
  for (const bad of ["", "not json", "[]", "{}", "[1]", '"hc connect"']) {
    assert.throws(() => hcConnectArgv({ SOCKET_HC_CONNECT: bad }), /non-empty JSON array of strings/);
  }
});

function rawHello(socketPath: string, message: object): Promise<{ ok: boolean; error?: { code: string } }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once("error", reject);
    socket.once("data", (chunk) => {
      socket.destroy();
      resolve(JSON.parse(chunk.toString()));
    });
    socket.once("connect", () => socket.write(`${JSON.stringify(message)}\n`));
  });
}

test("a hello with a pane_id is invalid_request", async (t) => {
  const hc = await startHc(t);
  assert.equal((await rawHello(hc.socketPath, { method: "hello", pane_id: "p1" })).error?.code, "invalid_request");
  assert.equal((await rawHello(hc.socketPath, { method: "hello", pane_id: "p1", terminal: "t1" })).error?.code, "invalid_request");
});

test("a hello with a terminal that is not an hc address is invalid_request", async (t) => {
  const hc = await startHc(t);
  assert.equal((await rawHello(hc.socketPath, { method: "hello", terminal: "box/t1" })).error?.code, "invalid_request");
});
