import type { DatabaseSync } from "node:sqlite";
import { inputShape, trustedName } from "../../src/controller/input-shape.ts";

export type CallLine = { tool: string; caller: string; status: string; code: string | null; ms: number };
export type RefusedLine = { tool: string; code: string; caller: string };
export type StatusSample = { atMs: number; agent: string; status: string };
export type Turn = { agent: string; ms: number };

const CALL_PATTERN = /(?:^|\s)call tool=(\S+) caller=(\S+) status=(\S+) code=(\S+) ms=(\d+)(?: shape=\S*)?$/;
const REFUSED_PATTERN = /(?:^|\s)refused tool=(\S+) code=(\S+) caller=(\S+)(?: shape=\S*)?$/;
const TURN_END = new Set(["idle", "done"]);

export function parseCallLines(text: string): CallLine[] {
  return text.split("\n").flatMap((line) => {
    const match = CALL_PATTERN.exec(line.trim());
    if (match === null) return [];
    return [{ tool: match[1]!, caller: match[2]!, status: match[3]!, code: match[4] === "-" ? null : match[4]!, ms: Number(match[5]) }];
  });
}

export function parseRefusedLines(text: string): RefusedLine[] {
  return text.split("\n").flatMap((line) => {
    const match = REFUSED_PATTERN.exec(line.trim());
    return match === null ? [] : [{ tool: match[1]!, code: match[2]!, caller: match[3]! }];
  });
}

export function parseStatusLog(text: string): StatusSample[] {
  return text.split("\n").flatMap((line) => {
    const [at, agent, status] = line.trim().split(" ");
    if (at === undefined || agent === undefined || status === undefined || Number.isNaN(Number(at))) return [];
    return [{ atMs: Number(at), agent, status }];
  });
}

export function claudeTurns(samples: StatusSample[]): Turn[] {
  const turns: Turn[] = [];
  const workingSince = new Map<string, number>();
  for (const sample of samples) {
    const since = workingSince.get(sample.agent);
    if (sample.status === "working") {
      if (since === undefined) workingSince.set(sample.agent, sample.atMs);
    } else if (since !== undefined && TURN_END.has(sample.status)) {
      turns.push({ agent: sample.agent, ms: sample.atMs - since });
      workingSince.delete(sample.agent);
    }
  }
  return turns;
}

export type SessionEntry = {
  type?: string;
  timestamp?: string;
  message?: { role?: string; content?: unknown };
};

export const NATIVE_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
export const OWNER_WRITE_TOOLS = ["bash", "edit", "write"] as const;

export function piTurns(agent: string, entries: SessionEntry[]): Turn[] {
  const turns: Turn[] = [];
  let previousMs: number | null = null;
  for (const entry of entries) {
    if (entry.timestamp === undefined) continue;
    const atMs = Date.parse(entry.timestamp);
    if (Number.isNaN(atMs)) continue;
    if (entry.type === "message" && entry.message?.role === "assistant" && previousMs !== null) {
      turns.push({ agent, ms: atMs - previousMs });
    }
    previousMs = atMs;
  }
  return turns;
}

export function nativeToolCalls(entries: SessionEntry[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(NATIVE_TOOLS.map((tool) => [tool, 0]));
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content as { type?: string; name?: string }[]) {
      if (block.type === "toolCall" && block.name !== undefined && block.name in counts) counts[block.name] = counts[block.name]! + 1;
    }
  }
  return counts;
}

export function sumCounts(all: Record<string, number>[]): Record<string, number> {
  const total: Record<string, number> = Object.fromEntries(NATIVE_TOOLS.map((tool) => [tool, 0]));
  for (const counts of all) for (const [tool, n] of Object.entries(counts)) total[tool] = (total[tool] ?? 0) + n;
  return total;
}

export function sumMs(items: { ms: number }[]): number {
  return items.reduce((total, item) => total + item.ms, 0);
}

export function countBy(codes: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
}

export type ToolCallShape = { tool: string; shape: string };

export function toolCallShapes(entries: SessionEntry[]): ToolCallShape[] {
  const shapes: ToolCallShape[] = [];
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content as { type?: string; name?: unknown; arguments?: unknown }[]) {
      if (block.type !== "toolCall") continue;
      shapes.push({ tool: trustedName(typeof block.name === "string" ? block.name : ""), shape: inputShape(block.arguments) });
    }
  }
  return shapes;
}

export type InstanceSourceCounts = { expected: number; pinned: number };

export function instanceSourceCounts(db: DatabaseSync): InstanceSourceCounts {
  const rows = db.prepare("SELECT instance_source AS source, COUNT(*) AS n FROM tasks GROUP BY instance_source").all() as { source: string; n: number }[];
  const countOf = (source: string) => rows.find((row) => row.source === source)?.n ?? 0;
  return { expected: countOf("expected"), pinned: countOf("pinned") };
}

