import { z } from "zod";
import { DEFAULT_HC_ARGV, makeHcLink, spawnHcConnect, type HcLink } from "./adapters/hc/link.ts";

export const DEFAULT_HC_CONNECT = DEFAULT_HC_ARGV;

const connectArgv = z.array(z.string()).nonempty();

export function refuseBackendOption(value: string | undefined): void {
  if (value !== undefined) throw new Error("Socket has one backend: hc.");
}

export function hcConnectArgv(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.SOCKET_HC_CONNECT;
  if (raw === undefined) return DEFAULT_HC_CONNECT;
  const message = "SOCKET_HC_CONNECT must be a non-empty JSON array of strings.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(message);
  }
  const checked = connectArgv.safeParse(parsed);
  if (!checked.success) throw new Error(message);
  return checked.data;
}

export type HcLinkFactory = () => HcLink;

export function hcLinkFactory(env: NodeJS.ProcessEnv = process.env): HcLinkFactory {
  const argv = hcConnectArgv(env);
  return () => makeHcLink(spawnHcConnect(argv));
}
