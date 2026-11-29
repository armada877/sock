import type { HcEventNotification, HcTerminal } from "../../src/adapters/hc/schemas.ts";
import { makeHcEventMapper } from "../../src/events/hc-mapper.ts";
import { openStore } from "../../src/store/index.ts";
import { agentFor } from "../controller-ops/helpers.ts";

export const CORE_ID = "core-1";

export const hcTerminal = (address: string, extra: Partial<HcTerminal> = {}): HcTerminal => ({
  address,
  labels: {},
  argv: ["claude"],
  cwd: "/work",
  state: "live",
  created_ms: 1,
  ...extra,
});

export const hcEvent = (seq: number, type: string, terminal: string, data: Record<string, unknown> = {}): HcEventNotification => ({
  seq,
  type,
  terminal,
  data,
});

export const statusEvent = (seq: number, terminal: string, state: string | null, kind?: string): HcEventNotification =>
  hcEvent(seq, "status", terminal, { status: state === null ? null : { state, ...(kind === undefined ? {} : { kind }) }, records: {} });

export function hcStore() {
  const store = openStore(":memory:");
  store.agents.add(agentFor("orch", "t1", { role: "orchestrator", core_id: CORE_ID, address: "t1" }));
  store.agents.add(agentFor("worker", "t1", { owner_id: "agent-orch", core_id: CORE_ID, address: "t2" }));
  return store;
}

export const coreHolder = (id = CORE_ID) => {
  let current = id;
  return {
    coreId: () => current,
    setCoreId(next: string) {
      current = next;
    },
  };
};

export const hcMapperSetup = (log?: (line: string) => void) => {
  const store = hcStore();
  const mapper = makeHcEventMapper({
    core: coreHolder(),
    directory: store.agents,
    events: store.events,
    now: () => new Date("2026-10-31T05:00:00.000Z"),
    log,
  });
  mapper.begin(0);
  return { store, mapper, ownerEvents: () => store.events.readAfter("agent-orch", 0, 100) };
};
