import { createConnection } from "node:net";
import { z } from "zod";
import { hcHelloResult, hcStatusResult } from "../../src/adapters/hc/schemas.ts";
import { openRawClient } from "./raw-client.ts";

export const CORE_VERSION_LIMIT_MS = 5000;

export const holderInfo = z.object({
  pid: z.number().int().min(0),
  instance: z.string(),
  current: z.boolean(),
  terminals: z.number().int().min(0),
});

export type Holder = z.infer<typeof holderInfo>;

const statusHolders = z.object({ holders: z.array(holderInfo) });

export type CoreFacts = { hello: string; status: string; holders: Holder[]; corePid: number; coreId: string };

export class CoreReadFailure extends Error {}

async function callChecked(
  call: () => Promise<{ ok: true; result: unknown } | { ok: false; kind: string; message: string }>,
  what: string,
): Promise<unknown> {
  const reply = await call();
  if (!reply.ok) throw new CoreReadFailure(`${what} failed: ${reply.kind}`);
  return reply.result;
}

export async function readCoreFacts(socketPath: string, limitMs: number = CORE_VERSION_LIMIT_MS): Promise<CoreFacts> {
  const socket = createConnection(socketPath);
  const client = openRawClient({ input: socket, output: socket, close: () => socket.destroy() });
  const timer = setTimeout(() => client.close(), limitMs);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", () => reject(new CoreReadFailure("The core socket did not accept a connection.")));
    });
    const hello = hcHelloResult.safeParse(await callChecked(() => client.call("hello", {}, limitMs), "hello"));
    if (!hello.success) throw new CoreReadFailure("The hello reply has an unknown shape.");
    const rawStatus = await callChecked(() => client.call("server.status", {}, limitMs), "server.status");
    const status = hcStatusResult.safeParse(rawStatus);
    const holders = statusHolders.safeParse(rawStatus);
    if (!status.success || !holders.success) throw new CoreReadFailure("The server.status reply has an unknown shape.");
    return { hello: hello.data.version, status: status.data.version, holders: holders.data.holders, corePid: status.data.pid, coreId: status.data.core.id };
  } finally {
    clearTimeout(timer);
    client.close();
  }
}
