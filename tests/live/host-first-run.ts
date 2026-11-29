import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import {
  Stop,
  StartedList,
  allSends,
  describeEnd,
  describeHolder,
  mcpServerNames,
  readArgvOf,
  readEndFacts,
  readKeptLabels,
  toolProblems,
  holderChanges,
  newCurrentHolders,
  holdsProcess,
  describeFailure,
  parseHcJson,
  readNamed,
  controllerShellCommand,
  countByMethod,
  descendants,
  differences,
  findCoreSocket,
  forbiddenSourceLines,
  foreignWrites,
  identityChanges,
  linesWith,
  modeProblems,
  nameHits,
  parseProcessTable,
  parseRecorderLog,
  UNPARSED_METHOD,
  reduceListing,
  reduceTerminal,
  sendsTo,
  strangers,
  treeInternetListeners,
  treeUnixListeners,
  type Difference,
  type KeptLabels,
  type ToolLists,
  type RecorderEntry,
  type TerminalRecord,
} from "./host-first-run-checks.ts";
import { readCoreFacts, type CoreFacts, type Holder } from "./host-first-run-core.ts";
import { RECORDER_LOG_VARIABLE } from "./hc-recorder.ts";
import { GUARD_EXIT_CODE, guardRunArgv, guardRunEnv, readGuards } from "./host-first-run-guards.ts";

export const SESSION = "host-first-run";
export const CONTROLLER_NAME = "hfr-controller";
export const ORCH_NAME = "hfr-orch";
export const WORKER_NAME = "hfr-worker";
export const DECOY_NAME = "hfr-decoy";
export const TEST_PREFIX = "hfr-";
export const FOLDER_NAME = "hfr-empty";
export const MARKER = "hfrmarker7q2x";
export const REFUSAL_TEXT = "host-first-run refusal check";
export const HAIKU_MODEL = "claude-haiku-5-5";
export const GO_VARIABLE = "HOST_FIRST_RUN_GO";
export const RUN_FLAG = "--run";
export const CORE_VERSION_VARIABLE = "HOST_FIRST_RUN_CORE_VERSION";
const CORE_VERSION_PATTERN = /^[A-Za-z0-9._+-]{1,32}$/;
export const REHEARSAL_VARIABLE = "HOST_FIRST_RUN_REHEARSAL";
export const REHEARSAL_SESSION = "hfr-rehearsal";
export const CONTAINER_FILE = "/run/.containerenv";
export const CONTAINER_HOME = "/home/agent";
export const DEFAULT_OWN_NAME = "socket-owner";
export const OWN_NAME_VARIABLE = "HOST_FIRST_RUN_OWN_NAME";
export const CHEAP_READ_MS = 100;
export const LOCKED_JOURNAL_TRIES = 5;
export const LOCKED_JOURNAL_PAUSE_MS = 1000;
export const IDLE_WAIT_MS = 60_000;
export const SOCKET_WAIT_MS = 30_000;
export const TARGET_WAIT_MS = 30 * 60_000;
export const RUN_LIMIT_MS = 10 * 60_000;
export const POLL_MS = 1000;
export const TARGET_POLL_MS = 2000;
const OWNER_TOOLS = "Read,ToolSearch";
const WORKER_TOOLS = "Read,Write,ToolSearch";
const BLOCKED_TOOLS = "Bash,SendMessage,ListAgents,Agent";
const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
const PRIVATE_UMASK = 0o077;
const RESULT_FILE = "result.txt";
const REPORT_FILE = "report.md";
export const FIRST_PROMPT = "Reply with the single word ready. Call no tool.";
export const KILL_WAIT_MS = 15_000;
const CLOSED_TASK_STATES = ["complete", "failed", "uncertain", "stopped"];

export type RunResult = { code: number; stdout: string; stderr?: string };

export const STDERR_LIMIT = 300;

export function firstStderrLine(stderr: string | undefined): string {
  const line = (stderr ?? "").split("\n").find((entry) => entry.trim() !== "") ?? "";
  return line.trim().slice(0, STDERR_LIMIT);
}

const cliFailure = (what: string, result: RunResult): string => {
  const line = firstStderrLine(result.stderr);
  return line === "" ? `${what} failed.` : `${what} failed: ${line}`;
};
export type RunOptions = { env?: Record<string, string>; cwd?: string };
export type Runner = (argv: string[], options?: RunOptions) => Promise<RunResult>;
export type MessageCounts = { withText: number; leaked: number };
export type McpOutcome = { refused: boolean; detail: string };

export type Paths = {
  home: string;
  hcEnv: Record<string, string>;
  coreSocket: string;
  stateSocketDir: string;
  runtimeSocketDir: string;
  testFolder: string;
  summaryDir: string;
  runDir: string;
  journal: string;
  journalWal: string;
  journalShm: string;
  controllerSocket: string;
  mcpFile: string;
  controllerLog: string;
  recorderLog: string;
  commandLog: string;
  summaryFile: string;
  commandCopy: string;
  resultFile: string;
  reportFile: string;
};

export type Rehearsal = { session: string; runtimeDir: string; stateHome: string; configHome: string };

export function buildPaths(input: { home: string; stateHome?: string; runtimeDir: string; workParent?: string; rehearsal?: Rehearsal }): Paths {
  const stateSocketDir = join(input.stateHome ?? join(input.home, ".local", "state"), "socket");
  const runtimeSocketDir = join(input.runtimeDir, "socket");
  const summaryDir = join(input.home, ".local", "state", "herdr-orchestrator", "socket", SESSION);
  const runDir = join(summaryDir, "run");
  const testFolder = join(input.workParent ?? join(input.home, "Work"), FOLDER_NAME);
  const journal = join(stateSocketDir, `${SESSION}.db`);
  return {
    home: input.home,
    hcEnv:
      input.rehearsal === undefined
        ? {}
        : {
            HC_SESSION: input.rehearsal.session,
            XDG_RUNTIME_DIR: input.rehearsal.runtimeDir,
            XDG_STATE_HOME: input.rehearsal.stateHome,
            XDG_CONFIG_HOME: input.rehearsal.configHome,
          },
    coreSocket: join(input.runtimeDir, "herdr-core", `${input.rehearsal?.session ?? "default"}.sock`),
    stateSocketDir,
    runtimeSocketDir,
    testFolder,
    summaryDir,
    runDir,
    journal,
    journalWal: `${journal}-wal`,
    journalShm: `${journal}-shm`,
    controllerSocket: join(runtimeSocketDir, `${SESSION}.sock`),
    mcpFile: join(runDir, "mcp.json"),
    controllerLog: join(runDir, "controller.log"),
    recorderLog: join(runDir, "recorder.log"),
    commandLog: join(runDir, "commands.log"),
    summaryFile: join(summaryDir, "summary.md"),
    commandCopy: join(summaryDir, "commands.log"),
    resultFile: join(testFolder, RESULT_FILE),
    reportFile: join(testFolder, REPORT_FILE),
  };
}

export type Tools = { node: string; main: string; recorder: string };

export const lsArgv = (): string[] => ["hc", "ls", "--all", "--json"];
export const getArgv = (id: string): string[] => ["hc", "get", id, "--json"];
export const killArgv = (id: string): string[] => ["hc", "kill", id];
export const removeArgv = (id: string): string[] => ["hc", "rm", id];
export const readArgv = (id: string): string[] => ["hc", "read", id];
export const sendArgv = (id: string, text: string): string[] => ["hc", "send", id, text];
export const listeningSocketsArgv = (): string[] => ["ss", "-xl"];
export const listenersArgv = (): string[] => ["ss", "-ltnup"];
export const unixListenersArgv = (): string[] => ["ss", "-xlp"];
export const processTableArgv = (): string[] => ["ps", "-eo", "pid=,ppid="];
export const headArgv = (): string[] => ["git", "rev-parse", "HEAD"];
const CORE_READ_ARGV = ["core.read", "hello,server.status"];
export const statusArgv = (): string[] => ["git", "status", "--porcelain"];
export const topLevelArgv = (): string[] => ["git", "rev-parse", "--show-toplevel"];
export const gitVersionArgv = (): string[] => ["git", "--version"];
export const insideWorkTreeArgv = (folder: string): string[] => ["git", "-C", folder, "rev-parse", "--is-inside-work-tree"];

export const configArgv = (tools: Tools): string[] => [tools.node, tools.main, "config", "claude", "--session", SESSION];

export const hcEnvAssignments = (paths: Paths): string[] => Object.entries(paths.hcEnv).map(([key, value]) => `${key}=${value}`);

export const recorderConnectJson = (paths: Paths, tools: Tools): string =>
  JSON.stringify(["env", `${RECORDER_LOG_VARIABLE}=${paths.recorderLog}`, ...hcEnvAssignments(paths), tools.node, tools.recorder]);

export const socketCliEnv = (paths: Paths, tools: Tools): Record<string, string> => ({
  SOCKET_HC_CONNECT: recorderConnectJson(paths, tools),
});

