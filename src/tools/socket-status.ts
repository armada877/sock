import type { z } from "zod";
import type { socketStatusInput, socketStatusOutput } from "../contracts/index.ts";
import type { TerminalHost } from "../adapters/host.ts";
import { SOCKET_VERSION } from "../version.ts";
import type { ToolHandler } from "./handler.ts";
import { isUnavailable } from "./host-failure.ts";
import { observe, refuse, succeed } from "./result.ts";

type Input = z.infer<typeof socketStatusInput>;
type Output = z.infer<typeof socketStatusOutput>;

export const makeSocketStatus = (deps: { host: TerminalHost }): ToolHandler<Input, Output> =>
  async (_input, context) => {
    const caller = { caller_id: context.caller.agent_id, caller_scope: context.caller.scope };
    const evidence = [observe(context, deps.host.evidence.info)];
    const base = { socket_version: SOCKET_VERSION, ...caller };
    try {
      const info = await deps.host.info();
      return succeed(
        context,
        {
          ...base,
          host_version: info.version,
          compatible: info.compatible,
          connection_healthy: info.healthy,
        },
        evidence,
      );
    } catch (error) {
      if (isUnavailable(error)) {
        return succeed(context, { ...base, host_version: null, compatible: false, connection_healthy: false }, evidence);
      }
      return refuse(context, "failed", "hc_reply_invalid", "hc gave a reply that Socket cannot read.", evidence);
    }
  };
