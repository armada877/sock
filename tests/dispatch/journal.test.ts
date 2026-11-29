import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../../src/store/database.ts";
import { build, liveAgent, messageInput, orch, taskInput } from "./support.ts";

const taskRow = (t: ReturnType<typeof build>, taskId: string) =>
  t.store.db.prepare("SELECT fields_json, free_text_json FROM tasks WHERE task_id = ?").get(taskId) as {
    fields_json: string | null;
    free_text_json: string | null;
  };
const messageText = (t: ReturnType<typeof build>, messageId: string) =>
  (t.store.db.prepare("SELECT text FROM messages WHERE message_id = ?").get(messageId) as { text: string | null }).text;

test("delivered: text, goal, and constraints are deleted at activity_seen", async () => {
  const t = build();
  t.dedicate();
  await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(messageText(t, "msg-id2"), null);
  assert.equal(taskRow(t, "task-id1").free_text_json, null);
  const task = t.store.tasks.get("task-id1");
  assert.equal(task?.fields?.goal, undefined);
  assert.equal(task?.fields?.constraints, undefined);
  assert.deepEqual(task?.fields?.required_checks, ["npm test"]);
});

test("queued: text and free text stay while the target is busy", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  await t.dispatch(taskInput() as never, t.context(orch));
  assert.match(messageText(t, "msg-id2") ?? "", /Write the thing/);
  assert.equal(t.store.tasks.get("task-id1")?.fields?.goal, "Write the thing");
  assert.deepEqual(t.store.tasks.get("task-id1")?.fields?.constraints, ["No code comments"]);
});

test("not_sent: text and free text stay queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.outcome = "not_sent";
  await t.dispatch(taskInput() as never, t.context(orch));
  assert.match(messageText(t, "msg-id2") ?? "", /Write the thing/);
  assert.equal(t.store.tasks.get("task-id1")?.fields?.goal, "Write the thing");
});

test("uncertain: text and free text are deleted", async () => {
  const t = build();
  t.dedicate();
  t.fakes.outcome = "uncertain";
  await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(messageText(t, "msg-id2"), null);
  assert.equal(taskRow(t, "task-id1").free_text_json, null);
});

test("uncertain: a message left submitted by a crash loses its text", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  await t.dispatch(taskInput() as never, t.context(orch));
  t.store.messages.setState("msg-id2", "submitted", new Date());
  assert.match(messageText(t, "msg-id2") ?? "", /Write the thing/);
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(messageText(t, "msg-id2"), null);
  assert.equal(taskRow(t, "task-id1").free_text_json, null);
});

test("rejected: text and free text are deleted", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = "missing";
  await t.dispatch(taskInput() as never, t.context(orch));
  assert.equal(t.store.messages.get("msg-id2")?.state, "rejected");
  assert.equal(messageText(t, "msg-id2"), null);
  assert.equal(taskRow(t, "task-id1").free_text_json, null);
});

test("plain message: text is deleted after delivery and kept while queued", async () => {
  const t = build();
  t.dedicate();
  t.fakes.live = liveAgent({ agent_status: "working" });
  const result = await t.send(messageInput() as never, t.context(orch));
  const id = result.data?.message_id as string;
  assert.equal(messageText(t, id), "Please continue.");
  t.fakes.live = liveAgent();
  await t.delivery.drainTargets();
  assert.equal(messageText(t, id), null);
});

test("structured fields stay in review and are deleted at complete, stopped, and failed", async () => {
  const t = build();
  t.dedicate();
  await t.dispatch(taskInput() as never, t.context(orch));
  t.store.tasks.setState("task-id1", "review", new Date());
  assert.ok(taskRow(t, "task-id1").fields_json);
  for (const state of ["complete", "stopped", "failed"] as const) {
    t.store.tasks.setState("task-id1", "running", new Date());
    t.store.tasks.setState("task-id1", state, new Date());
    assert.equal(taskRow(t, "task-id1").fields_json, null);
    assert.equal(t.store.tasks.get("task-id1")?.fields, undefined);
  }
});

test("migration 6: old rows are split and cleared by the same rules", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 5);
  const fields = JSON.stringify({ goal: "G", role: "worker", scope: ["/a"], allowed_writes: [], constraints: ["C"], required_checks: ["K"] });
  const task = db.prepare(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES (?, 'o', 't', 'i', ?, '/r', ?, 'x', 'x')",
  );
  const message = db.prepare(
    "INSERT INTO messages (message_id, target_id, instance_id, task_id, text, state, route, created_at, updated_at) VALUES (?, 't', 'i', ?, 'secret', ?, 'dispatch', 'x', 'x')",
  );
  task.run("task-queued", fields, "queued");
  message.run("msg-queued", "task-queued", "queued");
  task.run("task-review", fields, "review");
  message.run("msg-review", "task-review", "report_received");
  task.run("task-done", fields, "complete");
  message.run("msg-done", "task-done", "report_received");
  db.exec("INSERT INTO observations VALUES ('p', NULL, NULL, 'idle', 1, 1, 0, 'x')");
  migrate(db);

  const row = (id: string) => db.prepare("SELECT fields_json, free_text_json FROM tasks WHERE task_id = ?").get(id) as {
    fields_json: string | null;
    free_text_json: string | null;
  };
  assert.deepEqual(JSON.parse(row("task-queued").free_text_json as string), { goal: "G", constraints: ["C"] });
  assert.equal(JSON.parse(row("task-queued").fields_json as string).goal, undefined);
  assert.equal(JSON.parse(row("task-queued").fields_json as string).role, "worker");
  assert.equal(row("task-review").free_text_json, null);
  assert.ok(row("task-review").fields_json);
  assert.equal(row("task-done").fields_json, null);
  assert.equal(row("task-done").free_text_json, null);
  const text = (id: string) => (db.prepare("SELECT text FROM messages WHERE message_id = ?").get(id) as { text: string | null }).text;
  assert.equal(text("msg-queued"), "secret");
  assert.equal(text("msg-review"), null);
  assert.equal(text("msg-done"), null);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => (r as { name: string }).name);
  assert.ok(!tables.includes("observations"));
});

test("migration 8: old task rows read as expected", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, 7);
  db.exec(
    "INSERT INTO tasks (task_id, owner_id, target_id, instance_id, fields_json, report_path, state, created_at, updated_at) VALUES ('task-old', 'o', 't', 'i', '{}', '/r', 'queued', 'x', 'x')",
  );
  migrate(db);
  const row = db.prepare("SELECT instance_source FROM tasks WHERE task_id = 'task-old'").get() as { instance_source: string };
  assert.equal(row.instance_source, "expected");
  assert.throws(() => db.exec("UPDATE tasks SET instance_source = 'other'"));
});
