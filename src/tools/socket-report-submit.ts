import { randomUUID } from "node:crypto";
import { realpathSync, statSync, readFileSync } from "node:fs";
import type { z } from "zod";
import type { ReportFormat, socketReportSubmitInput, socketReportSubmitOutput, TaskReportStatus, TaskState } from "../contracts/index.ts";
import { insideScope } from "../policy/scope.ts";
import type { EventStore } from "../store/events.ts";
import type { MessageStore } from "../store/messages.ts";
import type { ReportStore } from "../store/reports.ts";
import type { TaskStore } from "../store/tasks.ts";
import type { ToolHandler } from "./handler.ts";
import { observe, refuse, succeed } from "./result.ts";
import { CLOSED_MESSAGE, isClosed } from "./task-closed.ts";

type Input = z.infer<typeof socketReportSubmitInput>;
type Output = z.infer<typeof socketReportSubmitOutput>;

export const MAX_REPORT_BYTES = 256 * 1024;
export const REPORT_EVENT_KIND = "report_received";

export type ReportSubmitDeps = {
  tasks: TaskStore;
  messages: MessageStore;
  reports: ReportStore;
  events: EventStore;
  newId?: () => string;
};

const taskStateFor: Record<TaskReportStatus, TaskState> = {
  done: "review",
  "needs-input": "needs_user",
  failed: "failed",
  "in-progress": "running",
};

const realPathOf = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

const fileProblem = (path: string): { code: string; message: string } | undefined => {
  const stats = statSync(path);
  if (!stats.isFile()) return { code: "report_not_file", message: "The report path is not a regular file." };
  if (stats.size > MAX_REPORT_BYTES) return { code: "report_too_large", message: "The report is larger than 256 KiB." };
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch {
    return { code: "report_not_utf8", message: "The report is not valid UTF-8 text." };
  }
  return undefined;
};

const STATUS_LINE = /^status:\s*(\S+)\s*$/m;

const fileStatusOf = (path: string): string | undefined => STATUS_LINE.exec(readFileSync(path, "utf8"))?.[1];

export const makeSocketReportSubmit = (deps: ReportSubmitDeps): ToolHandler<Input, Output> =>
  async (input, context) => {
    const newId = deps.newId ?? randomUUID;
    const task = deps.tasks.get(input.task_id);
    if (task === undefined) return refuse(context, "failed", "task_not_found", "No task has this id.");
    if (isClosed(task)) return refuse(context, "conflict", "task_closed", CLOSED_MESSAGE);
    const { caller } = context;
    if (task.target_id !== caller.agent_id || task.instance_id !== caller.instance_id) {
      return refuse(context, "conflict", "not_task_target", "The caller is not the target instance of this task.");
    }
    const real = realPathOf(input.report_path);
    if (real === undefined) return refuse(context, "conflict", "report_not_found", "The report file does not exist.");
    if (real !== realPathOf(task.report_path)) {
      return refuse(context, "conflict", "report_path_mismatch", "The report path is not the path that the task named.");
    }
    if (!insideScope(real, caller.scope)) {
      return refuse(context, "conflict", "path_out_of_scope", "The report path is outside the caller scope.");
    }
    const problem = fileProblem(real);
    if (problem !== undefined) return refuse(context, "conflict", problem.code, problem.message);

    const fileStatus = fileStatusOf(real);
    if (fileStatus !== undefined && fileStatus !== input.status) {
      return refuse(
        context,
        "conflict",
        "report_status_mismatch",
        `The report file says status ${fileStatus}, but the call says ${input.status}. Make them the same and call again.`,
      );
    }
    const reportFormat: ReportFormat = fileStatus === undefined ? "other" : "herdr-worker";

    const reportId = `report-${newId()}`;
    const at = context.now();
    deps.reports.insert(
      { report_id: reportId, task_id: task.task_id, status: input.status, path: real, summary: input.summary, checks: input.checks, report_format: reportFormat },
      at,
    );
    const taskState = taskStateFor[input.status];
    deps.tasks.setState(task.task_id, taskState, at);
    const dispatched = deps.messages.dispatchFor(task.task_id);
    if (dispatched !== undefined) deps.messages.setState(dispatched.message_id, "report_received", at);
    const sequence = deps.events.append(
      REPORT_EVENT_KIND,
      task.owner_id,
      { task_id: task.task_id, report_id: reportId, status: input.status, summary: input.summary },
      at.toISOString(),
    );
    return succeed(context, { report_id: reportId, task_state: taskState, owner_event_sequence: sequence, report_format: reportFormat }, [
      observe(context, "socket journal"),
    ]);
  };
