import type { ResultEnvelope } from "../contracts/index.ts";
import type { DeliveryResult } from "./delivery.ts";
import type { ToolContext } from "./handler.ts";
import { observe, refuse, succeed } from "./result.ts";

export type DeliveryEvidence = { get: string; send: string };

const CONFLICT_CODES = new Set(["target_replaced", "target_not_live", "instance_changed"]);

export const statusForRejectCode = (code: string): "conflict" | "needs_user" | "failed" => {
  if (CONFLICT_CODES.has(code)) return "conflict";
  return code === "target_not_dedicated" ? "needs_user" : "failed";
};

export const envelopeForDelivery = <Data>(
  context: ToolContext,
  result: DeliveryResult,
  data: Data,
  ids: string,
  evidenceText: DeliveryEvidence,
): ResultEnvelope<Data> => {
  const withData = (envelope: ResultEnvelope<Data>): ResultEnvelope<Data> => ({ ...envelope, data });
  const evidence = [observe(context, evidenceText.get)];
  switch (result.kind) {
    case "sent":
      return succeed(context, data, [observe(context, evidenceText.send)]);
    case "uncertain":
      return {
        ...withData(refuse(context, "uncertain", "delivery_uncertain", `Delivery is not confirmed. ${ids}`, [
          observe(context, evidenceText.send),
        ])),
        error: { code: "delivery_uncertain", message: `Delivery is not confirmed. ${ids}`, retry_needs_reconcile: true },
      };
    case "rejected":
      return withData(
        refuse(context, statusForRejectCode(result.code), result.code, result.message, evidence),
      );
    case "blocked":
      return withData(refuse(context, "needs_user", "target_blocked", `The target is blocked. ${ids}`, evidence));
    case "waiting":
    case "empty":
      return {
        operation_id: context.operationId,
        status: "pending",
        data,
        error: { code: "queued", message: `Queued. ${ids}`, retry_needs_reconcile: false },
        evidence: [],
      };
  }
};
