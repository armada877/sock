import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toolSchemas, type ToolName } from "../../contracts/index.ts";
import { toolDescriptions } from "./descriptions.ts";

export type ToolCaller = (tool: string, input: unknown) => Promise<unknown>;

const toolNames = Object.keys(toolSchemas) as ToolName[];

export function createMcpServer(call: ToolCaller): Server {
  const server = new Server({ name: "socket", version: "0.0.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolNames.map((name) => ({
      name,
      description: toolDescriptions[name],
      inputSchema: z.toJSONSchema(toolSchemas[name].input) as { type: "object" },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (message) => {
    const { name, arguments: args } = message.params;
    try {
      const result = await call(name, args ?? {});
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: result as Record<string, unknown>,
      };
    } catch (error) {
      const text = error instanceof Error ? error.message : "The call failed.";
      return { content: [{ type: "text" as const, text }], isError: true };
    }
  });

  return server;
}
