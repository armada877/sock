import type { AgentRecord, ResultEnvelope } from "../contracts/index.ts";

export type ToolContext = { caller: AgentRecord; operationId: string; now: () => Date };
export type ToolHandler<Input, Data> = (input: Input, context: ToolContext) => Promise<ResultEnvelope<Data>>;
export type IdentityDirectory = {
  list(): AgentRecord[];
  byTerminal(coreId: string, address: string): AgentRecord | undefined;
};
