import type { HcEventNotification, HcTerminal } from "../adapters/hc/schemas.ts";
import { observedState } from "../contracts/agent.ts";
import type { AgentRecord } from "../contracts/index.ts";
import type { EventStore } from "../store/events.ts";
import type { IdentityDirectory } from "../tools/handler.ts";
import { makeOwnerEvents, type EventSource } from "./owner-events.ts";

export type HcEventMapperDeps = {
  core: { coreId(): string; setCoreId(id: string): void };
  directory: IdentityDirectory;
  events: EventStore;
  now: () => Date;
  latestTurnAtSend?: (instanceId: string) => number | undefined;
  schedule?: (run: () => void, ms: number) => () => void;
  log?: (line: string) => void;
};

export type HcEventMapper = {
  begin(seq: number): void;
  applyEvent(event: HcEventNotification): void;
  applyMissed(seq: number, terminals: HcTerminal[]): void;
  reconcile(terminals: HcTerminal[]): void;
  coreChanged(newCoreId: string): void;
  connectionLost(): void;
  connectionRestored(): void;
};

export const TURN_WAIT_MS = 2_000;

type Next = { state: string | null; kind: string | null };

type Pending = { record: AgentRecord; next: Next; cancel: () => void; heldAt: number };

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

const neverStale = (state: string | null): boolean => state === "blocked" || state === "error";

type Cached = { instanceId: string; state: string | null; kind: string | null; exited: boolean };

const EXIT_TYPES: Record<string, string | undefined> = { finished: undefined, lost: "lost", removed: "removed", restarted: "restarted" };

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const readStatus = (value: unknown): { state: string | null; kind: string | null } => {
  if (typeof value !== "object" || value === null) return { state: null, kind: null };
  const record = value as Record<string, unknown>;
  const state = observedState.safeParse(record.state ?? null);
  return { state: state.success ? state.data : null, kind: text(record.kind) ?? null };
};