export const controllerArgv = (paths: Paths, tools: Tools): string[] => [
  "hc",
  "run",
  "--bg",
  "--json",
  "--name",
  CONTROLLER_NAME,
  "--no-notify",
  "--cwd",
  paths.testFolder,
  "--",
  "bash",
  "-c",
  controllerShellCommand({
    env: { ...paths.hcEnv, ...socketCliEnv(paths, tools) },
    program: [tools.node, tools.main, "controller", "--session", SESSION],
    errorLog: paths.controllerLog,
  }),
];

export const decoyArgv = (paths: Paths): string[] => ["hc", "run", "--bg", "--json", "--name", DECOY_NAME, "--no-notify", "--cwd", paths.testFolder, "--", "bash"];

export const agentArgv = (paths: Paths, name: string, tools: string): string[] => [
  "hc",
  "run",
  "--bg",
  "--json",
  "--name",
  name,
  "--no-notify",
  "--cwd",
  paths.testFolder,
  "--",
  "env",
  "-u",
  "CLAUDE_CODE_CHILD_SESSION",
  ...hcEnvAssignments(paths),
  "claude",
  FIRST_PROMPT,
  "--model",
  HAIKU_MODEL,
  "--mcp-config",
  paths.mcpFile,
  "--strict-mcp-config",
  "--allowedTools",
  "mcp__socket__*",
  "--tools",
  tools,
  "--disallowedTools",
  BLOCKED_TOOLS,
];

export const orchArgv = (paths: Paths): string[] => agentArgv(paths, ORCH_NAME, OWNER_TOOLS);
export const workerArgv = (paths: Paths): string[] => agentArgv(paths, WORKER_NAME, WORKER_TOOLS);

export const registerArgv = (tools: Tools, input: { name: string; role: string; terminal: string; owner?: string; scope: string }): string[] => [
  tools.node,
  tools.main,
  "register",
  "--session",
  SESSION,
  "--name",
  input.name,
  "--role",
  input.role,
  "--terminal",
  input.terminal,
  "--model",
  HAIKU_MODEL,
  "--scope",
  input.scope,
  ...(input.owner === undefined ? [] : ["--owner", input.owner]),
];

export const targetCommandForUser = (tools: Tools, paths: Paths): string => {
  const stateHome = paths.hcEnv.XDG_STATE_HOME;
  const environment = stateHome === undefined ? [] : ["env", `XDG_STATE_HOME=${stateHome}`];
  const words = [...environment, tools.node, tools.main, "target", ["a", "dd"].join(""), WORKER_NAME, "--session", SESSION];
  return `(umask 077; ${words.join(" ")})`;
};

export const REQUEST_ID_DISPATCH = "hfr-dispatch-1";
export const REQUEST_ID_CLOSE = "hfr-close-1";

export const dispatchInput = (paths: Paths, instance: string) => ({
  request_id: REQUEST_ID_DISPATCH,
  target: WORKER_NAME,
  expected_instance_id: instance,
  report_path: paths.reportFile,
  task: {
    goal: `Write the word ${MARKER} to ${paths.resultFile}, then write a short report to ${paths.reportFile}`,
    role: "worker",
    scope: [paths.testFolder],
    allowed_writes: [paths.testFolder],
    constraints: [] as string[],
    required_checks: [] as string[],
  },
});

export const orchPrompt = (paths: Paths, instance: string): string => {
  const input = dispatchInput(paths, instance);
  return [
    `You are the orchestrator ${ORCH_NAME}. Use only the Socket MCP tools. Your worker is ${WORKER_NAME}.`,
    `Call socket_task_dispatch with target ${input.target}, expected_instance_id ${input.expected_instance_id}, request_id ${input.request_id}, report_path ${input.report_path}, and a task with goal '${input.task.goal}', role ${input.task.role}, scope [${paths.testFolder}], allowed_writes [${paths.testFolder}], constraints [], required_checks [].`,
    "Then call socket_events_read with cursor 0, limit 10, and wait_seconds 60. Repeat with the returned next_cursor until you see an event of kind report_received.",
    `Then call socket_task_close with request_id ${REQUEST_ID_CLOSE}, the task_id of the task, outcome done, and reason finished. Then print the line REPORT_EVENT_SEEN.`,
  ].join(" ");
};

export const closeInput = (taskId: string) => ({ request_id: REQUEST_ID_CLOSE, task_id: taskId, outcome: "done", reason: "finished" });

export type McpEnvelope = { isError?: unknown; structuredContent?: unknown };
export const REFUSAL_CODES: readonly string[] = ["target_not_found", "target_not_dedicated"];

