import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { orch } from "../dispatch/support.ts";
import { buildDispatched, reportInput } from "./support.ts";

test("ok: the target submits a done report and the task moves to review", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.task_state, "review");
  assert.equal(t.store.tasks.get(t.taskId)?.state, "review");
  assert.equal(t.store.messages.dispatchFor(t.taskId)?.state, "report_received");
  const stored = t.store.reports.listFor(t.taskId);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].path, t.reportPath);
  assert.deepEqual(Object.keys(stored[0]).sort(), ["at", "checks", "path", "report_format", "report_id", "status", "summary", "task_id"]);
});

test("status: each report status maps to a task state", async (ctx) => {
  const expected = { done: "review", "needs-input": "needs_user", failed: "failed", "in-progress": "running" };
  for (const [status, state] of Object.entries(expected)) {
    const t = await buildDispatched(ctx);
    t.writeReport();
    const result = await t.submit(reportInput(t.taskId, t.reportPath, { status }) as never, t.context(t.worker));
    assert.equal(result.data?.task_state, state);
    assert.equal(t.store.tasks.get(t.taskId)?.state, state);
  }
});

test("owner event: the owner reads report_received with the task id", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  const events = t.store.events.readAfter(orch.agent_id, 0, 10);
  assert.equal(events.length, 1);
  assert.equal(events[0].seq, result.data?.owner_event_sequence);
  assert.equal(events[0].kind, "report_received");
  assert.equal(events[0].payload.task_id, t.taskId);
  assert.equal(events[0].payload.report_id, result.data?.report_id);
  assert.equal(events[0].payload.status, "done");
  assert.equal(events[0].payload.summary, "All done.");
  assert.equal(t.store.events.readAfter(t.worker.agent_id, 0, 10).length, 0);
});

test("wrong caller: another agent or another instance gets conflict", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const stranger = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.stranger));
  assert.equal(stranger.status, "conflict");
  assert.equal(stranger.error?.code, "not_task_target");
  const replaced = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context({ ...t.worker, instance_id: "inst-new" }));
  assert.equal(replaced.error?.code, "not_task_target");
  assert.equal(t.store.reports.listFor(t.taskId).length, 0);
  assert.equal(t.store.events.readAfter(orch.agent_id, 0, 10).length, 0);
});

test("unknown task: failed with task_not_found", async (ctx) => {
  const t = await buildDispatched(ctx);
  const result = await t.submit(reportInput("task-none", t.reportPath) as never, t.context(t.worker));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "task_not_found");
});

test("wrong path: a different file than the task named is refused", async (ctx) => {
  const t = await buildDispatched(ctx);
  const other = join(t.scopeRoot, "other.md");
  t.writeReport("x", other);
  t.writeReport();
  const result = await t.submit(reportInput(t.taskId, other) as never, t.context(t.worker));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "report_path_mismatch");
});

test("missing file: conflict with report_not_found", async (ctx) => {
  const t = await buildDispatched(ctx);
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.error?.code, "report_not_found");
});

test("symlink: a link to the task path is accepted because realpath matches", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const link = join(t.scopeRoot, "link.md");
  symlinkSync(t.reportPath, link);
  const result = await t.submit(reportInput(t.taskId, link) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(t.store.reports.listFor(t.taskId)[0].path, t.reportPath);
});

test("outside scope: a caller whose scope excludes the report is refused", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const elsewhere = join(t.root, "elsewhere");
  mkdirSync(elsewhere);
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context({ ...t.worker, scope: [elsewhere] }));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "path_out_of_scope");
});

test("too big: a report over 256 KiB is refused", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport("a".repeat(256 * 1024 + 1));
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.error?.code, "report_too_large");
  t.writeReport("a".repeat(256 * 1024));
  assert.equal((await t.submit(reportInput(t.taskId, t.reportPath, { request_id: "rep2" }) as never, t.context(t.worker))).status, "ok");
});

test("bad file: a directory or invalid UTF-8 is refused", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport(Buffer.from([0xff, 0xfe, 0x00, 0xc3]));
  const binary = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(binary.error?.code, "report_not_utf8");
  const dir = await buildDispatched(ctx);
  mkdirSync(dir.reportPath);
  const result = await dir.submit(reportInput(dir.taskId, dir.reportPath) as never, dir.context(dir.worker));
  assert.equal(result.error?.code, "report_not_file");
});

test("repeat request: the same request_id returns the first result and adds one report", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  const input = reportInput(t.taskId, t.reportPath);
  const first = await t.execute(t.worker, input);
  const second = await t.execute(t.worker, input);
  assert.equal(first.status, "ok");
  assert.deepEqual(second, first);
  assert.equal(t.store.reports.listFor(t.taskId).length, 1);
  assert.equal(t.store.events.readAfter(orch.agent_id, 0, 10).length, 1);
});

test("does not store the report content", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport("SECRET-CONTENT-MARKER");
  await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  for (const table of ["reports", "events", "operations", "messages"]) {
    const rows = JSON.stringify(t.store.db.prepare(`SELECT * FROM ${table}`).all());
    assert.equal(rows.includes("SECRET-CONTENT-MARKER"), false);
  }
  writeFileSync(join(t.root, "unused"), "");
});

test("a worker can report again after a failed report", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport();
  await t.submit(reportInput(t.taskId, t.reportPath, { status: "failed" }) as never, t.context(t.worker));
  assert.equal(t.store.tasks.get(t.taskId)?.state, "failed");
  const again = await t.submit(reportInput(t.taskId, t.reportPath, { status: "in-progress" }) as never, t.context(t.worker));
  assert.equal(again.status, "ok");
  assert.equal(t.store.tasks.get(t.taskId)?.state, "running");
});

const skillReport = (status: string) =>
  readFileSync(new URL("../fixtures/herdr-worker-report.md", import.meta.url), "utf8").replace("status: done", `status: ${status}`);

test("format: a report in the herdr-worker format is stored as herdr-worker", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport(skillReport("done"));
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.report_format, "herdr-worker");
  assert.equal(t.store.reports.listFor(t.taskId)[0].report_format, "herdr-worker");
});

test("format: a report with no status line is stored as other", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport("# report\nNo status here.\n");
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.report_format, "other");
  assert.equal(t.store.reports.listFor(t.taskId)[0].report_format, "other");
});

test("mismatch: a file status that differs from the call status is refused and stores nothing", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport(skillReport("failed"));
  const result = await t.submit(reportInput(t.taskId, t.reportPath, { status: "done" }) as never, t.context(t.worker));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "report_status_mismatch");
  assert.equal(
    result.error?.message,
    "The report file says status failed, but the call says done. Make them the same and call again.",
  );
  assert.equal(t.store.reports.listFor(t.taskId).length, 0);
  assert.equal(t.store.tasks.get(t.taskId)?.state, "running");
  assert.equal(t.store.events.readAfter(orch.agent_id, 0, 10).length, 0);
});

test("match: status needs-input in the file and in the call is accepted", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport(skillReport("needs-input"));
  const result = await t.submit(reportInput(t.taskId, t.reportPath, { status: "needs-input" }) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.task_state, "needs_user");
  assert.equal(result.data?.report_format, "herdr-worker");
});

test("misrouted prompts: an extra section is accepted", async (ctx) => {
  const t = await buildDispatched(ctx);
  t.writeReport(`${skillReport("done")}\n## Misrouted prompts\n- A prompt for another agent.\n`);
  const result = await t.submit(reportInput(t.taskId, t.reportPath) as never, t.context(t.worker));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.report_format, "herdr-worker");
});
