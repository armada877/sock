import type { AgentRecord } from "../contracts/index.ts";
import { sendRoute } from "./routes.ts";

export const canSee = (caller: AgentRecord, record: AgentRecord): boolean => {
  if (record.agent_id === caller.agent_id) return true;
  switch (caller.role) {
    case "hypervisor":
      return record.role !== "assistant";
    case "assistant":
      return record.role === "hypervisor";
    case "orchestrator":
      return record.agent_id === caller.owner_id || record.owner_id === caller.agent_id;
    case "worker":
      return record.agent_id === caller.owner_id;
  }
};

export const canRead = (caller: AgentRecord, record: AgentRecord): boolean => {
  if (record.agent_id === caller.agent_id) return true;
  if (!canSee(caller, record)) return false;
  if (caller.role === "hypervisor") return true;
  return record.owner_id === caller.agent_id;
};

export const canAddress = (caller: AgentRecord, record: AgentRecord): boolean =>
  canSee(caller, record) || sendRoute(caller, record) !== undefined;