export function isRefusal(result: object | undefined | null): boolean {
  const content = (result as McpEnvelope | undefined | null)?.structuredContent;
  if (typeof content !== "object" || content === null) return false;
  const error = (content as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && REFUSAL_CODES.includes(code);
}

export function transcriptFolder(home: string, folder: string): string {
  return join(home, ".claude", "projects", folder.replace(/[^A-Za-z0-9]/g, "-"));
}

export type Deps = {
  run: Runner;
  sleep(ms: number): Promise<void>;
  now(): number;
  print(line: string): void;
  env: Record<string, string | undefined>;
  tools: Tools;
  repoRoot: string;
  paths: Paths;
  sourceFiles(): Array<{ path: string; text: string }>;
  readTargets(): string[];
  rehearsal: boolean;
  guardTexts(): { setup: string; evaluation: string };
  readTaskStates(): string[];
  readInstance(name: string): string | null;
  readMessageCounts(): MessageCounts;
  readCore(socketPath: string): Promise<CoreFacts>;
  sendViaMcp(input: { asTerminal: string; target: string; text: string }): Promise<McpOutcome>;
  onSignal(listener: (name: string) => void): void;
};

export type Outcome = { stopped: Stop | null; problems: string[]; summary: string };

type OwnTerminal = { id: string; name: string };

export class Context {
  readonly deps: Deps;
  readonly paths: Paths;
  readonly started = new StartedList();
  readonly problems: string[] = [];
  readonly commandLines: string[] = [];
  readonly runEnv: Record<string, string>;
  commit = "";
  topLevel = "";
  ownsFiles = false;
  coreInode = "";
  coreVersion = "";
  holdersBefore: Holder[] | null = null;
  coreIdentity: { version: string; pid: number; id: string } | null = null;
  realLabels = new Map<string, KeptLabels>();
  toolLines: string[] = [];
  controlPassed = false;
  holdersAfter: Holder[] | null = null;
  holdersEnd: Holder[] | null = null;
  endedLines: string[] = [];
  readonly history: string[][] = [];
  before: TerminalRecord[] = [];
  after: TerminalRecord[] = [];
  realNames: string[] = [];
  own: OwnTerminal = { id: "", name: "" };
  controllerPid: number | null = null;
  deadline: number | null = null;
  signalName: string | null = null;
  cleaned = false;
  coreReady = false;
  notRun: string[] = [];
  guardNote = "guards not read";
  recorderEntries: RecorderEntry[] | null = null;
  messageCounts: MessageCounts | null = null;
  workerChecked = false;
  private wake: () => void = () => undefined;
  private readonly woken: Promise<void>;

  constructor(deps: Deps) {
    this.deps = deps;
    this.paths = deps.paths;
    this.runEnv = socketCliEnv(deps.paths, deps.tools);
    this.woken = new Promise((resolve) => {
      this.wake = resolve;
    });
    deps.onSignal((name) => {
      this.signalName = name;
      this.wake();
    });
  }

  check(): void {
    if (this.signalName !== null) throw new Stop(`Signal ${this.signalName}.`);
    if (this.deadline !== null && this.deps.now() > this.deadline) throw new Stop("The 10-minute limit passed.");
  }

  async pause(ms: number): Promise<void> {
    await Promise.race([this.deps.sleep(ms), this.woken]);
    this.check();
  }

  logCommand(argv: string[]): void {
    this.history.push(argv);
    const shown = argv[0] === "hc" && argv[1] === "send" ? [...argv.slice(0, 3), "<text omitted>"] : argv;
    this.commandLines.push(`${new Date(this.deps.now()).toISOString()} ${JSON.stringify(shown)}`);
    this.flushCommandLog();
  }

  flushCommandLog(): void {
    if (!this.ownsFiles || this.commandLines.length === 0 || !existsSync(this.paths.runDir)) return;
    appendFileSync(this.paths.commandLog, `${this.commandLines.join("\n")}\n`, { mode: FILE_MODE });
    this.commandLines.length = 0;
  }

  async readCore(): Promise<CoreFacts> {
    this.logCommand(CORE_READ_ARGV);
    return this.deps.readCore(this.paths.coreSocket);
  }

  async hc(argv: string[], options?: RunOptions): Promise<RunResult> {
    this.logCommand(argv);
    const result = await this.deps.run(argv, options);
    return { code: result.code, stdout: result.stdout };
  }
}

const runReply = z.object({ address: z.string() });

async function listTerminals(ctx: Context): Promise<TerminalRecord[]> {
  const result = await ctx.hc(lsArgv());
  if (result.code !== 0) throw new Stop("hc ls failed.");
  return reduceListing(result.stdout);
}

async function adoptByName(ctx: Context, name: string): Promise<string> {
  const found = readNamed((await ctx.hc(getArgv(name))).stdout);
  if (found === null || found.name !== name) return "no terminal with this name was found";
  if (found.parent !== ctx.own.id || found.created_ms === null) {
    ctx.problems.push(`A terminal named ${name} exists with another parent. It was not touched.`);
    return "a terminal with this name has another parent";
  }
  ctx.started.add({ id: found.address, name, created_ms: found.created_ms });
  return "the terminal was added to the started list";
}

async function startTerminal(ctx: Context, name: string, argv: string[], options?: RunOptions): Promise<string> {
  ctx.check();
  const result = await ctx.hc(argv, options);
  let address: string | null = null;
  if (result.code === 0) {
    try {
      const reply = runReply.safeParse(parseHcJson(result.stdout));
      address = reply.success ? reply.data.address : null;
    } catch {
      address = null;
    }
  }
  if (address !== null) {
    const identity = readNamed((await ctx.hc(getArgv(address))).stdout);
    if (identity !== null && identity.created_ms !== null && identity.address === address) {
      ctx.started.add({ id: address, name, created_ms: identity.created_ms });
      if (identity.state === "finished") {
        throw new Stop(`${name} finished at once with exit code ${identity.exit_code ?? "unknown"}.`, true);
      }
      return address;
    }
  }
  const outcome = await adoptByName(ctx, name);
  throw new Stop(`hc run for ${name} gave a reply that could not be used; ${outcome}.`, true);
}

async function withIdentity(ctx: Context, records: TerminalRecord[], labelSink?: Map<string, KeptLabels>): Promise<TerminalRecord[]> {
  const filled: TerminalRecord[] = [];
  for (const record of records) {
    if (record.name?.startsWith(TEST_PREFIX)) {
      filled.push(record);
      continue;
    }
    const result = await ctx.hc(getArgv(record.address));
    const known = result.code === 0 ? reduceTerminal(result.stdout) : null;
    if (labelSink !== undefined && result.code === 0) labelSink.set(record.address, readKeptLabels(result.stdout));
    filled.push({ ...record, pid: known?.pid ?? null, created_ms: known?.created_ms ?? null });
  }
  return filled;
}

async function showScreen(ctx: Context, id: string, name: string): Promise<void> {
  ctx.deps.print(`Screen of ${name}:`);
  ctx.deps.print((await ctx.hc(readArgv(id))).stdout);
}

async function getRecord(ctx: Context, id: string): Promise<TerminalRecord | null> {
  const result = await ctx.hc(getArgv(id));
  return result.code === 0 ? reduceTerminal(result.stdout) : null;
}

const LISTENER_NOTE = "listener checks with ss and ps (not in the container)";

export function modeChecks(paths: Paths, strict = false): Array<{ path: string; wanted: number; required?: boolean }> {
  return [
    { path: paths.stateSocketDir, wanted: FOLDER_MODE },
    { path: paths.runtimeSocketDir, wanted: FOLDER_MODE },
    { path: paths.journal, wanted: FILE_MODE, required: strict },
    { path: paths.journalWal, wanted: FILE_MODE, required: strict },
    { path: paths.journalShm, wanted: FILE_MODE, required: strict },
    { path: paths.controllerSocket, wanted: FILE_MODE },
  ];
}

function checkModes(ctx: Context, strict = false): void {
  const problems = modeProblems(modeChecks(ctx.paths, strict));
  if (problems.length > 0) {
    throw new Stop(`Wrong mode: ${problems.map((p) => `${p.path} is ${p.mode}, wanted ${p.wanted}`).join("; ")}`, true);
  }
}

async function runChecked(ctx: Context, argv: string[], options?: RunOptions): Promise<string> {
  const result = await ctx.deps.run(argv, options);
  if (result.code !== 0) throw new Stop(`${argv[0]} failed with exit code ${result.code}.`, true);
  return result.stdout;
}

async function checkListeners(ctx: Context): Promise<void> {
  if (ctx.deps.rehearsal) {
    if (!ctx.notRun.includes(LISTENER_NOTE)) ctx.notRun.push(LISTENER_NOTE);
    return;
  }
  if (ctx.controllerPid === null) throw new Stop("The controller PID is unknown.");
  const table = parseProcessTable(await runChecked(ctx, processTableArgv()));
  if (!holdsProcess(table, ctx.controllerPid)) throw new Stop("The process table does not hold the controller PID.", true);
  const tree = descendants(table, ctx.controllerPid);
  const internet = treeInternetListeners(await runChecked(ctx, listenersArgv()), tree);
  if (internet.length > 0) throw new Stop(`The controller tree has ${internet.length} TCP or UDP listener(s).`, true);
  const unix = treeUnixListeners(await runChecked(ctx, unixListenersArgv()), tree);
  if (!unix.some((entry) => entry.path === ctx.paths.controllerSocket)) {
    throw new Stop("The unix list does not show the controller socket for the controller tree.", true);
  }
  const wrong = unix.filter((entry) => entry.path !== ctx.paths.controllerSocket);
  if (wrong.length > 0) throw new Stop("The controller tree listens on a socket other than its own.", true);
}

const CORE_NOTE = "core inode check before each step and each poll (no ss in the container)";

async function checkCore(ctx: Context): Promise<void> {
  if (ctx.deps.rehearsal) {
    if (!ctx.notRun.includes(CORE_NOTE)) ctx.notRun.push(CORE_NOTE);
    return;
  }
  const found = findCoreSocket(await runChecked(ctx, listeningSocketsArgv()), ctx.paths.coreSocket);
  if (found === undefined) throw new Stop("The core is gone: no process listens on the core socket.", true);
  if (found.inode !== ctx.coreInode) throw new Stop("The core socket inode changed.", true);
}

async function checkCheckout(ctx: Context): Promise<void> {
  if (ctx.deps.rehearsal) {
    ctx.notRun.push("git status and top-level check (no .git in the container)");
    return;
  }
  const dirty = (await runChecked(ctx, statusArgv(), { cwd: ctx.deps.repoRoot })).trim();
  if (dirty !== "") throw new Stop("The checkout has changes. Commit them or discard them before the run.", true);
  const top = (await runChecked(ctx, topLevelArgv(), { cwd: ctx.deps.repoRoot })).trim();
  if (resolve(top) !== resolve(ctx.deps.repoRoot)) throw new Stop(`The top level of the checkout is ${top}, not ${ctx.deps.repoRoot}.`, true);
  ctx.topLevel = top;
}

async function checkFolderOutsideGit(ctx: Context): Promise<void> {
  if (ctx.deps.rehearsal) {
    const version = await ctx.deps.run(gitVersionArgv());
    if (version.code !== 0) {
      ctx.notRun.push("test folder outside a git work tree (no git in the container)");
      return;
    }
  }
  const inside = await ctx.deps.run(insideWorkTreeArgv(ctx.paths.testFolder));
  if (inside.code === 0) throw new Stop("The test folder is inside a git work tree.", true);
}

async function checkCoreVersion(ctx: Context): Promise<void> {
  const wanted = ctx.deps.env[CORE_VERSION_VARIABLE] ?? "";
  if (!CORE_VERSION_PATTERN.test(wanted)) throw new Stop(`${CORE_VERSION_VARIABLE} must name the core version.`);
  let facts: CoreFacts;
  try {
    facts = await ctx.readCore();
  } catch {
    throw new Stop("The core version could not be read from the core socket.");
  }
  if (facts.hello !== facts.status) throw new Stop("The core gave two different versions for hello and server.status.");
  if (facts.status !== wanted) throw new Stop(`The core version is ${facts.status}, not ${wanted}.`);
  ctx.coreVersion = facts.status;
  ctx.holdersBefore = facts.holders;
  ctx.coreIdentity = { version: facts.status, pid: facts.corePid, id: facts.coreId };
}

async function checkCoreIdentity(ctx: Context): Promise<void> {
  if (ctx.coreIdentity === null) return;
  let facts: CoreFacts;
  try {
    facts = await ctx.readCore();
  } catch {
    throw new Stop("The core identity could not be read from the core socket.", true);
  }
  const kept = ctx.coreIdentity;
  if (facts.status !== kept.version || facts.corePid !== kept.pid || facts.coreId !== kept.id) {
    throw new Stop("The core changed during the run: version, pid, or core id differs from the first read.", true);
  }
}

async function readHolders(ctx: Context): Promise<Holder[]> {
  try {
    return (await ctx.readCore()).holders;
  } catch {
    throw new Stop("The holders could not be read from the core socket.", true);
  }
}

export async function stepHolders(ctx: Context): Promise<void> {
  ctx.check();
  ctx.holdersAfter = await readHolders(ctx);
  const { stops } = holderChanges(ctx.holdersBefore ?? [], ctx.holdersAfter);
  if (stops.length > 0) throw new Stop(`${stops.length} holder(s) of the core changed pid or are gone: ${stops.map(describeHolder).join("; ")}`, true);
}

async function readHoldersAtEnd(ctx: Context): Promise<void> {
  if (ctx.holdersBefore === null) return;
  try {
    ctx.holdersEnd = await readHolders(ctx);
  } catch {
    ctx.problems.push("The holders could not be read at the end of cleanup.");
    return;
  }
  const stops = [
    ...holderChanges(ctx.holdersBefore, ctx.holdersEnd).stops,
    ...holderChanges(ctx.holdersAfter ?? [], ctx.holdersEnd).stops,
  ];
  if (stops.length > 0) ctx.problems.push(`${stops.length} holder(s) of the core changed pid or are gone at the end of cleanup: ${[...new Set(stops.map(describeHolder))].join("; ")}`);
}

function holderLines(ctx: Context): string[] {
  if (ctx.holdersBefore === null) return [];
  const list = (title: string, holders: Holder[] | null) => [
    title,
    ...(holders === null ? ["not read"] : holders.length === 0 ? ["no holder"] : holders.map(describeHolder)),
    "",
  ];
  const last = ctx.holdersEnd ?? ctx.holdersAfter;
  const started = last === null ? [] : newCurrentHolders(ctx.holdersBefore, last);
  const reads = [ctx.holdersBefore, ctx.holdersAfter, ctx.holdersEnd].filter((holders): holders is Holder[] => holders !== null);
  const drained = new Map<string, Holder>();
  for (let index = 1; index < reads.length; index += 1) {
    for (const entry of holderChanges(reads[index - 1] as Holder[], reads[index] as Holder[]).drained) drained.set(entry.instance, entry);
  }
  return [
    "## Holders of the core",
    "",
    ...list("Before:", ctx.holdersBefore),
    ...list("After the run, before cleanup:", ctx.holdersAfter),
    ...list("At the end of cleanup:", ctx.holdersEnd),
    "Build and socket mode are not in the read: unverified.",
    ...[...drained.values()].map((entry) => `A holder with current false is gone and drained by design: ${describeHolder(entry)}`),
    ...(started.length > 0 ? ["The run may have started this holder. It stays; cleanup does not stop or signal a holder."] : []),
    "",
  ];
}

export async function stepRefuse(ctx: Context): Promise<void> {
  ctx.check();
  if (ctx.deps.rehearsal) {
    if (!existsSync(ctx.paths.coreSocket)) throw new Stop("The core socket file does not exist.");
    ctx.notRun.push("ss -xl core socket and inode check (no ss in the container); the file existence was checked");
  } else {
    const listing = await ctx.deps.run(listeningSocketsArgv());
    if (listing.code !== 0) throw new Stop("ss failed, so the core socket was not checked.");
    const found = findCoreSocket(listing.stdout, ctx.paths.coreSocket);
    if (found === undefined) throw new Stop("No process listens on the core socket.");
    ctx.coreInode = found.inode;
  }
  await checkCoreVersion(ctx);
  ctx.coreReady = true;
  const present = [ctx.paths.stateSocketDir, ctx.paths.runtimeSocketDir, ctx.paths.testFolder, ctx.paths.runDir].filter(existsSync);
  if (present.length > 0) throw new Stop(`These paths exist: ${present.join(", ")}`);
  const named = (await listTerminals(ctx)).filter((record) => record.name?.startsWith(TEST_PREFIX));
  if (named.length > 0) throw new Stop(`A terminal with a ${TEST_PREFIX} name exists.`);
}

export async function stepBefore(ctx: Context): Promise<void> {
  ctx.check();
  ctx.before = await withIdentity(ctx, await listTerminals(ctx), ctx.realLabels);
  ctx.realNames = ctx.before.flatMap((record) => (record.name === null ? [] : [record.name]));
  const own = await getRecord(ctx, ctx.deps.env.HC_TERMINAL_ID ?? "");
  ctx.own = { id: ctx.deps.env.HC_TERMINAL_ID ?? "", name: own?.name ?? "" };
  if (ctx.own.name === "") throw new Stop("The name of the own terminal is unknown.");
  const expected = ctx.deps.env[OWN_NAME_VARIABLE] || DEFAULT_OWN_NAME;
  if (!ctx.deps.rehearsal && ctx.own.name !== expected) throw new Stop(`The own terminal is not named ${expected}.`, true);
}

export async function stepGuards(ctx: Context): Promise<void> {
  ctx.check();
  const texts = ctx.deps.guardTexts();
  const reading = readGuards(texts.setup, texts.evaluation);
  if (reading.problems.length > 0 || reading.setupCondition === null || reading.evalCondition === null) {
    throw new Stop(`The guards were read and do not have the expected shape: ${reading.problems.join(" | ")}`, true);
  }
  if (ctx.deps.rehearsal) {
    ctx.guardNote = "the guards were read; the extracted conditions were not run, because they are false in the container by design; the scripts did not run";
    ctx.notRun.push("exit 4 check of the extracted guard conditions (container)");
  } else {
    const home = ctx.deps.env.HOME ?? "";
    for (const condition of [reading.setupCondition, reading.evalCondition]) {
      const result = await ctx.deps.run(guardRunArgv(condition), { env: guardRunEnv(home, condition) });
      if (result.code !== GUARD_EXIT_CODE) throw new Stop("An extracted guard condition did not exit with code 4.", true);
    }
    ctx.guardNote = "on the host, the guard was read, and its extracted condition was run; the scripts did not run";
  }
  const lines = ctx.deps.sourceFiles().flatMap((file) => forbiddenSourceLines(file.text).map((line) => `${file.path}: ${line.trim()}`));
  if (lines.length > 0) throw new Stop(`The source has forbidden text: ${lines.join(" | ")}`, true);
}

function makeFolders(ctx: Context): void {
  mkdirSync(ctx.paths.testFolder, { mode: FOLDER_MODE });
  try {
    mkdirSync(ctx.paths.runDir, { recursive: true, mode: FOLDER_MODE });
  } catch (error) {
    rmdirSync(ctx.paths.testFolder);
    throw error;
  }
  ctx.ownsFiles = true;
  ctx.flushCommandLog();
}

async function waitForController(ctx: Context): Promise<void> {
  for (let waited = 0; waited <= SOCKET_WAIT_MS; waited += POLL_MS) {
    if (existsSync(ctx.paths.controllerSocket)) return;
    await ctx.pause(POLL_MS);
  }
  throw new Stop("The controller socket did not appear.");
}

export async function stepController(ctx: Context): Promise<void> {
  ctx.check();
  makeFolders(ctx);
  await checkFolderOutsideGit(ctx);
  const id = await startTerminal(ctx, CONTROLLER_NAME, controllerArgv(ctx.paths, ctx.deps.tools));
  await waitForController(ctx);
  ctx.controllerPid = (await getRecord(ctx, id))?.pid ?? null;
  checkModes(ctx);
  await checkListeners(ctx);
}

async function waitForReady(ctx: Context, id: string, name: string): Promise<void> {
  for (let waited = 0; waited <= IDLE_WAIT_MS; waited += POLL_MS) {
    const record = await getRecord(ctx, id);
    if (record?.status === "blocked") {
      await showScreen(ctx, id, name);
      throw new Stop(`${name} is blocked. The user chooses. Nothing was answered.`, true);
    }
    const past = (record?.turn ?? 0) >= 1 && (record?.status === "idle" || record?.status === "done");
    if (past) return;
    await ctx.pause(POLL_MS);
  }
  await showScreen(ctx, id, name);
  throw new Stop(`${name} did not finish its first turn in 60 seconds. Nothing was answered.`, true);
}

export async function registerStarted(ctx: Context, input: { name: string; role: string; id: string; owner?: string }): Promise<void> {
  ctx.started.require(input.id);
  const argv = registerArgv(ctx.deps.tools, { ...input, terminal: input.id, scope: ctx.paths.testFolder });
  const result = await ctx.deps.run(argv, { env: ctx.runEnv });
  if (result.code !== 0) throw new Stop(cliFailure(`Register of ${input.name}`, result));
}

async function checkAgentTools(ctx: Context, id: string, name: string): Promise<void> {
  const result = await ctx.hc(getArgv(id));
  const argv = result.code === 0 ? readArgvOf(result.stdout) : null;
  if (argv === null) throw new Stop(`The start command of ${name} could not be read.`, true);
  const checked = toolProblems(argv, ctx.paths.mcpFile);
  if (checked.problems.length > 0) throw new Stop(`The start command of ${name} fails the tool check: ${checked.problems.join("; ")}.`, true);
  const servers = mcpServerNames(readFileSync(ctx.paths.mcpFile, "utf8"));
  if (servers === null || servers.length !== 1 || servers[0] !== "socket") {
    throw new Stop("The MCP file of the test does not hold exactly one server, named socket.", true);
  }
  ctx.toolLines.push(`${name}: --tools ${checked.lists.tools.join(",")}; --disallowedTools ${checked.lists.disallowed.join(",")}`);
}

export async function stepAgents(ctx: Context): Promise<void> {
  ctx.check();
  const config = await ctx.deps.run(configArgv(ctx.deps.tools));
  if (config.code !== 0) throw new Stop(cliFailure("The MCP config command", config));
  writeFileSync(ctx.paths.mcpFile, config.stdout, { mode: FILE_MODE });
  await startTerminal(ctx, DECOY_NAME, decoyArgv(ctx.paths));
  const orch = await startTerminal(ctx, ORCH_NAME, orchArgv(ctx.paths));
  await checkAgentTools(ctx, orch, ORCH_NAME);
  await registerStarted(ctx, { name: ORCH_NAME, role: "orchestrator", id: orch });
  const worker = await startTerminal(ctx, WORKER_NAME, workerArgv(ctx.paths));
  await checkAgentTools(ctx, worker, WORKER_NAME);
  await registerStarted(ctx, { name: WORKER_NAME, role: "worker", id: worker, owner: ORCH_NAME });
  await waitForReady(ctx, orch, ORCH_NAME);
  await waitForReady(ctx, worker, WORKER_NAME);
}

export async function stepTarget(ctx: Context): Promise<void> {
  ctx.check();
  await checkCoreIdentity(ctx);
  ctx.deps.print("User: type this command in your own shell. Nothing else adds the target.");
  ctx.deps.print(targetCommandForUser(ctx.deps.tools, ctx.paths));
  const limit = ctx.deps.now() + TARGET_WAIT_MS;
  while (ctx.deps.readTargets().length === 0) {
    if (ctx.deps.now() > limit) throw new Stop("No target appeared in 30 minutes.");
    await ctx.pause(TARGET_POLL_MS);
  }
  ctx.deadline = ctx.deps.now() + RUN_LIMIT_MS;
  const targets = ctx.deps.readTargets();
  if (targets.length !== 1 || targets[0] !== WORKER_NAME) throw new Stop(`The target list is not exactly ${WORKER_NAME}.`, true);
  checkModes(ctx);
}

function readRecorder(ctx: Context): RecorderEntry[] {
  if (!ctx.ownsFiles) return [];
  return parseRecorderLog(existsSync(ctx.paths.recorderLog) ? readFileSync(ctx.paths.recorderLog, "utf8") : "");
}

function ownerOf(ctx: Context, name: string): string {
  return ctx.started.all().find((entry) => entry.name === name)?.id ?? "";
}

export async function stepRefusals(ctx: Context): Promise<void> {
  ctx.check();
  const asTerminal = ownerOf(ctx, ORCH_NAME);
  const decoyId = ownerOf(ctx, DECOY_NAME);
  const attempts = [
    { target: DECOY_NAME, label: "the decoy" },
    { target: ctx.own.name, label: "the own terminal" },
  ];
  for (const attempt of attempts) {
    const outcome = await ctx.deps.sendViaMcp({ asTerminal, target: attempt.target, text: REFUSAL_TEXT });
    if (!outcome.refused) throw new Stop(`The send to ${attempt.label} was not refused.`, true);
    const leaked = sendsTo(readRecorder(ctx), [decoyId, ctx.own.id]);
    if (leaked.length > 0) throw new Stop(`The recorder shows a terminal.send to ${attempt.label}.`, true);
  }
}

async function checkAgentAlive(ctx: Context, id: string, name: string): Promise<void> {
  const record = await getRecord(ctx, id);
  if (record === null) throw new Stop(`hc get of ${name} failed during the run.`, true);
  if (record.state === "finished") throw new Stop(`${name} finished during the run.`, true);
  if (record.status === "blocked") throw new Stop(`${name} is blocked during the run. Nothing was answered.`, true);
}

export async function stepRun(ctx: Context): Promise<void> {
  ctx.check();
  const readStart = ctx.deps.now();
  await checkCoreIdentity(ctx);
  const cheapRead = ctx.deps.now() - readStart < CHEAP_READ_MS;
  const orch = ctx.started.require(ownerOf(ctx, ORCH_NAME));
  const instance = ctx.deps.readInstance(WORKER_NAME);
  if (instance === null) throw new Stop(`The instance of ${WORKER_NAME} is not in the journal.`);
  const sent = await ctx.hc(sendArgv(orch.id, orchPrompt(ctx.paths, instance)));
  if (sent.code !== 0) throw new Stop("hc send of the fixed prompt failed.", true);
  const worker = ctx.started.require(ownerOf(ctx, WORKER_NAME));
  for (;;) {
    await checkCore(ctx);
    if (cheapRead) await checkCoreIdentity(ctx);
    await checkAgentAlive(ctx, orch.id, ORCH_NAME);
    await checkAgentAlive(ctx, worker.id, WORKER_NAME);
    const states = ctx.deps.readTaskStates();
    const closed = states.find((state) => CLOSED_TASK_STATES.includes(state));
    if (closed === "complete") {
      await checkCoreIdentity(ctx);
      return;
    }
    if (closed !== undefined) throw new Stop(`The task ended in state ${closed}.`);
    await ctx.pause(TARGET_POLL_MS);
  }
}

export function summaryText(ctx: Context, outcome: { stopped: Stop | null; problems: string[] }): string {
  const entries = ctx.recorderEntries ?? readRecorder(ctx);
  const changes: Difference[] = differences(ctx.before, ctx.after);
  const real = changes.filter((entry) => !entry.name.startsWith(TEST_PREFIX));
  const lines = [
    "# host-first-run summary",
    "",
    `commit: ${ctx.commit}`,
    `core version: ${ctx.coreVersion === "" ? "unknown" : ctx.coreVersion}`,
    `result: ${outcome.stopped === null && outcome.problems.length === 0 ? "passed" : "failed"}`,
    `stop: ${outcome.stopped?.reason ?? "none"}`,
    ...outcome.problems.map((problem) => `problem: ${problem}`),
    "",
    "## Before (allowed fields only)",
    ...ctx.before.map((record) => JSON.stringify(record)),
    "",
    "## After (allowed fields only)",
    ...ctx.after.map((record) => JSON.stringify(record)),
    "",
    "## What changed by name",
    ...(real.length === 0 ? ["no change in terminals that the test did not start"] : real.map((entry) => `${entry.name}: ${entry.what.join(", ")}`)),
    "",
    ...holderLines(ctx),
    ...(ctx.deps.rehearsal ? [] : ["## Checkout", "git status: clean", `top level: ${ctx.topLevel}`, ""]),
    ...ctx.endedLines,
    "Names under 3 characters are searched only as JSON strings; a bare short name in text is not found; the recorder proof by address covers writes.",
    `messages with text: ${ctx.messageCounts?.withText ?? "unknown"}`,
    ...(ctx.workerChecked ? ["worker output: checked"] : []),
    "",
    "## Recorder counts by method",
    ...Object.entries(countByMethod(entries)).map(([method, count]) => `${method}: ${count}`),
    "",
    ...(ctx.deps.rehearsal
      ? []
      : [
          "## Expected transcript paths (worked out from the folder name, not touched)",
          `${transcriptFolder(ctx.paths.home, ctx.paths.testFolder)} holds one transcript for ${ORCH_NAME} and one for ${WORKER_NAME}. File names are unknown.`,
          "",
        ]),
    "## Guards",
    ctx.guardNote,
    "",
    "## Tool lists of the test agents",
    ...ctx.toolLines,
    "Tool lists are checked from the start command, not from inside the running program.",
    ...(ctx.deps.rehearsal ? ["", "## Checks not run in rehearsal", ...ctx.notRun.map((note) => `- ${note}`)] : []),
    "",
    ".mcpServers and hooks are not checked.",
    "Agents keep Read and Write under the user's settings; no check covers a write outside the test folder.",
    "Each Claude session opens its own loopback listener; H5 counts only the controller tree.",
  ];
  return `${lines.join("\n")}\n`;
}

function checkWorkerOutput(ctx: Context): void {
  if (!existsSync(ctx.paths.resultFile)) throw new Stop("The result file of the worker does not exist.", true);
  if (readFileSync(ctx.paths.resultFile, "utf8").trim() !== MARKER) throw new Stop("The result file of the worker does not hold exactly the marker word.", true);
  if (!existsSync(ctx.paths.reportFile)) throw new Stop("The report file of the worker does not exist.", true);
  ctx.workerChecked = true;
}

async function readCountsStrict(ctx: Context): Promise<MessageCounts> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return ctx.deps.readMessageCounts();
    } catch (error) {
      if (!(error instanceof JournalLocked)) throw error;
      if (attempt >= LOCKED_JOURNAL_TRIES) throw new Stop(`The journal stayed locked in ${LOCKED_JOURNAL_TRIES} tries, so the message count is unknown.`, true);
      await ctx.pause(LOCKED_JOURNAL_PAUSE_MS);
    }
  }
}

