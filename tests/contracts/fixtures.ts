export const now = "2026-10-26T04:00:00.000Z";

export const agent = {
  agent_id: "agent-1",
  instance_id: "inst-1",
  name: "scaffold-specs-impl",
  role: "worker",
  owner_id: "agent-0",
  repo_id: "socket",
  scope: ["/home/user/socket"],
  provider: "claude",
  model: "sonnet",
  transport: "terminal_prompt",
  created_at: now,
};

export const task = {
  goal: "Write the specs",
  role: "worker",
  scope: ["/home/user/socket"],
  allowed_writes: ["/home/user/socket/docs"],
  constraints: ["No code comments"],
  required_checks: ["npm test"],
};

export const validInputs: Record<string, unknown> = {
  socket_status: { request_id: "r1" },
  socket_roster: { request_id: "r1", repo_id: "socket" },
  socket_role_resolve: { request_id: "r1", role: "worker", repo_id: "socket" },
  socket_agent_read: {
    request_id: "r1",
    target: "worker-a",
    expected_instance_id: "inst-1",
    source: "recent",
    line_limit: 50,
  },
  socket_task_dispatch: {
    request_id: "r1",
    target: "worker-a",
    expected_instance_id: "inst-1",
    task,
    plan_path: "/home/user/plan.md",
    report_path: "/home/user/report.md",
  },
  socket_message_send: {
    request_id: "r1",
    target: "worker-a",
    expected_instance_id: "inst-1",
    text: "hello",
  },
  socket_operation_get: { request_id: "r1", operation_id: "op-1" },
  socket_events_read: { request_id: "r1", cursor: 0, limit: 10, wait_seconds: 5 },
  socket_task_close: { request_id: "r1", task_id: "task-1", outcome: "cancelled", reason: "The plan changed." },
  socket_report_submit: {
    request_id: "r1",
    task_id: "task-1",
    status: "done",
    report_path: "/home/user/report.md",
    summary: "Done",
    checks: [{ check: "npm test", passed: true }],
  },
};

export const validOutputs: Record<string, unknown> = {
  socket_status: {
    socket_version: "0.0.0",
    host_version: null,
    compatible: true,
    caller_id: "agent-1",
    caller_scope: ["/home/user/socket"],
    connection_healthy: true,
  },
  socket_roster: { agents: [{ agent, observed_state: "idle", worktree_path: "/home/user/wt" }] },
  socket_role_resolve: { provider: "claude", model: "sonnet", value_source: "roles.toml" },
  socket_agent_read: { text: "line", observed_state: "working", truncated: false, instance_id: "inst-1", instance_source: "expected" },
  socket_task_dispatch: {
    task_id: "task-1",
    message_id: "msg-1",
    delivery_state: "submitted",
    task_state: "starting",
    instance_id: "inst-1",
    instance_source: "expected",
  },
  socket_message_send: { message_id: "msg-1", route: "owner->worker", delivery_state: "submitted", instance_id: "inst-1", instance_source: "expected" },
  socket_operation_get: {
    state: "uncertain",
    steps: [{ step: "submit", state: "submitted" }],
    unresolved: ["delivery unknown"],
  },
  socket_events_read: {
    events: [
      {
        sequence: 1,
        kind: "report_received",
        owner_id: "agent-0",
        occurred_at: now,
        summary: "Report arrived",
      },
    ],
    next_cursor: 1,
  },
  socket_report_submit: { report_id: "rep-1", task_state: "review", owner_event_sequence: 2, report_format: "herdr-worker" },
  socket_task_close: { task_id: "task-1", task_state: "stopped", stop_message_id: "msg-1", delivery_state: "activity_seen" },
};
