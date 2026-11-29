import assert from "node:assert/strict";
import { test } from "node:test";
import { toolSchemas } from "../../src/contracts/index.ts";
import { trustedName } from "../../src/controller/input-shape.ts";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../../src/store/database.ts";
import { openStore } from "../../src/store/index.ts";
import { tempDirectory } from "../controller-ops/helpers.ts";
import {
  claudeTurns, countBy, instanceSourceCounts, nativeToolCalls, parseCallLines, parseRefusedLines, parseStatusLog, piTurns, closeCounts, closedDoneFailedChecks, closesBeforeReport, derivedClosedDoneFailedChecks, reportFormatCounts, taskStateCounts, taskStatesPass, sumFailureCode, sumInstanceFields, sumReportFormats, toolCallShapes, ownerEventCounts, piTokenUse, sumOwnerEvents, tokensForRole, tokensPerFinishedTask, NOT_RECORDED,
} from "../integration/eval-measures.ts";

test("call lines parse and refused lines stay apart", () => {
  const text = [
    "12:00:00Z call tool=socket_roster caller=ev-orch status=ok code=- ms=12",
    "call tool=socket_task_dispatch caller=ev-orch status=failed code=instance_changed ms=40",
    "refused tool=socket_task_dispatch code=invalid_input caller=ev-orch",
  ].join("\n");
  assert.deepEqual(parseCallLines(text), [
    { tool: "socket_roster", caller: "ev-orch", status: "ok", code: null, ms: 12 },
    { tool: "socket_task_dispatch", caller: "ev-orch", status: "failed", code: "instance_changed", ms: 40 },
  ]);
  assert.deepEqual(parseRefusedLines(text), [{ tool: "socket_task_dispatch", code: "invalid_input", caller: "ev-orch" }]);
});

test("a Claude turn runs from working to idle or done", () => {
  const samples = parseStatusLog(["1000 a idle", "2000 a working", "2000 b working", "5000 a idle", "6000 b done", "7000 a working", "8000 a working", "9000 a done"].join("\n"));
  assert.deepEqual(claudeTurns(samples), [
    { agent: "a", ms: 3000 },
    { agent: "b", ms: 4000 },
    { agent: "a", ms: 2000 },
  ]);
});

test("a pi turn runs from the record before an assistant record to that record", () => {
  const entries = [
    { type: "session", timestamp: "2026-10-26T10:00:00.000Z" },
    { type: "message", timestamp: "2026-10-26T10:00:01.000Z", message: { role: "user" } },
    { type: "message", timestamp: "2026-10-26T10:00:04.500Z", message: { role: "assistant" } },
    { type: "message", timestamp: "2026-10-26T10:00:05.000Z", message: { role: "toolResult" } },
    { type: "message", timestamp: "2026-10-26T10:00:07.000Z", message: { role: "assistant" } },
  ];
  assert.deepEqual(piTurns("p", entries), [
    { agent: "p", ms: 3500 },
    { agent: "p", ms: 2000 },
  ]);
});

test("failure codes are counted", () => {
  assert.deepEqual(countBy(["invalid_input", "instance_changed", "invalid_input"]), { invalid_input: 2, instance_changed: 1 });
});

test("native tool calls are counted and MCP calls are not", () => {
  const call = (name: string) => ({ type: "toolCall", name });
  const entries = [
    { type: "message", message: { role: "assistant", content: [call("read"), call("read"), call("grep")] } },
    { type: "message", message: { role: "assistant", content: [call("mcp__socket__socket_roster"), call("bash"), { type: "text" }] } },
    { type: "message", message: { role: "toolResult", content: [call("edit")] } },
    { type: "session" },
  ];
  assert.deepEqual(nativeToolCalls(entries), { read: 2, bash: 1, edit: 0, write: 0, grep: 1, find: 0, ls: 0 });
});

test("lines with a shape field still parse", () => {
  const text = [
    "call tool=socket_events_read caller=ev-orch status=failed code=owner_not_permitted ms=7 shape=owner_id:string,request_id:string",
    "refused tool=socket_task_dispatch code=invalid_input caller=ev-orch shape=goal:number,?:null,+3",
  ].join("\n");
  assert.deepEqual(parseCallLines(text), [{ tool: "socket_events_read", caller: "ev-orch", status: "failed", code: "owner_not_permitted", ms: 7 }]);
  assert.deepEqual(parseRefusedLines(text), [{ tool: "socket_task_dispatch", code: "invalid_input", caller: "ev-orch" }]);
});

