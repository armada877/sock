import type { z } from "zod";
import type { socketRosterInput, socketRosterOutput } from "../contracts/index.ts";
import { keyOfRecord, keyText, type TerminalHost } from "../adapters/host.ts";
import { canSee } from "../policy/visibility.ts";
import type { IdentityDirectory, ToolHandler } from "./handler.ts";
import { failureFromHost } from "./host-failure.ts";
import { observe, succeed } from "./result.ts";

type Input = z.infer<typeof socketRosterInput>;
type Output = z.infer<typeof socketRosterOutput>;

export const makeSocketRoster = (deps: { host: TerminalHost; directory: IdentityDirectory }): ToolHandler<Input, Output> =>
  async (input, context) => {
    const evidence = [observe(context, deps.host.evidence.list)];
    let live;
    try {
      live = await deps.host.list();
    } catch (error) {
      return failureFromHost(context, error, evidence);
    }
    const liveTerminals = new Map(live.map((terminal) => [keyText(terminal.key), terminal]));
    const agents = deps.directory
      .list()
      .filter((record) => canSee(context.caller, record))
      .filter((record) => input.repo_id === undefined || record.repo_id === input.repo_id)
      .filter((record) => input.owner_id === undefined || record.owner_id === input.owner_id)
      .map((record) => {
        const key = keyOfRecord(record);
        const terminal = key === undefined ? undefined : liveTerminals.get(keyText(key));
        const cwd = terminal?.cwd ?? undefined;
        const observedState = terminal?.status ?? null;
        return {
          agent: record,
          observed_state: observedState,
          ...(observedState === "blocked" && terminal?.blocked_kind != null ? { blocked_kind: terminal.blocked_kind } : {}),
          ...(cwd !== undefined && cwd.startsWith("/") ? { worktree_path: cwd } : {}),
        };
      });
    return succeed(context, { agents }, evidence);
  };
