import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";

export type ControllerProcess = { stop(): Promise<void> };

const START_POLLS = 100;
const START_STEP_MS = 100;
const STOP_WAIT_MS = 10_000;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function spawnController(options: {
  main: string;
  session: string;
  env: NodeJS.ProcessEnv;
  socketPath: string;
  logPath: string;
}): Promise<ControllerProcess> {
  const log = openSync(options.logPath, "a", 0o600);
  const child = spawn(process.execPath, [options.main, "controller", "--session", options.session], {
    env: options.env,
    stdio: ["ignore", "ignore", log],
  });
  closeSync(log);
  let exited = false;
  const exit = new Promise<void>((resolve) =>
    child.once("exit", () => {
      exited = true;
      resolve();
    }),
  );
  for (let poll = 0; poll < START_POLLS && !exited && !existsSync(options.socketPath); poll += 1) await pause(START_STEP_MS);
  if (exited || !existsSync(options.socketPath)) {
    child.kill("SIGKILL");
    throw new Error("The controller did not start.");
  }
  return {
    async stop() {
      if (exited) return;
      child.kill("SIGTERM");
      await Promise.race([exit, pause(STOP_WAIT_MS)]);
      if (!exited) child.kill("SIGKILL");
    },
  };
}

export function runSocketCli(options: { main: string; args: string[]; env: NodeJS.ProcessEnv }): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [options.main, ...options.args], { env: options.env, encoding: "utf8" }, (error, stdout) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ code, stdout });
    });
  });
}
