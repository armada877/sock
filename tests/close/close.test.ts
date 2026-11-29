import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../../src/store/database.ts";
import { makeSocketReportSubmit } from "../../src/tools/socket-report-submit.ts";
import { liveAgent, orch, otherWorker, SCOPE, taskInput, worker } from "../dispatch/support.ts";
import { buildDispatched, closeInput } from "./support.ts";

const taskRow = (t: Awaited<ReturnType<typeof buildDispatched>>) => {
  const row = t.store.db.prepare("SELECT state, close_reason, closed_at FROM tasks WHERE task_id = ?").get(t.taskId);
  return { ...row };
};
const messageText = (t: Awaited<ReturnType<typeof buildDispatched>>, messageId: string) =>
  (t.store.db.prepare("SELECT text FROM messages WHERE message_id = ?").get(messageId) as { text: string | null }).text;

test("done: the task is complete, no message, reason and time stored, event has no reason", async () => {
  const t = await buildDispatched();
  const sentBefore = t.fakes.sent.length;
  const result = await t.close(closeInput(t.taskId, { outcome: "done", reason: "Merged." }) as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.data, { task_id: t.taskId, task_state: "complete", stop_message_id: null, delivery_state: null });
  assert.equal(t.fakes.sent.length, sentBefore);
  assert.deepEqual(taskRow(t), { state: "complete", close_reason: "Merged.", closed_at: "2026-10-26T04:00:00.000Z" });
  const events = t.store.events.readAfter(orch.agent_id, 0, 10).filter((event) => event.kind === "task_closed");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload, { task_id: t.taskId, outcome: "done" });
  const operations = t.store.db.prepare("SELECT * FROM operations").all();
  assert.ok(!JSON.stringify(operations).includes("Merged."));
});

test("cancel after the dispatch was sent: one stop message to the task instance", async () => {
  const t = await buildDispatched();
  const before = t.fakes.sent.length;
  const result = await t.close(closeInput(t.taskId) as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.task_state, "stopped");
  assert.equal(result.data?.delivery_state, "activity_seen");
  assert.equal(taskRow(t).state, "stopped");
  assert.equal(t.fakes.sent.length, before + 1);
  const sent = t.fakes.sent.at(-1);
  assert.equal(sent?.name, worker.name);
  assert.ok(sent?.text.includes(t.taskId));
  assert.ok(sent?.text.includes("Stop the work on this task."));
  assert.ok(sent?.text.includes("The plan changed."));
  const stop = t.store.messages.get(result.data?.stop_message_id as string);
  assert.equal(stop?.route, "task_cancel");
  assert.equal(stop?.instance_id, worker.instance_id);
  assert.equal(stop?.task_id, t.taskId);
  assert.equal(messageText(t, stop?.message_id as string), null);
});

test("cancel while the dispatch is queued: the dispatch is settled and nothing is sent", async () => {
  const t = await buildDispatched({ busy: true });
  const dispatch = t.store.messages.dispatchFor(t.taskId);
  assert.equal(dispatch?.state, "queued");
  const result = await t.close(closeInput(t.taskId) as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.stop_message_id, null);
  assert.equal(result.data?.task_state, "stopped");
  const settled = t.store.messages.dispatchFor(t.taskId);
  assert.equal(settled?.state, "rejected");
  assert.equal(messageText(t, dispatch?.message_id as string), null);
  assert.equal(t.fakes.sent.length, 0);
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(t.fakes.sent.length, 0);
  assert.equal(t.store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE route = 'task_cancel'").get()?.n, 0);
  assert.equal(t.operations.get(orch.agent_id, dispatch?.operation_id as string)?.state, "rejected");
});

test("cancel after the target instance changed: the task is stopped and the stop message is refused", async () => {
  const t = await buildDispatched();
  t.store.db
    .prepare("UPDATE agents SET record_json = ? WHERE agent_id = ?")
    .run(JSON.stringify({ ...worker, instance_id: "inst-new" }), worker.agent_id);
  const before = t.fakes.sent.length;
  const result = await t.close(closeInput(t.taskId) as never, t.context(orch));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "instance_changed");
  assert.equal(result.data?.task_state, "stopped");
  assert.equal(result.data?.delivery_state, "rejected");
  assert.equal(taskRow(t).state, "stopped");
  assert.equal(t.fakes.sent.length, before);
  assert.equal(messageText(t, result.data?.stop_message_id as string), null);
});

