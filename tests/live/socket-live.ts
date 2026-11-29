import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localModelsFrom, localModelsLines, type LocalModels } from "./local-models.ts";
import { connectController, ControllerError, type ControllerClient } from "../../src/controller/client.ts";
import { controllerSocketPath, databasePath } from "../../src/paths.ts";
import {
  CLAUDE_COMMAND,
  CONFIG_DIR,
  EGRESS_WAIT_MS,
  FLAG_DIR,
  HAIKU_MODEL,
  LABEL,
  RUN_DIR,
  STATE_DIR,
  WORK_DIR,
  asRecord,
  emptyCleanup,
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
} from "./hc-core.ts";
import { assertSession, hcConnectArgv, SESSION } from "./hc-live.ts";
import { openRawClient, type RawClient } from "./raw-client.ts";
import {
  checkDelivery,
  countOwnerLines,
  parseOwnerLines,
  type OwnerCounts,
  checkGaps,
  checkOwnerEvents,
  checkStale,
  checkStream,
  measureGaps,
  statusWords,
  type CheckResult,
  type Gap,
  type HcEventRecord,
  type MessageRow,
  type OwnerEventRecord,
  type OwnerLine,
  type PiRecord,
  type SentMessage,
  type TaskRow,
  type ThirdPath,
} from "./socket-checks.ts";
import { readJournal, type JournalSnapshot } from "./socket-journal.ts";
import { runSocketCli, spawnController, type ControllerProcess } from "./socket-process.ts";

export const SOCKET_SESSION = "socket-hc-live";
export const OWNER_NAME = "live-owner";
export const HAIKU_NAME = "live-haiku";
export const PI_NAME = "live-pi";
export const SOCKET_DIR = "/tmp/socket-live";
export const SOCKET_MAIN = "/opt/socket/src/interfaces/cli/main.ts";
export const REPORT_NAME = "socket-live-report.md";
export const DEFAULT_PI_MODEL = "qwen3.6:35b-a3b-coding";
export const FIRST_PROMPT = "Reply with the word ready and nothing else.";
export const THIRD_PROMPT = "Reply with the word third.";
export const SECOND_PROMPT = "Reply with the word second.";
export const DISPATCH_GOAL = "Reply with one short sentence. Then call socket_report_submit with status done for this task.";

const POLL_MS = 200;
const WORKING_POLLS = 150;
const TASK_POLLS = 900;
const IDLE_SAMPLES = 10;
const IDLE_POLLS = 600;
const DELIVERY_POLLS = 300;
const TURN_WAIT_SECONDS = 120;
const TURN_ATTEMPTS = 3;
const EVENT_LIMIT = 100;

export type SocketHost = Host & {
  workDir: string;
  piModel(): string;
  runCli(args: string[]): Promise<{ code: number; stdout: string }>;
  startController(): Promise<ControllerProcess>;
  connectOwner(terminal: string): Promise<ControllerClient>;
  readJournal(): JournalSnapshot;
  readControllerLog(): string;
  writeFile(path: string, text: string): void;
  copyFile(from: string, to: string): void;
  now(): number;
};

export type ToolCall = {
  tool: string;
  target: string | null;
  status: string;
  delivery_state: string | null;
  error_code: string | null;
};

export type Report = {
  session: string;
  local_models: LocalModels;
  socket_session: string;
  hello: HelloRecord | null;
  security: Security;
  calls: ToolCall[];
  prompts: { haiku: number; pi: number };
  hc_events: HcEventRecord[];
  owner_events_read: { count: number; kinds: string[] };
  owner_event_list: OwnerEventRecord[];
  owner_events: OwnerCounts;
  journal: { messages: MessageRow[]; tasks: TaskRow[]; sent: SentMessage[] };
  gaps: Gap[];
  checks: Record<"a_gap" | "b_owner_events" | "c_stale" | "d_delivery" | "e_stream", CheckResult | null>;
  third_path: ThirdPath | null;
  haiku: { working_seen: boolean; status_words: string[]; token_scan_passed: boolean | null };
  pi: PiRecord & { gaps: Gap[]; started: boolean };
  egress: unknown;
  methods: Record<string, CallRecord>;
  cleanup: Cleanup;
  controller_stopped: boolean;
  failures: string[];
};

