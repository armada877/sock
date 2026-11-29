import type { DatabaseSync } from "node:sqlite";

export const STEP_RETENTION_DAYS = 7;
export const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function pruneOperationSteps(db: DatabaseSync, now: () => Date): number {
  const cutoff = new Date(now().getTime() - STEP_RETENTION_DAYS * DAY_MS).toISOString();
  const result = db
    .prepare(
      `DELETE FROM operation_steps WHERE operation_id IN (
         SELECT operation_id FROM operations WHERE state IN ('finished', 'rejected') AND updated_at < ?
       )`,
    )
    .run(cutoff);
  return Number(result.changes);
}

export function startPruning(db: DatabaseSync, now: () => Date, intervalMs: number = PRUNE_INTERVAL_MS): () => void {
  const run = () => {
    try {
      pruneOperationSteps(db, now);
    } catch {
      return;
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
