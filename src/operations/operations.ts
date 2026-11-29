import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  operationState,
  type AgentRecord,
  type OperationState,
  type ResultEnvelope,
} from "../contracts/index.ts";
import type { ToolContext } from "../tools/handler.ts";
import { argsHash } from "./canonical.ts";
import { canTransition, statePathForStatus } from "./states.ts";

export type OperationRunner = (context: ToolContext) => Promise<ResultEnvelope<unknown>>;

export type ExecuteParams = {
  caller: AgentRecord;
  tool: string;
  requestId: string;
  input: unknown;
  run: OperationRunner;
};

export type OperationStep = { name: string; state: OperationState; at: string };
export type OperationView = {
  operation_id: string;
  tool: string;
  state: OperationState;
  steps: OperationStep[];
};

export type Operations = {
  execute(params: ExecuteParams): Promise<ResultEnvelope<unknown>>;
  get(callerId: string, operationId: string): OperationView | undefined;
  settleQueued(operationId: string, settlement: QueuedSettlement): void;
};

export type QueuedSettlement = {
  outcome: "finished" | "rejected" | "uncertain";
  update(stored: ResultEnvelope<unknown>): ResultEnvelope<unknown>;
};

type OperationRow = {
  operation_id: string;
  caller_id: string;
  tool: string;
  args_hash: string;
  state: string;
  result_json: string | null;
};

export function failure(
  operationId: string,
  status: "failed" | "conflict" | "uncertain",
  code: string,
  message: string,
  retryNeedsReconcile = false,
): ResultEnvelope<never> {
  return {
    operation_id: operationId,
    status,
    data: null,
    error: { code, message, retry_needs_reconcile: retryNeedsReconcile },
    evidence: [],
  };
}

const READ_TOOLS = new Set([
  "socket_status",
  "socket_roster",
  "socket_role_resolve",
  "socket_agent_read",
  "socket_events_read",
  "socket_operation_get",
]);

export const isReadTool = (tool: string): boolean => READ_TOOLS.has(tool);

function withoutReadData(tool: string, envelope: ResultEnvelope<unknown>): ResultEnvelope<unknown> {
  return isReadTool(tool) ? { ...envelope, data: null } : envelope;
}

function pendingEnvelope(operationId: string): ResultEnvelope<never> {
  return { operation_id: operationId, status: "pending", data: null, error: null, evidence: [] };
}

