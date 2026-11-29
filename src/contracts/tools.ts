import { z } from "zod";
import { agentRecord, observedState } from "./agent.ts";
import { resultEnvelope } from "./envelope.ts";
import { deliveryState, operationState } from "./operation.ts";
import {
  MAX_READ_LINES,
  MAX_WAIT_SECONDS,
  absolutePath,
  boundedList,
  identifier,
  name,
  modelName,
  provider,
  role,
  shortText,
  text,
  timestamp,
} from "./primitives.ts";
import { checkResult, taskFields, taskId, taskReportStatus, taskState } from "./task.ts";

const request = { request_id: identifier.describe("A new unique ID for this call. Use a new one for each call.") };
const expectedInstance = identifier
  .describe("Optional. The instance_id of the target, from socket_roster. Leave it out to use the live instance.")
  .optional();
const instanceReport = {
  instance_id: identifier.describe("The instance_id of the target that Socket used."),
  instance_source: z
    .enum(["expected", "pinned"])
    .describe("expected: the caller named this instance. pinned: Socket used the live instance."),
};
const mutation = { ...request, expected_instance_id: expectedInstance };
const target = { target: name.describe("The name of the target agent, from socket_roster.") };
const reportPath = absolutePath.describe("The file where the worker writes its report.");
const repoId = identifier.describe("The ID of the repository.");
const ownerId = identifier.describe("The ID of the owner agent.");
const taskIdField = taskId.describe("The ID of the task.");

export const socketStatusInput = z.strictObject({ ...request, repo_id: repoId.optional() });
export const socketStatusOutput = z.strictObject({
  socket_version: shortText,
  host_version: shortText.nullable().describe("The version of the backend. It is null when unknown."),
  compatible: z.boolean(),
  caller_id: identifier,
  caller_scope: boundedList(absolutePath),
  connection_healthy: z.boolean(),
});

export const socketRosterInput = z.strictObject({
  ...request,
  repo_id: repoId.optional(),
  owner_id: ownerId
    .optional()
    .describe("Optional filter. Show only the agents that this owner owns. Leave it out to see all agents that you can see."),
});
export const rosterEntry = z.strictObject({
  agent: agentRecord,
  observed_state: observedState,
  blocked_kind: shortText.optional().describe("Why the agent is blocked. Present only when observed_state is blocked and the reason is known."),
  worktree_path: absolutePath.optional(),
});
export const socketRosterOutput = z.strictObject({ agents: boundedList(rosterEntry) });

export const socketRoleResolveInput = z.strictObject({
  ...request,
  role: role.describe("The role to resolve a provider and a model for."),
  repo_id: repoId,
  task_override: z
    .strictObject({
      provider: provider.optional().describe("The provider to use in place of the default."),
      model: modelName.optional().describe("The model to use in place of the default."),
    })
    .optional()
    .describe("A provider or a model to use in place of the default."),
});
export const socketRoleResolveOutput = z.strictObject({
  provider,
  model: modelName,
  value_source: shortText,
});

export const readSource = z.enum(["visible", "recent", "recent-unwrapped", "detection"]);
export const socketAgentReadInput = z.strictObject({
  ...request,
  ...target,
  expected_instance_id: expectedInstance,
  source: readSource.describe("Which part of the agent output to read."),
  line_limit: z.number().int().min(1).max(MAX_READ_LINES).describe("The maximum number of lines to read."),
});
export const socketAgentReadOutput = z.strictObject({
  text: z.string().max(100_000),
  observed_state: observedState,
  truncated: z.boolean(),
  ...instanceReport,
});

export const socketTaskDispatchInput = z.strictObject({
  ...mutation,
  ...target,
  task: taskFields.describe("The task for the worker."),
  plan_path: absolutePath.optional().describe("The file that holds the plan for the task."),
  report_path: reportPath,
});
export const socketTaskDispatchOutput = z.strictObject({
  task_id: taskId,
  message_id: identifier,
  delivery_state: deliveryState,
  task_state: taskState,
  ...instanceReport,
});

export const socketMessageSendInput = z.strictObject({
  ...mutation,
  ...target,
  text: text.describe("The text to send to the target."),
  task_id: taskId.optional().describe("The ID of the task that this text belongs to."),
});
export const socketMessageSendOutput = z.strictObject({
  message_id: identifier,
  route: shortText,
  delivery_state: deliveryState,
  ...instanceReport,
});

