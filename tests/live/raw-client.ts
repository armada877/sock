import { readLines } from "../../src/framing/lines.ts";
import type { HcTransport } from "../../src/adapters/hc/link.ts";

export type RawReply = { ok: true; result: unknown } | { ok: false; kind: string; message: string };
export type RawNotification = { method: string; params: unknown };

export type RawClient = {
  call(method: string, params: unknown, timeoutMs?: number): Promise<RawReply>;
  onNotification(handler: (notification: RawNotification) => void): void;
  close(): void;
};

const CALL_TIMEOUT_MS = 20_000;
const MESSAGE_LIMIT = 200;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export function openRawClient(transport: HcTransport): RawClient {
  const pending = new Map<number, (reply: RawReply) => void>();
  const handlers: Array<(notification: RawNotification) => void> = [];
  let nextId = 1;
  let ended = false;

  const failAll = (message: string) => {
    ended = true;
    for (const [id, settle] of pending) {
      pending.delete(id);
      settle({ ok: false, kind: "closed", message });
    }
  };

  const onLine = (line: string) => {
    let frame: Record<string, unknown>;
    try {
      frame = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (typeof frame.id === "number") {
      const settle = pending.get(frame.id);
      if (settle === undefined) return;
      pending.delete(frame.id);
      if ("error" in frame) {
        const error = asRecord(frame.error);
        const kind = asRecord(error.data).kind;
        settle({
          ok: false,
          kind: typeof kind === "string" ? kind : "none",
          message: String(error.message ?? "").slice(0, MESSAGE_LIMIT),
        });
      } else settle({ ok: true, result: frame.result });
      return;
    }
    if (typeof frame.method === "string") {
      for (const handler of handlers) handler({ method: frame.method, params: frame.params });
    }
  };

  readLines(transport.input, onLine, () => failAll("line too large"));
  transport.input.on("end", () => failAll("closed"));
  transport.input.on("close", () => failAll("closed"));
  transport.input.on("error", () => failAll("failed"));
  transport.output.on("error", () => failAll("failed"));

  return {
    call(method, params, timeoutMs = CALL_TIMEOUT_MS) {
      if (ended) return Promise.resolve({ ok: false, kind: "closed", message: "closed" });
      const id = nextId++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, kind: "timeout", message: `${method} timed out` });
        }, timeoutMs);
        pending.set(id, (reply) => {
          clearTimeout(timer);
          resolve(reply);
        });
        transport.output.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    onNotification(handler) {
      handlers.push(handler);
    },
    close() {
      failAll("closed");
      transport.close();
    },
  };
}
