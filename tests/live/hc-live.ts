import { mkdirSync, writeFileSync } from "node:fs";
import { localModelsFrom, localModelsLines, type LocalModels } from "./local-models.ts";
import { join } from "node:path";
import {
  CLAUDE_COMMAND,
  CONFIG_DIR,
  EGRESS_WAIT_MS,
  FLAG_DIR,
  HAIKU_MODEL,
  LABEL,
  RUN_DIR,
  SESSION,
  STATE_DIR,
  WORK_DIR,
  asRecord,
  emptyCleanup,
  emptyRecord,
  emptySecurity,
  helloRecord,
  methodListLines,
  type HelloRecord,
  makeCaller,
  makeCoreTools,
  realHost,
  type CallRecord,
  type Cleanup,
  type CoreTools,
  type Host,
  type Security,
  type TokenScan,
} from "./hc-core.ts";
import { openRawClient, type RawClient, type RawReply } from "./raw-client.ts";
import { compareWithPinned, type LiveDocument, type MethodDifference } from "./schema-diff.ts";

export { CONFIG_DIR, FLAG_DIR, HAIKU_MODEL, LABEL, RUN_DIR, SESSION, STATE_DIR, WORK_DIR };
export type { Host, TokenScan };

export const EXPECTED_EVENTS = ["created", "status", "turn", "labels", "finished", "removed"];

const FIRST_PROMPT = "Reply with the word ready and nothing else.";
const STORY_PROMPT = "Write a story of about 300 words about a lighthouse.";
const THIRD_PROMPT = "Reply with the word third.";
const THIRD_READ_LINES = 400;
const THIRD_LINES_LIMIT = 5;
const THIRD_LINE_LENGTH = 200;
const POLL_MS = 200;
const MIN_AGE_MS = 12_000;
const AGE_POLLS = 150;
const WORKING_POLLS = 150;
const OBSERVE_POLLS = 600;
const SETTLED_SAMPLES = 10;
const TURN_WAIT_SECONDS = 120;
const TURN_ATTEMPTS = 3;
const STATUS_WORDS_LIMIT = 40;

const PROBE_PROGRAM = [
  "const mark = String.fromCharCode(27) + ']7501;';",
  "const end = String.fromCharCode(27, 92);",
  "const report = (state) => process.stdout.write(mark + 'state=' + state + ':app=probe' + end);",
  "process.on('SIGINT', () => {});",
  "report('working');",
  "setTimeout(() => {",
  "  report('idle');",
  "  process.stdin.setEncoding('utf8');",
  "  process.stdin.on('data', (chunk) => process.stdout.write('echo:' + chunk));",
  "}, 1000);",
].join("\n");

export function assertSession(name: string): void {
  if (name === "default" || name !== SESSION) throw new Error(`The live check refuses the hc session "${name}".`);
}

export function hcConnectArgv(session: string = SESSION): string[] {
  assertSession(session);
  return [
    "env",
    "-u",
    "HC_SOCKET",
    "-u",
    "HC_SESSION",
    `XDG_RUNTIME_DIR=${RUN_DIR}`,
    `XDG_STATE_HOME=${STATE_DIR}`,
    `XDG_CONFIG_HOME=${CONFIG_DIR}`,
    "hc",
    "connect",
    "--session",
    session,
  ];
}

export type SendRecord = { status: string | null; started: boolean | null; turn: number };

export type ThirdResult = "used" | "dropped" | "not_on_screen" | "unknown";

export type ThirdVerdict = { result: ThirdResult; lines: string[] };

export function classifyThird(text: string, complete: boolean): ThirdVerdict {
  if (!complete) return { result: "unknown", lines: [] };
  const screen = text.split("\n");
  const promptAt = screen.findLastIndex((line) => line.includes(THIRD_PROMPT));
  if (promptAt === -1) return { result: "not_on_screen", lines: [] };
  const mentions = screen.slice(promptAt).filter((line) => /third/i.test(line));
  const replied = screen.slice(promptAt + 1).some((line) => /third/i.test(line));
  return {
    result: replied ? "used" : "dropped",
    lines: mentions.slice(0, THIRD_LINES_LIMIT).map((line) => line.trim().slice(0, THIRD_LINE_LENGTH)),
  };
}

