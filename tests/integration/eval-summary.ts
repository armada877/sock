import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OWNER_WRITE_TOOLS, sumFailureCode, sumOwnerEvents, tokensForRole, tokensPerFinishedTask, type OwnerEventCounts, type AgentTokens, sumInstanceFields, sumReportFormats, derivedClosedDoneFailedChecks, sumTaskStates, type CloseCounts, type TaskStateCounts, type InstanceSourceCounts, type ReportFormatCounts } from "./eval-measures.ts";

type Row = {
  task?: string;
  arm: string;
  socket_commit?: string;
  run: number;
  pass: boolean;
  reasons?: string[];
  local_models?: "on" | "off";
  invalid?: boolean;
  failed_tool_calls: number;
  instance_changed?: number;
  instance_source?: InstanceSourceCounts;
  report_format?: ReportFormatCounts;
  task_state_counts?: TaskStateCounts;
  close_counts?: CloseCounts;
  closed_done_failed_checks?: number;
  closes_before_report?: number;
  calls_before_accepted_dispatch?: number | null;
  failure_codes?: Record<string, number>;
  seconds_to_report: number | null;
  seconds_to_seen: number | null;
  tool_ms?: number;
  turn_ms?: number;
  owner_native_tool_calls?: Record<string, number> | null;
  agents?: Record<string, { turn_ms: number; call_ms: number }>;
  owner_events?: OwnerEventCounts | null;
  tokens?: Record<string, AgentTokens>;
};

const DEFAULT_FILE = join(homedir(), ".local", "state", "herdr-orchestrator", "socket", "eval-v2", "metrics.jsonl");
const file = process.argv[2] ?? DEFAULT_FILE;

const rows = readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Row)
  .map((row) => ({ ...row, task: row.task ?? "T1" }));

const mean = (numbers: number[]): string =>
  numbers.length === 0 ? "-" : (numbers.reduce((sum, value) => sum + value, 0) / numbers.length).toFixed(1);

const present = (values: (number | null | undefined)[]): number[] => values.filter((value): value is number => value !== null && value !== undefined);
const seconds = (values: (number | undefined)[]): string => mean(present(values).map((ms) => ms / 1000));

const isClaudeAgent = (arm: string, agent: string): boolean => arm === "A" || (arm === "C" && agent === "ev-orch");

function modelMs(row: Row): number | null {
  if (row.agents === undefined) return null;
  return Object.entries(row.agents).reduce(
    (total, [agent, measure]) => total + (isClaudeAgent(row.arm, agent) ? Math.max(0, measure.turn_ms - measure.call_ms) : measure.turn_ms),
    0,
  );
}

const nativeTotal = (row: Row): number | null =>
  row.owner_native_tool_calls ? Object.values(row.owner_native_tool_calls).reduce((sum, n) => sum + n, 0) : null;
const writeTotal = (row: Row): number | null =>
  row.owner_native_tool_calls ? OWNER_WRITE_TOOLS.reduce((sum, tool) => sum + (row.owner_native_tool_calls![tool] ?? 0), 0) : null;

