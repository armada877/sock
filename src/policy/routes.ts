import type { AgentRecord } from "../contracts/index.ts";

export type SendRoute =
  | "caller_owns_target"
  | "target_owns_caller"
  | "orchestrator_to_hypervisor"
  | "hypervisor_to_orchestrator";

const widenedRoute = (caller: AgentRecord, target: AgentRecord): SendRoute | undefined => {
  if (caller.role === "orchestrator" && target.role === "hypervisor") return "orchestrator_to_hypervisor";
  if (caller.role === "hypervisor" && target.role === "orchestrator") return "hypervisor_to_orchestrator";
  return undefined;
};

export const sendRoute = (caller: AgentRecord, target: AgentRecord): SendRoute | undefined => {
  if (caller.role === "worker") return undefined;
  if (target.agent_id === caller.owner_id) return "target_owns_caller";
  if (target.owner_id === caller.agent_id) return "caller_owns_target";
  return widenedRoute(caller, target);
};

export const canDispatch = (caller: AgentRecord, target: AgentRecord): boolean =>
  caller.role !== "worker" && target.owner_id === caller.agent_id;
