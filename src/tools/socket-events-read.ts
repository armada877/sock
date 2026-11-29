import type { z } from "zod";
import type { socketEventsReadInput, socketEventsReadOutput } from "../contracts/index.ts";
import { MAX_LIST_LENGTH } from "../contracts/index.ts";
import type { EventStore, JournalEvent } from "../store/events.ts";
import type { ToolHandler } from "./handler.ts";
import { observe, refuse, succeed } from "./result.ts";

type Input = z.infer<typeof socketEventsReadInput>;
type Output = z.infer<typeof socketEventsReadOutput>;

const SOURCE = "socket journal";

const present = (event: JournalEvent): Output["events"][number] => ({
  sequence: event.seq,
  kind: event.kind,
  owner_id: event.owner_id,
  ...(typeof event.payload.task_id === "string" ? { task_id: event.payload.task_id } : {}),
  occurred_at: event.at,
  summary: typeof event.payload.summary === "string" ? event.payload.summary : event.kind,
});

export const makeSocketEventsRead = (deps: { events: EventStore }): ToolHandler<Input, Output> =>
  async (input, context) => {
    if (input.owner_id !== undefined && input.owner_id !== context.caller.agent_id) {
      return refuse(context, "failed", "owner_not_permitted", "The caller can read only its own events.");
    }
    const limit = Math.min(input.limit, MAX_LIST_LENGTH);
    const owner = context.caller.agent_id;
    let rows = deps.events.readAfter(owner, input.cursor, limit);
    const deadline = Date.now() + input.wait_seconds * 1000;
    while (rows.length === 0 && Date.now() < deadline) {
      await deps.events.waitForAppend(deadline - Date.now());
      rows = deps.events.readAfter(owner, input.cursor, limit);
    }
    const events = rows.map(present);
    const next_cursor = events.at(-1)?.sequence ?? input.cursor;
    return succeed(context, { events, next_cursor }, [observe(context, SOURCE)]);
  };
