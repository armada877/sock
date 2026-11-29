import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openDatabase } from "../../src/store/database.ts";
import { tempDirectory } from "./helpers.ts";

const holderScript = `
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1]);
db.exec("BEGIN IMMEDIATE");
process.stdout.write("locked\\n");
setTimeout(() => { db.exec("COMMIT"); db.close(); }, Number(process.argv[2]));
`;

async function holdWriteLock(t: TestContext, path: string, holdMs: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", holderScript, path, String(holdMs)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  await once(child.stdout!, "data");
  return child;
}

function insertTarget(path: string, timeoutMs: number): void {
  const db = openDatabase(path, timeoutMs);
  try {
    db.exec("INSERT INTO targets (agent_id, added_at) VALUES ('a', 'now')");
  } finally {
    db.close();
  }
}

test("a write waits for a lock that another connection releases in time", async (t) => {
  const path = join(tempDirectory(t), "busy.db");
  openDatabase(path).close();
  const holder = await holdWriteLock(t, path, 500);
  const started = Date.now();
  insertTarget(path, 5000);
  assert.ok(Date.now() - started >= 300);
  await once(holder, "exit");
});

test("a write fails with a lock error when the lock outlasts the timeout", async (t) => {
  const path = join(tempDirectory(t), "stuck.db");
  openDatabase(path).close();
  const holder = await holdWriteLock(t, path, 1500);
  const started = Date.now();
  assert.throws(() => insertTarget(path, 100), /locked/);
  assert.ok(Date.now() - started < 1000);
  holder.kill();
});