export const ACCEPTED_TASK_STATES = ["review", "complete"] as const;

export type TaskStateCounts = { review: number; complete: number; other: number };
export type CloseCounts = { done: number; cancelled: number };

export function taskStateCounts(states: string[]): TaskStateCounts {
  const count = (state: string) => states.filter((candidate) => candidate === state).length;
  return { review: count("review"), complete: count("complete"), other: states.filter((state) => !(ACCEPTED_TASK_STATES as readonly string[]).includes(state)).length };
}

export function taskStatesPass(states: string[], expected: number): boolean {
  return states.length === expected && states.every((state) => (ACCEPTED_TASK_STATES as readonly string[]).includes(state));
}

export function closeCounts(db: DatabaseSync): CloseCounts {
  const rows = db.prepare("SELECT state, COUNT(*) AS n FROM tasks WHERE close_reason IS NOT NULL GROUP BY state").all() as { state: string; n: number }[];
  const countOf = (state: string) => rows.find((row) => row.state === state)?.n ?? 0;
  return { done: countOf("complete"), cancelled: countOf("stopped") };
}

export function closesBeforeReport(db: DatabaseSync): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM tasks WHERE closed_at IS NOT NULL AND (NOT EXISTS (SELECT 1 FROM reports WHERE reports.task_id = tasks.task_id) OR closed_at < (SELECT MIN(at) FROM reports WHERE reports.task_id = tasks.task_id))",
    )
    .get() as { n: number };
  return row.n;
}

export function closedDoneFailedChecks(closeDone: number, fileCheckReasons: string[]): number {
  return closeDone > 0 && fileCheckReasons.length > 0 ? 1 : 0;
}

export function derivedClosedDoneFailedChecks(row: { pass: boolean; reasons?: string[]; close_counts?: CloseCounts }): number {
  const fileReasons = (row.reasons ?? []).filter((reason) => !reason.startsWith("task states"));
  return row.pass ? 0 : closedDoneFailedChecks(row.close_counts?.done ?? 0, fileReasons);
}

export function sumTaskStates(rows: { task_state_counts?: TaskStateCounts; close_counts?: CloseCounts }[]) {
  const total = (pick: (row: { task_state_counts?: TaskStateCounts; close_counts?: CloseCounts }) => number | undefined) =>
    rows.reduce((sum, row) => sum + (pick(row) ?? 0), 0);
  return {
    review: total((row) => row.task_state_counts?.review),
    complete: total((row) => row.task_state_counts?.complete),
    other: total((row) => row.task_state_counts?.other),
    close_done: total((row) => row.close_counts?.done),
    close_cancelled: total((row) => row.close_counts?.cancelled),
  };
}

export type ReportFormatCounts = { herdr_worker: number; other: number };

export function reportFormatCounts(db: DatabaseSync): ReportFormatCounts {
  const rows = db.prepare("SELECT report_format AS format, COUNT(*) AS n FROM reports GROUP BY report_format").all() as { format: string; n: number }[];
  const countOf = (format: string) => rows.find((row) => row.format === format)?.n ?? 0;
  return { herdr_worker: countOf("herdr-worker"), other: countOf("other") };
}

export function sumReportFormats(rows: { report_format?: ReportFormatCounts }[]): ReportFormatCounts {
  return {
    herdr_worker: rows.reduce((total, row) => total + (row.report_format?.herdr_worker ?? 0), 0),
    other: rows.reduce((total, row) => total + (row.report_format?.other ?? 0), 0),
  };
}

export function sumFailureCode(rows: { failure_codes?: Record<string, number> }[], code: string): number {
  return rows.reduce((total, row) => total + (row.failure_codes?.[code] ?? 0), 0);
}

export function sumInstanceFields(rows: { instance_changed?: number; instance_source?: InstanceSourceCounts }[]) {
  return {
    instance_changed: rows.reduce((total, row) => total + (row.instance_changed ?? 0), 0),
    expected: rows.reduce((total, row) => total + (row.instance_source?.expected ?? 0), 0),
    pinned: rows.reduce((total, row) => total + (row.instance_source?.pinned ?? 0), 0),
  };
}

export type OwnerEventCounts = { via_turn: number; via_fallback: number; dropped_stale: number; gaps_ms_max: number };

const VIA_PATTERN = /(?:^|\s)hc owner event via=(turn|fallback) agent=\S+ turn=\S+ gap_ms=(\d+)$/;
const STALE_PATTERN = /(?:^|\s)hc owner event dropped=stale agent=\S+ turn=\S+ sent=\S+$/;

