import type { z } from "zod";
import type { socketAgentReadInput, socketAgentReadOutput } from "../contracts/index.ts";
import { recordForKey, type TerminalHost } from "../adapters/host.ts";
import { canRead, canSee } from "../policy/visibility.ts";
import type { IdentityDirectory, ToolHandler } from "./handler.ts";
import { failureFromHost, isNotFound } from "./host-failure.ts";
import { resolveInstance } from "./instance.ts";
import { observe, refuse, succeed } from "./result.ts";

type Input = z.infer<typeof socketAgentReadInput>;
type Output = z.infer<typeof socketAgentReadOutput>;

const lastLines = (text: string, limit: number) => {
  const lines = text.split("\n");
  const hasFinalNewline = lines.at(-1) === "";
  const body = hasFinalNewline ? lines.slice(0, -1) : lines;
  if (body.length <= limit) return { text, cut: false };
  return { text: body.slice(-limit).join("\n") + (hasFinalNewline ? "\n" : ""), cut: true };
};

const changedMessage = (name: string, live: { instance_id: string } | undefined): string =>
  live === undefined
    ? "The live agent is not the expected instance. Nothing was read."
    : `The agent ${name} is now instance ${live.instance_id}. Nothing was read. Call again with this expected_instance_id.`;

export const makeSocketAgentRead = (deps: { host: TerminalHost; directory: IdentityDirectory }): ToolHandler<Input, Output> =>
  async (input, context) => {
    const record = deps.directory.list().find((candidate) => candidate.name === input.target && canSee(context.caller, candidate));
    if (record === undefined) {
      return refuse(context, "failed", "target_not_found", "No visible agent has this name.");
    }
    if (!canRead(context.caller, record)) {
      return refuse(context, "failed", "read_not_permitted", "The caller cannot read this agent.");
    }

    const notLiveMessage = "hc has no live agent with this name.";
    const getEvidence = observe(context, deps.host.evidence.get(input.target));
    let live;
    try {
      live = await deps.host.get(record);
    } catch (error) {
      if (isNotFound(error)) {
        return refuse(context, "failed", "target_not_live", notLiveMessage, [getEvidence]);
      }
      return failureFromHost(context, error, [getEvidence]);
    }

    const liveRecord = recordForKey(deps.directory, live.key);
    const instance =
      liveRecord === undefined || liveRecord.agent_id !== record.agent_id
        ? undefined
        : resolveInstance(liveRecord.instance_id, input.expected_instance_id);
    if (instance === undefined) {
      return refuse(context, "conflict", "instance_changed", changedMessage(input.target, liveRecord), [getEvidence]);
    }

    const readEvidence = observe(context, deps.host.evidence.read(input.target, input.source, input.line_limit));
    try {
      const read = await deps.host.read(record, input.source, input.line_limit);
      const limited = lastLines(read.text, input.line_limit);
      return succeed(
        context,
        { text: limited.text, observed_state: live.status, truncated: read.truncated || limited.cut, ...instance },
        [getEvidence, readEvidence],
      );
    } catch (error) {
      if (isNotFound(error)) {
        return refuse(context, "failed", "target_not_live", notLiveMessage, [getEvidence, readEvidence]);
      }
      return failureFromHost(context, error, [getEvidence, readEvidence]);
    }
  };
