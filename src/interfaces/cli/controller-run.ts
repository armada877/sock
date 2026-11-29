import { makeHcHost } from "../../adapters/hc/host.ts";
import { makeHcSender } from "../../adapters/hc/sender.ts";
import { openHcCore, reopenHcCore } from "../../adapters/hc/core.ts";
import { startController } from "../../controller/controller.ts";
import { makeHcEventService } from "../../events/hc-service.ts";
import { createOperations } from "../../operations/operations.ts";
import { markLostOperationsUncertain } from "../../operations/recovery.ts";
import { startPruning } from "../../operations/prune.ts";
import { controllerSocketPath, databasePath, machineRolesPath } from "../../paths.ts";
import { openStore } from "../../store/index.ts";
import type { HcLinkFactory } from "../../backend.ts";
import {
  createDelivery,
  makeSocketAgentRead,
  makeSocketEventsRead,
  makeSocketMessageSend,
  makeSocketReportSubmit,
  makeSocketRoleResolve,
  makeSocketRoster,
  makeSocketStatus,
  makeSocketTaskClose,
  makeSocketTaskDispatch,
} from "../../tools/index.ts";
import { makeSocketOperationGet } from "../../tools/operation-get.ts";

const DRAIN_INTERVAL_MS = 2000;

export type ControllerRun = { stop(): Promise<void> };

export type ControllerRunOptions = {
  session: string;
  openLink: HcLinkFactory;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
};

export async function startControllerRun(options: ControllerRunOptions): Promise<ControllerRun> {
  const { session, openLink, env = process.env } = options;
  const log = options.log ?? ((line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`));
  const hcCore = await openHcCore(openLink);
  const hc = { coreId: () => hcCore.coreId() };
  const store = openStore(databasePath(session, env));
  const now = () => new Date();
  markLostOperationsUncertain(store.db, now);
  const operations = createOperations(store.db, now);
  const stopPruning = startPruning(store.db, now);
  const directory = store.agents;
  const eventService = makeHcEventService({
    core: hcCore,
    openLink,
    directory,
    events: store.events,
    now,
    latestTurnAtSend: store.messages.latestTurnAtSend,
    log,
  });
  const hcHost = makeHcHost(hcCore);
  const host = {
    ...hcHost,
    async info() {
      const info = await hcHost.info();
      return { ...info, healthy: info.healthy && !eventService.isLost() };
    },
  };
  const { targets, tasks, messages } = store;
  const delivery = createDelivery({
    host,
    directory,
    targets,
    tasks,
    messages,
    sender: makeHcSender(hcCore),
    now,
    operations,
  });
  let reconnecting: Promise<void> | undefined;
  const reconnect = () => {
    reconnecting ??= (async () => {
      await reopenHcCore(hcCore, openLink);
      await eventService.reconnect();
    })().finally(() => {
      reconnecting = undefined;
    });
    return reconnecting;
  };
  const controller = await startController({
    socketPath: controllerSocketPath(session, env),
    directory,
    operations,
    hc,
    log,
    reconnect: () => reconnect(),
    handlers: {
      socket_operation_get: makeSocketOperationGet(operations),
      socket_status: makeSocketStatus({ host }),
      socket_roster: makeSocketRoster({ host, directory }),
      socket_role_resolve: makeSocketRoleResolve({
        repoRoot: (repoId) => store.repos.rootOf(repoId),
        machineRolesPath: machineRolesPath(env),
      }),
      socket_agent_read: makeSocketAgentRead({ host, directory }),
      socket_events_read: makeSocketEventsRead({ events: store.events }),
      socket_task_dispatch: makeSocketTaskDispatch({ directory, targets, tasks, messages, delivery }),
      socket_message_send: makeSocketMessageSend({ directory, targets, tasks, messages, delivery }),
      socket_task_close: makeSocketTaskClose({ directory, tasks, messages, events: store.events, delivery, operations }),
      socket_report_submit: makeSocketReportSubmit({ tasks, messages, reports: store.reports, events: store.events }),
    },
  });
  eventService.start();
  const drainTimer = setInterval(() => void delivery.drainTargets().catch(() => undefined), DRAIN_INTERVAL_MS);
  return {
    async stop() {
      clearInterval(drainTimer);
      stopPruning();
      eventService.close();
      await controller.close();
      hcCore.link.close();
      store.close();
    },
  };
}
