import { z } from "zod";
import { absolutePath, boundedList, identifier, role, shortText, text } from "./primitives.ts";

export const taskState = z.enum([
  "queued",
  "starting",
  "needs_user",
  "running",
  "review",
  "complete",
  "failed",
  "uncertain",
  "stopping",
  "stopped",
]);
export type TaskState = z.infer<typeof taskState>;

export const taskFields = z.strictObject({
  goal: text.describe("What the worker must do."),
  role: role.describe("The role of the worker."),
  scope: boundedList(absolutePath).min(1).describe("The directory that the worker may work in."),
  allowed_writes: boundedList(absolutePath).describe("The paths inside scope that the worker may change."),
  constraints: boundedList(shortText).describe("The rules that the worker must follow."),
  required_checks: boundedList(shortText).describe("The checks that the worker must run."),
});
export type TaskFields = z.infer<typeof taskFields>;

export const taskReportStatus = z.enum(["done", "needs-input", "failed", "in-progress"]);
export type TaskReportStatus = z.infer<typeof taskReportStatus>;

export const checkResult = z.strictObject({
  check: shortText.describe("The name of the check."),
  passed: z.boolean().describe("True when the check passed."),
});
export type CheckResult = z.infer<typeof checkResult>;

export const taskId = identifier;