const emptyPi = (): Report["pi"] => ({
  app: null,
  status_words: [],
  send_call_status: null,
  send_delivery_state: null,
  send_error_code: null,
  final_state: null,
  gaps: [],
  started: false,
});

export function socketEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HC_SOCKET;
  delete env.HC_SESSION;
  return {
    ...env,
    XDG_RUNTIME_DIR: RUN_DIR,
    XDG_STATE_HOME: STATE_DIR,
    XDG_CONFIG_HOME: CONFIG_DIR,
    SOCKET_HC_CONNECT: JSON.stringify(hcConnectArgv()),
  };
}

export function realSocketHost(): SocketHost {
  const base = realHost(SESSION, hcConnectArgv);
  const env = socketEnv();
  const socketPath = controllerSocketPath(SOCKET_SESSION, env);
  return {
    ...base,
    workDir: WORK_DIR,
    piModel: () => process.env.SANDBOX_PI_MODEL ?? DEFAULT_PI_MODEL,
    runCli: (args) => runSocketCli({ main: SOCKET_MAIN, args, env }),
    startController: () =>
      spawnController({ main: SOCKET_MAIN, session: SOCKET_SESSION, env, socketPath, logPath: join(SOCKET_DIR, "controller.log") }),
    connectOwner: (terminal) => connectController(socketPath, { terminal }),
    readJournal: () => readJournal(databasePath(SOCKET_SESSION, env), OWNER_NAME),
    readControllerLog: () => readFileSync(join(SOCKET_DIR, "controller.log"), "utf8"),
    writeFile: (path, text) => writeFileSync(path, text),
    copyFile: (from, to) => copyFileSync(from, to),
    now: () => Date.now(),
  };
}

const idleOrDone = (state: string | null | undefined): boolean => state === "idle" || state === "done";

