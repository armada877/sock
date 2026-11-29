import { DatabaseSync } from "node:sqlite";
import type { MessageRow, OwnerEventRecord, TaskRow } from "./socket-checks.ts";

export type JournalSnapshot = { events: OwnerEventRecord[]; messages: MessageRow[]; tasks: TaskRow[] };

type EventRow = { seq: number; kind: string; payload_json: string; at: string };

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const number = (value: unknown): number | null => (typeof value === "number" ? value : null);

export function readJournal(path: string, ownerName: string): JournalSnapshot {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const owner = (db.prepare("SELECT agent_id FROM agents WHERE name = ?").get(ownerName) as { agent_id: string } | undefined)?.agent_id;
    const events = (db.prepare("SELECT seq, kind, payload_json, at FROM events WHERE owner_id = ? ORDER BY seq").all(owner ?? "") as EventRow[]).map(
      (row): OwnerEventRecord => {
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        return {
          seq: row.seq,
          kind: row.kind,
          agent: text(payload.agent) ?? "",
          from: text(payload.from),
          to: text(payload.to),
          turn: number(payload.turn),
          source: text(payload.source),
          at: Date.parse(row.at),
        };
      },
    );
    const messages = db
      .prepare(
        "SELECT m.message_id, a.name AS agent, m.route, m.state, m.error, m.turn_at_send FROM messages m JOIN agents a ON a.agent_id = m.target_id ORDER BY m.rowid",
      )
      .all() as MessageRow[];
    const tasks = db.prepare("SELECT task_id, state FROM tasks").all() as TaskRow[];
    return { events, messages, tasks };
  } finally {
    db.close();
  }
}
