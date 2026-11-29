import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { restrictFileModes } from "../file-modes.ts";
import { describeInputIssues } from "./input-issues.ts";
import { inputShape, trustedName } from "./input-shape.ts";
import { readLines } from "../framing/lines.ts";
import { toolSchemas, type AgentRecord, type ToolName } from "../contracts/index.ts";
import { failure, type Operations } from "../operations/operations.ts";
import type { IdentityDirectory, ToolHandler } from "../tools/handler.ts";
import { request, type Response } from "./protocol.ts";

export type HandlerMap = Partial<Record<ToolName, ToolHandler<any, any>>>;

export type ControllerOptions = {
  socketPath: string;
  directory: IdentityDirectory;
  operations: Operations;
  handlers: HandlerMap;
  log?: (line: string) => void;
  hc: { coreId(): string };
  reconnect?: () => Promise<void>;
};

export type Controller = { close(): Promise<void> };

function isToolName(value: string): value is ToolName {
  return Object.hasOwn(toolSchemas, value);
}

function refuse(code: string, message: string): Response {
  return { ok: false, error: { code, message } };
}

export async function startController(options: ControllerOptions): Promise<Controller> {
  restrictFileModes();
  const { directory, operations, handlers } = options;
  mkdirSync(dirname(options.socketPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(options.socketPath), 0o700);
  const hcCore = options.hc;
  rmSync(options.socketPath, { force: true });

  const log = options.log ?? (() => undefined);

  function refuseCall(caller: AgentRecord, tool: string, code: string, message: string, input: unknown): Response {
    log(`refused tool=${trustedName(tool)} code=${code} caller=${caller.name} shape=${inputShape(input)}`);
    return refuse(code, message);
  }

  async function toolCall(caller: AgentRecord, tool: string, input: unknown): Promise<Response> {
    if (!isToolName(tool)) return refuseCall(caller, tool, "unknown_tool", `Unknown tool ${tool}.`, input);
    const parsed = toolSchemas[tool].input.safeParse(input);
    if (!parsed.success) {
      log(`refused tool=${tool} code=invalid_input caller=${caller.name} shape=${inputShape(input)}`);
      const envelope = failure(`rejected-${randomUUID()}`, "failed", "invalid_input", describeInputIssues(parsed.error.issues));
      return { ok: true, result: envelope };
    }
    const handler = handlers[tool];
    const startedAt = performance.now();
    const result = await operations.execute({
      caller,
      tool,
      requestId: (parsed.data as { request_id: string }).request_id,
      input: parsed.data,
      run: handler
        ? (context) => handler(parsed.data, context)
        : async (context) =>
            failure(context.operationId, "failed", "not_implemented", `${tool} is not implemented.`),
    });
    const shape = result.status === "ok" ? "" : ` shape=${inputShape(input)}`;
    log(`call tool=${tool} caller=${caller.name} status=${result.status} code=${result.error?.code ?? "-"} ms=${Math.round(performance.now() - startedAt)}${shape}`);
    return { ok: true, result };
  }

  async function reconnect(): Promise<Response> {
    if (options.reconnect === undefined) return refuse("not_supported", "This controller cannot reconnect.");
    try {
      await options.reconnect();
      return { ok: true };
    } catch (error) {
      return refuse("reconnect_failed", error instanceof Error ? error.message : String(error));
    }
  }

  async function handleLine(line: string, state: { caller?: AgentRecord }): Promise<Response> {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return refuse("invalid_json", "The line is not valid JSON.");
    }
    const message = request.safeParse(raw);
    if (!message.success) return refuse("invalid_request", "The request has an unknown shape.");
    if (message.data.method === "reconnect") return reconnect();
    if (message.data.method === "hello") {
      const hello = message.data;
      const found = directory.byTerminal(hcCore.coreId(), hello.terminal);
      if (!found) return refuse("caller_unknown", "No registered agent has this terminal.");
      state.caller = found;
      return { ok: true, caller_id: found.agent_id };
    }
    if (!state.caller) return refuse("hello_required", "Send hello first.");
    return toolCall(state.caller, message.data.tool, message.data.input);
  }

  const sockets = new Set<Socket>();

  function onConnection(socket: Socket): void {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const state: { caller?: AgentRecord } = {};
    socket.on("error", () => socket.destroy());
    let chain: Promise<void> = Promise.resolve();
    readLines(
      socket,
      (line) => {
        chain = chain.then(async () => {
          const response = await handleLine(line, state).catch(() => refuse("internal_error", "The controller failed."));
          socket.write(`${JSON.stringify(response)}\n`);
          if (!response.ok && response.error.code === "caller_unknown") socket.end();
        });
      },
      () => log("frame_too_large side=controller"),
    );
  }

  const server: Server = createServer(onConnection);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.socketPath, () => resolve());
  });
  chmodSync(options.socketPath, 0o600);

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          rmSync(options.socketPath, { force: true });
          resolve();
        });
        for (const socket of sockets) socket.destroy();
      }),
  };
}
