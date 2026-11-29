import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_SESSION = "default";

export function stateDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "socket");
}

export function runtimeDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_RUNTIME_DIR;
  if (!base) throw new Error("XDG_RUNTIME_DIR is not set");
  return join(base, "socket");
}

export function databasePath(session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDirectory(env), `${session}.db`);
}

export function controllerSocketPath(session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(runtimeDirectory(env), `${session}.sock`);
}

export function machineRolesPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr", "roles.toml");
}
