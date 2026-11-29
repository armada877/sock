export const TURN_HOLD_LIMIT_MS = 2000;

export type HcEventRecord = {
  seq: number;
  type: "status" | "turn";
  agent: string;
  state: string | null;
  app: string | null;
  turn: number | null;
  at: number;
};

export type OwnerEventRecord = {
  seq: number;
  kind: string;
  agent: string;
  from: string | null;
  to: string | null;
  turn: number | null;
  source: string | null;
  at: number;
};

export type MessageRow = {
  message_id: string;
  agent: string;
  route: string;
  state: string;
  error: string | null;
  turn_at_send: number | null;
};

export type TaskRow = { task_id: string; state: string };

export type SentMessage = { messageId: string; turnAtSend: number; sentAt: number };

export type Gap = { agent: string; from_state: string; to_state: string | null; gap_ms: number | null };

export type CheckResult = { passed: boolean; detail: string };

export type PiRecord = {
  app: string | null;
  status_words: string[];
  send_call_status: string | null;
  send_delivery_state: string | null;
  send_error_code: string | null;
  final_state: string | null;
};

const wordsOf = (events: HcEventRecord[], agent: string): string[] => {
  const words: string[] = [];
  for (const event of events) {
    if (event.agent !== agent || event.type !== "status" || event.state === null) continue;
    if (words.at(-1) !== event.state) words.push(event.state);
  }
  return words;
};

export const statusWords = wordsOf;

export function measureGaps(events: HcEventRecord[], agent: string): Gap[] {
  const gaps: Gap[] = [];
  const own = events.filter((event) => event.agent === agent);
  let previous: string | null = null;
  own.forEach((event, index) => {
    if (event.type !== "status") return;
    const leavesWorking = previous === "working" && event.state !== "working" && event.state !== null;
    previous = event.state;
    if (!leavesWorking) return;
    const turn = own.slice(index + 1).find((later) => later.type === "turn");
    gaps.push({ agent, from_state: "working", to_state: event.state, gap_ms: turn === undefined ? null : turn.at - event.at });
  });
  return gaps;
}

export type OwnerLine = { via: "turn" | "fallback"; agent: string; turn: number | null; gap_ms: number };

const OWNER_LINE = /hc owner event via=(turn|fallback) agent=(\S+) turn=(\d+|none) gap_ms=(-?\d+)/;

export function parseOwnerLines(log: string): OwnerLine[] {
  return log.split("\n").flatMap((line) => {
    const match = OWNER_LINE.exec(line);
    if (match === null) return [];
    return [{ via: match[1] as "turn" | "fallback", agent: match[2] as string, turn: match[3] === "none" ? null : Number(match[3]), gap_ms: Number(match[4]) }];
  });
}

export type OwnerCounts = { via_turn: number; via_fallback: number; gaps_ms: number[]; max_gap_ms: number | null };

export function countOwnerLines(lines: OwnerLine[]): OwnerCounts {
  const gaps = lines.map((line) => line.gap_ms);
  return {
    via_turn: lines.filter((line) => line.via === "turn").length,
    via_fallback: lines.filter((line) => line.via === "fallback").length,
    gaps_ms: gaps,
    max_gap_ms: gaps.length === 0 ? null : Math.max(...gaps),
  };
}

export function checkGaps(gaps: Gap[]): CheckResult {
  const measured = gaps.flatMap((gap) => (gap.gap_ms === null ? [] : [gap.gap_ms]));
  const max = measured.length === 0 ? null : Math.max(...measured);
  const missing = gaps.filter((gap) => gap.gap_ms === null).length;
  const slow = measured.filter((gap) => gap >= TURN_HOLD_LIMIT_MS).length;
  const passed = gaps.length > 0 && missing === 0 && slow === 0;
  return { passed, detail: `leave-working ${gaps.length}, no turn ${missing}, at or over ${TURN_HOLD_LIMIT_MS} ms ${slow}, max gap ms ${max}` };
}

const finishedStatus = (event: OwnerEventRecord): boolean =>
  event.kind === "agent_status_changed" && event.from === "working" && event.to !== "working" && event.to !== null;

