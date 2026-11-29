import type { z } from "zod";

const MAX_LENGTH = 500;

type Issue = z.core.$ZodIssue;

function describe(issue: Issue): string {
  const path = issue.path.length === 0 ? "input" : issue.path.join(".");
  const allowed = issue.code === "invalid_value" ? ` (allowed: ${issue.values.map(String).join(", ")})` : "";
  return `${path}: ${issue.message}${allowed}`;
}

export function describeInputIssues(issues: readonly Issue[]): string {
  return issues.map(describe).join("\n").slice(0, MAX_LENGTH);
}
