import type { AgentRecord } from "../contracts/index.ts";
import type { EventStore } from "../store/events.ts";

export type EventSource = "hc event" | "hc reconcile";

export type OwnerEvents = {
  emit(record: AgentRecord, kind: string, summary: string, source: EventSource, detail?: Record<string, unknown>): void;
  exitRecorded(record: AgentRecord): boolean;
  owners(records: AgentRecord[]): string[];
  connection(kind: "connection_lost" | "connection_restored", owners: string[], summary: string, source: EventSource): void;
};

export function makeOwnerEvents(events: EventStore, now: () => Date): OwnerEvents {
  return {
    emit(record, kind, summary, source, detail = {}) {
      if (record.owner_id === null) return;
      events.append(kind, record.owner_id, { summary, source, agent: record.name, instance_id: record.instance_id, ...detail }, now().toISOString());
    },
    exitRecorded(record) {
      if (record.owner_id === null) return true;
      const last = events.latestFor(record.owner_id, record.name);
      return last?.kind === "agent_exited" && last.payload.instance_id === record.instance_id;
    },
    owners(records) {
      return [...new Set(records.flatMap((record) => (record.owner_id === null ? [] : [record.owner_id])))];
    },
    connection(kind, owners, summary, source) {
      for (const owner of owners) events.append(kind, owner, { summary, source }, now().toISOString());
    },
  };
}