const call = (name: string, args: unknown) => ({ type: "toolCall", id: "call_SECRETID", name, arguments: args });
const fixtureEntries = [
  { type: "session", cwd: "/home/secret/path" },
  {
    type: "message",
    timestamp: "2026-10-26T10:00:01.000Z",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "secret text" },
        call("mcp__socket__socket_task_dispatch", { goal: "secret goal", path: "/home/secret/path", agent_id: "agent-SECRETID", request_id: "r1" }),
        call("read", { path: "/home/secret/file" }),
      ],
    },
  },
  { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "secret result" }, call("bash", { command: "secret" })] } },
  { type: "message", message: { role: "assistant", content: [call("bad\nname=1", { x: 1 })] } },
];

test("tool call shapes keep names and shapes in order", () => {
  assert.deepEqual(toolCallShapes(fixtureEntries), [
    { tool: "mcp__socket__socket_task_dispatch", shape: "agent_id:string,goal:string,path:string,request_id:string" },
    { tool: "read", shape: "path:string" },
    { tool: "?", shape: "x:number" },
  ]);
});

test("tool call shapes hold no string, path, ID, or result value", () => {
  const output = JSON.stringify(toolCallShapes(fixtureEntries));
  for (const secret of ["secret", "SECRETID", "/home", "call_"]) assert.ok(!output.includes(secret), secret);
});

test("a text block and a tool result block give no output line", () => {
  const entries = [
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "hello" }] } },
    { type: "message", message: { role: "toolResult", content: [call("read", {})] } },
  ];
  assert.deepEqual(toolCallShapes(entries), []);
});

test("every Socket tool name with the mcp__socket__ prefix is a trusted name", () => {
  for (const name of Object.keys(toolSchemas)) {
    const prefixed = `mcp__socket__${name}`;
    assert.equal(trustedName(prefixed), prefixed);
  }
});

test("a hostile tool name gives a question mark", () => {
  for (const name of ["a\nb", "a=b", "x".repeat(200), "has space"]) assert.equal(trustedName(name), "?");
});

test("instance sources are counted from the tasks table", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const insert = db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, instance_source, fields_json, report_path, state, created_at, updated_at) VALUES (?, 'o', 't', 'i', ?, '{}', '/r', 'queued', 'x', 'x')",
  );
  insert.run("a", "pinned");
  insert.run("b", "pinned");
  insert.run("c", "expected");
  assert.deepEqual(instanceSourceCounts(db), { expected: 1, pinned: 2 });
});

test("instance fields are summed over runs and missing fields count as zero", () => {
  assert.deepEqual(
    sumInstanceFields([{ instance_changed: 2, instance_source: { expected: 1, pinned: 0 } }, { instance_changed: 1, instance_source: { expected: 0, pinned: 3 } }, {}]),
    { instance_changed: 3, expected: 1, pinned: 3 },
  );
});