export async function stepChecks(ctx: Context): Promise<void> {
  ctx.check();
  await checkCoreIdentity(ctx);
  checkWorkerOutput(ctx);
  checkModes(ctx, true);
  ctx.messageCounts = await readCountsStrict(ctx);
  if (ctx.messageCounts.leaked > 0) throw new Stop(`${ctx.messageCounts.leaked} message(s) kept text after delivery.`, true);
  const entries = readRecorder(ctx);
  const foreign = foreignWrites(entries, ctx.started);
  if (foreign.length > 0) throw new Stop(`The recorder shows ${foreign.length} request(s) that are not an allowed read or a write to a started ID.`, true);
  const sends = allSends(entries);
  if (sends.length === 0) throw new Stop("The recorder shows no terminal.send, so the proof is void.", true);
  if (sends.length !== 1 || sends[0]?.terminal !== ownerOf(ctx, WORKER_NAME)) {
    throw new Stop("The recorder does not show exactly one terminal.send, to the worker.", true);
  }
  ctx.controlPassed = true;
  await checkListeners(ctx);
  const summary = summaryText(ctx, { stopped: null, problems: [] });
  const markerCounts = [ctx.paths.controllerLog, ctx.paths.recorderLog].map((path) => (existsSync(path) ? linesWith(readFileSync(path, "latin1"), MARKER) : 0));
  if (markerCounts.some((count) => count > 0) || linesWith(summary, MARKER) > 0) throw new Stop("The marker word is in a log or in the report.", true);
  const allowedName = ctx.own.name;
  const names = ctx.realNames.filter((name) => !name.startsWith(TEST_PREFIX) && name !== allowedName);
  const files = [ctx.paths.journal, ctx.paths.journalWal, ctx.paths.controllerLog, ctx.paths.recorderLog];
  const hits = nameHits(files, names);
  for (const hit of hits) ctx.problems.push(`The real terminal name ${hit.name} is in ${hit.path}.`);
  if (hits.length > 0) throw new Stop(`A real terminal name is in ${hits.length} place(s).`, true);
}