export type Report = {
  session: string;
  local_models: LocalModels;
  hello: HelloRecord | null;
  security: Security;
  methods: Record<string, CallRecord & { in_discover: boolean; liveToPinned: string[]; pinnedToLive: string[] }>;
  events: { seen: string[]; missing: string[] };
  probe: { echoed: boolean };
  haiku: {
    app: string | null;
    status_words: string[];
    turns_after_first: number | null;
    answered_first: boolean;
    story_send: SendRecord | null;
    held_by_hc: boolean;
    working_seen: boolean;
    third_send: SendRecord | null;
    third_result: ThirdResult | null;
    third_lines: string[];
    read_complete: boolean | null;
    timeline: Array<{ turn: number; state: string }>;
    turn_numbers: number[];
    turn_rise: number | null;
    final_status: string | null;
    interrupt: { outcome: string; key: string } | { error: string } | null;
    token_scan_passed: boolean | null;
  };
  egress: unknown;
  cleanup: Cleanup;
  failures: string[];
};

export async function runCheck(host: Host): Promise<Report> {
  assertSession(SESSION);
  const report: Report = {
    session: SESSION,
    local_models: localModelsFrom(),
    hello: null,
    security: emptySecurity(),
    methods: {},
    events: { seen: [], missing: [] },
    probe: { echoed: false },
    haiku: {
      app: null,
      status_words: [],
      turns_after_first: null,
      answered_first: false,
      story_send: null,
      held_by_hc: false,
      working_seen: false,
      third_send: null,
      third_result: null,
      third_lines: [],
      read_complete: null,
      timeline: [],
      turn_numbers: [],
      turn_rise: null,
      final_status: null,
      interrupt: null,
      token_scan_passed: null,
    },
    egress: null,
    cleanup: emptyCleanup(),
    failures: [],
  };
  const { call, records } = makeCaller();
  let tools: CoreTools | null = null;
  const started = new Set<string>();
  const seenEvents = new Set<string>();
  const terminalEvents = new Map<string, string[]>();
  const terminalTurns = new Map<string, number[]>();
  let haikuAddress = "";
  let control: RawClient | null = null;
  let events: RawClient | null = null;

  const fail = (message: string) => report.failures.push(message);

  const watchTerminal = (address: string): string[] => {
    let words = terminalEvents.get(address);
    if (words === undefined) {
      words = [];
      terminalEvents.set(address, words);
    }
    return words;
  };

  const awaitFinished = async (address: string): Promise<boolean> => (tools === null ? false : tools.awaitFinished(address));

  const removeTerminal = async (address: string): Promise<void> => {
    if (tools !== null) await tools.removeTerminal(address, report.cleanup);
  };

  const securityBlocked = async (): Promise<boolean> => {
    if (tools === null) return true;
    report.security = await tools.checkSecurity(SESSION);
    if (!report.security.passed) fail("security: the hc machine, ssh, or path conditions do not hold");
    return !report.security.passed;
  };

  const runPartA = async (): Promise<boolean> => {
    if (control === null || events === null) return false;
    const subscribed = await call(events, "events.subscribe", { labels: LABEL });
    if (subscribed.value === null) fail("events.subscribe failed");
    const discovered = await call(control, "rpc.discover", {});
    const document = (discovered.reply.ok ? asRecord(discovered.reply.result) : {}) as LiveDocument;
    const differences = compareWithPinned(document);
    for (const [name, difference] of Object.entries(differences)) {
      report.methods[name] = { ...emptyRecord(), in_discover: difference.present, ...pick(difference) };
    }
    await call(control, "server.status", {});
    const run = await call(control, "terminal.run", {
      argv: ["node", "-e", PROBE_PROGRAM],
      cwd: WORK_DIR,
      name: "socket-live-probe",
      labels: LABEL,
    });
    if (run.value === null) {
      fail("terminal.run of the probe failed");
      return false;
    }
    const probe = run.value.address;
    started.add(probe);
    host.writeFlag(`${FLAG_DIR}/core-up`);
    const released = await host.waitForFlag([`${FLAG_DIR}/egress-done`, `${FLAG_DIR}/egress-failed`], EGRESS_WAIT_MS);
    if (released !== `${FLAG_DIR}/egress-done`) {
      fail(released === null ? "egress: the host did not finish the egress check in time" : "egress: a probe connected while the core ran");
      return false;
    }
    await call(control, "terminal.wait", { terminal: probe, timeout: 15 }, 30_000);
    await call(control, "terminal.list", { labels: LABEL });
    await call(control, "terminal.get", { terminal: probe });
    await call(control, "terminal.read", { terminal: probe, lines: 20 });
    await call(control, "terminal.label", { terminal: probe, labels: { ...LABEL, probe: "1" } });
    await call(control, "terminal.send", { terminal: probe, text: "ping" });
    await call(control, "terminal.wait", { terminal: probe, timeout: 15 }, 30_000);
    const screen = await call(control, "terminal.read", { terminal: probe, lines: 20 });
    report.probe.echoed = screen.value?.text.includes("echo:ping") ?? false;
    await call(control, "terminal.interrupt", { terminal: probe, timeout: 5 }, 30_000);
    await call(control, "terminal.kill", { terminal: probe });
    await awaitFinished(probe);
    await removeTerminal(probe);
    return true;
  };

  const waitForTurn = async (address: string, turn: number) => {
    if (control === null) return null;
    let latest = await call(control, "terminal.get", { terminal: address });
    for (let attempt = 0; attempt < TURN_ATTEMPTS && (latest.value?.turn ?? 0) < turn; attempt += 1) {
      await call(control, "terminal.wait", { terminal: address, timeout: TURN_WAIT_SECONDS }, (TURN_WAIT_SECONDS + 15) * 1000);
      await host.sleep(POLL_MS);
      latest = await call(control, "terminal.get", { terminal: address });
      if (latest.value?.status?.state === "blocked") break;
    }
    return latest.value;
  };

  const coreUptime = async (): Promise<number | null> => (tools === null ? null : tools.coreUptime());

  const waitUntilOlder = async (since: number | null): Promise<void> => {
    if (since === null) return;
    for (let poll = 0; poll < AGE_POLLS; poll += 1) {
      const now = await coreUptime();
      if (now === null || now - since >= MIN_AGE_MS) return;
      await host.sleep(POLL_MS);
    }
  };

  const noteHold = (reply: RawReply) => {
    if (!reply.ok && reply.kind === "unavailable") report.haiku.held_by_hc = true;
  };

  const sendRecord = (value: { status?: string | null; started?: boolean | null; turn: number } | null): SendRecord | null =>
    value === null ? null : { status: value.status ?? null, started: value.started ?? null, turn: value.turn };

  const pollUntilWorking = async (address: string): Promise<boolean> => {
    if (control === null) return false;
    for (let poll = 0; poll < WORKING_POLLS; poll += 1) {
      const got = await call(control, "terminal.get", { terminal: address });
      if (got.value?.status?.state === "working") return true;
      await host.sleep(POLL_MS);
    }
    return false;
  };

  const observeUntilIdle = async (address: string): Promise<void> => {
    if (control === null) return;
    let settled = 0;
    for (let poll = 0; poll < OBSERVE_POLLS && settled < SETTLED_SAMPLES; poll += 1) {
      const got = await call(control, "terminal.get", { terminal: address });
      const state = got.value?.status?.state ?? "none";
      const turn = got.value?.turn ?? 0;
      const last = report.haiku.timeline.at(-1);
      if (last === undefined || last.turn !== turn || last.state !== state) report.haiku.timeline.push({ turn, state });
      report.haiku.final_status = state;
      settled = state === "idle" || state === "done" ? settled + 1 : 0;
      await host.sleep(POLL_MS);
    }
  };

  const runPartB = async () => {
    if (control === null) return;
    host.makeDirectory(WORK_DIR);
    host.trustDirectory(WORK_DIR);
    const run = await call(control, "terminal.run", {
      argv: ["env", "-u", "CLAUDE_CODE_CHILD_SESSION", CLAUDE_COMMAND, "--model", HAIKU_MODEL, FIRST_PROMPT],
      cwd: WORK_DIR,
      name: "socket-live-haiku",
      labels: LABEL,
    });
    if (run.value === null) {
      fail("terminal.run of the Haiku agent failed");
      return;
    }
    const startedAt = await coreUptime();
    const agent = run.value.address;
    started.add(agent);
    haikuAddress = agent;
    const first = await waitForTurn(agent, 1);
    report.haiku.app = first?.status?.app ?? null;
    report.haiku.turns_after_first = first?.turn ?? null;
    report.haiku.answered_first = (first?.turn ?? 0) >= 1;
    report.haiku.token_scan_passed = host.scanToken().passed;
    if (!report.haiku.token_scan_passed) fail("token scope: the token is outside Claude, or no Claude process holds it");
    await waitUntilOlder(startedAt);
    const story = await call(control, "terminal.send", { terminal: agent, text: STORY_PROMPT });
    noteHold(story.reply);
    report.haiku.story_send = sendRecord(story.value);
    report.haiku.working_seen = await pollUntilWorking(agent);
    if (report.haiku.working_seen) {
      const third = await call(control, "terminal.send", { terminal: agent, text: THIRD_PROMPT });
      noteHold(third.reply);
      report.haiku.third_send = sendRecord(third.value);
      await observeUntilIdle(agent);
      const finalTurn = report.haiku.timeline.at(-1)?.turn;
      report.haiku.turn_rise = finalTurn === undefined || first?.turn === undefined ? null : finalTurn - first.turn;
      await call(control, "terminal.wait", { terminal: agent, timeout: 30 }, 45_000);
      const screen = await call(control, "terminal.read", { terminal: agent, lines: THIRD_READ_LINES });
      const verdict = screen.value === null ? classifyThird("", false) : classifyThird(screen.value.text, screen.value.complete);
      report.haiku.read_complete = screen.value?.complete ?? null;
      report.haiku.third_result = verdict.result;
      report.haiku.third_lines = verdict.lines;
    }
    const interrupted = await call(control, "terminal.interrupt", { terminal: agent, timeout: 5 }, 30_000);
    report.haiku.interrupt = interrupted.value !== null ? interrupted.value : { error: interrupted.reply.ok ? "invalid" : interrupted.reply.kind };
    await call(control, "terminal.kill", { terminal: agent });
    await awaitFinished(agent);
    await removeTerminal(agent);
  };

  try {
    for (const path of [RUN_DIR, STATE_DIR, CONFIG_DIR, FLAG_DIR]) host.makePrivateDirectory(path);
    host.makeDirectory(WORK_DIR);
    control = openRawClient(host.openTransport());
    tools = makeCoreTools(host, call, control);
    events = openRawClient(host.openTransport());
    events.onNotification((notification) => {
      if (notification.method !== "event") return;
      const params = asRecord(notification.params);
      const type = String(params.type);
      seenEvents.add(type);
      if (typeof params.terminal === "string" && type === "status") {
        const state = asRecord(asRecord(params.data).status).state;
        const words = watchTerminal(params.terminal);
        if (typeof state === "string" && words.at(-1) !== state && words.length < STATUS_WORDS_LIMIT) words.push(state);
      }
      if (typeof params.terminal === "string" && type === "turn") {
        const turn = asRecord(params.data).turn;
        const turns = terminalTurns.get(params.terminal) ?? [];
        terminalTurns.set(params.terminal, turns);
        if (typeof turn === "number" && turns.length < STATUS_WORDS_LIMIT) turns.push(turn);
      }
    });
    const hello = await call(control, "hello", {});
    if (hello.value === null) {
      fail("hello failed");
    } else {
      report.hello = helloRecord(hello.value);
      const missing = report.hello.missing_methods;
      if (missing.length > 0) fail(`hello does not list ${missing.join(", ")}`);
    }
    if (hello.value !== null && !(await securityBlocked())) {
      if (await runPartA()) await runPartB();
    }
  } catch (error) {
    fail(`the check stopped: ${error instanceof Error ? error.message : "unknown error"}`);
  } finally {
    if (tools !== null) {
      await tools.finishRun(started, report.cleanup);
      if (!report.cleanup.stopped) fail("server.stop did not stop the socket-live core");
    }
    events?.close();
    control?.close();
  }

  for (const [method, entry] of records) {
    const existing = report.methods[method];
    report.methods[method] = existing === undefined ? { ...entry, in_discover: false, liveToPinned: [], pinnedToLive: [] } : { ...existing, ...entry };
  }
  report.events.seen = [...seenEvents].sort();
  report.events.missing = EXPECTED_EVENTS.filter((type) => !seenEvents.has(type));
  report.haiku.status_words = [...(terminalEvents.get(haikuAddress) ?? [])];
  report.haiku.turn_numbers = [...(terminalTurns.get(haikuAddress) ?? [])];
  try {
    report.egress = host.readJson("/logs/hc-live/egress.json");
    if (asRecord(report.egress).passed !== true && !report.failures.some((failure) => failure.startsWith("egress"))) {
      fail("egress: a probe connected while the core ran");
    }
  } catch {
    fail("egress: the host wrote no egress result");
  }
  if (report.cleanup.leftover.length > 0) fail(`cleanup left ${report.cleanup.leftover.join(", ")}`);
  return report;
}