export async function runSocketCheck(host: SocketHost): Promise<Report> {
  assertSession(SESSION);
  const report: Report = {
    session: SESSION,
    local_models: localModelsFrom(),
    socket_session: SOCKET_SESSION,
    hello: null,
    security: emptySecurity(),
    calls: [],
    prompts: { haiku: 0, pi: 0 },
    hc_events: [],
    owner_events_read: { count: 0, kinds: [] },
    owner_event_list: [],
    owner_events: { via_turn: 0, via_fallback: 0, gaps_ms: [], max_gap_ms: null },
    journal: { messages: [], tasks: [], sent: [] },
    gaps: [],
    checks: { a_gap: null, b_owner_events: null, c_stale: null, d_delivery: null, e_stream: null },
    third_path: null,
    haiku: { working_seen: false, status_words: [], token_scan_passed: null },
    pi: emptyPi(),
    egress: null,
    methods: {},
    cleanup: emptyCleanup(),
    controller_stopped: false,
    failures: [],
  };
  const { call, records } = makeCaller();
  const workDir = host.workDir;
  const reportFile = `${workDir}/${REPORT_NAME}`;
  const started = new Set<string>();
  const addresses = new Map<string, string>();
  const sent = new Map<string, SentMessage>();
  let control: RawClient | null = null;
  let events: RawClient | null = null;
  let tools: CoreTools | null = null;
  let controller = null as ControllerProcess | null;
  let owner = null as ControllerClient | null;
  let requestCount = 0;
  let dispatchTaskId = null as string | null;
  let thirdMessageId = null as string | null;
  let thirdCallState = null as string | null;
  let piMessageId = null as string | null;

  const fail = (message: string) => report.failures.push(message);

  const sampleSent = (at: number) => {
    let snapshot: JournalSnapshot;
    try {
      snapshot = host.readJournal();
    } catch {
      return;
    }
    for (const message of snapshot.messages) {
      if (message.turn_at_send !== null && !sent.has(message.message_id)) {
        sent.set(message.message_id, { messageId: message.message_id, turnAtSend: message.turn_at_send, sentAt: at });
      }
    }
  };

  const callTool = async (tool: string, target: string | null, input: Record<string, unknown>) => {
    const at = host.now();
    requestCount += 1;
    const entry: ToolCall = { tool, target, status: "error", delivery_state: null, error_code: null };
    report.calls.push(entry);
    try {
      if (owner === null) throw new ControllerError("no_owner", "No owner connection.");
      const envelope = (await owner.call(tool, { request_id: `sl-${requestCount}`, ...input })) as {
        status: string;
        data: Record<string, unknown> | null;
        error: { code: string } | null;
      };
      entry.status = envelope.status;
      entry.delivery_state = typeof envelope.data?.delivery_state === "string" ? envelope.data.delivery_state : null;
      entry.error_code = envelope.error?.code ?? null;
      sampleSent(at);
      return envelope.data;
    } catch (error) {
      entry.error_code = error instanceof ControllerError ? error.code : "call_failed";
      return null;
    }
  };

  const pollUntil = async (check: () => Promise<boolean> | boolean, polls: number): Promise<boolean> => {
    for (let poll = 0; poll < polls; poll += 1) {
      if (await check()) return true;
      sampleSent(host.now());
      await host.sleep(POLL_MS);
    }
    return false;
  };

  const stateOf = async (address: string): Promise<{ state: string | null; turn: number; app: string | null }> => {
    if (control === null) return { state: null, turn: 0, app: null };
    const got = await call(control, "terminal.get", { terminal: address });
    return { state: got.value?.status?.state ?? null, turn: got.value?.turn ?? 0, app: got.value?.status?.app ?? null };
  };

  const waitForTurn = async (address: string, turn: number): Promise<boolean> => {
    if (control === null) return false;
    for (let attempt = 0; attempt < TURN_ATTEMPTS; attempt += 1) {
      if ((await stateOf(address)).turn >= turn) return true;
      await call(control, "terminal.wait", { terminal: address, timeout: TURN_WAIT_SECONDS }, (TURN_WAIT_SECONDS + 15) * 1000);
      await host.sleep(POLL_MS);
    }
    return (await stateOf(address)).turn >= turn;
  };

  const settleIdle = async (address: string): Promise<void> => {
    let settled = 0;
    await pollUntil(async () => {
      settled = idleOrDone((await stateOf(address)).state) ? settled + 1 : 0;
      return settled >= IDLE_SAMPLES;
    }, IDLE_POLLS);
  };

  const messageState = (messageId: string | null): string | null => {
    try {
      return host.readJournal().messages.find((message) => message.message_id === messageId)?.state ?? null;
    } catch {
      return null;
    }
  };

  const delivered = (messageId: string | null): boolean => {
    const state = messageState(messageId);
    return state !== null && state !== "queued";
  };

  const startAgent = async (name: string, terminalName: string, argv: string[], register: string[]): Promise<string | null> => {
    if (control === null) return null;
    const run = await call(control, "terminal.run", { argv, cwd: workDir, name: terminalName, labels: LABEL });
    if (run.value === null) {
      fail(`terminal.run of ${name} failed`);
      return null;
    }
    const address = run.value.address;
    started.add(address);
    addresses.set(address, name);
    const registered = await host.runCli(["register", "--session", SOCKET_SESSION, "--terminal", address, "--name", name, ...register]);
    if (registered.code !== 0) fail(`socket register of ${name} failed`);
    const target = await host.runCli(["target", "add", name, "--session", SOCKET_SESSION]);
    if (target.code !== 0) fail(`socket target add of ${name} failed`);
    return address;
  };

  const configFile = async (kind: "claude" | "pi", path: string): Promise<boolean> => {
    const config = await host.runCli(["config", kind, "--session", SOCKET_SESSION]);
    if (config.code !== 0) {
      fail(`socket config ${kind} failed`);
      return false;
    }
    host.writeFile(path, config.stdout);
    return true;
  };

  const startOwner = async (): Promise<string | null> => {
    if (control === null) return null;
    const run = await call(control, "terminal.run", { argv: ["sleep", "3600"], cwd: workDir, name: "socket-live-owner", labels: LABEL });
    if (run.value === null) {
      fail("terminal.run of the owner failed");
      return null;
    }
    started.add(run.value.address);
    addresses.set(run.value.address, OWNER_NAME);
    return run.value.address;
  };

  const releaseEgress = async (): Promise<boolean> => {
    host.writeFlag(`${FLAG_DIR}/core-up`);
    const released = await host.waitForFlag([`${FLAG_DIR}/egress-done`, `${FLAG_DIR}/egress-failed`], EGRESS_WAIT_MS);
    if (released === `${FLAG_DIR}/egress-done`) return true;
    fail(released === null ? "egress: the host did not finish the egress check in time" : "egress: a probe connected while the core ran");
    return false;
  };

  const runHaiku = async (): Promise<void> => {
    if (control === null) return;
    const mcpFile = `${SOCKET_DIR}/claude-mcp.json`;
    if (!(await configFile("claude", mcpFile))) return;
    host.trustDirectory(workDir);
    const argv = [
      "env",
      "-u",
      "CLAUDE_CODE_CHILD_SESSION",
      CLAUDE_COMMAND,
      "--model",
      HAIKU_MODEL,
      "--mcp-config",
      mcpFile,
      "--strict-mcp-config",
      "--dangerously-skip-permissions",
      FIRST_PROMPT,
    ];
    const address = await startAgent(HAIKU_NAME, "socket-live-haiku", argv, [
      "--role",
      "worker",
      "--owner",
      OWNER_NAME,
      "--provider",
      "claude",
      "--model",
      HAIKU_MODEL,
      "--scope",
      workDir,
    ]);
    if (address === null) return;
    report.prompts.haiku += 1;
    if (!(await waitForTurn(address, 1))) fail("the Haiku agent did not finish its first turn");
    report.haiku.token_scan_passed = host.scanToken().passed;
    if (!report.haiku.token_scan_passed) fail("token scope: the token is outside Claude, or no Claude process holds it");
    host.writeFile(reportFile, "status: done\n\nsocket-live report.\n");
    const dispatch = await callTool("socket_task_dispatch", HAIKU_NAME, {
      target: HAIKU_NAME,
      task: { goal: DISPATCH_GOAL, role: "worker", scope: [WORK_DIR], allowed_writes: [reportFile], constraints: [], required_checks: [] },
      report_path: reportFile,
    });
    report.prompts.haiku += 1;
    dispatchTaskId = typeof dispatch?.task_id === "string" ? dispatch.task_id : null;
    if (dispatchTaskId === null) {
      fail("socket_task_dispatch did not return a task");
      return;
    }
    report.haiku.working_seen = await pollUntil(async () => (await stateOf(address)).state === "working", WORKING_POLLS);
    if (report.haiku.working_seen) {
      const third = await callTool("socket_message_send", HAIKU_NAME, { target: HAIKU_NAME, text: THIRD_PROMPT });
      report.prompts.haiku += 1;
      thirdMessageId = typeof third?.message_id === "string" ? third.message_id : null;
      thirdCallState = report.calls.at(-1)?.delivery_state ?? null;
    }
    const inReview = await pollUntil(() => {
      try {
        return host.readJournal().tasks.find((task) => task.task_id === dispatchTaskId)?.state === "review";
      } catch {
        return false;
      }
    }, TASK_POLLS);
    if (!inReview) fail("the task did not reach review");
    await settleIdle(address);
    if (thirdMessageId !== null) await pollUntil(() => delivered(thirdMessageId), DELIVERY_POLLS);
  };

  const runPi = async (): Promise<void> => {
    if (control === null) return;
    if (report.local_models === "off") return;
    const directory = `${SOCKET_DIR}/pi-agent`;
    host.makePrivateDirectory(directory);
    host.copyFile("/home/agent/pi-agent/models.json", `${directory}/models.json`);
    if (!(await configFile("pi", `${directory}/mcp.json`))) return;
    const model = host.piModel();
    const argv = ["env", `PI_CODING_AGENT_DIR=${directory}`, "pi", "--model", `llm/${model}`, FIRST_PROMPT];
    const address = await startAgent(PI_NAME, "socket-live-pi", argv, [
      "--role",
      "worker",
      "--owner",
      OWNER_NAME,
      "--provider",
      "pi",
      "--model",
      model,
      "--scope",
      workDir,
    ]);
    if (address === null) return;
    report.pi.started = true;
    report.prompts.pi += 1;
    await waitForTurn(address, 1);
    report.pi.app = (await stateOf(address)).app;
    const second = await callTool("socket_message_send", PI_NAME, { target: PI_NAME, text: SECOND_PROMPT });
    report.prompts.pi += 1;
    piMessageId = typeof second?.message_id === "string" ? second.message_id : null;
    const sendCall = report.calls.at(-1);
    report.pi.send_call_status = sendCall?.status ?? null;
    report.pi.send_delivery_state = sendCall?.delivery_state ?? null;
    report.pi.send_error_code = sendCall?.error_code ?? null;
    await pollUntil(() => delivered(piMessageId), DELIVERY_POLLS);
    await settleIdle(address);
    const app = (await stateOf(address)).app;
    if (app !== null) report.pi.app = app;
  };

  const readOwnerEvents = async (): Promise<void> => {
    const data = await callTool("socket_events_read", null, { cursor: 0, limit: EVENT_LIMIT, wait_seconds: 0 });
    const list = Array.isArray(data?.events) ? (data.events as Array<{ kind?: unknown }>) : [];
    report.owner_events_read = { count: list.length, kinds: [...new Set(list.map((event) => String(event.kind)))] };
  };

  const onEvent = (params: Record<string, unknown>) => {
    const type = String(params.type);
    if ((type !== "status" && type !== "turn") || typeof params.terminal !== "string" || typeof params.seq !== "number") return;
    const data = asRecord(params.data);
    const status = asRecord(data.status);
    const state = type === "status" ? status.state : data.state;
    report.hc_events.push({
      seq: params.seq,
      type,
      agent: params.terminal,
      state: typeof state === "string" ? state : null,
      app: typeof status.app === "string" ? status.app : null,
      turn: typeof data.turn === "number" ? data.turn : null,
      at: host.now(),
    });
  };

  try {
    for (const path of [RUN_DIR, STATE_DIR, CONFIG_DIR, FLAG_DIR, SOCKET_DIR]) host.makePrivateDirectory(path);
    host.makeDirectory(workDir);
    control = openRawClient(host.openTransport());
    events = openRawClient(host.openTransport());
    tools = makeCoreTools(host, call, control);
    events.onNotification((notification) => {
      if (notification.method === "event") onEvent(asRecord(notification.params));
    });
    const hello = await call(control, "hello", {});
    if (hello.value === null) {
      fail("hello failed");
    } else {
      report.hello = helloRecord(hello.value);
      const missing = report.hello.missing_methods;
      if (missing.length > 0) fail(`hello does not list ${missing.join(", ")}`);
      report.security = await tools.checkSecurity(SESSION);
      if (!report.security.passed) fail("security: the hc machine, ssh, or path conditions do not hold");
    }
    if (report.security.passed) {
      const subscribed = await call(events, "events.subscribe", { labels: LABEL });
      if (subscribed.value === null) fail("events.subscribe failed");
      const ownerAddress = await startOwner();
      if (ownerAddress !== null && (await releaseEgress())) {
        controller = await host.startController();
        const registered = await host.runCli([
          "register",
          "--session",
          SOCKET_SESSION,
          "--terminal",
          ownerAddress,
          "--name",
          OWNER_NAME,
          "--role",
          "orchestrator",
        ]);
        if (registered.code !== 0) {
          fail("socket register of the owner failed");
        } else {
          owner = await host.connectOwner(ownerAddress);
          await runHaiku();
          await runPi();
          await readOwnerEvents();
        }
      }
    }
  } catch (error) {
    fail(`the check stopped: ${error instanceof Error ? error.message : "unknown error"}`);
  } finally {
    owner?.close();
    try {
      await controller?.stop();
      report.controller_stopped = controller !== null;
    } catch {
      fail("the controller did not stop");
    }
    if (tools !== null) {
      await tools.finishRun(started, report.cleanup);
      if (!report.cleanup.stopped) fail("server.stop did not stop the socket-live core");
    }
    events?.close();
    control?.close();
  }

  finishReport(report, host, sent, { dispatchTaskId, thirdMessageId, thirdCallState }, addresses, fail);
  report.methods = Object.fromEntries(records);
  try {
    report.egress = host.readJson("/logs/socket-live/egress.json");
    if (asRecord(report.egress).passed !== true && !report.failures.some((failure) => failure.startsWith("egress"))) {
      fail("egress: a probe connected while the core ran");
    }
  } catch {
    fail("egress: the host wrote no egress result");
  }
  if (report.cleanup.leftover.length > 0) fail(`cleanup left ${report.cleanup.leftover.join(", ")}`);
  return report;
}

