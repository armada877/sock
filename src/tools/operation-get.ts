import type { z } from "zod";
import type { socketOperationGetInput, socketOperationGetOutput } from "../contracts/index.ts";
import { failure, type Operations } from "../operations/operations.ts";
import type { ToolHandler } from "./handler.ts";

export function makeSocketOperationGet(operations: Operations): ToolHandler<z.infer<typeof socketOperationGetInput>, z.infer<typeof socketOperationGetOutput>> {
  return async (input, context) => {
    const view = operations.get(context.caller.agent_id, input.operation_id);
    if (!view) {
      return failure(context.operationId, "failed", "operation_not_found", "No operation with this id is visible to the caller.");
    }
    return {
      operation_id: context.operationId,
      status: "ok",
      data: {
        state: view.state,
        steps: view.steps.map((step) => ({ step: step.name, state: step.state, detail: step.at })),
        unresolved: view.state === "uncertain" || view.state === "awaiting_user" ? [view.operation_id] : [],
      },
      error: null,
      evidence: [{ source: "socket journal", observed_at: context.now().toISOString() }],
    };
  };
}
