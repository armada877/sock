import type { AgentRecord } from "../../src/contracts/index.ts";
import { openHcCore } from "../../src/adapters/hc/core.ts";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import { makeHcHost } from "../../src/adapters/hc/host.ts";
import { makeHcSender } from "../../src/adapters/hc/sender.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { createDelivery } from "../../src/tools/delivery.ts";
import { makeSocketMessageSend } from "../../src/tools/socket-message-send.ts";
import { makeSocketTaskClose } from "../../src/tools/socket-task-close.ts";
import { makeSocketTaskDispatch } from "../../src/tools/socket-task-dispatch.ts";
import { agentFor } from "../controller-ops/helpers.ts";
import { makeFakeCore, type FakeStatus } from "../hc/fake-core.ts";
import { SCOPE } from "./support.ts";

export const CORE_ID = "core-1";

export const hcOrch = agentFor("orch-a", "t1", { role: "orchestrator", scope: [SCOPE], core_id: CORE_ID, address: "t1" });
export const hcWorker = agentFor("worker-a", "t1", {
  owner_id: hcOrch.agent_id,
  scope: [SCOPE],
  
  core_id: CORE_ID,
  address: "t2",
});

export async function buildHc(workerStatus: FakeStatus | null = { state: "idle" }) {
  const fake = makeFakeCore({ id: CORE_ID });
  fake.addTerminal({});
  fake.addTerminal(workerStatus === null ? {} : { status: workerStatus });
  const core = await openHcCore(() => makeHcLink(fake.connect()));
  const store = openStore(":memory:");
  for (const record of [hcOrch, hcWorker]) store.agents.add(record);
  const now = () => new Date("2026-10-31T04:00:00.000Z");
  const operations = createOperations(store.db, now);
  const delivery = createDelivery({
    host: makeHcHost(core),
    directory: store.agents,
    targets: store.targets,
    tasks: store.tasks,
    messages: store.messages,
    sender: makeHcSender(core),
    now,
    operations,
  });
  let counter = 0;
  const newId = () => `id${++counter}`;
  const deps = { directory: store.agents, targets: store.targets, tasks: store.tasks, messages: store.messages, delivery, newId };
  return {
    fake,
    core,
    store,
    delivery,
    dispatch: makeSocketTaskDispatch(deps),
    send: makeSocketMessageSend(deps),
    close: makeSocketTaskClose({ ...deps, events: store.events, operations }),
    context: (caller: AgentRecord) => ({ caller, operationId: "op-1", now }),
    dedicate: () => store.targets.add(hcWorker.agent_id, now()),
    stop: () => core.link.close(),
  };
}
