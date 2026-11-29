import { observedState, type ObservedState } from "../../contracts/index.ts";
import { SUPPORTED_HC_GENERATION } from "../../version.ts";
import type { HostTerminal, TerminalHost } from "../host.ts";
import type { HcCore } from "./core.ts";
import { HcError } from "./link.ts";
import { hcMethods, type HcTerminal } from "./schemas.ts";

const requiredMethods = Object.keys(hcMethods);

const stateOf = (terminal: HcTerminal): ObservedState => {
  const word = terminal.status?.state;
  const parsed = observedState.safeParse(word);
  return parsed.success ? parsed.data : null;
};

const terminalOf = (coreId: string, terminal: HcTerminal): HostTerminal => {
  const status = stateOf(terminal);
  return {
    key: { core_id: coreId, address: terminal.address },
    name: terminal.name ?? null,
    status,
    blocked_kind: status === "blocked" ? (terminal.status?.kind ?? null) : null,
    cwd: terminal.foreground?.cwd ?? terminal.cwd,
  };
};

export const makeHcHost = (core: HcCore): TerminalHost => {
  const live = async (address: string): Promise<HcTerminal> => {
    const terminal = await core.link.call("terminal.get", { terminal: address });
    if (terminal.state !== "live") throw new HcError("hc_not_found", `hc terminal ${address} is not live`);
    return terminal;
  };
  const addressOf = (record: { core_id?: string; address?: string }): string => {
    if (record.address === undefined || record.core_id !== core.coreId()) {
      throw new HcError("hc_not_found", "This agent has no terminal on this hc core.");
    }
    return record.address;
  };
  return {
    async info() {
      const compatible =
        core.hello.generation === SUPPORTED_HC_GENERATION && requiredMethods.every((method) => core.hello.methods.includes(method));
      const base = { version: core.hello.version, compatible };
      try {
        await core.link.call("server.status", {});
        return { ...base, healthy: true };
      } catch (error) {
        if (error instanceof HcError && error.code === "hc_unavailable") return { ...base, compatible: false, healthy: false };
        throw error;
      }
    },
    async list() {
      const { terminals } = await core.link.call("terminal.list", {});
      return terminals.filter((terminal) => terminal.state === "live").map((terminal) => terminalOf(core.coreId(), terminal));
    },
    async get(record) {
      return terminalOf(core.coreId(), await live(addressOf(record)));
    },
    async read(record, _source, lines) {
      const read = await core.link.call("terminal.read", { terminal: addressOf(record), lines });
      return { text: read.text, truncated: !read.complete };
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