export const socketOperationGetInput = z.strictObject({ ...request, operation_id: identifier.describe("The ID of the operation.") });
export const operationStep = z.strictObject({
  step: shortText,
  state: operationState,
  detail: shortText.optional(),
});
export const socketOperationGetOutput = z.strictObject({
  state: operationState,
  steps: boundedList(operationStep),
  unresolved: boundedList(shortText),
});

export const socketEvent = z.strictObject({
  sequence: z.number().int().nonnegative(),
  kind: shortText,
  owner_id: identifier,
  task_id: taskId.optional(),
  occurred_at: timestamp,
  summary: shortText,
});
export const socketEventsReadInput = z.strictObject({
  ...request,
  cursor: z
    .number()
    .int()
    .nonnegative()
    .describe("The next_cursor from the last socket_events_read result. Use 0 for the first call."),
  owner_id: identifier.describe("Leave it out. Socket reads the events of the caller. Only your own agent_id is allowed.").optional(),
  limit: z.number().int().min(1).max(MAX_READ_LINES).describe("The maximum number of events to return."),
  wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).describe("How long to wait for a new event, in seconds."),
});
export const socketEventsReadOutput = z.strictObject({
  events: boundedList(socketEvent),
  next_cursor: z.number().int().nonnegative(),
});

export const socketReportSubmitInput = z.strictObject({
  ...request,
  task_id: taskIdField,
  status: taskReportStatus.describe("The status of the task."),
  report_path: reportPath,
  summary: shortText.describe("A short summary of the report."),
  checks: boundedList(checkResult).describe("The result of each check that the task requires."),
});
export const reportFormat = z.enum(["herdr-worker", "other"]);
export type ReportFormat = z.infer<typeof reportFormat>;
export const socketReportSubmitOutput = z.strictObject({
  report_id: identifier,
  task_state: taskState,
  owner_event_sequence: z.number().int().nonnegative(),
  report_format: reportFormat,
});

export const taskCloseOutcome = z.enum(["done", "cancelled"]);
export const socketTaskCloseInput = z.strictObject({
  ...request,
  task_id: taskIdField,
  outcome: taskCloseOutcome.describe("done: the work is finished. cancelled: the worker must stop."),
  reason: shortText.describe("The reason for the close."),
});
export const socketTaskCloseOutput = z.strictObject({
  task_id: taskId,
  task_state: taskState,
  stop_message_id: identifier.nullable().describe("The ID of the stop message, or null when Socket sent none."),
  delivery_state: deliveryState.nullable().describe("The delivery state of the stop message, or null."),
});

export const toolSchemas = {
  socket_status: { input: socketStatusInput, output: socketStatusOutput },
  socket_roster: { input: socketRosterInput, output: socketRosterOutput },
  socket_role_resolve: { input: socketRoleResolveInput, output: socketRoleResolveOutput },
  socket_agent_read: { input: socketAgentReadInput, output: socketAgentReadOutput },
  socket_task_dispatch: { input: socketTaskDispatchInput, output: socketTaskDispatchOutput },
  socket_message_send: { input: socketMessageSendInput, output: socketMessageSendOutput },
  socket_operation_get: { input: socketOperationGetInput, output: socketOperationGetOutput },
  socket_events_read: { input: socketEventsReadInput, output: socketEventsReadOutput },
  socket_report_submit: { input: socketReportSubmitInput, output: socketReportSubmitOutput },
  socket_task_close: { input: socketTaskCloseInput, output: socketTaskCloseOutput },
} as const;

export type ToolName = keyof typeof toolSchemas;

export const toolResultSchemas = {
  socket_status: resultEnvelope(socketStatusOutput),
  socket_roster: resultEnvelope(socketRosterOutput),
  socket_role_resolve: resultEnvelope(socketRoleResolveOutput),
  socket_agent_read: resultEnvelope(socketAgentReadOutput),
  socket_task_dispatch: resultEnvelope(socketTaskDispatchOutput),
  socket_message_send: resultEnvelope(socketMessageSendOutput),
  socket_operation_get: resultEnvelope(socketOperationGetOutput),
  socket_events_read: resultEnvelope(socketEventsReadOutput),
  socket_report_submit: resultEnvelope(socketReportSubmitOutput),
  socket_task_close: resultEnvelope(socketTaskCloseOutput),
} as const;
