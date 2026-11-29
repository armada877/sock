import type { DatabaseSync } from "node:sqlite";
import type { CheckResult, ReportFormat, TaskReportStatus } from "../contracts/index.ts";

export type ReportRecord = {
  report_id: string;
  task_id: string;
  status: TaskReportStatus;
  path: string;
  summary: string;
  checks: CheckResult[];
  report_format: ReportFormat;
};

export type ReportStore = {
  insert(report: ReportRecord, at: Date): void;
  listFor(taskId: string): ReportRecord[];
};

type Row = Omit<ReportRecord, "checks"> & { checks_json: string };

export function createReportStore(db: DatabaseSync): ReportStore {
  const insert = db.prepare(
    "INSERT INTO reports (report_id, task_id, status, path, summary, checks_json, report_format, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const select = db.prepare("SELECT * FROM reports WHERE task_id = ? ORDER BY rowid");
  return {
    insert(report, at) {
      insert.run(report.report_id, report.task_id, report.status, report.path, report.summary, JSON.stringify(report.checks), report.report_format, at.toISOString());
    },
    listFor: (taskId) =>
      (select.all(taskId) as Row[]).map(({ checks_json, ...rest }) => ({ ...rest, checks: JSON.parse(checks_json) as CheckResult[] })),
  };
}
