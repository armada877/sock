import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { startController, type HandlerMap } from "../../src/controller/controller.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { makeSocketOperationGet } from "../../src/tools/operation-get.ts";

export function tempDirectory(t?: TestContext, prefix = "socket-test-"): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  t?.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export const TEST_CORE_ID = "core-1";

export function agentFor(name: string, address: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    agent_id: `agent-${name}`,
    instance_id: `inst-${name}`,
    name,
    role: "worker",
    owner_id: null,
    repo_id: "socket",
    scope: ["/tmp/socket"],
    provider: "claude",
    model: "sonnet",
    transport: "terminal_prompt",
    created_at: "2026-10-26T04:00:00.000Z",
    core_id: TEST_CORE_ID,
    address,
    ...extra,
  };
}

export async function startTestController(dir: string, extraHandlers: HandlerMap = {}, log?: (line: string) => void) {
  const store = openStore(join(dir, "state", "test.db"));
  const operations = createOperations(store.db, () => new Date());
  const socketPath = join(dir, "run", "test.sock");
  const controller = await startController({
    socketPath,
    directory: store.agents,
    operations,
    hc: { coreId: () => TEST_CORE_ID },
    ...(log === undefined ? {} : { log }),
    handlers: { socket_operation_get: makeSocketOperationGet(operations), ...extraHandlers },
  });
  let closed = false;
  return {
    store,
    operations,
    socketPath,
    close: async () => {
      if (closed) return;
      closed = true;
      await controller.close();
      store.close();
    },
  };
}
