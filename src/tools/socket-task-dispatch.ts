import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { socketTaskDispatchInput, socketTaskDispatchOutput } from "../contracts/index.ts";
import { canDispatch } from "../policy/routes.ts";
import { insideScope } from "../policy/scope.ts";
import { canSee } from "../policy/visibility.ts";
import type { MessageStore } from "../store/messages.ts";
import type { TargetStore } from "../store/targets.ts";
import type { TaskStore } from "../store/tasks.ts";
import { DISPATCH_ROUTE, deliveryStateOf, evidenceFor, type Delivery } from "./delivery.ts";
import { envelopeForDelivery } from "./delivery-result.ts";
import type { IdentityDirectory, ToolHandler } from "./handler.ts";
import { resolveInstance } from "./instance.ts";
import { refuse } from "./result.ts";
import { renderTaskPrompt } from "./task-prompt.ts";

type Input = z.infer<typeof socketTaskDispatchInput>;
type Output = z.infer<typeof socketTaskDispatchOutput>;

export type DispatchDeps = {
  directory: IdentityDirectory;
  targets: TargetStore;
  tasks: TaskStore;
  messages: MessageStore;
  delivery: Delivery;
  newId?: () => string;
};

export const makeSocketTaskDispatch = (deps: DispatchDeps): ToolHandler<Input, Output> =>
  async (input, context) => {
    const newId = deps.newId ?? randomUUID;
    const target = deps.directory.list().find((candidate) => candidate.name === input.target && canSee(context.caller, candidate));
    if (target === undefined) return refuse(context, "failed", "target_not_found", "No visible agent has this name.");
    if (!deps.targets.has(target.agent_id)) {
      return refuse(context, "needs_user", "target_not_dedicated", "The target is not a dedicated target.");
    }
    if (!canDispatch(context.caller, target)) {
      return refuse(context, "conflict", "route_denied", "The caller cannot dispatch a task to this target.");
    }
    const instance = resolveInstance(target.instance_id, input.expected_instance_id);
    if (instance === undefined) {
      return refuse(context, "conflict", "instance_changed", `The target ${target.name} is now instance ${target.instance_id}. No text was sent. Call again with this expected_instance_id.`);
    }
    const paths = input.plan_path === undefined ? [input.report_path] : [input.plan_path, input.report_path];
    if (!paths.every((path) => insideScope(path, target.scope))) {
      return refuse(context, "conflict", "path_out_of_scope", "A plan or report path is outside the target scope.");
    }

    const taskId = `task-${newId()}`;
    const messageId = `msg-${newId()}`;
    const planPath = input.plan_path ?? null;
    deps.tasks.insert(
      {
        task_id: taskId,
        owner_id: context.caller.agent_id,
        target_id: target.agent_id,
        instance_id: instance.instance_id,
        instance_source: instance.instance_source,
        fields: input.task,
        plan_path: planPath,
        report_path: input.report_path,
        state: "queued",
      },
      context.now(),
    );
    deps.messages.insert(
      {
        message_id: messageId,
        target_id: target.agent_id,
        instance_id: instance.instance_id,
        task_id: taskId,
        operation_id: context.operationId,
        text: renderTaskPrompt({
          taskId,
          ownerName: context.caller.name,
          fields: input.task,
          planPath,
          reportPath: input.report_path,
        }),
        route: DISPATCH_ROUTE,
      },
      context.now(),
    );

    const ids = `task_id ${taskId}, message_id ${messageId}.`;
    const result = await deps.delivery.deliverNext(target.agent_id);
    const mine = result.kind !== "empty" && result.kind !== "waiting" && result.messageId === messageId ? result : { kind: "waiting" as const, reason: "busy" as const };
    const data = {
      task_id: taskId,
      message_id: messageId,
      delivery_state: deliveryStateOf(deps.messages.get(messageId)?.state),
      task_state: deps.tasks.get(taskId)?.state ?? "queued",
      ...instance,
    };
    return envelopeForDelivery(context, mine, data, ids, evidenceFor(deps.delivery, target.name));
  };
