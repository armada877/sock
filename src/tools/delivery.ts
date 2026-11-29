import type { AgentRecord, DeliveryState, ResultEnvelope, TaskState } from "../contracts/index.ts";
import { keyOfRecord, type HostEvidence, type HostTerminal, type TerminalHost } from "../adapters/host.ts";
import type { SendResult, TextSender } from "../adapters/sender.ts";
import type { Operations } from "../operations/operations.ts";
import type { MessageRecord, MessageState, MessageStore } from "../store/messages.ts";
import type { TargetStore } from "../store/targets.ts";
import type { TaskStore } from "../store/tasks.ts";
import { statusForRejectCode, type DeliveryEvidence } from "./delivery-result.ts";
import { isHostFailure, isNotFound } from "./host-failure.ts";
import type { IdentityDirectory } from "./handler.ts";

export type DeliveryResult =
  | { kind: "empty" }
  | { kind: "sent"; messageId: string }
  | { kind: "uncertain"; messageId: string }
  | { kind: "rejected"; messageId: string; code: string; message: string }
  | { kind: "blocked"; messageId: string }
  | { kind: "waiting"; messageId?: string; reason: "busy" | "in_flight" | "host_unavailable" | "no_status" };

export type DeliveryDeps = {
  host: TerminalHost;
  directory: IdentityDirectory;
  targets: TargetStore;
  tasks: TaskStore;
  messages: MessageStore;
  sender: TextSender;
  now: () => Date;
  operations?: Pick<Operations, "settleQueued">;
};

export type Delivery = {
  deliverNext(targetId: string): Promise<DeliveryResult>;
  drainTargets(): Promise<void>;
  evidence: Pick<HostEvidence, "get" | "send">;
};

const NOT_LIVE_TEXT = "hc has no live terminal for this agent.";

const isRegisteredTerminal = (record: AgentRecord, live: HostTerminal): boolean => {
  const key = keyOfRecord(record);
  if (key === undefined) return false;
  return live.key.core_id === key.core_id && live.key.address === key.address;
};

export const evidenceFor = (delivery: Delivery, name: string): DeliveryEvidence => ({
  get: delivery.evidence.get(name),
  send: delivery.evidence.send(name),
});

export const DISPATCH_ROUTE = "dispatch";

export const deliveryStateOf = (state: MessageState | undefined): DeliveryState => state ?? "queued";

function settledEnvelope(
  stored: ResultEnvelope<unknown>,
  outcome: "finished" | "rejected" | "uncertain",
  deliveryState: DeliveryState,
  taskState: TaskState | undefined,
  error?: { code: string; message: string },
): ResultEnvelope<unknown> {
  const data: Record<string, unknown> = { ...(stored.data as Record<string, unknown> | null), delivery_state: deliveryState };
  if (taskState !== undefined) data.task_state = taskState;
  if (outcome === "finished" || error === undefined) return { ...stored, status: "ok", data, error: null };
  return {
    ...stored,
    status: outcome === "rejected" ? statusForRejectCode(error.code) : "uncertain",
    data,
    error: { code: error.code, message: error.message, retry_needs_reconcile: outcome === "uncertain" },
  };
}