export function makeHcEventMapper(deps: HcEventMapperDeps): HcEventMapper {
  const { core, directory, events, now } = deps;
  const { emit, exitRecorded, owners, connection } = makeOwnerEvents(events, now);
  const cache = new Map<string, Cached>();
  const turns = new Map<string, number>();
  const pending = new Map<string, Pending>();
  const settledWithoutTurn = new Set<string>();
  const schedule = deps.schedule ?? defaultSchedule;
  let lastSeq = 0;

  const hcRecords = (): AgentRecord[] =>
    directory.list().filter((record) => record.core_id !== undefined && record.address !== undefined);

  const recordFor = (address: string): AgentRecord | undefined => directory.byTerminal(core.coreId(), address);

  const cached = (record: AgentRecord, address: string): Cached | undefined => {
    const entry = cache.get(address);
    return entry?.instanceId === record.instance_id ? entry : undefined;
  };

  function exit(record: AgentRecord, address: string, reason: string, source: EventSource): void {
    dropPending(address);
    settledWithoutTurn.delete(address);
    const before = cached(record, address);
    const recorded = before?.exited === true || exitRecorded(record);
    cache.set(address, { instanceId: record.instance_id, state: before?.state ?? null, kind: before?.kind ?? null, exited: true });
    if (recorded) return;
    emit(record, "agent_exited", `${record.name} exited.`, source, { core_id: record.core_id, address, reason });
  }

  function dropPending(address: string): Pending | undefined {
    const entry = pending.get(address);
    if (entry === undefined) return undefined;
    entry.cancel();
    pending.delete(address);
    return entry;
  }

  function isStale(record: AgentRecord, next: Next, turn: number | undefined): boolean {
    if (neverStale(next.state) || turn === undefined) return false;
    const sent = deps.latestTurnAtSend?.(record.instance_id);
    if (sent === undefined || turn > sent) return false;
    deps.log?.(`hc owner event dropped=stale agent=${record.name} turn=${turn} sent=${sent}`);
    return true;
  }

  function settle(record: AgentRecord, address: string, next: Next, turn: number | undefined, source: EventSource): boolean {
    if (turn !== undefined) turns.set(address, turn);
    if (isStale(record, next, turn)) {
      cache.set(address, { instanceId: record.instance_id, ...next, exited: false });
      return false;
    }
    return change(record, address, next, source);
  }

  function logHeldEvent(record: AgentRecord, via: "turn" | "fallback", turn: number | undefined, heldAt: number): void {
    deps.log?.(`hc owner event via=${via} agent=${record.name} turn=${turn ?? "none"} gap_ms=${now().getTime() - heldAt}`);
  }

  function flushPending(address: string): void {
    const entry = dropPending(address);
    if (entry === undefined) return;
    if (cached(entry.record, address)?.exited === true) return;
    if (change(entry.record, address, entry.next, "hc event")) logHeldEvent(entry.record, "fallback", turns.get(address), entry.heldAt);
    settledWithoutTurn.add(address);
  }

  function hold(record: AgentRecord, address: string, next: Next): void {
    settledWithoutTurn.delete(address);
    pending.set(address, {
      record,
      next,
      heldAt: now().getTime(),
      cancel: schedule(() => flushPending(address), TURN_WAIT_MS),
    });
  }

  function change(record: AgentRecord, address: string, next: Next, source: EventSource): boolean {
    const before = cached(record, address);
    const knownTurn = turns.get(address);
    cache.set(address, { instanceId: record.instance_id, ...next, exited: false });
    if (before !== undefined && !before.exited && before.state === next.state && before.kind === next.kind) return false;
    const detail: Record<string, unknown> = {
      core_id: record.core_id,
      address,
      from: before === undefined || before.exited ? null : before.state,
      to: next.state,
    };
    if (next.state === "blocked" && next.kind !== null) detail.kind = next.kind;
    if (knownTurn !== undefined) detail.turn = knownTurn;
    emit(record, "agent_status_changed", `${record.name} is ${next.state ?? "without status"}.`, source, detail);
    return true;
  }

  function applyStatus(record: AgentRecord, address: string, next: Next): void {
    flushPending(address);
    const before = cached(record, address);
    if (before?.exited === true) return;
    const leavesWorking = before?.state === "working" && next.state !== "working" && next.state !== null;
    if (leavesWorking) hold(record, address, next);
    else change(record, address, next, "hc event");
  }

  function applyTurn(record: AgentRecord, address: string, event: HcEventNotification): void {
    const turn = typeof event.data.turn === "number" ? event.data.turn : undefined;
    const held = dropPending(address);
    if (held !== undefined && held.record.instance_id === record.instance_id) {
      if (settle(record, address, held.next, turn, "hc event")) logHeldEvent(record, "turn", turn, held.heldAt);
      return;
    }
    if (held !== undefined && cached(held.record, address)?.exited !== true) {
      change(held.record, address, held.next, "hc event");
    }
    if (settledWithoutTurn.delete(address)) {
      if (turn !== undefined) turns.set(address, turn);
      return;
    }
    const state = observedState.safeParse(event.data.state ?? null);
    if (turn !== undefined && state.success && state.data !== null && cached(record, address)?.exited === false) {
      settle(record, address, { state: state.data, kind: null }, turn, "hc event");
    } else if (turn !== undefined) {
      turns.set(address, turn);
    }
  }

  function applyOne(event: HcEventNotification): void {
    if (event.machine !== undefined || event.terminal === undefined) return;
    const address = event.terminal;
    const record = recordFor(address);
    if (record === undefined) return;
    if (event.type === "status") {
      applyStatus(record, address, readStatus(event.data.status));
    } else if (event.type === "turn") {
      applyTurn(record, address, event);
    } else if (event.type in EXIT_TYPES) {
      dropPending(address);
      exit(record, address, EXIT_TYPES[event.type] ?? text(event.data.reason) ?? "finished", "hc event");
    }
  }

  function reconcile(terminals: HcTerminal[]): void {
    const live = new Map(terminals.map((terminal) => [terminal.address, terminal]));
    for (const record of hcRecords()) {
      const address = record.address as string;
      if (record.core_id !== core.coreId()) continue;
      const terminal = live.get(address);
      if (terminal === undefined) exit(record, address, "removed", "hc reconcile");
      else if (terminal.state === "finished") exit(record, address, terminal.reason ?? "finished", "hc reconcile");
      else reconcileLive(record, address, terminal);
    }
  }

  function reconcileLive(record: AgentRecord, address: string, terminal: HcTerminal): void {
    const next = readStatus(terminal.status);
    const before = cached(record, address);
    dropPending(address);
    settledWithoutTurn.delete(address);
    if (terminal.turn !== undefined) turns.set(address, terminal.turn);
    if (before === undefined) {
      cache.set(address, { instanceId: record.instance_id, ...next, exited: exitRecorded(record) });
      return;
    }
    if (before.exited) return;
    settle(record, address, next, terminal.turn, "hc reconcile");
  }

  return {
    begin(seq) {
      lastSeq = seq;
    },

    applyEvent(event) {
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
      applyOne(event);
    },

    applyMissed(seq, terminals) {
      if (seq > lastSeq) lastSeq = seq;
      reconcile(terminals);
    },

    reconcile,

    coreChanged(newCoreId) {
      const oldCoreId = core.coreId();
      if (newCoreId === oldCoreId) return;
      deps.log?.(`hc core id changed from ${oldCoreId} to ${newCoreId}. Socket marks the agents of the old core as exited.`);
      for (const record of hcRecords()) {
        if (record.core_id === oldCoreId) exit(record, record.address as string, "core_changed", "hc reconcile");
      }
      for (const address of [...pending.keys()]) dropPending(address);
      settledWithoutTurn.clear();
      cache.clear();
      turns.clear();
      core.setCoreId(newCoreId);
    },

    connectionLost() {
      connection("connection_lost", owners(hcRecords()), "Socket lost the hc event connection.", "hc event");
    },

    connectionRestored() {
      connection("connection_restored", owners(hcRecords()), "Socket restored the hc event connection.", "hc reconcile");
    },
  };
}
