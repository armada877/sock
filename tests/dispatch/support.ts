import type { AgentRecord } from "../../src/contracts/index.ts";
import { HcError } from "../../src/adapters/hc/link.ts";
import type { TerminalHost } from "../../src/adapters/host.ts";
import type { SendOutcome, TextSender } from "../../src/adapters/sender.ts";
import type { ObservedState } from "../../src/contracts/index.ts";
import { createOperations } from "../../src/operations/operations.ts";
import { openStore } from "../../src/store/index.ts";
import { createDelivery } from "../../src/tools/delivery.ts";
import { makeSocketMessageSend } from "../../src/tools/socket-message-send.ts";
import { makeSocketTaskDispatch } from "../../src/tools/socket-task-dispatch.ts";
import { TEST_CORE_ID, agentFor } from "../controller-ops/helpers.ts";

export const SCOPE = "/tmp/socket-dispatch-test";

export const orch = agentFor("orch-a", "t1", { role: "orchestrator", scope: [SCOPE] });
export const worker = agentFor("worker-a", "t2", {
  owner_id: orch.agent_id,
  scope: [SCOPE],
});
export const otherWorker = agentFor("worker-b", "t3", { owner_id: "agent-someone", scope: [SCOPE] });

export type LiveAgent = {
  address: string;
  agent_status: string;
  name?: string;
  agent_session?: unknown;
};

export const liveAgent = (overrides: Partial<LiveAgent> = {}): LiveAgent => ({
  address: worker.address as string,
  agent_status: "idle",
  ...overrides,
});

export type Fakes = {
  live: LiveAgent | "missing" | "unavailable" | "invalid";
  outcome: SendOutcome;
  sent: { name: string; text: string }[];
};

const observedOf = (status: string): ObservedState => (status === "unknown" ? null : (status as ObservedState));

const fakeHost = (fakes: Fakes): TerminalHost => ({
  async info() {
    return { version: null, compatible: true, healthy: true };
  },
  async list() {
    return [];
  },
  async get() {
    if (fakes.live === "missing") throw new HcError("hc_not_found", "not found");
    if (fakes.live === "unavailable") throw new HcError("hc_unavailable", "down");
    if (fakes.live === "invalid") throw new HcError("hc_reply_invalid", "bad reply");
    return {
      key: { core_id: TEST_CORE_ID, address: fakes.live.address },
      name: null,
      status: observedOf(fakes.live.agent_status),
      blocked_kind: null,
      cwd: null,
    };
  },
  async read() {
    return { text: "", truncated: false };
  },
  evidence: {
    info: "hc server.status",
    list: "hc terminal.list",
    get: (name) => `hc terminal.get ${name}`,
    send: (name) => `hc terminal.send ${name}`,
    read: (name, _source, lines) => `hc terminal.read ${name} --lines ${lines}`,
  },
});

const fakeSender = (fakes: Fakes): TextSender => ({
  async submit(record, text) {
    fakes.sent.push({ name: record.name, text });
    return { outcome: fakes.outcome, turn: null };
  },
});

export function build() {
  const store = openStore(":memory:");
  for (const record of [orch, worker, otherWorker]) store.agents.add(record);
  const fakes: Fakes = { live: liveAgent(), outcome: "activity_seen", sent: [] };
  const now = () => new Date("2026-10-26T04:00:00.000Z");
  const operations = createOperations(store.db, now);
  const delivery = createDelivery({
    host: fakeHost(fakes),
    directory: store.agents,
    targets: store.targets,
    tasks: store.tasks,
    messages: store.messages,
    sender: fakeSender(fakes),
    now,
    operations,
  });
  let counter = 0;
  const newId = () => `id${++counter}`;
  const deps = { directory: store.agents, targets: store.targets, tasks: store.tasks, messages: store.messages, delivery, newId };
  return {
    store,
    fakes,
    delivery,
    operations,
    dispatch: makeSocketTaskDispatch(deps),
    send: makeSocketMessageSend(deps),
    context: (caller: AgentRecord) => ({ caller, operationId: "op-1", now }),
    dedicate: (record: AgentRecord = worker) => store.targets.add(record.agent_id, now()),
  };
}

export const taskInput = (overrides: Record<string, unknown> = {}) => ({
  request_id: "r1",
  target: worker.name,
  expected_instance_id: worker.instance_id,
  task: {
    goal: "Write the thing",
    role: "worker",
    scope: [SCOPE],
    allowed_writes: [`${SCOPE}/src`],
    constraints: ["No code comments"],
    required_checks: ["npm test"],
  },
  plan_path: `${SCOPE}/plan.md`,
  report_path: `${SCOPE}/report.md`,
  ...overrides,
});

export const messageInput = (overrides: Record<string, unknown> = {}) => ({
  request_id: "m1",
  target: worker.name,
  expected_instance_id: worker.instance_id,
  text: "Please continue.",
  ...overrides,
});
