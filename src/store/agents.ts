import type { DatabaseSync } from "node:sqlite";
import { agentRecord, type AgentRecord } from "../contracts/index.ts";
import type { IdentityDirectory } from "../tools/handler.ts";

export type AgentStore = IdentityDirectory & {
  add(record: AgentRecord): void;
  replace(record: AgentRecord): void;
  byName(name: string): AgentRecord | undefined;
  byId(agentId: string): AgentRecord | undefined;
};

type Row = { record_json: string };

const LEGACY_FIELDS = ["herdr_session_id", "workspace_id", "tab_id", "pane_id", "provider_session_id"];

function parse(row: unknown): AgentRecord | undefined {
  if (!row) return undefined;
  const stored = JSON.parse((row as Row).record_json) as Record<string, unknown>;
  for (const field of LEGACY_FIELDS) delete stored[field];
  return agentRecord.parse(stored);
}

export function createAgentStore(db: DatabaseSync): AgentStore {
  const insert = db.prepare("INSERT INTO agents (agent_id, name, core_id, address, record_json) VALUES (?, ?, ?, ?, ?)");
  const selectAll = db.prepare("SELECT record_json FROM agents ORDER BY rowid");
  const selectTerminal = db.prepare("SELECT record_json FROM agents WHERE core_id = ? AND address = ?");
  const selectName = db.prepare("SELECT record_json FROM agents WHERE name = ?");
  const selectId = db.prepare("SELECT record_json FROM agents WHERE agent_id = ?");

  const update = db.prepare("UPDATE agents SET name = ?, core_id = ?, address = ?, record_json = ? WHERE agent_id = ?");

  return {
    replace(record) {
      const valid = agentRecord.parse(record);
      update.run(valid.name, valid.core_id ?? null, valid.address ?? null, JSON.stringify(valid), valid.agent_id);
    },
    add(record) {
      const valid = agentRecord.parse(record);
      insert.run(valid.agent_id, valid.name, valid.core_id ?? null, valid.address ?? null, JSON.stringify(valid));
    },
    list: () => selectAll.all().map((row) => parse(row) as AgentRecord),
    byTerminal: (coreId, address) => parse(selectTerminal.get(coreId, address)),
    byName: (name) => parse(selectName.get(name)),
    byId: (agentId) => parse(selectId.get(agentId)),
  };
}