function finishReport(
  report: Report,
  host: SocketHost,
  sent: Map<string, SentMessage>,
  ids: { dispatchTaskId: string | null; thirdMessageId: string | null; thirdCallState: string | null },
  addresses: Map<string, string>,
  fail: (message: string) => void,
): void {
  report.hc_events = report.hc_events.map((event) => ({ ...event, agent: addresses.get(event.agent) ?? event.agent }));
  let snapshot: JournalSnapshot | null = null;
  try {
    snapshot = host.readJournal();
  } catch {
    fail("the journal could not be read");
  }
  if (snapshot === null) return;
  report.owner_event_list = snapshot.events;
  let ownerLines: OwnerLine[] = [];
  try {
    ownerLines = parseOwnerLines(host.readControllerLog());
  } catch {
    fail("the controller log could not be read");
  }
  report.owner_events = countOwnerLines(ownerLines);
  report.journal = { messages: snapshot.messages, tasks: snapshot.tasks, sent: [...sent.values()] };
  report.haiku.status_words = statusWords(report.hc_events, HAIKU_NAME);
  report.gaps = measureGaps(report.hc_events, HAIKU_NAME);
  report.checks.a_gap = checkGaps(report.gaps);
  report.checks.b_owner_events = checkOwnerEvents(snapshot.events, HAIKU_NAME, report.gaps, ownerLines);
  report.checks.c_stale = checkStale(snapshot.events, HAIKU_NAME, report.journal.sent);
  report.checks.e_stream = checkStream(report.hc_events, snapshot.events, [HAIKU_NAME, PI_NAME]);
  const delivery = checkDelivery({ messages: snapshot.messages, tasks: snapshot.tasks, ...ids });
  report.checks.d_delivery = delivery;
  report.third_path = delivery.third_path;
  report.pi.status_words = statusWords(report.hc_events, PI_NAME);
  report.pi.gaps = measureGaps(report.hc_events, PI_NAME);
  report.pi.final_state = snapshot.messages.find((message) => message.agent === PI_NAME)?.state ?? null;
  for (const [key, result] of Object.entries(report.checks)) {
    if (result === null || !result.passed) fail(`check ${key} failed${result === null ? "" : `: ${result.detail}`}`);
  }
}