export function ownerEventCounts(text: string | null): OwnerEventCounts | null {
  if (text === null) return null;
  const counts: OwnerEventCounts = { via_turn: 0, via_fallback: 0, dropped_stale: 0, gaps_ms_max: 0 };
  for (const line of text.split("\n")) {
    const via = VIA_PATTERN.exec(line.trim());
    if (via !== null) {
      if (via[1] === "turn") counts.via_turn += 1;
      else counts.via_fallback += 1;
      counts.gaps_ms_max = Math.max(counts.gaps_ms_max, Number(via[2]));
    } else if (STALE_PATTERN.test(line.trim())) {
      counts.dropped_stale += 1;
    }
  }
  return counts;
}

export type TokenUse = { input: number; output: number; cache_read: number; cache_write: number };
export type AgentTokens = TokenUse & { role: string; source: string };

type UsageFields = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
type UsageEntry = { type?: string; message?: { role?: string; usage?: UsageFields }; usage?: UsageFields };

const USAGE_ENTRY_TYPES = new Set(["usage", "compaction", "branch_summary"]);

const amount =(value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function piTokenUse(entries: UsageEntry[]): TokenUse {
  const total: TokenUse = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const entry of entries) {
    const usage = entry.type === "message" ? (entry.message?.role === "assistant" ? entry.message.usage : undefined) : USAGE_ENTRY_TYPES.has(entry.type ?? "") ? entry.usage : undefined;
    if (usage === undefined || typeof usage !== "object" || usage === null) continue;
    total.input += amount(usage.input);
    total.output += amount(usage.output);
    total.cache_read += amount(usage.cacheRead);
    total.cache_write += amount(usage.cacheWrite);
  }
  return total;
}

export function sumTokenUse(all: TokenUse[]): TokenUse {
  return all.reduce((total, use) => ({ input: total.input + use.input, output: total.output + use.output, cache_read: total.cache_read + use.cache_read, cache_write: total.cache_write + use.cache_write }), { input: 0, output: 0, cache_read: 0, cache_write: 0 });
}

export const tokenTotal = (use: TokenUse): number => use.input + use.output + use.cache_read + use.cache_write;

export type TokenRow = {
  task_state_counts?: TaskStateCounts;
  agents?: Record<string, unknown>;
  tokens?: Record<string, AgentTokens>;
};

export const NOT_RECORDED = "not recorded";

function roleRecorded(row: TokenRow, role: string | null): boolean {
  if (row.agents === undefined || row.tokens === undefined) return false;
  const names = Object.keys(row.agents).filter((agent) => role === null || (agent === "ev-orch" ? "owner" : "worker") === role);
  return names.length > 0 && names.every((agent) => row.tokens![agent] !== undefined);
}

export function tokensForRole(rows: TokenRow[], role: string | null): string {
  const recorded = rows.filter((row) => roleRecorded(row, role));
  if (recorded.length === 0 || recorded.length < rows.length) return NOT_RECORDED;
  const total = recorded.reduce(
    (sum, row) => sum + Object.values(row.tokens!).filter((entry) => role === null || entry.role === role).reduce((inner, entry) => inner + tokenTotal(entry), 0),
    0,
  );
  return String(Math.round(total / recorded.length));
}

export function tokensPerFinishedTask(rows: TokenRow[]): string {
  if (rows.length === 0 || !rows.every((row) => roleRecorded(row, null))) return NOT_RECORDED;
  const finished = rows.reduce((sum, row) => sum + (row.task_state_counts?.review ?? 0) + (row.task_state_counts?.complete ?? 0), 0);
  if (finished === 0) return "no finished task";
  const total = rows.reduce((sum, row) => sum + Object.values(row.tokens!).reduce((inner, entry) => inner + tokenTotal(entry), 0), 0);
  return String(Math.round(total / finished));
}

export function sumOwnerEvents(rows: { owner_events?: OwnerEventCounts | null }[]): Record<keyof OwnerEventCounts, string> {
  const recorded = rows.map((row) => row.owner_events).filter((counts): counts is OwnerEventCounts => counts !== null && counts !== undefined);
  if (recorded.length === 0) return { via_turn: NOT_RECORDED, via_fallback: NOT_RECORDED, dropped_stale: NOT_RECORDED, gaps_ms_max: NOT_RECORDED };
  const sum = (pick: (counts: OwnerEventCounts) => number) => String(recorded.reduce((total, counts) => total + pick(counts), 0));
  return {
    via_turn: sum((counts) => counts.via_turn),
    via_fallback: sum((counts) => counts.via_fallback),
    dropped_stale: sum((counts) => counts.dropped_stale),
    gaps_ms_max: String(Math.max(...recorded.map((counts) => counts.gaps_ms_max))),
  };
}
