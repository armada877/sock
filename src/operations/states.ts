import type { OperationState, Status } from "../contracts/index.ts";

export const allowedTransitions: Record<OperationState, OperationState[]> = {
  recorded: ["checked"],
  checked: ["awaiting_user", "submitted", "rejected", "finished"],
  awaiting_user: ["checked"],
  submitted: ["accepted", "uncertain", "rejected"],
  accepted: ["finished"],
  uncertain: ["finished", "awaiting_user"],
  finished: [],
  rejected: [],
};

export function canTransition(from: OperationState, to: OperationState): boolean {
  return allowedTransitions[from].includes(to);
}

export const statePathForStatus: Record<Status, OperationState[]> = {
  ok: ["finished"],
  pending: ["submitted"],
  needs_user: ["awaiting_user"],
  conflict: ["rejected"],
  failed: ["rejected"],
  uncertain: ["submitted", "uncertain"],
};
