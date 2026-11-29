import { z } from "zod";

export const operationState = z.enum([
  "recorded",
  "checked",
  "awaiting_user",
  "submitted",
  "accepted",
  "uncertain",
  "finished",
  "rejected",
]);
export type OperationState = z.infer<typeof operationState>;

export const deliveryState = z.enum(["queued", "submitted", "activity_seen", "report_received", "rejected", "uncertain"]);
export type DeliveryState = z.infer<typeof deliveryState>;
