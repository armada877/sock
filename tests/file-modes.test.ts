import { strict as assert } from "node:assert";
import { statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { restrictFileModes } from "../src/file-modes.ts";
import { openStore } from "../src/store/index.ts";
import { startTestController, tempDirectory } from "./controller-ops/helpers.ts";

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

test("a store made after restrictFileModes has owner-only files", (t) => {
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
  const dir = tempDirectory(t);
  restrictFileModes();
  const databasePath = join(dir, "state", "socket.db");
  const store = openStore(databasePath);
  store.db.exec("CREATE TABLE IF NOT EXISTS probe (id INTEGER)");
  store.db.exec("INSERT INTO probe (id) VALUES (1)");
  assert.equal(modeOf(join(dir, "state")), 0o700);
  assert.equal(modeOf(databasePath), 0o600);
  assert.equal(modeOf(`${databasePath}-wal`), 0o600);
  assert.equal(modeOf(`${databasePath}-shm`), 0o600);
  store.close();
});

test("startController leaves the umask at 0o077", async (t) => {
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
  const running = await startTestController(tempDirectory(t));
  t.after(() => running.close());
  const current = process.umask(0o077);
  assert.equal(current, 0o077);
  assert.equal(modeOf(running.socketPath), 0o600);
});
