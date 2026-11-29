import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { agentRecord, type AgentRecord, type Provider, type Role } from "../../contracts/index.ts";
import type { Store } from "../../store/index.ts";

export type RegisterArgs = {
  name: string;
  role?: string;
  terminal: string;
  coreId: string;
  owner?: string;
  repo?: string;
  repoRoot?: string;
  scope?: string[];
  provider?: string;
  model?: string;
  replace?: boolean;
};

function checkRepoRoot(root: string, repo: string | undefined): void {
  if (repo === undefined) throw new Error("--repo-root needs --repo.");
  if (!isAbsolute(root)) throw new Error(`The repo root ${root} is not an absolute path.`);
  let isDirectory = false;
  try {
    isDirectory = statSync(root).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new Error(`The repo root ${root} is not an existing directory.`);
}

export function registerAgent(store: Store, args: RegisterArgs, now: () => Date = () => new Date()): AgentRecord {
  const sameName = store.agents.byName(args.name);
  const samePlace = store.agents.byTerminal(args.coreId, args.terminal);
  if (sameName !== undefined && args.replace !== true) {
    throw new Error(`The name ${args.name} is already registered. Use --replace to give it a new terminal.`);
  }
  if (samePlace !== undefined && samePlace.agent_id !== sameName?.agent_id) {
    throw new Error(`The terminal ${args.terminal} is already used by ${samePlace.name}.`);
  }
  const previous = args.replace === true ? sameName : undefined;
  const owner = args.owner === undefined ? null : store.agents.byName(args.owner);
  if (owner === undefined) throw new Error(`Owner ${args.owner} is not registered.`);
  const roleName = args.role ?? previous?.role;
  if (roleName === undefined) throw new Error("--role is required.");
  const role = roleName as Role;
  const provider = (args.provider ?? previous?.provider ?? "claude") as Provider;
  const model = args.model ?? previous?.model;
  if (provider === "pi" && model === undefined) throw new Error("--model is required for provider pi.");
  const repo = args.repo ?? previous?.repo_id ?? null;
  if (args.repoRoot !== undefined) checkRepoRoot(args.repoRoot, repo ?? undefined);
  const record = agentRecord.parse({
    agent_id: sameName?.agent_id ?? `agent-${randomUUID()}`,
    instance_id: `inst-${randomUUID()}`,
    name: args.name,
    role,
    owner_id: owner === null ? (previous?.owner_id ?? null) : owner.agent_id,
    repo_id: repo,
    scope: args.scope ?? previous?.scope ?? [],
    provider,
    model: model ?? (role === "worker" ? "sonnet" : "opus"),
    transport: "terminal_prompt",
    created_at: now().toISOString(),
    core_id: args.coreId,
    address: args.terminal,
  });
  if (args.repoRoot !== undefined && repo !== null) store.repos.setRoot(repo, args.repoRoot);
  if (sameName === undefined) store.agents.add(record);
  else store.agents.replace(record);
  return record;
}

export function setTarget(store: Store, name: string, enabled: boolean, now: () => Date = () => new Date()): void {
  const record = store.agents.byName(name);
  if (record === undefined) throw new Error(`Agent ${name} is not registered.`);
  if (enabled) store.targets.add(record.agent_id, now());
  else store.targets.remove(record.agent_id);
}
