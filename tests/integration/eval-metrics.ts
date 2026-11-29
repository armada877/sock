import { existsSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { claudeTokenUse, parseFilteredLines } from "./eval-claude-tokens.ts";
import { isTaskId, tasks } from "./eval-tasks.ts";
import {
  claudeTurns,
  closeCounts,
  closedDoneFailedChecks,
  closesBeforeReport,
  countBy,
  instanceSourceCounts,
  nativeToolCalls,
  ownerEventCounts,
  piTokenUse,
  sumTokenUse,
  type AgentTokens,
  reportFormatCounts,
  parseCallLines,
  parseRefusedLines,
  parseStatusLog,
  piTurns,
  sumCounts,
  sumMs,
  taskStateCounts,
  taskStatesPass,
  toolCallShapes,
  type SessionEntry,
  type Turn,
} from "./eval-measures.ts";

const { values } = parseArgs({
  options: {
    task: { type: "string", default: "T1" },
    arm: { type: "string" },
    run: { type: "string" },
    db: { type: "string" },
    "controller-log": { type: "string" },
    sandbox: { type: "string" },
    "socket-commit": { type: "string", default: "" },
    "start-ms": { type: "string" },
    "seen-seconds": { type: "string" },
    "timed-out": { type: "boolean", default: false },
    blocked: { type: "string", default: "" },
    "status-log": { type: "string" },
    "claude-agent": { type: "string", multiple: true, default: [] },
    "pi-agent": { type: "string", multiple: true, default: [] },
    "owner-calls-file": { type: "string" },
    "claude-tokens": { type: "string", multiple: true, default: [] },
  },
});

if (values.task === undefined || !isTaskId(values.task)) {
  console.error("The task must be one of T1 to T5.");
  process.exit(2);
}
const task = tasks[values.task];
const db = new DatabaseSync(values.db!, { readOnly: true });
const startMs = Number(values["start-ms"]);
const controllerLogText = existsSync(values["controller-log"]!) ? readFileSync(values["controller-log"]!, "utf8") : null;
const controllerLog = controllerLogText ?? "";

const reportTimes = (db.prepare("SELECT at FROM events WHERE kind = 'report_received' ORDER BY seq").all() as { at: string }[]).map((row) => Date.parse(row.at));
const taskStates = (db.prepare("SELECT state FROM tasks").all() as { state: string }[]).map((row) => row.state);
const journalResults = (db.prepare("SELECT result_json FROM operations WHERE result_json IS NOT NULL").all() as { result_json: string }[]).map(
  (row) => JSON.parse(row.result_json) as { status: string; error: { code: string } | null },
);
const journalCodes = journalResults.filter((result) => result.status !== "ok" && result.error !== null).map((result) => result.error!.code);
const refused = parseRefusedLines(controllerLog);
const calls = parseCallLines(controllerLog);
const failureCodes = countBy([...journalCodes, ...refused.map((line) => line.code)]);

const seenSeconds = values["seen-seconds"] === undefined || values["seen-seconds"] === "" ? null : Number(values["seen-seconds"]);

function readJsonl(path: string): SessionEntry[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as SessionEntry];
      } catch {
        return [];
      }
    });
}

function sessionFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile());
}

const claudeAgents = values["claude-agent"];
const statusSamples = values["status-log"] !== undefined && existsSync(values["status-log"]) ? parseStatusLog(readFileSync(values["status-log"], "utf8")) : [];
const turns: Turn[] = [
  ...claudeTurns(statusSamples).filter((turn) => claudeAgents.includes(turn.agent)),
  ...values["pi-agent"].flatMap((pair) => {
    const [agent, directory] = pair.split("=") as [string, string];
    return sessionFiles(join(directory, "sessions")).flatMap((path) => piTurns(agent, readJsonl(path)));
  }),
];

const OWNER_AGENT = "ev-orch";
const ownerPi = values["pi-agent"].find((pair) => pair.split("=")[0] === OWNER_AGENT);
const ownerNative =
  ownerPi === undefined
    ? { owner_native_tool_calls: null, owner_native_source: "profile" }
    : {
        owner_native_tool_calls: sumCounts(sessionFiles(join(ownerPi.split("=")[1]!, "sessions")).map((path) => nativeToolCalls(readJsonl(path)))),
        owner_native_source: "session",
      };

if (ownerPi !== undefined && values["owner-calls-file"] !== undefined) {
  const lines = sessionFiles(join(ownerPi.split("=")[1]!, "sessions")).flatMap((path) => toolCallShapes(readJsonl(path)).map((line) => JSON.stringify(line)));
  writeFileSync(values["owner-calls-file"], lines.map((line) => `${line}\n`).join(""));
}

