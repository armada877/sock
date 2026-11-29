import type { DatabaseSync } from "node:sqlite";
import { failure } from "./operations.ts";

export function markLostOperationsUncertain(db: DatabaseSync, now: () => Date): number {
  const lost = db
    .prepare("SELECT operation_id FROM operations WHERE state IN ('recorded', 'checked', 'submitted') AND result_json IS NULL")
    .all() as { operation_id: string }[];
  const at = now().toISOString();
  const addStep = db.prepare(
    `INSERT INTO operation_steps (operation_id, seq, name, state, result_json, at)
     VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM operation_steps WHERE operation_id = ?), 'controller_restarted', 'uncertain', NULL, ?)`,
  );
  const update = db.prepare("UPDATE operations SET state = 'uncertain', result_json = ?, updated_at = ? WHERE operation_id = ?");
  db.exec("BEGIN");
  try {
    for (const { operation_id } of lost) {
      const envelope = failure(operation_id, "uncertain", "controller_restarted", "The controller restarted before the operation finished.", true);
      addStep.run(operation_id, operation_id, at);
      update.run(JSON.stringify(envelope), at, operation_id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return lost.length;
}
