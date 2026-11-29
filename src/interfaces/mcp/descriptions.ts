import type { ToolName } from "../../contracts/index.ts";

export const MAX_DESCRIPTION_LENGTH = 400;

export const toolDescriptions: Record<ToolName, string> = {
  socket_status:
    "Report the Socket version, the hc version, whether it is compatible, the caller scope, and the connection health. Any registered agent can call it. Main error: hc_reply_invalid.",
  socket_roster:
    "List the agents that the caller can see, with the observed state of each and the reason when it is blocked. Filter with repo_id or owner_id. Any registered agent can call it. A hidden agent is not listed.",
  socket_role_resolve:
    "Resolve the provider and model for a role from the task override, the repo file, the machine file, or the default. Any registered agent can call it. Main errors: model_unknown, roles_file_invalid.",
  socket_agent_read:
    "Read the recent text of an agent terminal. The caller must be the agent or its owner. The hypervisor can read any visible agent. Main errors: target_not_found, read_not_permitted, instance_changed.",
  socket_task_dispatch:
    "Send a task to a dedicated worker that the caller owns. Workers cannot call it. A busy target returns pending and the task is delivered later. Main errors: target_not_found, target_not_dedicated, route_denied, instance_changed, path_out_of_scope.",
  socket_message_send:
    "Send text to a dedicated agent. The caller needs a send route to the target. Workers cannot call it; they report with socket_report_submit. A busy target returns pending. Main errors: target_not_found, route_denied, worker_must_report, instance_changed, task_mismatch.",
  socket_operation_get:
    "Show the state and the steps of an earlier operation of the caller. Use it to check a pending or uncertain call. Any registered agent can call it. Main error: operation_not_found.",
  socket_events_read:
    "Read the events for the owners in the caller scope, from a cursor. It can wait up to 60 seconds for a new event. Use next_cursor for the next call. Any registered agent can call it.",
  socket_report_submit:
    "Submit the report of a task. Only the target of the task can call it, and the report file must be at the path that the task named. The owner gets a report_received event. The status line of the report file must match the status of the call. Main errors: task_not_found, not_task_target, report_not_found, report_status_mismatch.",
  socket_task_close:
    "Close a task that you own as done or cancelled. A cancel sends the worker a stop message. Main errors: task_not_found, not_task_owner, task_closed.",
};