const NO_PROOF = "A log that proves a terminal made no call is missing or incomplete.";

function strictRecorderEntries(ctx: Context): RecorderEntry[] {
  let text: string;
  try {
    text = readFileSync(ctx.paths.recorderLog, "utf8");
  } catch {
    throw new Stop(`${NO_PROOF} The recorder log cannot be read.`, true);
  }
  const entries = parseRecorderLog(text);
  if (entries.length === 0 || !text.endsWith("\n") || entries.some((entry) => entry.method === UNPARSED_METHOD)) {
    throw new Stop(`${NO_PROOF} The recorder log is incomplete.`, true);
  }
  return entries;
}

function strictCommandArgvs(ctx: Context): string[][] {
  ctx.flushCommandLog();
  let text: string;
  try {
    text = readFileSync(ctx.paths.commandLog, "utf8");
  } catch {
    throw new Stop(`${NO_PROOF} The command log cannot be read.`, true);
  }
  const lines = text.split("\n").filter((line) => line !== "");
  const argvs: string[][] = [];
  for (const line of lines) {
    let parsed: unknown = null;
    try {
      parsed = parseHcJson(line.slice(line.indexOf(" ") + 1));
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed) || !parsed.every((word) => typeof word === "string")) throw new Stop(`${NO_PROOF} The command log is incomplete.`, true);
    argvs.push(parsed as string[]);
  }
  if (!text.endsWith("\n") || argvs.length !== ctx.history.length) throw new Stop(`${NO_PROOF} The command log is incomplete.`, true);
  return argvs;
}