export function createOperations(db: DatabaseSync, now: () => Date, newId: () => string = randomUUID): Operations {
  const findByRequest = db.prepare(
    "SELECT operation_id, caller_id, tool, args_hash, state, result_json FROM operations WHERE request_id = ?",
  );
  const findById = db.prepare(
    "SELECT operation_id, caller_id, tool, args_hash, state, result_json FROM operations WHERE operation_id = ? AND caller_id = ?",
  );
  const findByOperationId = db.prepare(
    "SELECT operation_id, caller_id, tool, args_hash, state, result_json FROM operations WHERE operation_id = ?",
  );
  const insertOperation = db.prepare(
    `INSERT INTO operations (operation_id, request_id, caller_id, tool, args_hash, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'recorded', ?, ?)`,
  );
  const insertStep = db.prepare(
    `INSERT INTO operation_steps (operation_id, seq, name, state, result_json, at)
     VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM operation_steps WHERE operation_id = ?), ?, ?, ?, ?)`,
  );
  const updateState = db.prepare("UPDATE operations SET state = ?, updated_at = ? WHERE operation_id = ?");
  const updateResult = db.prepare("UPDATE operations SET result_json = ? WHERE operation_id = ?");
  const selectSteps = db.prepare(
    "SELECT name, state, at FROM operation_steps WHERE operation_id = ? ORDER BY seq",
  );

  function recordStep(operationId: string, name: string, state: OperationState, result?: unknown): void {
    const at = now().toISOString();
    insertStep.run(operationId, operationId, name, state, result === undefined ? null : JSON.stringify(result), at);
    updateState.run(state, at, operationId);
  }

  function advance(operationId: string, from: OperationState, to: OperationState, name: string): OperationState {
    if (!canTransition(from, to)) throw new Error(`operation cannot move from ${from} to ${to}`);
    recordStep(operationId, name, to);
    return to;
  }

  function finish(
    operationId: string,
    from: OperationState,
    tool: string,
    envelope: ResultEnvelope<unknown>,
    path: OperationState[] = statePathForStatus[envelope.status],
  ): void {
    let state = from;
    for (const next of path) state = advance(operationId, state, next, envelope.status);
    updateResult.run(JSON.stringify(withoutReadData(tool, envelope)), operationId);
  }

  async function readAgain(operationId: string, params: ExecuteParams): Promise<ResultEnvelope<unknown>> {
    const envelope = await params.run({ caller: params.caller, operationId, now });
    return { ...envelope, operation_id: operationId };
  }

  async function replay(row: OperationRow, params: ExecuteParams, hash: string): Promise<ResultEnvelope<unknown>> {
    if (row.caller_id !== params.caller.agent_id || row.args_hash !== hash) {
      return failure(
        `rejected-${newId()}`,
        "conflict",
        "request_id_reused",
        "This request_id belongs to a different request.",
      );
    }
    if (isReadTool(row.tool)) return readAgain(row.operation_id, params);
    if (row.result_json !== null) return JSON.parse(row.result_json) as ResultEnvelope<unknown>;
    return pendingEnvelope(row.operation_id);
  }

  return {
    async execute(params) {
      const hash = argsHash(params.input);
      const existing = findByRequest.get(params.requestId) as OperationRow | undefined;
      if (existing) return replay(existing, params, hash);

      const operationId = newId();
      db.exec("BEGIN");
      try {
        insertOperation.run(
          operationId,
          params.requestId,
          params.caller.agent_id,
          params.tool,
          hash,
          now().toISOString(),
          now().toISOString(),
        );
        recordStep(operationId, "recorded", "recorded");
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      const checked = advance(operationId, "recorded", "checked", "checked");
      let envelope: ResultEnvelope<unknown>;
      try {
        envelope = await params.run({ caller: params.caller, operationId, now });
      } catch (error) {
        const message = error instanceof Error ? error.message : "handler failed";
        envelope = failure(operationId, "uncertain", "handler_error", message.slice(0, 500), true);
        finish(operationId, checked, params.tool, envelope, statePathForStatus.uncertain);
        return envelope;
      }
      const stored = { ...envelope, operation_id: operationId };
      finish(operationId, checked, params.tool, stored);
      return stored;
    },

    settleQueued(operationId, settlement) {
      const row = findByOperationId.get(operationId) as OperationRow | undefined;
      if (!row || row.result_json === null) return;
      if (row.state !== "submitted" && row.state !== "awaiting_user") return;
      const stored = settlement.update(JSON.parse(row.result_json) as ResultEnvelope<unknown>);
      const outcomePath: OperationState[] =
        settlement.outcome === "finished" ? ["accepted", "finished"] : [settlement.outcome];
      const path: OperationState[] = row.state === "awaiting_user" ? ["checked", "submitted", ...outcomePath] : outcomePath;
      db.exec("BEGIN");
      try {
        let state = operationState.parse(row.state);
        for (const next of path) state = advance(operationId, state, next, stored.status);
        updateResult.run(JSON.stringify(withoutReadData(row.tool, stored)), operationId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    get(callerId, operationId) {
      const row = findById.get(operationId, callerId) as OperationRow | undefined;
      if (!row) return undefined;
      const steps = (selectSteps.all(operationId) as OperationStep[]).map((step) => ({
        name: step.name,
        state: operationState.parse(step.state),
        at: step.at,
      }));
      return {
        operation_id: row.operation_id,
        tool: row.tool,
        state: operationState.parse(row.state),
        steps,
      };
    },
  };
}
