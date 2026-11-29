import { HcError } from "../../src/adapters/hc/link.ts";
import type { HostTerminal, TerminalHost } from "../../src/adapters/host.ts";
import type { AgentRecord } from "../../src/contracts/index.ts";
import type { IdentityDirectory, ToolContext } from "../../src/tools/handler.ts";
import { agent, now } from "../contracts/fixtures.ts";

export type FakeHostSetup = {
  terminals?: HostTerminal[];
  readText?: string;
  readTruncated?: boolean;
  healthy?: boolean;
  compatible?: boolean;
  getAddress?: string;
  failInfo?: unknown;
  failList?: unknown;
  failGet?: unknown;
  failRead?: unknown;
};

export const liveTerminal = (address: string, overrides: Partial<HostTerminal> = {}): HostTerminal => ({
  key: { core_id: "core-1", address },
  name: null,
  status: "idle",
  blocked_kind: null,
  cwd: "/work/socket",
  ...overrides,
});

export const defaultTerminals = (): HostTerminal[] => [liveTerminal("t2"), liveTerminal("t3", { status: "working" })];

export const hostWith = (setup: FakeHostSetup = {}): TerminalHost => {
  const terminals = setup.terminals ?? defaultTerminals();
  return {
    async info() {
      if (setup.failInfo !== undefined) throw setup.failInfo;
      return { version: "0.1.15", compatible: setup.compatible ?? true, healthy: setup.healthy ?? true };
    },
    async list() {
      if (setup.failList !== undefined) throw setup.failList;
      return terminals;
    },
    async get() {
      if (setup.failGet !== undefined) throw setup.failGet;
      const found = terminals.find((terminal) => terminal.key.address === (setup.getAddress ?? "t2"));
      if (found === undefined) throw new HcError("hc_not_found", "not found");
      return found;
    },
    async read() {
      if (setup.failRead !== undefined) throw setup.failRead;
      return { text: setup.readText ?? "line one\nline two\nline three\n", truncated: setup.readTruncated ?? false };
    },
    evidence: {
      info: "hc server.status",
      list: "hc terminal.list",
      get: (name) => `hc terminal.get ${name}`,
      send: (name) => `hc terminal.send ${name}`,
      read: (name, _source, lines) => `hc terminal.read ${name} --lines ${lines}`,
    },
  };
};

export const record = (overrides: Partial<AgentRecord>): AgentRecord => ({ ...(agent as AgentRecord), ...overrides });

export const hypervisor = record({ agent_id: "hv", instance_id: "i-hv", name: "hv", role: "hypervisor", owner_id: null, repo_id: null, core_id: "core-1", address: "t0" });
export const assistant = record({ agent_id: "as", instance_id: "i-as", name: "as", role: "assistant", owner_id: "hv", repo_id: null, core_id: "core-1", address: "t9" });
export const orchestrator = record({ agent_id: "orch", instance_id: "i-orch", name: "orch-a", role: "orchestrator", owner_id: null, core_id: "core-1", address: "t3" });
export const otherOrchestrator = record({ agent_id: "orch2", instance_id: "i-orch2", name: "orch-b", role: "orchestrator", owner_id: null, repo_id: "other", core_id: "core-1", address: "t5" });
export const worker = record({ agent_id: "wk", instance_id: "i-wk", name: "worker-a", role: "worker", owner_id: "orch", core_id: "core-1", address: "t2" });
export const otherWorker = record({ agent_id: "wk2", instance_id: "i-wk2", name: "worker-b", role: "worker", owner_id: "orch2", core_id: "core-1", address: "t6" });

export const allRecords = [hypervisor, assistant, orchestrator, otherOrchestrator, worker, otherWorker];

export const directoryOf = (records: AgentRecord[]): IdentityDirectory => ({
  list: () => records,
  byTerminal: (coreId, address) => records.find((candidate) => candidate.core_id === coreId && candidate.address === address),
});

export const contextFor = (caller: AgentRecord): ToolContext => ({
  caller,
  operationId: "op-1",
  now: () => new Date(now),
});
