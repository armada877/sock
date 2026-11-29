import type { DatabaseSync } from "node:sqlite";

export type MessageState = "queued" | "submitted" | "activity_seen" | "report_received" | "uncertain" | "rejected";

export type MessageRecord = {
  message_id: string;
  target_id: string;
  instance_id: string;
  task_id: string | null;
  operation_id: string | null;
  text: string | null;
  state: MessageState;
  route: string;
  error: string | null;
  turn_at_send: number | null;
};

export type MessageStore = {
  insert(message: Omit<MessageRecord, "state" | "error" | "text" | "operation_id" | "turn_at_send"> & { text: string; operation_id?: string }, at: Date): void;
  get(messageId: string): MessageRecord | undefined;
  setState(messageId: string, state: MessageState, at: Date, error?: string): void;
  setTurnAtSend(messageId: string, turn: number): void;
  queuedHead(targetId: string): MessageRecord | undefined;
  targetsWithPending(): string[];
  submittedFor(targetId: string): MessageRecord[];
  dispatchFor(taskId: string): MessageRecord | undefined;
  latestTurnAtSend(instanceId: string): number | undefined;
};

export function createMessageStore(db: DatabaseSync): MessageStore {
  const insert = db.prepare(
    `INSERT INTO messages (message_id, target_id, instance_id, task_id, operation_id, text, state, route, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
  );
  const select = db.prepare("SELECT * FROM messages WHERE message_id = ?");
  const update = db.prepare(
    `UPDATE messages SET state = ?, error = ?, updated_at = ?, text = CASE WHEN ? IN ('queued', 'submitted') THEN text ELSE NULL END
     WHERE message_id = ?`,
  );
  const clearFreeText = db.prepare(
    `UPDATE tasks SET free_text_json = NULL WHERE task_id = (SELECT task_id FROM messages WHERE message_id = ? AND route = 'dispatch')`,
  );
  const setTurn = db.prepare("UPDATE messages SET turn_at_send = ? WHERE message_id = ?");
  const head = db.prepare("SELECT * FROM messages WHERE target_id = ? AND state = 'queued' ORDER BY rowid LIMIT 1");
  const queuedTargets = db.prepare("SELECT DISTINCT target_id FROM messages WHERE state IN ('queued', 'submitted')");
  const submitted = db.prepare("SELECT * FROM messages WHERE target_id = ? AND state = 'submitted' ORDER BY rowid");
  const dispatch = db.prepare("SELECT * FROM messages WHERE task_id = ? AND route = 'dispatch' ORDER BY rowid LIMIT 1");
  const latestTurn = db.prepare(
    "SELECT turn_at_send FROM messages WHERE instance_id = ? AND turn_at_send IS NOT NULL ORDER BY rowid DESC LIMIT 1",
  );
  return {
    insert(message, at) {
      const stamp = at.toISOString();
      insert.run(message.message_id, message.target_id, message.instance_id, message.task_id, message.operation_id ?? null, message.text, message.route, stamp, stamp);
    },
    get: (messageId) => select.get(messageId) as MessageRecord | undefined,
    setState(messageId, state, at, error) {
      db.exec("SAVEPOINT message_state");
      try {
        update.run(state, error ?? null, at.toISOString(), state, messageId);
        if (state !== "queued" && state !== "submitted") clearFreeText.run(messageId);
        db.exec("RELEASE message_state");
      } catch (failure) {
        db.exec("ROLLBACK TO message_state");
        db.exec("RELEASE message_state");
        throw failure;
      }
    },
    setTurnAtSend(messageId, turn) {
      setTurn.run(turn, messageId);
    },
    queuedHead: (targetId) => head.get(targetId) as MessageRecord | undefined,
    targetsWithPending: () => queuedTargets.all().map((row) => (row as { target_id: string }).target_id),
    submittedFor: (targetId) => submitted.all(targetId) as MessageRecord[],
    dispatchFor: (taskId) => dispatch.get(taskId) as MessageRecord | undefined,
    latestTurnAtSend: (instanceId) => (latestTurn.get(instanceId) as { turn_at_send: number } | undefined)?.turn_at_send,
  };
}
