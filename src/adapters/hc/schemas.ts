import { z } from "zod";

export const hcStatus = z.object({
  state: z.string(),
  kind: z.string().nullable().optional(),
  progress: z.number().int().nullable().optional(),
  app: z.string().optional(),
  title: z.string().optional(),
  msg: z.string().optional(),
});
export type HcStatus = z.infer<typeof hcStatus>;

export const hcForeground = z.object({
  pid: z.number().int(),
  name: z.string(),
  argv: z.array(z.string()),
  cwd: z.string(),
});
export type HcForeground = z.infer<typeof hcForeground>;

export const hcTerminal = z.object({
  address: z.string(),
  labels: z.record(z.string(), z.string()),
  argv: z.array(z.string()),
  cwd: z.string(),
  state: z.enum(["live", "finished"]),
  created_ms: z.number().int(),
  name: z.string().nullable().optional(),
  parent: z.string().nullable().optional(),
  status: hcStatus.nullable().optional(),
  status_ms: z.number().int().nullable().optional(),
  turn: z.number().int().optional(),
  reported: z.boolean().optional(),
  reason: z.string().nullable().optional(),
  exit_code: z.number().int().nullable().optional(),
  finished_ms: z.number().int().nullable().optional(),
  foreground: hcForeground.nullable().optional(),
  title: z.string().optional(),
  notify: z.boolean().optional(),
  keep: z.boolean().optional(),
});
export type HcTerminal = z.infer<typeof hcTerminal>;

export const hcCoreInfo = z.object({ id: z.string(), name: z.string() });

export const hcHelloResult = z.object({
  generation: z.number().int(),
  version: z.string(),
  core: hcCoreInfo,
  framed: z.boolean(),
  methods: z.array(z.string()),
  features: z.array(z.string()),
});

export const hcStatusResult = z.object({
  core: hcCoreInfo,
  version: z.string(),
  pid: z.number().int(),
  uptime_ms: z.number().int(),
  live: z.number().int(),
  finished: z.number().int(),
});

export const hcListResult = z.object({
  terminals: z.array(hcTerminal),
  hidden_finished: z.number().int(),
});

export const hcReadResult = z.object({
  text: z.string(),
  complete: z.boolean(),
  how: z.string(),
  why: z.string().nullable().optional(),
});

export type HcWaitResult = {
  terminal: string;
  ended: boolean;
  reason: string;
  turn: number;
  children: HcWaitResult[];
  status?: string | null;
  exit_code?: number | null;
  signal?: number | null;
  from?: string | null;
};

export const hcWaitResult: z.ZodType<HcWaitResult> = z.object({
  terminal: z.string(),
  ended: z.boolean(),
  reason: z.string(),
  turn: z.number().int(),
  children: z.array(z.lazy(() => hcWaitResult)),
  status: z.string().nullable().optional(),
  exit_code: z.number().int().nullable().optional(),
  signal: z.number().int().nullable().optional(),
  from: z.string().nullable().optional(),
});

export const hcSendResult = z.object({
  turn: z.number().int(),
  started: z.boolean().nullable().optional(),
  status: z.string().nullable().optional(),
  wait: hcWaitResult.nullable().optional(),
});

export const hcInterruptResult = z.object({ outcome: z.string(), key: z.string() });

export const hcRunResult = hcTerminal.extend({
  output: z.string().nullable().optional(),
  wait: hcWaitResult.nullable().optional(),
});

export const hcStopResult = z.object({ stopped: z.boolean() });

export const hcRemoveResult = z.object({ removed: z.string() });

export const hcDiscoverResult = z.record(z.string(), z.unknown());

export const hcMachine = z.object({
  name: z.string(),
  target: z.string(),
  id: z.string(),
  host: z.string(),
  version: z.string(),
  state: z.string(),
});

export const hcMachineListResult = z.object({ machines: z.array(hcMachine) });

export const hcSubscribeResult = z.object({
  seq: z.number().int(),
  terminals: z.array(hcTerminal),
});

export const hcEventNotification = z.object({
  seq: z.number().int(),
  type: z.string(),
  terminal: z.string().optional(),
  machine: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
});
export type HcEventNotification = z.infer<typeof hcEventNotification>;

