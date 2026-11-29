import { makeSocketTaskClose } from "../../src/tools/socket-task-close.ts";
import { build, liveAgent, orch, taskInput } from "../dispatch/support.ts";

export const closeInput = (taskId: string, overrides: Record<string, unknown> = {}) => ({
  request_id: "c1",
  task_id: taskId,
  outcome: "cancelled",
  reason: "The plan changed.",
  ...overrides,
});

export async function buildDispatched(options: { busy?: boolean } = {}) {
  const t = build();
  t.dedicate();
  if (options.busy) t.fakes.live = liveAgent({ agent_status: "working" });
  const input = taskInput();
  const dispatched = await t.operations.execute({
    caller: orch,
    tool: "socket_task_dispatch",
    requestId: input.request_id,
    input,
    run: (context) => t.dispatch(input as never, context),
  });
  const taskId = (dispatched.data as { task_id: string }).task_id;
  let counter = 200;
  const deps = {
    directory: t.store.agents,
    tasks: t.store.tasks,
    messages: t.store.messages,
    events: t.store.events,
    delivery: t.delivery,
    operations: t.operations,
    newId: () => `c${++counter}`,
  };
  return { ...t, taskId, close: makeSocketTaskClose(deps), closeDeps: deps };
}
