import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";

export type JournalEvent = {
  seq: number;
  kind: string;
  owner_id: string;
  payload: Record<string, unknown>;
  at: string;
};

export type EventStore = {
  append(kind: string, ownerId: string, payload: Record<string, unknown>, at: string): number;
  readAfter(ownerId: string, cursor: number, limit: number): JournalEvent[];
  latestFor(ownerId: string, agentName: string): JournalEvent | undefined;
  waitForAppend(timeoutMs: number): Promise<void>;
};

type Row = { seq: number; kind: string; owner_id: string; payload_json: string; at: string };

export function createEventStore(db: DatabaseSync): EventStore {
  const insert = db.prepare("INSERT INTO events (kind, owner_id, payload_json, at) VALUES (?, ?, ?, ?)");
  const select = db.prepare("SELECT seq, kind, owner_id, payload_json, at FROM events WHERE owner_id = ? AND seq > ? ORDER BY seq LIMIT ?");
  const latest = db.prepare(
    "SELECT seq, kind, owner_id, payload_json, at FROM events WHERE owner_id = ? AND json_extract(payload_json, '$.agent') = ? ORDER BY seq DESC LIMIT 1",
  );
  const toEvent = (row: Row): JournalEvent => ({
    seq: row.seq,
    kind: row.kind,
    owner_id: row.owner_id,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    at: row.at,
  });
  const appended = new EventEmitter();
  appended.setMaxListeners(0);

  return {
    append(kind, ownerId, payload, at) {
      const result = insert.run(kind, ownerId, JSON.stringify(payload), at);
      const seq = Number(result.lastInsertRowid);
      appended.emit("append");
      return seq;
    },
    readAfter(ownerId, cursor, limit) {
      return (select.all(ownerId, cursor, limit) as Row[]).map(toEvent);
    },
    latestFor(ownerId, agentName) {
      const row = latest.get(ownerId, agentName) as Row | undefined;
      return row === undefined ? undefined : toEvent(row);
    },
    waitForAppend(timeoutMs) {
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          appended.off("append", done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        appended.once("append", done);
      });
    },
  };
}
