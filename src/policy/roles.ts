import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { z } from "zod";
import { modelName, provider, role, type Provider, type Role } from "../contracts/index.ts";

export type RoleSource = "task_override" | "repo_file" | "machine_file" | "default";

const roleFileEntry = z.strictObject({ kind: provider.optional(), model: modelName.optional() });
const rolesFile = z.strictObject(Object.fromEntries(role.options.map((option) => [option, roleFileEntry.optional()])));

export type RoleEntry = { provider?: Provider | undefined; model?: string | undefined };
export type RolesTable = Partial<Record<Role, RoleEntry>>;

export class RolesFileError extends Error {}

export const parseRoles = (source: string): RolesTable => {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch {
    throw new RolesFileError("roles file is not valid TOML");
  }
  const checked = rolesFile.safeParse(raw);
  if (!checked.success) throw new RolesFileError("roles file has an invalid entry");
  const table: RolesTable = {};
  for (const option of role.options) {
    const entry = checked.data[option];
    if (entry !== undefined) table[option] = { provider: entry.kind, model: entry.model };
  }
  return table;
};

export const loadRolesFile = (path: string): RolesTable | undefined => {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new RolesFileError("roles file cannot be read");
  }
  return parseRoles(source);
};

export type RoleLayers = {
  taskOverride?: RoleEntry;
  repoFile?: RolesTable;
  machineFile?: RolesTable;
};

export type ResolvedRole = {
  provider: Provider;
  model: string | undefined;
  valueSource: RoleSource;
};

const DEFAULT_PROVIDER: Provider = "claude";
const SOURCE_RANK: RoleSource[] = ["task_override", "repo_file", "machine_file", "default"];

export const defaultModel = (resolvedProvider: Provider, forRole: Role): string | undefined => {
  if (resolvedProvider !== "claude") return undefined;
  return forRole === "worker" ? "sonnet" : "opus";
};

export const resolveRole = (forRole: Role, layers: RoleLayers): ResolvedRole => {
  const ordered: [RoleSource, RoleEntry | undefined][] = [
    ["task_override", layers.taskOverride],
    ["repo_file", layers.repoFile?.[forRole]],
    ["machine_file", layers.machineFile?.[forRole]],
  ];
  const providerLayer = ordered.find(([, entry]) => entry?.provider !== undefined);
  const resolvedProvider = providerLayer?.[1]?.provider ?? DEFAULT_PROVIDER;
  const modelLayer = ordered.find(
    ([, entry]) => entry?.model !== undefined && (entry.provider === undefined || entry.provider === resolvedProvider),
  );
  const sources: RoleSource[] = [providerLayer?.[0] ?? "default", modelLayer?.[0] ?? "default"];
  const valueSource = SOURCE_RANK.find((source) => sources.includes(source)) ?? "default";
  return {
    provider: resolvedProvider,
    model: modelLayer?.[1]?.model ?? defaultModel(resolvedProvider, forRole),
    valueSource,
  };
};