const roleOf = (agent: string): string => (agent === OWNER_AGENT ? "owner" : "worker");
const tokens: Record<string, AgentTokens> = Object.fromEntries(
  values["pi-agent"].map((pair) => {
    const [agent, directory] = pair.split("=") as [string, string];
    const use = sumTokenUse(sessionFiles(join(directory, "sessions")).map((path) => piTokenUse(readJsonl(path) as Parameters<typeof piTokenUse>[0])));
    return [agent, { role: roleOf(agent), ...use, source: "pi session usage" }];
  }),
);

for (const pair of values["claude-tokens"]) {
  const [agent, path] = pair.split("=") as [string, string];
  if (!existsSync(path)) continue;
  const lines = parseFilteredLines(readFileSync(path, "utf8"));
  if (lines.length === 0) continue;
  tokens[agent] = { role: roleOf(agent), ...claudeTokenUse(lines), source: "otel-prometheus" };
}

const agentNames = [...new Set([...claudeAgents, ...values["pi-agent"].map((pair) => pair.split("=")[0]!)])];
const perAgent = Object.fromEntries(
  agentNames.map((agent) => {
    const agentTurns = turns.filter((turn) => turn.agent === agent);
    const agentCalls = calls.filter((call) => call.caller === agent);
    return [agent, { turns: agentTurns.length, turn_ms: sumMs(agentTurns), call_ms: sumMs(agentCalls), calls: agentCalls.length }];
  }),
);

const fileCheckReasons = task.check(values.sandbox!);
const reasons: string[] = [...fileCheckReasons];
if (reportTimes.length < task.workers.length) reasons.push(`report_received ${reportTimes.length} of ${task.workers.length}`);
if (!taskStatesPass(taskStates, task.workers.length)) reasons.push(`task states ${taskStates.join(",") || "none"}`);
if (seenSeconds === null) reasons.push("REPORT_EVENT_SEEN not seen");
const dispatchCalls = calls.filter((call) => call.tool === "socket_task_dispatch");
const firstAccepted = dispatchCalls.findIndex((call) => call.status === "ok");
const firstChanged = dispatchCalls.findIndex((call) => call.code === "instance_changed");
if (task.id === "T4" && (firstChanged < 0 || firstAccepted < firstChanged)) reasons.push("no instance_changed refusal before the accepted dispatch");
const acceptedAt = calls.findIndex((call) => call.tool === "socket_task_dispatch" && call.status === "ok");
if (values["timed-out"]) reasons.push("timed out");
const invalid = values.blocked !== "";
if (invalid) reasons.push(`invalid: ${values.blocked} blocked by permission`);

const lastReport = reportTimes.length === 0 ? null : Math.max(...reportTimes);

console.log(
  JSON.stringify({
    task: task.id,
    arm: values.arm,
    socket_commit: values["socket-commit"],
    run: Number(values.run),
    pass: reasons.length === 0,
    reasons,
    invalid,
    blocked_agent: invalid ? values.blocked : null,
    report_received: reportTimes.length,
    task_states: taskStates,
    task_state_counts: taskStateCounts(taskStates),
    close_counts: closeCounts(db),
    closed_done_failed_checks: closedDoneFailedChecks(closeCounts(db).done, fileCheckReasons),
    closes_before_report: closesBeforeReport(db),
    orch_seen: seenSeconds !== null,
    failure_codes: failureCodes,
    instance_changed: failureCodes.instance_changed ?? 0,
    instance_source: instanceSourceCounts(db),
    report_format: reportFormatCounts(db),
    report_status_mismatch: failureCodes.report_status_mismatch ?? 0,
    worker_must_report: failureCodes.worker_must_report ?? 0,
    failed_tool_calls: Object.values(failureCodes).reduce((total, n) => total + n, 0),
    refused_calls: refused.length,
    calls_before_accepted_dispatch: acceptedAt < 0 ? null : acceptedAt,
    seconds_to_report: lastReport === null ? null : Math.round((lastReport - startMs) / 100) / 10,
    seconds_to_seen: seenSeconds,
    timed_out: values["timed-out"],
    tool_ms: sumMs(calls),
    tool_calls: calls.length,
    turn_ms: sumMs(turns),
    turn_count: turns.length,
    ...ownerNative,
    owner_events: ownerEventCounts(controllerLogText),
    tokens,
    agents: perAgent,
    calls: calls.map((call) => ({ tool: call.tool, caller: call.caller, status: call.status, code: call.code, ms: call.ms })),
  }),
);
