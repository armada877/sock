import { readFileSync } from "node:fs";
import type { TaskFields } from "../contracts/index.ts";

const template = readFileSync(new URL("../../templates/tasks/v2.txt", import.meta.url), "utf8");

const lines = (items: string[]) => (items.length === 0 ? "- none" : items.map((item) => `- ${item}`).join("\n"));

export const renderTaskPrompt = (input: {
  taskId: string;
  ownerName: string;
  fields: TaskFields;
  planPath: string | null;
  reportPath: string;
}): string => {
  const values: Record<string, string> = {
    task_id: input.taskId,
    owner_name: input.ownerName,
    goal: input.fields.goal,
    role: input.fields.role,
    plan_line: input.planPath ?? "none. The goal above is your task.",
    report_path: input.reportPath,
    scope: lines(input.fields.scope),
    allowed_writes: lines(input.fields.allowed_writes),
    constraints: lines(input.fields.constraints),
    required_checks: lines(input.fields.required_checks),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? "").trimEnd();
};
