import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { socketMessageSendInput, socketMessageSendOutput } from "../contracts/index.ts";
import { sendRoute } from "../policy/routes.ts";
import { canAddress } from "../policy/visibility.ts";
import type { MessageStore } from "../store/messages.ts";
import type { TargetStore } from "../store/targets.ts";
import type { TaskStore } from "../store/tasks.ts";
import { deliveryStateOf, evidenceFor, type Delivery } from "./delivery.ts";
import { envelopeForDelivery } from "./delivery-result.ts";
import type { IdentityDirectory, ToolHandler } from "./handler.ts";
import { resolveInstance } from "./instance.ts";
import { refuse } from "./result.ts";

type Input = z.infer<typeof socketMessageSendInput>;
type Output = z.infer<typeof socketMessageSendOutput>;

export type MessageSendDeps = {
  directory: IdentityDirectory;
  targets: TargetStore;
  tasks: TaskStore;
  messages: MessageStore;
  delivery: Delivery;
  newId?: () => string;
};

export const makeSocketMessageSend = (deps: MessageSendDeps): ToolHandler<Input, Output> =>
  async (input, context) => {
    const newId = deps.newId ?? randomUUID;
    const target = deps.directory.list().find((candidate) => candidate.name === input.target && canAddress(context.caller, candidate));
    if (target === undefined) return refuse(context, "failed", "target_not_found", "No visible agent has this name.");
    if (context.caller.role === "worker" && target.agent_id === context.caller.owner_id) {
      return refuse(
        context,
        "conflict",
        "worker_must_report",
        "A worker does not send messages to its owner. Write needs-input in your report and call socket_report_submit.",
      );
    }
    if (!deps.targets.has(target.agent_id)) {
      return refuse(context, "needs_user", "target_not_dedicated", "The target is not a dedicated target.");
    }
    const route = sendRoute(context.caller, target);
    if (route === undefined) return refuse(context, "conflict", "route_denied", "The caller cannot send to this target.");
    const instance = resolveInstance(target.instance_id, input.expected_instance_id);
    if (instance === undefined) {
      return refuse(context, "conflict", "instance_changed", `The target ${target.name} is now instance ${target.instance_id}. No text was sent. Call again with this expected_instance_id.`);
    }
    if (input.task_id !== undefined) {
      const task = deps.tasks.get(input.task_id);
      if (task === undefined) return refuse(context, "failed", "task_not_found", "No task has this id.");
      if (task.target_id !== target.agent_id) return refuse(context, "conflict", "task_mismatch", "The task belongs to another target.");
    }

    const messageId = `msg-${newId()}`;
    deps.messages.insert(
      {
        message_id: messageId,
        target_id: target.agent_id,
        instance_id: instance.instance_id,
        task_id: input.task_id ?? null,
        operation_id: context.operationId,
        text: input.text,
        route,
      },
      context.now(),
    );

    const ids = `message_id ${messageId}.`;
    const result = await deps.delivery.deliverNext(target.agent_id);
    const mine = result.kind !== "empty" && result.kind !== "waiting" && result.messageId === messageId ? result : { kind: "waiting" as const, reason: "busy" as const };
    const data = { message_id: messageId, route, delivery_state: deliveryStateOf(deps.messages.get(messageId)?.state), ...instance };
    return envelopeForDelivery(context, mine, data, ids, evidenceFor(deps.delivery, target.name));
  };
