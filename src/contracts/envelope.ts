import { z } from "zod";
import { identifier, shortText, timestamp, boundedList } from "./primitives.ts";

export const status = z.enum(["ok", "pending", "needs_user", "conflict", "uncertain", "failed"]);
export type Status = z.infer<typeof status>;

export const toolError = z.strictObject({
  code: z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/),
  message: shortText,
  retry_needs_reconcile: z.boolean(),
});
export type ToolError = z.infer<typeof toolError>;

export const evidence = z.strictObject({
  source: shortText,
  observed_at: timestamp,
});
export type Evidence = z.infer<typeof evidence>;

export const resultEnvelope = <Data extends z.ZodType>(data: Data) =>
  z.strictObject({
    operation_id: identifier,
    status,
    data: data.nullable(),
    error: toolError.nullable(),
    evidence: boundedList(evidence),
  });
export type ResultEnvelope<Data> = {
  operation_id: string;
  status: Status;
  data: Data | null;
  error: ToolError | null;
  evidence: Evidence[];
};
