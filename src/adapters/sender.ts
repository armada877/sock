import type { AgentRecord } from "../contracts/index.ts";

export type SendOutcome = "activity_seen" | "not_sent" | "busy" | "uncertain";

export type SendResult = { outcome: SendOutcome; turn: number | null };

export type SendObserved = "idle" | "done";

export type TextSender = {
  submit(record: AgentRecord, text: string, observed: SendObserved): Promise<SendResult>;
};