test("the metrics line carries instance_changed and instance_source", (t) => {
  const directory = tempDirectory(t, "socket-metrics-");
  const dbPath = join(directory, "run.db");
  const store = openStore(dbPath);
  store.db.exec(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, instance_source, fields_json, report_path, state, created_at, updated_at) VALUES ('t1', 'o', 't', 'i', 'pinned', '{}', '/r', 'review', 'x', 'x')",
  );
  store.close();
  const log = join(directory, "controller.log");
  writeFileSync(log, "refused tool=socket_task_dispatch code=instance_changed caller=ev-orch\n");
  const run = spawnSync(
    process.execPath,
    ["tests/integration/eval-metrics.ts", "--task", "T2", "--arm", "B", "--run", "1", "--db", dbPath, "--controller-log", log, "--sandbox", directory, "--start-ms", "0"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  const line = JSON.parse(run.stdout);
  assert.equal(line.instance_changed, 1);
  assert.deepEqual(line.instance_source, { expected: 0, pinned: 1 });
});

test("the summary shows the instance columns by task and arm", (t) => {
  const directory = tempDirectory(t, "socket-summary-");
  const file = join(directory, "metrics.jsonl");
  const row = (run: number, changed: number, pinned: number) =>
    JSON.stringify({ task: "T4", arm: "B", run, pass: true, failed_tool_calls: 0, seconds_to_report: 1, seconds_to_seen: 1, instance_changed: changed, instance_source: { expected: 1 - pinned, pinned } });
  writeFileSync(file, [row(1, 1, 0), row(2, 2, 1)].join("\n") + "\n");
  const run = spawnSync(process.execPath, ["tests/integration/eval-summary.ts", file], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const [header, , line] = run.stdout.split("\n").filter((text) => text.startsWith("|"));
  const cells = (text: string) => text.split("|").map((cell) => cell.trim()).slice(1, -1);
  const column = (name: string) => cells(line)[cells(header).indexOf(name)];
  assert.equal(column("instance_changed (sum)"), "3");
  assert.equal(column("expected"), "1");
  assert.equal(column("pinned"), "1");
});

test("report formats count from the reports table and sum over runs", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.deepEqual(reportFormatCounts(db), { herdr_worker: 0, other: 0 });
  db.prepare("INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES ('t', 'o', 'w', 'i', '{}', '/r', 'review', 'x', 'x')").run();
  const insert = db.prepare("INSERT INTO reports (report_id, task_id, status, path, summary, checks_json, report_format, at) VALUES (?, 't', 'done', '/r', 's', '[]', ?, 'x')");
  insert.run("r1", "herdr-worker");
  insert.run("r2", "herdr-worker");
  insert.run("r3", "other");
  assert.deepEqual(reportFormatCounts(db), { herdr_worker: 2, other: 1 });
  assert.deepEqual(sumReportFormats([{ report_format: { herdr_worker: 2, other: 1 } }, { report_format: { herdr_worker: 1, other: 0 } }, {}]), { herdr_worker: 3, other: 1 });
});

test("a failure code sums over runs", () => {
  const rows: { failure_codes?: Record<string, number> }[] = [{ failure_codes: { report_status_mismatch: 2 } }, { failure_codes: { worker_must_report: 1 } }, {}];
  assert.equal(sumFailureCode(rows, "report_status_mismatch"), 2);
  assert.equal(sumFailureCode(rows, "worker_must_report"), 1);
  assert.equal(sumFailureCode(rows, "instance_changed"), 0);
});

test("the pass check accepts review and complete and refuses stopped or failed", () => {
  assert.equal(taskStatesPass(["review"], 1), true);
  assert.equal(taskStatesPass(["complete"], 1), true);
  assert.equal(taskStatesPass(["review", "complete"], 2), true);
  assert.equal(taskStatesPass(["stopped"], 1), false);
  assert.equal(taskStatesPass(["failed"], 1), false);
  assert.equal(taskStatesPass(["review"], 2), false);
  assert.equal(taskStatesPass([], 1), false);
  assert.deepEqual(taskStateCounts(["review", "complete", "stopped", "failed"]), { review: 1, complete: 1, other: 2 });
});

test("close counts come from closed task rows and read no reason text", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const insert = db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, close_reason, created_at, updated_at) VALUES (?, 'o', 't', 'i', '{}', '/r', ?, ?, 'x', 'x')",
  );
  insert.run("a", "complete", "r");
  insert.run("b", "complete", "r");
  insert.run("c", "stopped", "r");
  insert.run("d", "review", null);
  assert.deepEqual(closeCounts(db), { done: 2, cancelled: 1 });
});

test("closes_before_report counts closes with no report or a report after the close", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const task = db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, closed_at, created_at, updated_at) VALUES (?, 'o', 't', 'i', '{}', '/r', ?, ?, 'x', 'x')",
  );
  const report = db.prepare("INSERT INTO reports (report_id, task_id, status, path, summary, checks_json, report_format, at) VALUES (?, ?, 'done', '/r', 's', '[]', 'other', ?)");
  task.run("after-report", "complete", "2026-10-28T00:00:10.000Z");
  report.run("r1", "after-report", "2026-10-28T00:00:05.000Z");
  task.run("no-report", "complete", "2026-10-28T00:00:10.000Z");
  task.run("before-report", "complete", "2026-10-28T00:00:10.000Z");
  report.run("r2", "before-report", "2026-10-28T00:00:20.000Z");
  task.run("open", "review", null);
  assert.equal(closesBeforeReport(db), 2);
});

