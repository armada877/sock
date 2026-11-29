import type { HcLink } from "../adapters/hc/link.ts";
import type { HcEventNotification, HcNotification, HcTerminal } from "../adapters/hc/schemas.ts";
import type { HcLinkFactory } from "../backend.ts";
import { makeHcEventMapper, type HcEventMapperDeps } from "./hc-mapper.ts";

export type EventService = { start(): void; reconnect(): Promise<void>; isLost(): boolean; close(): void };

export type HcEventServiceOptions = HcEventMapperDeps & {
  openLink: HcLinkFactory;
  watchdogMs?: number;
};

export const DEFAULT_WATCHDOG_MS = 45_000;

export function makeHcEventService(options: HcEventServiceOptions): EventService {
  const mapper = makeHcEventMapper(options);
  const watchdogMs = options.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  let closed = false;
  let lost = false;
  let current: HcLink | undefined;
  let watchdog: NodeJS.Timeout | undefined;

  const stopWatchdog = () => {
    if (watchdog !== undefined) clearTimeout(watchdog);
    watchdog = undefined;
  };

  const fail = (link?: HcLink) => {
    if (closed) return;
    if (link !== undefined) {
      if (link !== current) return;
      current = undefined;
      stopWatchdog();
      link.close();
    }
    if (!lost) {
      lost = true;
      mapper.connectionLost();
    }
  };

  const armWatchdog = (link: HcLink) => {
    stopWatchdog();
    watchdog = setTimeout(() => fail(link), watchdogMs);
    watchdog.unref();
  };

  const apply = (notification: HcNotification) => {
    if (notification.method === "event") mapper.applyEvent(notification.params as HcEventNotification);
    else if (notification.method === "missed") mapper.applyMissed(notification.params.seq, notification.params.terminals as HcTerminal[]);
  };

  async function connect(): Promise<boolean> {
    if (closed) return false;
    let link: HcLink;
    try {
      link = options.openLink();
    } catch {
      fail();
      return false;
    }
    current = link;
    let buffer: HcNotification[] | undefined = [];
    link.onNotification((notification) => {
      if (link !== current) return;
      armWatchdog(link);
      if (buffer !== undefined) buffer.push(notification);
      else apply(notification);
    });
    link.onClose(() => fail(link));
    try {
      const hello = await link.call("hello", {});
      const subscription = await link.call("events.subscribe", {});
      if (link !== current) return false;
      mapper.begin(subscription.seq);
      mapper.coreChanged(hello.core.id);
      mapper.reconcile(subscription.terminals);
      if (lost) {
        lost = false;
        mapper.connectionRestored();
      }
      const queued = buffer;
      buffer = undefined;
      for (const notification of queued) apply(notification);
      armWatchdog(link);
      return true;
    } catch {
      fail(link);
      return false;
    }
  }

  return {
    start() {
      void connect();
    },
    async reconnect() {
      stopWatchdog();
      const old = current;
      current = undefined;
      old?.close();
      if (!(await connect())) throw new Error("The hc event link did not connect.");
    },
    isLost: () => lost,
    close() {
      closed = true;
      stopWatchdog();
      current?.close();
      current = undefined;
    },
  };
}
