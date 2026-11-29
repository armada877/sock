import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallerKey } from "../../controller/client.ts";
import { makeControllerLink } from "./link.ts";
import { createMcpServer } from "./server.ts";

export function callerFromEnv(env: NodeJS.ProcessEnv): CallerKey {
  const terminal = env.HC_TERMINAL_ID;
  if (!terminal) throw new Error("HC_TERMINAL_ID is not set");
  return { terminal };
}

export async function runMcpStdio(socketPath: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const link = makeControllerLink(socketPath, callerFromEnv(env));
  const server = createMcpServer((tool, input) => link.call(tool, input));
  server.onclose = () => link.close();
  await server.connect(new StdioServerTransport());
}
