import type { Evidence, ResultEnvelope, Status } from "../contracts/index.ts";
import type { ToolContext } from "./handler.ts";

export const succeed = <Data>(context: ToolContext, data: Data, evidence: Evidence[]): ResultEnvelope<Data> => ({
  operation_id: context.operationId,
  status: "ok",
  data,
  error: null,
  evidence,
});

export const refuse = <Data>(
  context: ToolContext,
  status: Exclude<Status, "ok">,
  code: string,
  message: string,
  evidence: Evidence[] = [],
): ResultEnvelope<Data> => ({
  operation_id: context.operationId,
  status,
  data: null,
  error: { code, message, retry_needs_reconcile: false },
  evidence,
});

export const observe = (context: ToolContext, source: string): Evidence => ({
  source,
  observed_at: context.now().toISOString(),
});
