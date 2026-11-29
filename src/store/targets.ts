import type { DatabaseSync } from "node:sqlite";

export type TargetStore = {
  add(agentId: string, at: Date): void;
  remove(agentId: string): void;
  has(agentId: string): boolean;
  list(): string[];
};

export function createTargetStore(db: DatabaseSync): TargetStore {
  const insert = db.prepare("INSERT OR IGNORE INTO targets (agent_id, added_at) VALUES (?, ?)");
  const remove = db.prepare("DELETE FROM targets WHERE agent_id = ?");
  const select = db.prepare("SELECT agent_id FROM targets WHERE agent_id = ?");
  const selectAll = db.prepare("SELECT agent_id FROM targets ORDER BY rowid");
  return {
    add: (agentId, at) => void insert.run(agentId, at.toISOString()),
    remove: (agentId) => void remove.run(agentId),
    has: (agentId) => select.get(agentId) !== undefined,
    list: () => selectAll.all().map((row) => (row as { agent_id: string }).agent_id),
  };
}
