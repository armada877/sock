import type { AgentRecord, ObservedState } from "../contracts/index.ts";
import type { IdentityDirectory } from "../tools/handler.ts";

export type ReadSource = "visible" | "recent" | "recent-unwrapped" | "detection";

export type TerminalKey = { core_id: string; address: string };

export type HostTerminal = {
  key: TerminalKey;
  name: string | null;
  status: ObservedState;
  blocked_kind: string | null;
  cwd: string | null;
  session?: string;
};

export type HostInfo = {
  version: string | null;
  compatible: boolean;
  healthy: boolean;
};

export type HostRead = { text: string; truncated: boolean };

export type HostEvidence = {
  info: string;
  list: string;
  get(name: string): string;
  send(name: string): string;
  read(name: string, source: ReadSource, lines: number): string;
};

export type TerminalHost = {
  info(): Promise<HostInfo>;
  list(): Promise<HostTerminal[]>;
  get(record: AgentRecord): Promise<HostTerminal>;
  read(record: AgentRecord, source: ReadSource, lines: number): Promise<HostRead>;
  evidence: HostEvidence;
};

export const keyOfRecord = (record: AgentRecord): TerminalKey | undefined => {
  if (record.core_id !== undefined && record.address !== undefined) return { core_id: record.core_id, address: record.address };
  return undefined;
};

export const keyText = (key: TerminalKey): string => `core:${key.core_id}:${key.address}`;

export const recordForKey = (directory: IdentityDirectory, key: TerminalKey): AgentRecord | undefined =>
  directory.byTerminal(key.core_id, key.address);