test("a non-owner gets not_task_owner and nothing changes", async () => {
  const t = await buildDispatched();
  for (const caller of [worker, otherWorker]) {
    const result = await t.close(closeInput(t.taskId) as never, t.context(caller));
    assert.equal(result.status, "conflict");
    assert.equal(result.error?.code, "not_task_owner");
  }
  const otherOwner = { ...orch, agent_id: "agent-orch-b", name: "orch-b" };
  const result = await t.close(closeInput(t.taskId) as never, t.context(otherOwner));
  assert.equal(result.error?.code, "not_task_owner");
  assert.deepEqual(taskRow(t), { state: "running", close_reason: null, closed_at: null });
  assert.equal(t.store.events.readAfter(orch.agent_id, 0, 10).filter((event) => event.kind === "task_closed").length, 0);
});

test("an unknown task fails with task_not_found", async () => {
  const t = await buildDispatched();
  const result = await t.close(closeInput("task-none") as never, t.context(orch));
  assert.equal(result.status, "failed");
  assert.equal(result.error?.code, "task_not_found");
});

test("a closed task gets task_closed and a repeated request_id returns the stored result", async () => {
  const t = await buildDispatched();
  const run = (input: ReturnType<typeof closeInput>) =>
    t.operations.execute({ caller: orch, tool: "socket_task_close", requestId: input.request_id, input, run: (context) => t.close(input as never, context) });
  const first = await run(closeInput(t.taskId, { outcome: "done" }));
  const again = await run(closeInput(t.taskId, { outcome: "done" }));
  assert.equal(first.status, "ok");
  assert.deepEqual(again, first);
  const second = await run(closeInput(t.taskId, { request_id: "c2", outcome: "cancelled" }));
  assert.equal(second.status, "conflict");
  assert.equal(second.error?.code, "task_closed");
  assert.equal(second.error?.message, "The task is closed already. Nothing changed.");
  assert.equal(taskRow(t).state, "complete");
});

test("a report after a close gets task_closed before any file check", async () => {
  const t = await buildDispatched();
  await t.close(closeInput(t.taskId) as never, t.context(orch));
  const submit = makeSocketReportSubmit({ tasks: t.store.tasks, messages: t.store.messages, reports: t.store.reports, events: t.store.events });
  const input = { request_id: "rep1", task_id: t.taskId, status: "done", report_path: `${SCOPE}/missing.md`, summary: "x", checks: [] };
  const result = await submit(input as never, t.context(worker));
  assert.equal(result.status, "conflict");
  assert.equal(result.error?.code, "task_closed");
  assert.equal(t.store.reports.listFor(t.taskId).length, 0);
});

test("a failed task can be closed", async () => {
  const t = await buildDispatched();
  t.store.tasks.setState(t.taskId, "failed", new Date());
  const result = await t.close(closeInput(t.taskId, { outcome: "done" }) as never, t.context(orch));
  assert.equal(result.status, "ok");
  assert.equal(result.data?.task_state, "complete");
  assert.equal(taskRow(t).close_reason, "The plan changed.");
  assert.notEqual(taskRow(t).closed_at, null);
});

test("migration 9: old task rows get null close columns", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 8);
  const fields = JSON.stringify({ role: "worker", scope: ["/a"], allowed_writes: [], required_checks: [] });
  db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES ('task-old', 'o', 't', 'i', ?, '/r', 'running', 'x', 'x')",
  ).run(fields);
  migrate(db);
  const row = db.prepare("SELECT close_reason, closed_at FROM tasks WHERE task_id = 'task-old'").get();
  assert.deepEqual({ ...row }, { close_reason: null, closed_at: null });
});

test("migration 10: old report rows read as other", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 9);
  const fields = JSON.stringify({ role: "worker", scope: ["/a"], allowed_writes: [], required_checks: [] });
  db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES ('task-old', 'o', 't', 'i', ?, '/r', 'running', 'x', 'x')",
  ).run(fields);
  db.prepare(
    "INSERT INTO reports (report_id, task_id, status, path, summary, checks_json, at) VALUES ('rep-old', 'task-old', 'done', '/r', 's', '[]', 'x')",
  ).run();
  migrate(db);
  const row = db.prepare("SELECT report_format FROM reports WHERE report_id = 'rep-old'").get();
  assert.deepEqual({ ...row }, { report_format: "other" });
});

test("no key send: the handler deps hold no hc method and the stop goes through messages", async () => {
  const t = await buildDispatched();
  assert.deepEqual(Object.keys(t.closeDeps).sort(), ["delivery", "directory", "events", "messages", "newId", "operations", "tasks"]);
  const result = await t.close(closeInput(t.taskId) as never, t.context(orch));
  const stop = t.store.messages.get(result.data?.stop_message_id as string);
  assert.equal(stop?.route, "task_cancel");
  assert.deepEqual(Object.keys(t.delivery).sort(), ["deliverNext", "drainTargets", "evidence"]);
});
