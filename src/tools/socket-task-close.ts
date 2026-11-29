import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { ResultEnvelope, socketTaskCloseInput, socketTaskCloseOutput } from "../contracts/index.ts";
import type { Operations } from "../operations/operations.ts";
import type { EventStore } from "../store/events.ts";
import type { MessageStore } from "../store/messages.ts";
import type { TaskRecord, TaskStore } from "../store/tasks.ts";
import { deliveryStateOf, evidenceFor, type Delivery } from "./delivery.ts";
import { envelopeForDelivery } from "./delivery-result.ts";
import type { IdentityDirectory, ToolContext, ToolHandler } from "./handler.ts";
import { observe, refuse, succeed } from "./result.ts";
import { CLOSED_MESSAGE, isClosed } from "./task-closed.ts";

type Input = z.infer<typeof socketTaskCloseInput>;
type Output = z.infer<typeof socketTaskCloseOutput>;

export const CLOSE_EVENT_KIND = "task_closed";
export const CANCEL_ROUTE = "task_cancel";
export const CANCELLED_CODE = "task_cancelled";

export type TaskCloseDeps = {
  directory: IdentityDirectory;
  tasks: TaskStore;
  messages: MessageStore;
  events: EventStore;
  delivery: Delivery;
  operations?: Pick<Operations, "settleQueued">;
  newId?: () => string;
};

const stopText = (task: TaskRecord, ownerName: string, reason: string): string =>
  `Socket task ${task.task_id} is cancelled by ${ownerName}. Reason: ${reason}. Stop the work on this task. Do not call socket_report_submit for it.`;

const cancelledEnvelope = (stored: ResultEnvelope<unknown>): ResultEnvelope<unknown> => ({
  ...stored,
  status: "failed",
  data: { ...(stored.data as Record<string, unknown> | null), delivery_state: "rejected", task_state: "stopped" },
  error: { code: CANCELLED_CODE, message: "The owner cancelled the task before the dispatch was sent.", retry_needs_reconcile: false },
});

export const makeSocketTaskClose = (deps: TaskCloseDeps): ToolHandler<Input, Output> =>
  async (input, context) => {
    const newId = deps.newId ?? randomUUID;
    const task = deps.tasks.get(input.task_id);
    if (task === undefined) return refuse(context, "failed", "task_not_found", "No task has this id.");
    if (task.owner_id !== context.caller.agent_id) {
      return refuse(context, "conflict", "not_task_owner", "The caller is not the owner of this task.");
    }
    if (isClosed(task)) return refuse(context, "conflict", "task_closed", CLOSED_MESSAGE);

    const at = context.now();
    const dispatched = deps.messages.dispatchFor(task.task_id);
    const outcomeState = input.outcome === "done" ? "complete" : "stopped";
    deps.tasks.close(task.task_id, outcomeState, input.reason, at);
    deps.events.append(CLOSE_EVENT_KIND, task.owner_id, { task_id: task.task_id, outcome: input.outcome }, at.toISOString());
    const evidence = [observe(context, "socket journal")];
    const closed = { task_id: task.task_id, task_state: outcomeState, stop_message_id: null, delivery_state: null } as const;
    if (input.outcome === "done") return succeed(context, closed, evidence);

    if (dispatched !== undefined && dispatched.state === "queued") {
      deps.messages.setState(dispatched.message_id, "rejected", at, CANCELLED_CODE);
      if (dispatched.operation_id !== null) {
        deps.operations?.settleQueued(dispatched.operation_id, { outcome: "rejected", update: cancelledEnvelope });
      }
      return succeed(context, closed, evidence);
    }
    return sendStop(deps, newId, task, input.reason, context);
  };

async function sendStop(deps: TaskCloseDeps, newId: () => string, task: TaskRecord, reason: string, context: ToolContext) {
  const messageId = `msg-${newId()}`;
  deps.messages.insert(
    {
      message_id: messageId,
      target_id: task.target_id,
      instance_id: task.instance_id,
      task_id: task.task_id,
      operation_id: context.operationId,
      text: stopText(task, context.caller.name, reason),
      route: CANCEL_ROUTE,
    },
    context.now(),
  );
  const targetName = deps.directory.list().find((candidate) => candidate.agent_id === task.target_id)?.name ?? task.target_id;
  const result = await deps.delivery.deliverNext(task.target_id);
  const mine = result.kind !== "empty" && result.kind !== "waiting" && result.messageId === messageId ? result : { kind: "waiting" as const, reason: "busy" as const };
  const data = {
    task_id: task.task_id,
    task_state: deps.tasks.get(task.task_id)?.state ?? "stopped",
    stop_message_id: messageId,
    delivery_state: deliveryStateOf(deps.messages.get(messageId)?.state),
  };
  return envelopeForDelivery(context, mine, data, `message_id ${messageId}.`, evidenceFor(deps.delivery, targetName));
}