export function createDelivery(deps: DeliveryDeps): Delivery {
  const inFlight = new Set<string>();

  const setTaskState = (message: MessageRecord, state: TaskState) => {
    if (message.route === DISPATCH_ROUTE && message.task_id !== null) deps.tasks.setState(message.task_id, state, deps.now());
  };

  const recordTurn = (message: MessageRecord, turn: number) => {
    deps.messages.setTurnAtSend(message.message_id, turn);
    if (message.route === DISPATCH_ROUTE && message.task_id !== null) deps.tasks.setTurnAtSend(message.task_id, turn);
  };

  const settle = (message: MessageRecord, state: MessageState, taskState: TaskState, error?: string) => {
    deps.messages.setState(message.message_id, state, deps.now(), error);
    setTaskState(message, taskState);
  };

  const settleOperation = (message: MessageRecord, outcome: "finished" | "rejected" | "uncertain", error?: { code: string; message: string }) => {
    if (message.operation_id === null) return;
    deps.operations?.settleQueued(message.operation_id, {
      outcome,
      update: (stored) => settledEnvelope(stored, outcome, deliveryStateOf(deps.messages.get(message.message_id)?.state), taskStateOf(message), error),
    });
  };

  const taskStateOf = (message: MessageRecord): TaskState | undefined =>
    message.route === DISPATCH_ROUTE && message.task_id !== null ? deps.tasks.get(message.task_id)?.state : undefined;

  const reject = (message: MessageRecord, code: string, text: string): DeliveryResult => {
    settle(message, "rejected", "failed", code);
    settleOperation(message, "rejected", { code, message: text });
    return { kind: "rejected", messageId: message.message_id, code, message: text };
  };

  const settleStale = (targetId: string) => {
    for (const stale of deps.messages.submittedFor(targetId)) {
      settle(stale, "uncertain", "uncertain", "interrupted");
      settleOperation(stale, "uncertain", { code: "interrupted", message: "Delivery was interrupted before it was confirmed." });
    }
  };

  const findRecord = (agentId: string): AgentRecord | undefined =>
    deps.directory.list().find((candidate) => candidate.agent_id === agentId);

  async function attempt(message: MessageRecord): Promise<DeliveryResult> {
    const record = findRecord(message.target_id);
    if (record === undefined || record.instance_id !== message.instance_id) {
      return reject(message, "instance_changed", "The target instance changed.");
    }
    if (!deps.targets.has(record.agent_id)) {
      return reject(message, "target_not_dedicated", "The target is not a dedicated target.");
    }

    let live: HostTerminal;
    try {
      live = await deps.host.get(record);
    } catch (error) {
      if (isNotFound(error)) return reject(message, "target_not_live", NOT_LIVE_TEXT);
      if (!isHostFailure(error)) throw error;
      return { kind: "waiting", messageId: message.message_id, reason: "host_unavailable" };
    }
    if (!isRegisteredTerminal(record, live)) return reject(message, "target_replaced", "The live agent is not the registered agent.");
    if (live.status === "blocked") {
      setTaskState(message, "needs_user");
      return { kind: "blocked", messageId: message.message_id };
    }
    if (live.status === null) return { kind: "waiting", messageId: message.message_id, reason: "no_status" };
    if (live.status !== "idle" && live.status !== "done") {
      return { kind: "waiting", messageId: message.message_id, reason: "busy" };
    }

    const text = message.text;
    if (text === null) return reject(message, "message_text_missing", "The message has no text.");
    settle(message, "submitted", "starting");
    let sent: SendResult;
    try {
      sent = await deps.sender.submit(record, text, live.status);
    } catch {
      sent = { outcome: "uncertain", turn: null };
    }
    const { outcome } = sent;
    if (sent.turn !== null) recordTurn(message, sent.turn);
    if (outcome === "busy") {
      settle(message, "queued", "queued");
      return { kind: "waiting", messageId: message.message_id, reason: "busy" };
    }
    if (outcome === "not_sent") {
      settle(message, "queued", "needs_user");
      return { kind: "blocked", messageId: message.message_id };
    }
    if (outcome === "uncertain") {
      settle(message, "uncertain", "uncertain", "delivery_uncertain");
      settleOperation(message, "uncertain", { code: "delivery_uncertain", message: "Delivery is not confirmed." });
      return { kind: "uncertain", messageId: message.message_id };
    }
    settle(message, "activity_seen", "running");
    settleOperation(message, "finished");
    return { kind: "sent", messageId: message.message_id };
  }

  async function deliverNext(targetId: string): Promise<DeliveryResult> {
    if (inFlight.has(targetId)) return { kind: "waiting", reason: "in_flight" };
    inFlight.add(targetId);
    try {
      settleStale(targetId);
      const head = deps.messages.queuedHead(targetId);
      if (head === undefined) return { kind: "empty" };
      return await attempt(head);
    } finally {
      inFlight.delete(targetId);
    }
  }

  async function drainTargets(): Promise<void> {
    for (const targetId of deps.messages.targetsWithPending()) await deliverNext(targetId);
  }

  return { deliverNext, drainTargets, evidence: deps.host.evidence };
}
