import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const METRICS = join(import.meta.dirname, "../integration/eval-metrics.ts");
const SUMMARY = join(import.meta.dirname, "../integration/eval-summary.ts");

test("the metrics line records the Socket commit and the summary prints it", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-"));
  try {
    const dbPath = join(dir, "j.db");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE events (seq INTEGER, at TEXT, kind TEXT); CREATE TABLE tasks (state TEXT, instance_source TEXT, close_reason TEXT, closed_at TEXT, task_id TEXT); CREATE TABLE operations (result_json TEXT); CREATE TABLE reports (report_format TEXT, task_id TEXT, at TEXT);");
    db.close();
    const line = execFileSync(
      "node",
      [METRICS, "--task", "T1", "--arm", "B", "--run", "1", "--db", dbPath, "--controller-log", join(dir, "none.log"), "--sandbox", dir, "--start-ms", "0", "--socket-commit", "abc1234"],
      { encoding: "utf8" },
    );
    assert.equal(JSON.parse(line).socket_commit, "abc1234");
    const file = join(dir, "metrics.jsonl");
    writeFileSync(file, line);
    const summary = execFileSync("node", [SUMMARY, file], { encoding: "utf8" });
    assert.match(summary, /^Socket commits: abc1234$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Claude owner gives null native calls from the profile, a pi owner gives counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-"));
  try {
    const dbPath = join(dir, "j.db");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE events (seq INTEGER, at TEXT, kind TEXT); CREATE TABLE tasks (state TEXT, instance_source TEXT, close_reason TEXT, closed_at TEXT, task_id TEXT); CREATE TABLE operations (result_json TEXT); CREATE TABLE reports (report_format TEXT, task_id TEXT, at TEXT);");
    db.close();
    const sessions = join(dir, "pi-ev-orch", "sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "s.jsonl"),
      JSON.stringify({ type: "message", timestamp: "2026-10-27T10:00:00.000Z", message: { role: "assistant", content: [{ type: "toolCall", name: "ls" }, { type: "toolCall", name: "mcp__socket__x" }] } }) + "\n",
    );
    const run = (...agent: string[]) =>
      JSON.parse(
        execFileSync("node", [METRICS, "--task", "T1", "--arm", "B", "--run", "1", "--db", dbPath, "--controller-log", join(dir, "none.log"), "--sandbox", dir, "--start-ms", "0", ...agent], { encoding: "utf8" }),
      );
    const claude = run("--claude-agent", "ev-orch");
    assert.equal(claude.owner_native_tool_calls, null);
    assert.equal(claude.owner_native_source, "profile");
    const pi = run("--pi-agent", `ev-orch=${join(dir, "pi-ev-orch")}`);
    assert.deepEqual(pi.owner_native_tool_calls, { read: 0, bash: 0, edit: 0, write: 0, grep: 0, find: 0, ls: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