function markdown(header: string[], lines: string[][]): string {
  return [header, header.map(() => "---"), ...lines].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

const header = ["task", "arm", "runs", "invalid", "pass (valid runs)", "failed calls (mean)", "tasks review", "tasks complete", "tasks other", "close done", "close cancelled", "closed_done_failed_checks", "closes_before_report", "report_format herdr-worker", "report_format other", "report_status_mismatch (sum)", "worker_must_report (sum)", "instance_changed (sum)", "expected", "pinned", "calls before dispatch (mean)", "owner native calls (mean)", "owner write calls (mean)", "s to report", "s to seen", "tool s", "turn s", "model s", "owner events via turn", "owner events via fallback", "owner events dropped stale", "max gap ms", "tokens owner (mean)", "tokens worker (mean)", "tokens all (mean)", "tokens per finished task"];
const keys = [...new Set(rows.map((row) => `${row.task}|${row.arm}`))].sort();
const lines = keys.map((key) => {
  const [task, arm] = key.split("|") as [string, string];
  const group = rows.filter((row) => row.task === task && row.arm === arm);
  const valid = group.filter((row) => !row.invalid);
  const net = present(valid.map(modelMs));
  const instance = sumInstanceFields(valid);
  const formats = sumReportFormats(valid);
  const states = sumTaskStates(valid);
  const events = sumOwnerEvents(valid);
  return [
    task,
    arm,
    String(group.length),
    String(group.length - valid.length),
    `${valid.filter((row) => row.pass).length}/${valid.length}`,
    mean(valid.map((row) => row.failed_tool_calls)),
    String(states.review),
    String(states.complete),
    String(states.other),
    String(states.close_done),
    String(states.close_cancelled),
    String(valid.reduce((total, row) => total + (row.closed_done_failed_checks ?? derivedClosedDoneFailedChecks(row)), 0)),
    valid.some((row) => row.closes_before_report === undefined) ? "n/a" : String(valid.reduce((total, row) => total + (row.closes_before_report ?? 0), 0)),
    String(formats.herdr_worker),
    String(formats.other),
    String(sumFailureCode(valid, "report_status_mismatch")),
    String(sumFailureCode(valid, "worker_must_report")),
    String(instance.instance_changed),
    String(instance.expected),
    String(instance.pinned),
    mean(present(valid.map((row) => row.calls_before_accepted_dispatch))),
    mean(present(valid.map(nativeTotal))),
    mean(present(valid.map(writeTotal))),
    mean(present(valid.map((row) => row.seconds_to_report))),
    mean(present(valid.map((row) => row.seconds_to_seen))),
    seconds(valid.map((row) => row.tool_ms)),
    seconds(valid.map((row) => row.turn_ms)),
    net.length === 0 ? "-" : mean(net.map((ms) => ms / 1000)),
    events.via_turn,
    events.via_fallback,
    events.dropped_stale,
    events.gaps_ms_max,
    tokensForRole(valid, "owner"),
    tokensForRole(valid, "worker"),
    tokensForRole(valid, null),
    tokensPerFinishedTask(valid),
  ];
});

const codeTotals = new Map<string, Map<string, number>>();
for (const row of rows) {
  for (const [code, count] of Object.entries(row.failure_codes ?? {})) {
    const byArm = codeTotals.get(code) ?? new Map<string, number>();
    byArm.set(row.arm, (byArm.get(row.arm) ?? 0) + count);
    codeTotals.set(code, byArm);
  }
}
const arms = [...new Set(rows.map((row) => row.arm))].sort();
const codeLines = [...codeTotals.keys()].sort().map((code) => [code, ...arms.map((arm) => String(codeTotals.get(code)?.get(arm) ?? 0))]);

const failed = rows.filter((row) => !row.pass && !row.invalid).map((row) => `- ${row.task} arm ${row.arm} run ${row.run}: ${(row.reasons ?? []).join("; ") || "no reason recorded"}`);

const commits = [...new Set(rows.map((row) => row.socket_commit).filter((commit): commit is string => commit !== undefined && commit !== ""))].sort();
console.log(`Socket commits: ${commits.length === 0 ? "none recorded" : commits.join(", ")}`);
if (rows.some((row) => row.local_models === "off")) {
  console.log(`local models: off (SANDBOX_NO_LOCAL_MODELS=1) in ${rows.filter((row) => row.local_models === "off").length} of ${rows.length} runs. Those runs are not a pass for the filter path, pi, or arms B and C.`);
}
console.log("");
console.log(markdown(header, lines));
console.log("");
console.log(markdown(["failure code", ...arms], codeLines));
console.log("");
const invalidRuns = rows.filter((row) => row.invalid).map((row) => `- ${row.task} arm ${row.arm} run ${row.run}: ${(row.reasons ?? []).join("; ")}`);
console.log(failed.length === 0 ? "No failed runs." : ["Failed runs:", ...failed].join("\n"));
console.log("");
console.log(invalidRuns.length === 0 ? "No invalid runs." : ["Invalid runs (blocked by permission, not model failures):", ...invalidRuns].join("\n"));
