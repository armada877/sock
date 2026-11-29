import { z } from "zod";
import { identifier, name, provider, role, timestamp, transport, absolutePath } from "./primitives.ts";

export const agentRecord = z.strictObject({
  agent_id: identifier,
  instance_id: identifier,
  name,
  role,
  owner_id: identifier.nullable(),
  repo_id: identifier.nullable(),
  scope: z.array(absolutePath).max(64),
  provider,
  model: z.string().min(1).max(64),
  transport,
  created_at: timestamp,
  machine_id: identifier.optional(),
  core_id: identifier.optional(),
  address: z.string().min(1).max(64).regex(/^t[0-9]+$/).optional(),
});
export type AgentRecord = z.infer<typeof agentRecord>;

export const observedState = z.enum(["idle", "working", "blocked", "done", "error"]).nullable();
export type ObservedState = z.infer<typeof observedState>;
