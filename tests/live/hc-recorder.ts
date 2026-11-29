import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";

const METHOD_PATTERN = /^[a-z][a-z0-9_.]{0,63}$/;
const TERMINAL_PATTERN = /^[A-Za-z0-9_./:-]{1,64}$/;
const LINE_LIMIT = 1_048_576;
const LOG_MODE = 0o600;
const PRIVATE_UMASK = 0o077;
const CLOSE_WAIT_MS = 2000;

export const RECORDER_LOG_VARIABLE = "HFR_RECORDER_LOG";
export const RECORDER_COMMAND_VARIABLE = "HFR_RECORDER_COMMAND";
export const DEFAULT_CONNECT_ARGV = ["hc", "connect"];

export function describeRequest(line: string): { method: string; terminal: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const frame = parsed as { method?: unknown; params?: unknown };
  if (typeof frame.method !== "string" || !METHOD_PATTERN.test(frame.method)) return null;
  const params = typeof frame.params === "object" && frame.params !== null ? (frame.params as { terminal?: unknown }) : {};
  const terminal = typeof params.terminal === "string" && TERMINAL_PATTERN.test(params.terminal) ? params.terminal : null;
  return { method: frame.method, terminal };
}

export function recorderLine(at: Date, line: string): string {
  const request = describeRequest(line);
  if (request === null) return `${at.toISOString()} unparsed\n`;
  return `${at.toISOString()} ${request.method} ${request.terminal ?? "-"}\n`;
}

export function makeLineTap(onLine: (line: string) => void): (chunk: Buffer) => void {
  let pending = "";
  let overflowed = false;
  return (chunk) => {
    pending += chunk.toString("utf8");
    for (;;) {
      const end = pending.indexOf("\n");
      if (end < 0) break;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (overflowed) overflowed = false;
      else if (line.trim() !== "") onLine(line);
    }
    if (pending.length > LINE_LIMIT) {
      pending = "";
      if (!overflowed) onLine("");
      overflowed = true;
    }
  };
}

export function connectArgvFrom(env: NodeJS.ProcessEnv): string[] {
  const raw = env[RECORDER_COMMAND_VARIABLE];
  if (raw === undefined) return DEFAULT_CONNECT_ARGV;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((entry) => typeof entry === "string")) {
    throw new Error(`${RECORDER_COMMAND_VARIABLE} must be a non-empty JSON array of strings.`);
  }
  return parsed as string[];
}

function runRecorder(env: NodeJS.ProcessEnv): void {
  process.umask(PRIVATE_UMASK);
  const logPath = env[RECORDER_LOG_VARIABLE];
  if (logPath === undefined || logPath === "") throw new Error(`${RECORDER_LOG_VARIABLE} is not set.`);
  const log = openSync(logPath, "a", LOG_MODE);
  const [command, ...args] = connectArgvFrom(env);
  const child = spawn(command as string, args, { stdio: ["pipe", "pipe", "ignore"] });
  const record = (line: string) => {
    try {
      writeSync(log, recorderLine(new Date(), line));
    } catch {
      child.kill();
      finish(1);
    }
  };
  const finish = (code: number) => {
    try {
      closeSync(log);
    } catch {
      return;
    } finally {
      process.exit(code);
    }
  };
  const tap = makeLineTap(record);
  child.stdin.on("error", () => undefined);
  process.stdout.on("error", () => finish(1));
  process.stdin.on("data", (chunk: Buffer) => {
    tap(chunk);
    child.stdin.write(chunk);
  });
  process.stdin.on("end", () => {
    child.stdin.end();
    setTimeout(() => {
      child.kill();
      finish(0);
    }, CLOSE_WAIT_MS).unref();
  });
  child.stdout.pipe(process.stdout);
  child.on("error", () => finish(1));
  child.on("close", (code) => finish(code ?? 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) runRecorder(process.env);