export function checkOwnerEvents(owner: OwnerEventRecord[], agent: string, gaps: Gap[], lines: OwnerLine[]): CheckResult {
  const finished = owner.filter((event) => event.agent === agent && finishedStatus(event)).length;
  const counts = countOwnerLines(lines.filter((line) => line.agent === agent));
  const passed = gaps.length > 0 && finished === gaps.length && counts.via_turn === finished && counts.via_fallback === 0;
  return { passed, detail: `owner events ${finished}, finished turns ${gaps.length}, via turn ${counts.via_turn}, via fallback ${counts.via_fallback}` };
}

export function checkStream(hcEvents: HcEventRecord[], owner: OwnerEventRecord[], workers: string[]): CheckResult {
  const silent = workers.filter((worker) => {
    const sawWorking = hcEvents.some((event) => event.agent === worker && event.type === "status" && event.state === "working");
    const journalChanges = owner.filter((event) => event.agent === worker && event.kind === "agent_status_changed").length;
    return sawWorking && journalChanges === 0;
  });
  const lost = owner.filter((event) => event.kind === "connection_lost").length;
  const restored = owner.filter((event) => event.kind === "connection_restored").length;
  const lastLost = owner.findLastIndex((event) => event.kind === "connection_lost");
  const lastRestored = owner.findLastIndex((event) => event.kind === "connection_restored");
  const unrestored = lastLost > lastRestored;
  return {
    passed: silent.length === 0 && !unrestored,
    detail: `workers with working in the raw stream and no agent_status_changed in the journal ${silent.length ? silent.join(",") : "none"}, connection_lost ${lost}, connection_restored ${restored}, link ${unrestored ? "NOT RESTORED" : "restored or never lost"}`,
  };
}

export function staleViolations(owner: OwnerEventRecord[], agent: string, sent: SentMessage[]): OwnerEventRecord[] {
  return owner.filter((event) => {
    if (event.agent !== agent || !finishedStatus(event) || event.turn === null) return false;
    const before = sent.filter((message) => message.sentAt < event.at);
    const newest = before.reduce<SentMessage | undefined>((best, message) => (best === undefined || message.sentAt >= best.sentAt ? message : best), undefined);
    return newest !== undefined && event.turn <= newest.turnAtSend;
  });
}

export function checkStale(owner: OwnerEventRecord[], agent: string, sent: SentMessage[]): CheckResult {
  const violations = staleViolations(owner, agent, sent);
  const withTurn = owner.filter((event) => event.agent === agent && finishedStatus(event) && event.turn !== null).length;
  return { passed: violations.length === 0, detail: `finished-turn events with a turn ${withTurn}, sent messages ${sent.length}, stale ${violations.length}` };
}

export type ThirdPath = "queued_then_delivered" | "delivered" | "delivered_uncertain" | "not_delivered";

export function thirdPath(callState: string | null, finalState: string | null): ThirdPath {
  if (finalState === "uncertain") return "delivered_uncertain";
  if (finalState === null || finalState === "queued" || finalState === "rejected") return "not_delivered";
  return callState === "queued" ? "queued_then_delivered" : "delivered";
}

export type DeliveryInput = {
  messages: MessageRow[];
  tasks: TaskRow[];
  dispatchTaskId: string | null;
  thirdMessageId: string | null;
  thirdCallState: string | null;
};

export function checkDelivery(input: DeliveryInput): CheckResult & { third_path: ThirdPath } {
  const dispatch = input.messages.find((message) => message.route === "dispatch");
  const task = input.tasks.find((candidate) => candidate.task_id === input.dispatchTaskId);
  const third = input.messages.find((message) => message.message_id === input.thirdMessageId);
  const reached = dispatch?.state === "activity_seen" || dispatch?.state === "report_received";
  const inReview = task?.state === "review";
  const path = thirdPath(input.thirdCallState, third?.state ?? null);
  const passed = reached && inReview && path !== "not_delivered";
  return {
    passed,
    third_path: path,
    detail: `dispatch ${dispatch?.state ?? "none"}, task ${task?.state ?? "none"}, third ${third?.state ?? "none"} (${path})`,
  };
}