test("closed_done_failed_checks needs a done close and a failed file check", () => {
  assert.equal(closedDoneFailedChecks(1, ["file missing"]), 1);
  assert.equal(closedDoneFailedChecks(1, []), 0);
  assert.equal(closedDoneFailedChecks(0, ["file missing"]), 0);
  assert.equal(derivedClosedDoneFailedChecks({ pass: false, reasons: ["file missing"], close_counts: { done: 1, cancelled: 0 } }), 1);
  assert.equal(derivedClosedDoneFailedChecks({ pass: false, reasons: ["task states stopped"], close_counts: { done: 1, cancelled: 0 } }), 0);
  assert.equal(derivedClosedDoneFailedChecks({ pass: true, reasons: [], close_counts: { done: 1, cancelled: 0 } }), 0);
});

test("owner event lines are counted and a missing log gives null", () => {
  const text = [
    "hc owner event via=turn agent=a turn=1 gap_ms=40",
    "12:00:00Z hc owner event via=fallback agent=b turn=none gap_ms=2000",
    "hc owner event via=turn agent=a turn=2 gap_ms=90",
    "hc owner event dropped=stale agent=a turn=2 sent=2",
    "call tool=socket_roster caller=a status=ok code=- ms=1",
  ].join("\n");
  assert.deepEqual(ownerEventCounts(text), { via_turn: 2, via_fallback: 1, dropped_stale: 1, gaps_ms_max: 2000 });
  assert.deepEqual(ownerEventCounts(""), { via_turn: 0, via_fallback: 0, dropped_stale: 0, gaps_ms_max: 0 });
  assert.equal(ownerEventCounts(null), null);
});

test("a missing owner event record shows not recorded and not 0", () => {
  assert.equal(sumOwnerEvents([{ owner_events: null }, {}]).via_turn, NOT_RECORDED);
  const sums = sumOwnerEvents([{ owner_events: null }, { owner_events: { via_turn: 2, via_fallback: 0, dropped_stale: 1, gaps_ms_max: 7 } }]);
  assert.deepEqual(sums, { via_turn: "2", via_fallback: "0", dropped_stale: "1", gaps_ms_max: "7" });
});

test("pi token use sums usage numbers and never carries message text", () => {
  const entries = [
    { type: "session" },
    { type: "message", message: { role: "user", content: "SECRET-USER-TEXT", usage: { input: 999 } } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "SECRET-REPLY" }], usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 3 } } },
    { type: "message", message: { role: "assistant", content: "x", usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } },
    { type: "usage", kind: "cache_warm", usage: { input: 0, output: 0, cacheRead: 50, cacheWrite: 0 } },
    { type: "compaction", summary: "SECRET-SUMMARY", usage: { input: 4, output: 1 } },
    { type: "custom", usage: { input: 777 } },
  ];
  const use = piTokenUse(entries);
  assert.deepEqual(use, { input: 15, output: 8, cache_read: 150, cache_write: 3 });
  assert.equal(JSON.stringify(use).includes("SECRET"), false);
});

test("tokens per role and per finished task say not recorded when an agent has no record", () => {
  const entry = (role: string, n: number) => ({ role, input: n, output: n, cache_read: 0, cache_write: 0, source: "pi session usage" });
  const full = {
    agents: { "ev-orch": {}, w1: {} },
    tokens: { "ev-orch": entry("owner", 10), w1: entry("worker", 5) },
    task_state_counts: { review: 1, complete: 0, other: 0 },
  };
  const partial = { agents: { "ev-orch": {}, w1: {} }, tokens: { w1: entry("worker", 5) }, task_state_counts: { review: 1, complete: 0, other: 0 } };
  assert.equal(tokensForRole([full], "owner"), "20");
  assert.equal(tokensForRole([full], "worker"), "10");
  assert.equal(tokensForRole([full], null), "30");
  assert.equal(tokensPerFinishedTask([full]), "30");
  assert.equal(tokensForRole([partial], "owner"), NOT_RECORDED);
  assert.equal(tokensForRole([partial], "worker"), "10");
  assert.equal(tokensPerFinishedTask([partial]), NOT_RECORDED);
  assert.equal(tokensPerFinishedTask([full, partial]), NOT_RECORDED);
  assert.equal(tokensPerFinishedTask([{ agents: { a: {} } }]), NOT_RECORDED);
});
