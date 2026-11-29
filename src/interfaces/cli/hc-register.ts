import type { HcLink } from "../../adapters/hc/link.ts";
import { HcError } from "../../adapters/hc/link.ts";
import type { Role } from "../../contracts/index.ts";

export const ROLE_RANK: Record<Role, string> = {
  hypervisor: "1",
  assistant: "1.5",
  orchestrator: "3",
  worker: "4",
};

export function checkLocalAddress(address: string): void {
  if (address.includes("/")) throw new Error(`The terminal ${address} is on another machine. Socket supports only local terminals.`);
}

export async function resolveHcTerminal(link: HcLink, address: string): Promise<{ coreId: string }> {
  checkLocalAddress(address);
  const status = await link.call("server.status", {});
  try {
    const terminal = await link.call("terminal.get", { terminal: address });
    if (terminal.state !== "live") throw new Error(`The terminal ${address} is not live.`);
    return { coreId: status.core.id };
  } catch (error) {
    if (error instanceof HcError && error.code === "hc_not_found") throw new Error(`The terminal ${address} was not found.`);
    throw error;
  }
}

export type LabelSetter = (labels: Record<string, string>) => Promise<void>;

export function labelSetterFor(link: HcLink, address: string): LabelSetter {
  return async (labels) => {
    await link.call("terminal.label", { terminal: address, labels });
  };
}

export async function applyDisplayLabels(setLabels: LabelSetter, role: Role, warn: (line: string) => void): Promise<void> {
  try {
    await setLabels({ role, rank: ROLE_RANK[role] });
  } catch (error) {
    warn(`Warning: the labels were not set: ${error instanceof Error ? error.message : String(error)}`);
  }
}
