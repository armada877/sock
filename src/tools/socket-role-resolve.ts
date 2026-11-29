import type { z } from "zod";
import type { socketRoleResolveInput, socketRoleResolveOutput } from "../contracts/index.ts";
import { loadRolesFile, resolveRole, RolesFileError } from "../policy/roles.ts";
import type { ToolHandler } from "./handler.ts";
import { refuse, succeed } from "./result.ts";

type Input = z.infer<typeof socketRoleResolveInput>;
type Output = z.infer<typeof socketRoleResolveOutput>;

export type RoleResolveDeps = {
  repoRoot(repoId: string): string | undefined;
  machineRolesPath: string;
};

export const makeSocketRoleResolve = (deps: RoleResolveDeps): ToolHandler<Input, Output> =>
  async (input, context) => {
    let repoFile;
    let machineFile;
    try {
      const root = deps.repoRoot(input.repo_id);
      repoFile = root === undefined ? undefined : loadRolesFile(`${root}/socket-roles.toml`);
      machineFile = loadRolesFile(deps.machineRolesPath);
    } catch (error) {
      if (error instanceof RolesFileError) return refuse(context, "failed", "roles_file_invalid", error.message);
      throw error;
    }
    const resolved = resolveRole(input.role, { taskOverride: input.task_override, repoFile, machineFile });
    if (resolved.model === undefined) {
      return refuse(context, "needs_user", "model_unknown", `No model is set for ${resolved.provider}. The user must choose one.`);
    }
    return succeed(context, { provider: resolved.provider, model: resolved.model, value_source: resolved.valueSource }, []);
  };