function pick(difference: MethodDifference) {
  return { liveToPinned: difference.liveToPinned, pinnedToLive: difference.pinnedToLive };
}

const formatSend = (send: SendRecord | null): string =>
  send === null ? "none" : `status ${send.status}, started ${send.started}, turn ${send.turn}`;

export function summarize(report: Report): string {
  const lines: string[] = [`session ${report.session}`, ...localModelsLines(report.local_models)];
  if (report.hello) lines.push(`hello: version ${report.hello.version}, generation ${report.hello.generation}, missing ${report.hello.missing_methods.join(",") || "none"}`);
  if (report.hello) lines.push(...methodListLines(report.hello));
  const security = report.security;
  lines.push(
    `security: machines ${security.machines}, ssh directory ${security.ssh_directory}, ssh in PATH ${security.ssh_in_path}, socket under tmp ${security.socket_under_tmp}, folders outside tmp ${security.core_folders_outside_tmp.length}`,
  );
  for (const [name, entry] of Object.entries(report.methods)) {
    const valid = entry.calls === 0 ? "not called" : entry.schemaFailures.length === 0 ? "valid" : `INVALID (${entry.schemaFailures.length})`;
    lines.push(`method ${name}: ${entry.in_discover ? "present" : "ABSENT"}, differences ${entry.liveToPinned.length}/${entry.pinnedToLive.length}, live ${valid}, errors ${entry.errors.join(",") || "none"}`);
  }
  for (const type of EXPECTED_EVENTS) lines.push(`event ${type}: ${report.events.seen.includes(type) ? "seen" : "NOT SEEN"}`);
  const haiku = report.haiku;
  lines.push(
    `haiku: app ${haiku.app ?? "none"}, status ${haiku.status_words.join(">") || "none"}, turn ${haiku.turns_after_first}, answered ${haiku.answered_first}, token scan ${haiku.token_scan_passed}`,
  );
  lines.push(
    `haiku story send: ${formatSend(haiku.story_send)}, held by hc ${haiku.held_by_hc}, working seen ${haiku.working_seen}, third send: ${formatSend(haiku.third_send)}`,
    `haiku turns: events ${haiku.turn_numbers.join(">") || "none"}, polled ${haiku.timeline.map((entry) => `${entry.turn}:${entry.state}`).join(">") || "none"}, turn rise ${haiku.turn_rise}, final status ${haiku.final_status}`,
  );
  lines.push(`haiku third: ${haiku.third_result ?? "none"}, lines ${haiku.third_lines.length}`);
  lines.push(`egress: ${asRecord(report.egress).passed === true ? "clean" : "FAILED or missing"}`);
  lines.push(`cleanup: removed ${report.cleanup.removed.length}, leftover ${report.cleanup.leftover.length}, core stopped ${report.cleanup.stopped}`);
  lines.push(report.failures.length === 0 ? "result: pass" : `result: FAIL (${report.failures.join("; ")})`);
  return `${lines.join("\n")}\n`;
}

function outDirectory(argv: string[]): string {
  const index = argv.indexOf("--out");
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) throw new Error("usage: hc-live.ts --out <directory>");
  return value;
}

if (import.meta.main) {
  const out = outDirectory(process.argv.slice(2));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const report = await runCheck(realHost(SESSION, hcConnectArgv));
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const summary = summarize(report);
  writeFileSync(join(out, "summary.txt"), summary);
  process.stdout.write(summary);
  process.exit(report.failures.length === 0 ? 0 : 1);
}