export const hcHeartbeatNotification = z.object({ seq: z.number().int() });

export const hcMissedNotification = z.object({
  seq: z.number().int(),
  terminals: z.array(hcTerminal),
});

export type HcNotification =
  | { method: "event"; params: HcEventNotification }
  | { method: "heartbeat"; params: z.infer<typeof hcHeartbeatNotification> }
  | { method: "missed"; params: z.infer<typeof hcMissedNotification> };

export const hcNotifications = {
  event: hcEventNotification,
  heartbeat: hcHeartbeatNotification,
  missed: hcMissedNotification,
};

const labels = z.record(z.string(), z.string());
const nullableString = z.string().nullable().optional();
const nullableNumber = z.number().nullable().optional();

export const hcMethods = {
  hello: {
    params: z.object({ framed: z.boolean().optional(), generation: z.number().int().nullable().optional() }),
    result: hcHelloResult,
  },
  "rpc.discover": { params: z.object({}), result: hcDiscoverResult },
  "server.stop": { params: z.object({}), result: hcStopResult },
  "server.status": { params: z.object({}), result: hcStatusResult },
  "terminal.list": { params: z.object({ all: z.boolean().optional(), labels: labels.optional() }), result: hcListResult },
  "terminal.get": { params: z.object({ terminal: z.string() }), result: hcTerminal },
  "terminal.read": {
    params: z.object({ terminal: z.string(), lines: z.number().int().optional() }),
    result: hcReadResult,
  },
  "terminal.send": {
    params: z.object({
      terminal: z.string(),
      text: z.string(),
      force: z.boolean().optional(),
      if: z.enum(["idle", "working"]).nullable().optional(),
      timeout: nullableNumber,
      wait: z.boolean().optional(),
    }),
    result: hcSendResult,
  },
  "terminal.wait": {
    params: z.object({
      terminal: nullableString,
      children: z.enum(["any", "all"]).nullable().optional(),
      output: nullableString,
      timeout: nullableNumber,
    }),
    result: hcWaitResult,
  },
  "terminal.interrupt": {
    params: z.object({ terminal: z.string(), timeout: nullableNumber }),
    result: hcInterruptResult,
  },
  "terminal.kill": { params: z.object({ terminal: z.string() }), result: hcTerminal },
  "terminal.run": {
    params: z.object({
      argv: z.array(z.string()).optional(),
      line: nullableString,
      cwd: nullableString,
      env: z.record(z.string(), z.string()).optional(),
      keep: z.boolean().optional(),
      labels: labels.optional(),
      name: nullableString,
      parent: nullableString,
      no_parent: z.boolean().optional(),
      no_notify: z.boolean().optional(),
      rm: z.boolean().optional(),
      timeout: nullableNumber,
      wait: z.boolean().optional(),
    }),
    result: hcRunResult,
  },
  "machine.list": { params: z.object({}), result: hcMachineListResult },
  "terminal.rm": { params: z.object({ terminal: z.string() }), result: hcRemoveResult },
  "terminal.label": { params: z.object({ terminal: z.string(), labels }), result: hcTerminal },
  "events.subscribe": {
    params: z.object({ terminal: nullableString, children_of: nullableString, labels: labels.optional() }),
    result: hcSubscribeResult,
  },
} as const;

export type HcMethodName = keyof typeof hcMethods;
export type HcParams<Method extends HcMethodName> = z.input<(typeof hcMethods)[Method]["params"]>;
export type HcResult<Method extends HcMethodName> = z.output<(typeof hcMethods)[Method]["result"]>;

export const hcRpcRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number().int(),
  method: z.string(),
  params: z.unknown().optional(),
});

export const hcRpcSuccess = z.object({ jsonrpc: z.literal("2.0"), id: z.number().int(), result: z.unknown() });

export const hcRpcFailure = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number().int().nullable(),
  error: z.object({
    code: z.number().int(),
    message: z.string(),
    data: z.object({ kind: z.string().optional(), hint: z.string().optional() }).optional(),
  }),
});
