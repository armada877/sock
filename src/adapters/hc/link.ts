import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { readLines } from "../../framing/lines.ts";
import {
  hcMethods,
  hcNotifications,
  hcRpcFailure,
  hcRpcSuccess,
  type HcMethodName,
  type HcNotification,
  type HcParams,
  type HcResult,
} from "./schemas.ts";

export type HcErrorCode =
  | "hc_unavailable"
  | "hc_reply_invalid"
  | "hc_params_invalid"
  | "hc_not_found"
  | "hc_conflict"
  | "hc_blocked"
  | "hc_finished"
  | "hc_rejected";

export class HcError extends Error {
  readonly code: HcErrorCode;
  readonly kind: string | undefined;
  readonly hint: string | undefined;

  constructor(code: HcErrorCode, message: string, detail: { kind?: string; hint?: string } = {}) {
    super(message);
    this.code = code;
    this.kind = detail.kind;
    this.hint = detail.hint;
  }
}

const codeForKind = (kind: string | undefined): HcErrorCode => {
  switch (kind) {
    case "not_found":
      return "hc_not_found";
    case "conflict":
      return "hc_conflict";
    case "blocked":
      return "hc_blocked";
    case "finished":
      return "hc_finished";
    default:
      return "hc_rejected";
  }
};

export type HcTransport = { input: Readable; output: Writable; close(): void };

export const DEFAULT_HC_ARGV = ["hc", "connect"];

export function spawnHcConnect(argv: string[] = DEFAULT_HC_ARGV): HcTransport {
  const [command, ...args] = argv;
  if (command === undefined) throw new HcError("hc_unavailable", "The hc connect command is empty.");
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
  child.on("error", () => child.stdout.destroy());
  child.stdin.on("error", () => undefined);
  return {
    input: child.stdout,
    output: child.stdin,
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

export type HcLinkOptions = { timeoutMs?: number };

export type HcLink = {
  call<Method extends HcMethodName>(method: Method, params: HcParams<Method>, timeoutMs?: number): Promise<HcResult<Method>>;
  onNotification(handler: (notification: HcNotification) => void): void;
  onClose(handler: () => void): void;
  close(): void;
};

export const DEFAULT_CALL_TIMEOUT_MS = 10_000;

type Pending = {
  method: HcMethodName;
  resolve(value: unknown): void;
  reject(error: HcError): void;
  timer: NodeJS.Timeout;
};

const notificationFrame = z.object({ jsonrpc: z.literal("2.0"), method: z.string(), params: z.unknown() });

export function makeHcLink(transport: HcTransport, options: HcLinkOptions = {}): HcLink {
  const defaultTimeout = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  const handlers: Array<(notification: HcNotification) => void> = [];
  const closeHandlers: Array<() => void> = [];
  let nextId = 1;
  let ended = false;

  const failAll = (message: string) => {
    const firstEnd = !ended;
    ended = true;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new HcError("hc_unavailable", message));
    }
    if (firstEnd) for (const handler of closeHandlers) handler();
  };

  const deliverNotification = (frame: z.infer<typeof notificationFrame>) => {
    if (frame.method !== "event" && frame.method !== "heartbeat" && frame.method !== "missed") return;
    const checked = hcNotifications[frame.method].safeParse(frame.params);
    if (!checked.success) return;
    const notification = { method: frame.method, params: checked.data } as HcNotification;
    for (const handler of handlers) handler(notification);
  };

  const settle = (id: number, work: (entry: Pending) => void) => {
    const entry = pending.get(id);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    work(entry);
  };

  const onLine = (line: string) => {
    if (line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const failure = hcRpcFailure.safeParse(parsed);
    if (failure.success && failure.data.id !== null) {
      const { error } = failure.data;
      const kind = error.data?.kind;
      settle(failure.data.id, (entry) =>
        entry.reject(new HcError(codeForKind(kind), error.message, { kind, hint: error.data?.hint })),
      );
      return;
    }
    const success = hcRpcSuccess.safeParse(parsed);
    if (success.success) {
      settle(success.data.id, (entry) => {
        const checked = hcMethods[entry.method].result.safeParse(success.data.result);
        if (checked.success) entry.resolve(checked.data);
        else entry.reject(new HcError("hc_reply_invalid", `hc ${entry.method} gave an unexpected reply`));
      });
      return;
    }
    const notification = notificationFrame.safeParse(parsed);
    if (notification.success && !("id" in (parsed as object))) deliverNotification(notification.data);
  };

  readLines(transport.input, onLine, () => failAll("hc sent a line that is too large"));
  transport.input.on("end", () => failAll("hc closed the connection"));
  transport.input.on("close", () => failAll("hc closed the connection"));
  transport.input.on("error", () => failAll("hc connection failed"));
  transport.output.on("error", () => failAll("hc connection failed"));

  return {
    call(method, params, timeoutMs = defaultTimeout) {
      if (ended) return Promise.reject(new HcError("hc_unavailable", "The hc connection is closed."));
      const checked = hcMethods[method].params.safeParse(params);
      if (!checked.success) {
        return Promise.reject(new HcError("hc_params_invalid", `Parameters for hc ${method} are not valid`));
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new HcError("hc_unavailable", `hc ${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer });
        transport.output.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: checked.data })}\n`);
      });
    },
    onNotification(handler) {
      handlers.push(handler);
    },
    onClose(handler) {
      if (ended) queueMicrotask(handler);
      else closeHandlers.push(handler);
    },
    close() {
      failAll("The hc connection is closed.");
      transport.close();
    },
  };
}
