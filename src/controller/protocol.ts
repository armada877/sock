import { z } from "zod";

export const request = z.union([
  z.strictObject({ method: z.literal("hello"), terminal: z.string().min(1).max(64).regex(/^t[0-9]+$/) }),
  z.strictObject({ method: z.literal("reconnect") }),
  z.strictObject({ method: z.literal("tool.call"), tool: z.string().min(1).max(64), input: z.unknown() }),
]);
export type Request = z.infer<typeof request>;

export type ProtocolError = { code: string; message: string };
export type Response =
  | { ok: true; caller_id?: string; result?: unknown }
  | { ok: false; error: ProtocolError };