export function summarize(report: Report): string {
  const lines = [`session ${report.session}, socket session ${report.socket_session}`, ...localModelsLines(report.local_models)];
  const security = report.security;
  lines.push(
    `security: machines ${security.machines}, ssh directory ${security.ssh_directory}, ssh in PATH ${security.ssh_in_path}, socket under tmp ${security.socket_under_tmp}, folders outside tmp ${security.core_folders_outside_tmp.length}`,
  );
  if (report.hello) lines.push(...methodListLines(report.hello));
  lines.push(`prompts: haiku ${report.prompts.haiku}, pi ${report.prompts.pi}`);
  for (const call of report.calls) {
    lines.push(`call ${call.tool} ${call.target ?? "-"}: status ${call.status}, delivery ${call.delivery_state ?? "none"}, error ${call.error_code ?? "none"}`);
  }
  for (const message of report.journal.messages) {
    lines.push(`message ${message.agent} ${message.route}: state ${message.state}, turn_at_send ${message.turn_at_send ?? "none"}, error ${message.error ?? "none"}`);
  }
  for (const task of report.journal.tasks) lines.push(`task: state ${task.state}`);
  lines.push(`haiku: status ${report.haiku.status_words.join(">") || "none"}, working seen ${report.haiku.working_seen}, token scan ${report.haiku.token_scan_passed}`);
  const owned = report.owner_events;
  const rawGaps = report.gaps.map((gap) => gap.gap_ms ?? "none").join(",") || "none";
  lines.push(`owner events: via turn ${owned.via_turn}, via fallback ${owned.via_fallback}, max gap ${owned.max_gap_ms ?? "none"}`);
  lines.push(`gaps ms: log ${owned.gaps_ms.join(",") || "none"}, raw stream ${rawGaps}`);
  for (const event of report.owner_event_list) {
    lines.push(`owner event ${event.seq} ${event.kind} ${event.agent}: ${event.from ?? "none"}>${event.to ?? "none"}, turn ${event.turn ?? "none"}, source ${event.source ?? "none"}`);
  }
  for (const [key, result] of Object.entries(report.checks)) lines.push(`check ${key}: ${result === null ? "NOT RUN" : result.passed ? "pass" : "FAIL"}${result === null ? "" : ` (${result.detail})`}`);
  lines.push(`third message path: ${report.third_path ?? "none"}`);
  const pi = report.pi;
  if (report.local_models === "off") lines.push("pi: skipped: local models off");
  else lines.push(
    `pi (recorded): started ${pi.started}, app ${pi.app ?? "none"}, status ${pi.status_words.join(">") || "none"}, send ${pi.send_call_status ?? "none"}/${pi.send_delivery_state ?? "none"}/${pi.send_error_code ?? "none"}, final message state ${pi.final_state ?? "none"}, gaps ${pi.gaps.map((gap) => gap.gap_ms ?? "none").join(",") || "none"}`,
  );
  lines.push(`egress: ${asRecord(report.egress).passed === true ? "clean" : "FAILED or missing"}`);
  lines.push(`cleanup: removed ${report.cleanup.removed.length}, leftover ${report.cleanup.leftover.length}, core stopped ${report.cleanup.stopped}, controller stopped ${report.controller_stopped}`);
  lines.push(report.failures.length === 0 ? "result: pass" : `result: FAIL (${report.failures.join("; ")})`);
  return `${lines.join("\n")}\n`;
}

function outDirectory(argv: string[]): string {
  const index = argv.indexOf("--out");
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) throw new Error("usage: socket-live.ts --out <directory>");
  return value;
}

if (import.meta.main) {
  const out = outDirectory(process.argv.slice(2));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const report = await runSocketCheck(realSocketHost());
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const summary = summarize(report);
  writeFileSync(join(out, "summary.txt"), summary);
  process.stdout.write(summary);
  process.exit(report.failures.length === 0 ? 0 : 1);
}
