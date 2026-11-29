import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 13;
export const BUSY_TIMEOUT_MS = 5000;

const schemaV1 = `
CREATE TABLE agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  pane_id TEXT UNIQUE,
  record_json TEXT NOT NULL
);
CREATE TABLE operations (
  operation_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  caller_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  args_json TEXT NOT NULL,
  state TEXT NOT NULL,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE operation_steps (
  operation_id TEXT NOT NULL REFERENCES operations(operation_id),
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  result_json TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (operation_id, seq)
);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  at TEXT NOT NULL
);
`;

const schemaV2 = `
CREATE TABLE observations (
  pane_id TEXT PRIMARY KEY,
  agent TEXT,
  terminal_id TEXT,
  status TEXT NOT NULL,
  state_change_seq INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  exited INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX events_owner_seq ON events (owner_id, seq);
`;

const schemaV3 = `
CREATE TABLE targets (
  agent_id TEXT PRIMARY KEY,
  added_at TEXT NOT NULL
);
CREATE TABLE tasks (
  task_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  plan_path TEXT,
  report_path TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE messages (
  message_id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  task_id TEXT,
  text TEXT NOT NULL,
  state TEXT NOT NULL,
  route TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);
`;

const schemaV4 = `
CREATE TABLE reports (
  report_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  status TEXT NOT NULL,
  path TEXT NOT NULL,
  summary TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX reports_task ON reports (task_id);
`;

const schemaV5 = `
ALTER TABLE operations DROP COLUMN args_json;
`;

const schemaV6 = `
DROP TABLE observations;
ALTER TABLE tasks ADD COLUMN free_text_json TEXT;
ALTER TABLE tasks ADD COLUMN structured_json TEXT;
UPDATE tasks SET
  free_text_json = json_object('goal', json_extract(fields_json, '$.goal'), 'constraints', json(json_extract(fields_json, '$.constraints'))),
  structured_json = json_remove(fields_json, '$.goal', '$.constraints');
UPDATE tasks SET free_text_json = NULL WHERE EXISTS (
  SELECT 1 FROM messages WHERE messages.task_id = tasks.task_id AND messages.route = 'dispatch' AND messages.state NOT IN ('queued', 'submitted')
);
UPDATE tasks SET structured_json = NULL, free_text_json = NULL WHERE state IN ('complete', 'stopped', 'failed');
ALTER TABLE tasks DROP COLUMN fields_json;
ALTER TABLE tasks RENAME COLUMN structured_json TO fields_json;
CREATE TABLE messages_new (
  message_id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  task_id TEXT,
  text TEXT,
  state TEXT NOT NULL,
  route TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);
INSERT INTO messages_new
  SELECT message_id, target_id, instance_id, task_id,
    CASE WHEN state IN ('queued', 'submitted') THEN text ELSE NULL END,
    state, route, created_at, updated_at, error
  FROM messages ORDER BY rowid;
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;
`;

const schemaV7 = `
ALTER TABLE messages ADD COLUMN operation_id TEXT;
CREATE TABLE repos (
  repo_id TEXT PRIMARY KEY,
  root TEXT NOT NULL
);
`;

const schemaV8 = `
ALTER TABLE tasks ADD COLUMN instance_source TEXT NOT NULL DEFAULT 'expected' CHECK (instance_source IN ('expected','pinned'));
`;

const schemaV9 = `
ALTER TABLE tasks ADD COLUMN close_reason TEXT;
ALTER TABLE tasks ADD COLUMN closed_at TEXT;
`;

const schemaV10 = `
ALTER TABLE reports ADD COLUMN report_format TEXT NOT NULL DEFAULT 'other' CHECK (report_format IN ('herdr-worker','other'));
`;

const schemaV11 = `
ALTER TABLE agents ADD COLUMN core_id TEXT;
ALTER TABLE agents ADD COLUMN address TEXT;
CREATE UNIQUE INDEX agents_terminal ON agents (core_id, address);
ALTER TABLE messages ADD COLUMN turn_at_send INTEGER;
ALTER TABLE tasks ADD COLUMN turn_at_send INTEGER;
UPDATE agents SET record_json = json_remove(record_json, '$.turn_id');
`;

const schemaV12 = `
CREATE TABLE retired_agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  record_json TEXT NOT NULL,
  retired_at TEXT NOT NULL,
  reason TEXT NOT NULL
);
INSERT INTO retired_agents (agent_id, name, record_json, retired_at, reason)
  SELECT agent_id, name, record_json, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'codex_removed'
  FROM agents WHERE json_extract(record_json, '$.provider') = 'codex';
DELETE FROM targets WHERE agent_id IN (SELECT agent_id FROM retired_agents);
DELETE FROM agents WHERE agent_id IN (SELECT agent_id FROM retired_agents);
`;

const schemaV13 = `
INSERT INTO retired_agents (agent_id, name, record_json, retired_at, reason)
  SELECT agent_id, name, record_json, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'supervisor_removed'
  FROM agents WHERE json_extract(record_json, '$.role') = 'supervisor';
UPDATE agents SET record_json = json_set(record_json, '$.owner_id',
  (SELECT json_extract(retired.record_json, '$.owner_id') FROM retired_agents AS retired
    WHERE retired.agent_id = json_extract(agents.record_json, '$.owner_id')))
  WHERE json_extract(record_json, '$.owner_id') IN
    (SELECT agent_id FROM retired_agents WHERE reason = 'supervisor_removed');
DELETE FROM targets WHERE agent_id IN (SELECT agent_id FROM retired_agents WHERE reason = 'supervisor_removed');
DELETE FROM agents WHERE agent_id IN (SELECT agent_id FROM retired_agents WHERE reason = 'supervisor_removed');
`;

const migrations: Record<number, string> = {
  1: schemaV1,
  2: schemaV2,
  3: schemaV3,
  4: schemaV4,
  5: schemaV5,
  6: schemaV6,
  7: schemaV7,
  8: schemaV8,
  9: schemaV9,
  10: schemaV10,
  11: schemaV11,
  12: schemaV12,
  13: schemaV13,
};

export function openDatabase(path: string, busyTimeoutMs: number = BUSY_TIMEOUT_MS): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: busyTimeoutMs });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

export function migrate(db: DatabaseSync, target: number = SCHEMA_VERSION): void {
  const version = currentVersion(db);
  if (version > SCHEMA_VERSION) throw new Error(`database schema ${version} is newer than ${SCHEMA_VERSION}`);
  for (let next = version + 1; next <= target; next++) {
    db.exec("BEGIN");
    try {
      db.exec(migrations[next]);
      db.exec(`PRAGMA user_version = ${next}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