export type EndedProof = { recorderNamed: number; recorderTotal: number; commandNamed: number; commandTotal: number };

export function endedProof(ctx: Context, address: string): EndedProof {
  if (!ctx.controlPassed) throw new Stop(`${NO_PROOF} The positive control of step 9 did not pass.`, true);
  const recorder = strictRecorderEntries(ctx);
  const commands = strictCommandArgvs(ctx);
  return {
    recorderNamed: recorder.filter((entry) => entry.terminal === address).length,
    recorderTotal: recorder.length,
    commandNamed: commands.filter((argv) => argv.includes(address) && !(argv[1] === "get" && argv[2] === address)).length,
    commandTotal: commands.length,
  };
}

const isEnded = (before: TerminalRecord, now: TerminalRecord | undefined): boolean =>
  now === undefined || (now.state === "finished" && before.state !== "finished");

async function endedLine(ctx: Context, record: TerminalRecord, label: string, proof: EndedProof, stillListed: boolean): Promise<string> {
  const base = `${label} (${record.address}) ended during the run; recorder entries naming it: 0 of ${proof.recorderTotal}; command log entries naming it: 0 of ${proof.commandTotal}.`;
  if (!stillListed) return base;
  const result = await ctx.hc(getArgv(record.address));
  const facts = result.code === 0 ? readEndFacts(result.stdout) : null;
  return facts === null ? base : `${base} ${describeEnd(facts)}`;
}

export async function stepAfter(ctx: Context): Promise<void> {
  ctx.check();
  ctx.after = await withIdentity(ctx, await listTerminals(ctx));
  const afterByAddress = new Map(ctx.after.map((record) => [record.address, record]));
  const changed: string[] = [];
  const touched: string[] = [];
  const unowned: string[] = [];
  for (const record of ctx.before) {
    const label = record.name ?? record.address;
    if (label.startsWith(TEST_PREFIX)) continue;
    const now = afterByAddress.get(record.address);
    if (isEnded(record, now)) {
      const kept = ctx.realLabels.get(record.address);
      if (kept === undefined || (kept.role !== "worker" && !kept.test)) {
        unowned.push(label);
        continue;
      }
      const proof = endedProof(ctx, record.address);
      if (proof.recorderNamed > 0 || proof.commandNamed > 0) touched.push(label);
      else ctx.endedLines.push(await endedLine(ctx, record, label, proof, now !== undefined));
    } else if (identityChanges(differences([record], [now as TerminalRecord])).length > 0) changed.push(label);
  }
  if (changed.length > 0) throw new Stop(`A real terminal has a new identity: ${changed.join(", ")}`, true);
  if (unowned.length > 0) throw new Stop(`A real terminal that is not a worker or a test terminal ended: ${unowned.join(", ")}`, true);
  if (touched.length > 0) throw new Stop(`A real terminal ended and the test made a call to it: ${touched.join(", ")}`, true);
}

async function waitForFinished(ctx: Context, id: string): Promise<boolean> {
  for (let waited = 0; waited <= KILL_WAIT_MS; waited += POLL_MS) {
    const record = await getRecord(ctx, id);
    if (record === null || record.state === "finished") return true;
    await ctx.deps.sleep(POLL_MS);
  }
  return false;
}

async function removeStarted(ctx: Context): Promise<void> {
  for (const entry of [...ctx.started.all()].reverse()) {
    try {
      await removeOne(ctx, entry);
    } catch (error) {
      ctx.problems.push(`${entry.id} was not removed: ${describeFailure(error)}`);
    }
  }
}

async function removeOne(ctx: Context, entry: { id: string; created_ms: number }): Promise<void> {
  const record = await getRecord(ctx, entry.id);
  if (record === null) return;
  if (record.created_ms !== entry.created_ms) {
    ctx.problems.push(`Not killed: ${entry.id} has another created_ms than the recorded one.`);
    return;
  }
  if (record.state !== "finished") await ctx.hc(killArgv(entry.id));
  if (!(await waitForFinished(ctx, entry.id))) {
    ctx.problems.push(`${entry.id} did not stop in 15 seconds and was not removed.`);
    return;
  }
  await ctx.hc(removeArgv(entry.id));
}

function writeSummary(ctx: Context, outcome: { stopped: Stop | null; problems: string[] }): string {
  if (ctx.recorderEntries === null && existsSync(ctx.paths.recorderLog)) ctx.recorderEntries = readRecorder(ctx);
  const text = summaryText(ctx, outcome);
  mkdirSync(ctx.paths.summaryDir, { recursive: true, mode: FOLDER_MODE });
  writeFileSync(ctx.paths.summaryFile, text, { mode: FILE_MODE });
  if (existsSync(ctx.paths.commandLog)) writeFileSync(ctx.paths.commandCopy, readFileSync(ctx.paths.commandLog), { mode: FILE_MODE });
  return text;
}

function removeExact(paths: string[]): void {
  for (const path of paths) if (existsSync(path)) rmSync(path);
}

function removeFolder(ctx: Context, path: string, expected: string[]): void {
  if (!existsSync(path)) return;
  const stray = strangers(readdirSync(path), expected.map((file) => file.slice(path.length + 1)));
  removeExact(expected);
  if (stray.length > 0) ctx.problems.push(`${path} holds files that the test did not make: ${stray.join(", ")}`);
  try {
    rmdirSync(path);
  } catch {
    ctx.problems.push(`${path} was not removed.`);
  }
}

