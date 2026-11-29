import type { DatabaseSync } from "node:sqlite";
import { createAgentStore, type AgentStore } from "./agents.ts";
import { openDatabase } from "./database.ts";
import { createEventStore, type EventStore } from "./events.ts";
import { createMessageStore, type MessageStore } from "./messages.ts";
import { createRepoStore, type RepoStore } from "./repos.ts";
import { createReportStore, type ReportStore } from "./reports.ts";
import { createTargetStore, type TargetStore } from "./targets.ts";
import { createTaskStore, type TaskStore } from "./tasks.ts";

export type Store = {
  db: DatabaseSync;
  agents: AgentStore;
  events: EventStore;
  targets: TargetStore;
  tasks: TaskStore;
  messages: MessageStore;
  reports: ReportStore;
  repos: RepoStore;
  close(): void;
};

export function openStore(path: string): Store {
  const db = openDatabase(path);
  return {
    db,
    agents: createAgentStore(db),
    events: createEventStore(db),
    targets: createTargetStore(db),
    tasks: createTaskStore(db),
    messages: createMessageStore(db),
    reports: createReportStore(db),
    repos: createRepoStore(db),
    close: () => db.close(),
  };
}
