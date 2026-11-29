import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createOperations } from "../../src/operations/operations.ts";
import { makeSocketReportSubmit } from "../../src/tools/socket-report-submit.ts";
import type { AgentRecord } from "../../src/contracts/index.ts";
import { agentFor, tempDirectory } from "../controller-ops/helpers.ts";
import { build, taskInput, worker, orch } from "../dispatch/support.ts";

export const reportInput = (taskId: string, path: string, overrides: Record<string, unknown> = {}) => ({
  request_id: "rep1",
  task_id: taskId,
  status: "done",
  report_path: path,
  summary: "All done.",
  checks: [{ check: "npm test", passed: true }],
  ...overrides,
});

export async function buildDispatched(ctx: TestContext) {
  const t = build();
  const root = tempDirectory(ctx, "socket-report-");
  mkdirSync(join(root, "scope"));
  const scopeRoot = join(root, "scope");
  const record: AgentRecord = { ...worker, scope: [scopeRoot] };
  t.store.db.prepare("UPDATE agents SET record_json = ? WHERE agent_id = ?").run(JSON.stringify(record), record.agent_id);
  t.dedicate(record);
  const reportPath = join(scopeRoot, "report.md");
  const dispatched = await t.dispatch(
    taskInput({ report_path: reportPath, plan_path: undefined, task: { ...taskInput().task, scope: [scopeRoot], allowed_writes: [scopeRoot] } }) as never,
    t.context(orch),
  );
  const taskId = dispatched.data?.task_id as string;
  let counter = 100;
  const submit = makeSocketReportSubmit({
    tasks: t.store.tasks,
    messages: t.store.messages,
    reports: t.store.reports,
    events: t.store.events,
    newId: () => `r${++counter}`,
  });
  return {
    ...t,
    root,
    scopeRoot,
    reportPath,
    taskId,
    worker: record,
    stranger: agentFor("stranger", "t9", { scope: [scopeRoot] }),
    submit,
    writeReport: (content: string | Buffer = "# report\n", path = reportPath) => writeFileSync(path, content),
    execute: (caller: AgentRecord, input: ReturnType<typeof reportInput>) =>
      createOperations(t.store.db, t.context(orch).now).execute({
        caller,
        tool: "socket_report_submit",
        requestId: input.request_id,
        input,
        run: (context) => submit(input as never, context),
      }),
  };
}