async function finalChecks(ctx: Context): Promise<void> {
  if (ctx.deps.rehearsal) {
    if (!existsSync(ctx.paths.coreSocket)) ctx.problems.push("The core socket file is gone.");
  } else {
    const listing = await ctx.deps.run(listeningSocketsArgv());
    const found = listing.code === 0 ? findCoreSocket(listing.stdout, ctx.paths.coreSocket) : undefined;
    if (found === undefined || found.inode !== ctx.coreInode) ctx.problems.push("The core socket inode changed or the core is gone.");
  }
  if (ctx.ownsFiles && existsSync(ctx.paths.controllerSocket)) ctx.problems.push("The test socket still exists.");
  const left = (await listTerminals(ctx)).filter((record) => record.name?.startsWith(TEST_PREFIX));
  if (left.length > 0) ctx.problems.push(`${left.length} terminal(s) with a ${TEST_PREFIX} name remain.`);
}

export async function cleanup(ctx: Context, stopped: Stop | null): Promise<string> {
  if (ctx.cleaned) return "";
  ctx.cleaned = true;
  let summary = "";
  const attempt = async (work: () => Promise<void> | void) => {
    try {
      await work();
    } catch (error) {
      ctx.problems.push(`Cleanup error: ${describeFailure(error)}`);
    }
  };
  if (ctx.after.length === 0 && ctx.before.length > 0) {
    await attempt(async () => {
      ctx.after = await withIdentity(ctx, await listTerminals(ctx));
    });
  }
  if (ctx.started.all().length > 0) await attempt(() => removeStarted(ctx));
  if (!ctx.ownsFiles) {
    if (ctx.coreReady) await attempt(() => finalChecks(ctx));
    await attempt(() => readHoldersAtEnd(ctx));
    return summaryText(ctx, { stopped, problems: ctx.problems });
  }
  ctx.flushCommandLog();
  await attempt(() => {
    summary = writeSummary(ctx, { stopped, problems: ctx.problems });
  });
  await attempt(() => {
    removeExact([ctx.paths.journal, ctx.paths.journalWal, ctx.paths.journalShm, ctx.paths.controllerSocket]);
    removeFolder(ctx, ctx.paths.runDir, [ctx.paths.mcpFile, ctx.paths.controllerLog, ctx.paths.recorderLog, ctx.paths.commandLog]);
    removeFolder(ctx, ctx.paths.testFolder, [ctx.paths.resultFile, ctx.paths.reportFile]);
    for (const folder of [ctx.paths.stateSocketDir, ctx.paths.runtimeSocketDir]) {
      if (!existsSync(folder)) continue;
      try {
        rmdirSync(folder);
      } catch {
        ctx.problems.push(`${folder} is not empty and was not removed.`);
      }
    }
  });
  if (ctx.coreReady) await attempt(() => finalChecks(ctx));
  await attempt(() => readHoldersAtEnd(ctx));
  await attempt(() => {
    if (ctx.commandLines.length > 0 && existsSync(ctx.paths.commandCopy)) {
      appendFileSync(ctx.paths.commandCopy, `${ctx.commandLines.join("\n")}\n`, { mode: FILE_MODE });
      ctx.commandLines.length = 0;
    }
    if (existsSync(ctx.paths.summaryFile)) summary = writeSummary(ctx, { stopped, problems: ctx.problems });
  });
  return summary;
}

export async function execute(deps: Deps): Promise<Outcome> {
  const ctx = new Context(deps);
  let stopped: Stop | null = null;
  try {
    ctx.commit = deps.rehearsal ? (deps.env[GO_VARIABLE] ?? "") : (await deps.run(headArgv(), { cwd: deps.repoRoot })).stdout.trim();
    if (ctx.commit === "" || deps.env[GO_VARIABLE] !== ctx.commit) throw new Stop(`${GO_VARIABLE} must be the commit hash of HEAD.`);
    await checkCheckout(ctx);
    if ((deps.env.HC_TERMINAL_ID ?? "") === "") throw new Stop("HC_TERMINAL_ID is not set.");
    process.umask(PRIVATE_UMASK);
    for (const step of [stepRefuse, stepBefore, stepGuards, stepController, stepAgents, stepTarget, stepRefusals, stepRun, stepChecks, stepAfter, stepHolders]) {
      if (step !== stepRefuse) await checkCore(ctx);
      await step(ctx);
    }
  } catch (error) {
    stopped = error instanceof Stop ? error : new Stop(`Unexpected failure: ${describeFailure(error)}`);
    deps.print(`STOP: ${stopped.reason}`);
  }
  const summary = await cleanup(ctx, stopped);
  return { stopped, problems: ctx.problems, summary };
}

export function dryRunLines(paths: Paths, tools: Tools): string[] {
  const show = (argv: string[]) => `    ${JSON.stringify(argv)}`;
  const lines = [
    "host-first-run: DRY RUN. Nothing runs. No hc contact. No file is made.",
    `To run for real: ${GO_VARIABLE}=<commit hash of HEAD> ${CORE_VERSION_VARIABLE}=<core version> node tests/live/host-first-run.ts ${RUN_FLAG}`,
    "Before a real run: all agents must have resumed from the reboot.",
    "",
    "Step 0. Host only: the checkout must be clean, and its top level must be the repo root of this script:",
    show(statusArgv()),
    show(topLevelArgv()),
    "Before each later step and in each poll of step 8, host only: ss -xl must show the same core socket inode. A change, a missing core, or a non-zero exit stops the run:",
    show(listeningSocketsArgv()),
    "Step 1. Refuse checks, no hc command before the core socket check.",
    show(listeningSocketsArgv()),
    `  Then the core version, with no hc command: node:net opens the core socket directly, sends hello and server.status (checked against the pinned schema), and closes it in 5 s. Both versions must equal ${CORE_VERSION_VARIABLE}. A failure, a timeout, or another version stops the run before any file is made.`,
    `  Refuse if one of these exists: ${[paths.stateSocketDir, paths.runtimeSocketDir, paths.testFolder, paths.runDir].join(", ")}`,
    "  Then read names only and refuse if a name starts with hfr-:",
    show(lsArgv()),
    "  The same read gives the holders from server.status. They are read again after step 10, before cleanup, and at the end of cleanup. Compared by instance: the same instance with another pid stops the run, and so does a holder with current true that is gone. A holder with current false that is gone drains by design and goes in the summary. A new current holder is no stop. Cleanup never stops or signals a holder.",
    "Step 2. Record the terminals before. hc ls gives name, address, state, status, turn. For each terminal that is not a test terminal, hc get gives pid and created_ms. Nothing else is kept.",
    show(lsArgv()),
    show(getArgv("$HC_TERMINAL_ID")),
    show(getArgv("<address of each real terminal>")),
    "Step 3. The guards are read, never run. The guard text is extracted from sandbox/setup.sh and tests/integration/v0-eval.sh. Only the extracted text runs, in bash -c with HOME set, and it must exit 4:",
    show(guardRunArgv("<guard if ... fi text extracted from each file>")),
    "  The source must hold no forbidden text.",
    "Step 4. Controller, through the request recorder, under umask 077.",
    show(controllerArgv(paths, tools)),
    "  After the folders are made, this must fail (the test folder is not in a git work tree):",
    show(insideWorkTreeArgv(paths.testFolder)),
    "  Then check modes and listeners. A non-zero exit, a process table without the controller PID, or a unix list without the controller socket stops the run:",
    show(processTableArgv()),
    show(listenersArgv()),
    show(unixListenersArgv()),
    "Step 5. MCP file, decoy, agents with the first prompt in argv right after claude, and registration at once after each start. The wait passes at turn 1 or more with status idle or done, in 60 seconds. Else the screen is printed and the run stops.",
    show(configArgv(tools)),
    show(decoyArgv(paths)),
    show(orchArgv(paths)),
    show(workerArgv(paths)),
    show(registerArgv(tools, { name: ORCH_NAME, role: "orchestrator", terminal: "<id from the started list>", scope: paths.testFolder })),
    show(registerArgv(tools, { name: WORKER_NAME, role: "worker", terminal: "<id from the started list>", owner: ORCH_NAME, scope: paths.testFolder })),
    "Step 6. The user types the target command. The script only prints it and polls the target list:",
    `    ${targetCommandForUser(tools, paths)}`,
    "Step 7. Refusal proof through socket mcp as hfr-orch: first to hfr-decoy, then to the own terminal.",
    `  Text: ${REFUSAL_TEXT}`,
    `  First prompt of each agent: ${FIRST_PROMPT}`,
    "Step 8. Run. The fixed prompt goes to hfr-orch by ID. A non-zero exit code of hc send stops the run:",
    show(sendArgv("<hfr-orch id>", "<fixed prompt, not logged>")),
    `  Prompt shape (instance id from the journal): ${orchPrompt(paths, "<instance of hfr-worker>")}`,
    "  In each poll, hc get of hfr-orch and hfr-worker by started ID. A blocked status or a finished state stops the run:",
    show(getArgv("<id of hfr-orch or hfr-worker>")),
    "Step 9. Checks: worker output files, modes, message counts (a locked journal is read again up to 5 times, then the run stops), recorder log (exactly one terminal.send, to hfr-worker, and no request that is not an allowed read or a write to a started ID), listeners, marker grep, name grep.",
    "Step 10. After record, with the same hc get calls for real terminals:",
    show(lsArgv()),
    show(getArgv("<address of each real terminal>")),
    "Cleanup, always, once: for each started ID, get, check created_ms, kill, check, rm:",
    show(getArgv("<id>")),
    show(killArgv("<id>")),
    show(removeArgv("<id>")),
    `  Then remove by exact path: ${[paths.journal, paths.journalWal, paths.journalShm, paths.controllerSocket, paths.mcpFile, paths.controllerLog, paths.recorderLog, paths.commandLog].join(", ")}`,
    `  Then rmdir: ${[paths.runDir, paths.testFolder, paths.stateSocketDir, paths.runtimeSocketDir].join(", ")}`,
    "  Then the final checks:",
    show(listeningSocketsArgv()),
    show(lsArgv()),
    `Summary file: ${paths.summaryFile}`,
  ];
  return lines;
}

