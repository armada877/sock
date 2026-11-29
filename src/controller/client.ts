import { createConnection, type Socket } from "node:net";
import { readLines } from "../framing/lines.ts";
import type { ResultEnvelope } from "../contracts/index.ts";
import type { Response } from "./protocol.ts";

export class ControllerError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type ControllerClient = {
  callerId: string;
  call(tool: string, input: unknown): Promise<ResultEnvelope<unknown>>;
  isClosed(): boolean;
  close(): void;
};

export type CallerKey = { terminal: string };

export async function connectController(socketPath: string, caller: CallerKey): Promise<ControllerClient> {
  const socket: Socket = await new Promise((resolve, reject) => {
    const connection = createConnection(socketPath);
    connection.once("connect", () => resolve(connection));
    connection.once("error", reject);
  });

  const connectionClosed: Response = { ok: false, error: { code: "connection_closed", message: "The controller closed the connection." } };
  const waiting: Array<(response: Response) => void> = [];
  let closed = false;
  const markClosed = () => {
    closed = true;
    for (const resolve of waiting.splice(0)) resolve(connectionClosed);
  };
  readLines(
    socket,
    (line) => waiting.shift()?.(JSON.parse(line) as Response),
    () => process.stderr.write("frame_too_large side=client\n"),
  );
  socket.on("close", markClosed);
  socket.on("error", markClosed);

  const send = (message: unknown): Promise<Response> =>
    new Promise((resolve) => {
      if (closed) {
        resolve(connectionClosed);
        return;
      }
      waiting.push(resolve);
      socket.write(`${JSON.stringify(message)}\n`);
    });

  const hello = await send({ method: "hello", terminal: caller.terminal });
  if (!hello.ok) {
    socket.destroy();
    throw new ControllerError(hello.error.code, hello.error.message);
  }

  return {
    callerId: hello.caller_id as string,
    async call(tool, input) {
      const response = await send({ method: "tool.call", tool, input });
      if (!response.ok) throw new ControllerError(response.error.code, response.error.message);
      return response.result as ResultEnvelope<unknown>;
    },
    isClosed: () => closed,
    close: () => socket.destroy(),
  };
}

export async function requestReconnect(socketPath: string): Promise<void> {
  const socket: Socket = await new Promise((resolve, reject) => {
    const connection = createConnection(socketPath);
    connection.once("connect", () => resolve(connection));
    connection.once("error", reject);
  });
  const response = await new Promise<Response>((resolve) => {
    readLines(
      socket,
      (line) => resolve(JSON.parse(line) as Response),
      () => resolve(connectionClosedResponse),
    );
    socket.on("close", () => resolve(connectionClosedResponse));
    socket.on("error", () => resolve(connectionClosedResponse));
    socket.write(`${JSON.stringify({ method: "reconnect" })}\n`);
  });
  socket.destroy();
  if (!response.ok) throw new ControllerError(response.error.code, response.error.message);
}

const connectionClosedResponse: Response = {
  ok: false,
  error: { code: "connection_closed", message: "The controller closed the connection." },
};