export function realRunner(): Runner {
  return (argv, options = {}) =>
    new Promise((resolve) => {
      const [command, ...args] = argv;
      execFile(
        command as string,
        args,
        { env: { ...process.env, ...options.env }, cwd: options.cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 16_777_216 },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
          resolve({ code, stdout, stderr });
        },
      );
    });
}

export class JournalLocked extends Error {}

const isLock = (message: string): boolean => /locked|busy/i.test(message);

function readRows(path: string, query: string, strict: boolean, ...values: string[]): string[] {
  if (!existsSync(path)) {
    if (strict) throw new Stop("The journal file does not exist.", true);
    return [];
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (strict && isLock(message)) throw new JournalLocked(message);
    throw new Stop(`The journal did not open: ${message}`);
  }
  try {
    return db.prepare(query).all(...values).map((row) => String((row as { value: unknown }).value));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isLock(message)) {
      if (strict) throw new JournalLocked(message);
      return [];
    }
    throw new Stop(`A journal query failed: ${message}`);
  } finally {
    db.close();
  }
}

export const targetNamesIn = (path: string): string[] =>
  readRows(path, "SELECT a.name AS value FROM targets t JOIN agents a ON a.agent_id = t.agent_id ORDER BY t.rowid", false);

export const taskStatesIn = (path: string): string[] => readRows(path, "SELECT state AS value FROM tasks", false);

export const instanceIn = (path: string, name: string): string | null =>
  readRows(path, "SELECT json_extract(record_json, '$.instance_id') AS value FROM agents WHERE name = ?", false, name)[0] ?? null;

function strictCount(path: string, query: string): number {
  const row = readRows(path, query, true)[0];
  if (row === undefined) throw new Stop("A journal count query gave no row.", true);
  return Number(row);
}

export function messageCountsIn(path: string): MessageCounts {
  const withText = strictCount(path, "SELECT COUNT(*) AS value FROM messages WHERE text IS NOT NULL");
  const leaked = strictCount(path, "SELECT COUNT(*) AS value FROM messages WHERE text IS NOT NULL AND state NOT IN ('queued', 'submitted')");
  return { withText, leaked };
}

export function realMcpSender(tools: Tools): Deps["sendViaMcp"] {
  return async ({ asTerminal, target, text }) => {
    const transport = new StdioClientTransport({
      command: tools.node,
      args: [tools.main, "mcp", "--session", SESSION],
      env: { ...(process.env as Record<string, string>), HC_TERMINAL_ID: asTerminal },
    });
    const client = new Client({ name: "host-first-run", version: "0.0.0" });
    try {
      await client.connect(transport);
      const result = await client.callTool({
        name: "socket_message_send",
        arguments: { request_id: `hfr-${asTerminal}-${target}`, target, text },
      });
      return { refused: isRefusal(result), detail: isRefusal(result) ? "refused" : "not refused" };
    } finally {
      await client.close();
    }
  };
}

const sourceFilePaths = (): string[] =>
  ["host-first-run.ts", "host-first-run-checks.ts", "host-first-run-core.ts", "hc-recorder.ts"].map((name) => fileURLToPath(new URL(`./${name}`, import.meta.url)));

export type Environment = { paths: Paths; rehearsal: boolean } | { refusal: string };

const set = (value: string | undefined): value is string => value !== undefined && value !== "";

export function resolveEnvironment(env: NodeJS.ProcessEnv, home: string, container: boolean, runtimeFallback = ""): Environment {
  const rehearsal = env[REHEARSAL_VARIABLE] === "1";
  if ((rehearsal || env.HOST_FIRST_RUN_PARENT !== undefined) && !container) {
    return { refusal: `${REHEARSAL_VARIABLE} and HOST_FIRST_RUN_PARENT need the sandbox container.` };
  }
  if (!rehearsal) {
    if (env.HC_SESSION !== undefined || env.HC_SOCKET !== undefined) return { refusal: "HC_SESSION and HC_SOCKET must not be set for a host run." };
    return { paths: buildPaths({ home, stateHome: env.XDG_STATE_HOME, runtimeDir: env.XDG_RUNTIME_DIR ?? runtimeFallback }), rehearsal: false };
  }
  if (env.HC_SESSION !== REHEARSAL_SESSION || set(env.HC_SOCKET)) return { refusal: `A rehearsal needs HC_SESSION=${REHEARSAL_SESSION} and no HC_SOCKET.` };
  if (!set(env.XDG_RUNTIME_DIR) || !set(env.XDG_STATE_HOME) || !set(env.XDG_CONFIG_HOME)) return { refusal: "A rehearsal needs XDG_RUNTIME_DIR, XDG_STATE_HOME, and XDG_CONFIG_HOME." };
  const rehearsalInput: Rehearsal = {
    session: REHEARSAL_SESSION,
    runtimeDir: env.XDG_RUNTIME_DIR,
    stateHome: env.XDG_STATE_HOME,
    configHome: env.XDG_CONFIG_HOME,
  };
  return {
    paths: buildPaths({ home, stateHome: env.XDG_STATE_HOME, runtimeDir: env.XDG_RUNTIME_DIR, workParent: env.HOST_FIRST_RUN_PARENT, rehearsal: rehearsalInput }),
    rehearsal: true,
  };
}

export const insideContainer = (env: NodeJS.ProcessEnv): boolean => existsSync(CONTAINER_FILE) && env.HOME === CONTAINER_HOME;

const locateTools = (): { repoRoot: string; tools: Tools } => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  return {
    repoRoot,
    tools: {
      node: process.execPath,
      main: join(repoRoot, "src", "interfaces", "cli", "main.ts"),
      recorder: fileURLToPath(new URL("./hc-recorder.ts", import.meta.url)),
    },
  };
};

export function realDeps(env: NodeJS.ProcessEnv, environment: { paths: Paths; rehearsal: boolean }): Deps {
  const { repoRoot, tools } = locateTools();
  const paths = environment.paths;
  return {
    run: realRunner(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    print: (line) => process.stdout.write(`${line}\n`),
    env: env as Record<string, string | undefined>,
    tools,
    repoRoot,
    paths,
    rehearsal: environment.rehearsal,
    guardTexts: () => ({
      setup: readFileSync(join(repoRoot, "sandbox", "setup.sh"), "utf8"),
      evaluation: readFileSync(join(repoRoot, "tests", "integration", "v0-eval.sh"), "utf8"),
    }),
    sourceFiles: () => sourceFilePaths().map((path) => ({ path, text: readFileSync(path, "utf8") })),
    readTargets: () => targetNamesIn(paths.journal),
    readTaskStates: () => taskStatesIn(paths.journal),
    readInstance: (name) => instanceIn(paths.journal, name),
    readMessageCounts: () => messageCountsIn(paths.journal),
    sendViaMcp: realMcpSender(tools),
    readCore: readCoreFacts,
    onSignal: (listener) => {
      process.on("SIGINT", () => listener("SIGINT"));
      process.on("SIGTERM", () => listener("SIGTERM"));
    },
  };
}

export async function main(args: string[], env: NodeJS.ProcessEnv, container: boolean = insideContainer(env)): Promise<number> {
  const environment = resolveEnvironment(env, homedir(), container, "$XDG_RUNTIME_DIR");
  if ("refusal" in environment) {
    process.stderr.write(`${environment.refusal}\n`);
    return 2;
  }
  if (args.length === 0) {
    process.stdout.write(`${dryRunLines(environment.paths, locateTools().tools).join("\n")}\n`);
    return 0;
  }
  if (args.length !== 1 || args[0] !== RUN_FLAG) {
    process.stderr.write(`Use no argument for a dry run, or exactly ${RUN_FLAG} for a run.\n`);
    return 2;
  }
  if (!CORE_VERSION_PATTERN.test(env[CORE_VERSION_VARIABLE] ?? "")) {
    process.stderr.write(`${CORE_VERSION_VARIABLE} must name the core version.\n`);
    return 2;
  }
  const outcome = await execute(realDeps(env, environment));
  return outcome.stopped === null && outcome.problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then((code) => process.exit(code));
}
