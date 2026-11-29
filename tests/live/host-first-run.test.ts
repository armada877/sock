import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, rmSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createServer, type Server } from "node:net";
import { toolProblems, mcpServerNames, readKeptLabels, describeEnd } from "./host-first-run-checks.ts";
import { readCoreFacts, type Holder } from "./host-first-run-core.ts";
import { BYPASS_FLAG, guardRunEnv, readEvalGuard, readGuards, readSetupGuard } from "./host-first-run-guards.ts";
import {
  Context,
  DECOY_NAME,
  JournalLocked,
  MARKER,
  ORCH_NAME,
  WORKER_NAME,
  agentArgv,
  buildPaths,
  cleanup,
  orchArgv,
  workerArgv,
  insideContainer,
  main,
  recorderConnectJson,
  resolveEnvironment,
  FIRST_PROMPT,
  firstStderrLine,
  closeInput,
  controllerArgv,
  dispatchInput,
  dryRunLines,
  instanceIn,
  isRefusal,
  messageCountsIn,
  registerArgv,
  execute,
  orchPrompt,
  registerStarted,
  targetCommandForUser,
  targetNamesIn,
  taskStatesIn,
  endedProof,
  stepAfter,
  type Deps,
  type Outcome,
  type Paths,
  type RunOptions,
  type RunResult,
  type Tools,
} from "./host-first-run.ts";
import { openStore } from "../../src/store/index.ts";
import { registerAgent, setTarget } from "../../src/interfaces/cli/register.ts";
import { socketTaskCloseInput, socketTaskDispatchInput } from "../../src/contracts/index.ts";
import {
  READ_METHODS,
  StartedList,
  Stop,
  describeFailure,
  holdsProcess,
  parseRecorderLog,
  nameHits,
  parseHcJson,
  readNamed,
  reduceTerminal,
  controllerShellCommand,
  descendants,
  differences,
  findCoreSocket,
  treeInternetListeners,
  treeUnixListeners,
  foreignWrites,
  forbiddenSourceLines,
  modeProblems,
  parseProcessTable,
  reduceListing,
  shellQuote,
} from "./host-first-run-checks.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CORE_INODE = "100";
const OWN_ID = "t1";
const OWN_NAME = "socket-owner";
const REAL_NAMES = [OWN_NAME, "real-owner-one", "real-worker-two"];
const CONTROLLER_PID = 5000;
const SOURCE_NAMES = ["host-first-run.ts", "host-first-run-checks.ts", "host-first-run-core.ts", "hc-recorder.ts"];
const CORE_VERSION = "0.1.17";
const HOLDER: Holder = { pid: 321, instance: "inst-a", current: true, terminals: 4 };

type Options = {
  guardCode?: number;
  existingHfr?: boolean;
  coreMissing?: boolean;
  journalMode?: number;
  targetsAfterPolls?: number;
  targets?: string[];
  decoyRefused?: boolean;
  ownRefused?: boolean;
  plantedRecorderLine?: string;
  tcpListener?: boolean;
  otherUnixListener?: boolean;
  markerInControllerLog?: boolean;
  realNameInRecorderLog?: string;
  stranger?: boolean;
  workerCreatedMsAfterStart?: number;
  afterPidChange?: boolean;
  taskStates?: string[];
  sleepHook?: (ms: number, rig: Rig) => void;
  go?: string;
  turnStaysZero?: boolean;
  sendCode?: number;
  noIdentityFor?: string;
  slowKillPolls?: number;
  neverStops?: boolean;
  instanceMissing?: boolean;
  messageLeak?: boolean;
  shortRealName?: string;
  omitWal?: boolean;
  rehearsal?: boolean;
  workerOutput?: "missing" | "wrong" | "no-report" | "newline";
  runParent?: string;
  badRunReplyFor?: string;
  finishedEarly?: boolean;
  ownName?: string;
  ownNameSetting?: string;
  coreVersionInput?: string;
  endReal?: { id: string; mode: "gone" | "finished" };
  lateReal?: boolean;
  changedCreatedMs?: string;
  breakLog?: "recorder-missing" | "recorder-truncated" | "command-missing" | "command-cut";
  coreVersions?: { hello: string; status: string };
  coreIdentityByRead?: (read: number, rig: Rig) => { corePid?: number; coreId?: string; status?: string };
  agentArgv?: (name: string, argv: string[]) => string[];
  mcpConfig?: string;
  readCost?: (rig: Rig) => void;
  labelsFor?: Record<string, Record<string, string>>;
  endFacts?: Record<string, unknown>;
  holdersByRead?: (read: number) => Holder[];
  coreVersionFails?: boolean;
  dirtyCheckout?: boolean;
  topLevel?: string;
  insideGit?: boolean;
  noGit?: boolean;
  workerSends?: number;
  lockedReads?: number;
  override?: (argv: string[], rig: Rig, count: number) => RunResult | undefined;
};

type Rig = {
  deps: Deps;
  paths: Paths;
  calls: Array<{ argv: string[]; options?: RunOptions }>;
  mcpCalls: Array<{ asTerminal: string; target: string; text: string }>;
  printed: string[];
  signals: Array<(name: string) => void>;
  clock: { value: number };
  terminals: Map<string, Record<string, unknown>>;
  home: string;
  workParent: string;
  messageReads: { count: number };
  hcCalls(): string[][];
};

const tools: Tools = { node: "/usr/bin/node", main: "/repo/src/interfaces/cli/main.ts", recorder: "/repo/tests/live/hc-recorder.ts" };

function sourceTexts(): Array<{ path: string; text: string }> {
  return SOURCE_NAMES.map((name) => {
    const path = fileURLToPath(new URL(`./${name}`, import.meta.url));
    return { path, text: readFileSync(path, "utf8") };
  });
}

function makeRig(directory: string, options: Options = {}): Rig {
  const home = join(directory, "home");
  const workParent = join(directory, "work");
  const runtimeDir = join(directory, "run");
  mkdirSync(workParent, { recursive: true });
  mkdirSync(join(runtimeDir, "herdr-core"), { recursive: true });
  const stateHome = join(directory, "state");
  const rehearsalInput = { session: "hfr-rehearsal", runtimeDir, stateHome, configHome: join(directory, "config") };
  const paths = options.rehearsal
    ? buildPaths({ home, stateHome, runtimeDir, workParent, rehearsal: rehearsalInput })
    : buildPaths({ home, runtimeDir, workParent });
  if (options.rehearsal) writeFileSync(paths.coreSocket, "");
  const calls: Rig["calls"] = [];
  const mcpCalls: Rig["mcpCalls"] = [];
  const printed: string[] = [];
  const signals: Array<(name: string) => void> = [];
  const clock = { value: 1_000_000 };
  const terminals = new Map<string, Record<string, unknown>>();
  let counter = 1;
  let polls = 0;
  let controllerMade = false;
  let taskStates: string[] = [];
  const killedAt = new Map<string, number>();
  const messageReads = { count: 0 };
  let coreReads = 0;
  let lsCount = 0;

  const terminal = (address: string, name: string, extra: Record<string, unknown> = {}) => ({
    address,
    name,
    state: "live",
    status: { state: "idle", msg: "STATUSMSGMARKER" },
    turn: 0,
    agent: "claude",
    where: "local",
    pid: 4000 + Number(address.slice(1)),
    created_ms: 10,
    argv: ["claude", "ARGVMARKER first prompt text"],
    cwd: "/somewhere/CWDMARKER",
    labels: { k: "LABELMARKER" },
    cols: 80,
    rows: 24,
    die_with_parent: false,
    exit_code: null,
    finished_ms: null,
    identity: "",
    keep: false,
    notify: false,
    parent: null,
    reason: null,
    reported: false,
    rm: false,
    screen: "",
    signal: null,
    status_ms: 5,
    template: null,
    title: "",
    ...extra,
  });
  terminals.set(OWN_ID, terminal(OWN_ID, options.ownName ?? OWN_NAME));
  terminals.set("t2", terminal("t2", REAL_NAMES[1] as string));
  terminals.set("t3", terminal("t3", REAL_NAMES[2] as string, { labels: { k: "LABELMARKER", role: "worker" } }));
  for (const [id, labels] of Object.entries(options.labelsFor ?? {})) Object.assign(terminals.get(id) as object, { labels });
  counter = 3;
  if (options.shortRealName) terminals.set("t9", terminal("t9", options.shortRealName));
  if (options.existingHfr) terminals.set("t4", terminal("t4", "hfr-old"));

  const makeController = () => {
    mkdirSync(paths.stateSocketDir, { recursive: true, mode: 0o700 });
    mkdirSync(paths.runtimeSocketDir, { recursive: true, mode: 0o700 });
    for (const file of [paths.journal, paths.journalWal, paths.journalShm]) if (!(options.omitWal && file === paths.journalWal)) writeFileSync(file, "SQLite format 3", { mode: 0o600 });
    writeFileSync(paths.controllerSocket, "", { mode: 0o600 });
    if (options.journalMode !== undefined) chmodSync(paths.journal, options.journalMode);
    writeFileSync(paths.controllerLog, options.markerInControllerLog ? `line ${MARKER}\n` : "controller started\n", { mode: 0o600 });
    const lines = ["2026-11-03T10:00:00.000Z hello -", "2026-11-03T10:00:01.000Z events.subscribe -"];
    if (options.plantedRecorderLine !== undefined) lines.push(options.plantedRecorderLine);
    if (options.realNameInRecorderLog !== undefined) lines.push(`2026-11-03T10:00:04.000Z terminal.get ${options.realNameInRecorderLog}`);
    writeFileSync(paths.recorderLog, `${lines.join("\n")}\n`, { mode: 0o600 });
    controllerMade = true;
  };

  const hcRun = (argv: string[]): RunResult => {
    const name = argv[argv.indexOf("--name") + 1] as string;
    counter += 1;
    const address = `t${counter}`;
    const created = 100 + counter;
    const quiet = name === "hfr-decoy" || name === "hfr-controller";
    terminals.set(
      address,
      terminal(address, name, {
        created_ms: created,
        argv: (options.agentArgv ?? ((_name, list) => list))(name, argv.slice(argv.indexOf("--") + 1)),
        pid: name === "hfr-controller" ? CONTROLLER_PID : 6000 + counter,
        parent: options.runParent ?? OWN_ID,
        status: quiet ? null : { state: "idle", msg: "STATUSMSGMARKER" },
        state: options.finishedEarly ? "finished" : "live",
        exit_code: options.finishedEarly ? 3 : null,
      }),
    );
    if (name === "hfr-controller") makeController();
    if (options.badRunReplyFor === name) return { code: 0, stdout: '{"unexpected": true, "argv": ["ARGVMARKER' };
    return { code: 0, stdout: JSON.stringify({ address, agent: quiet ? "bash" : "claude", cwd: "/work", name, state: "live", turn: 0 }) };
  };

  const unixLine = (path: string, inode: string, pid?: number) =>
    `u_str LISTEN 0 4096 ${path} ${inode} * 0${pid === undefined ? "" : ` users:(("node",pid=${pid},fd=3))`}`;

  const handle = (argv: string[]): RunResult => {
    const [command, sub] = argv;
    const sameCalls = calls.filter((call) => call.argv.join("\u0000") === argv.join("\u0000")).length;
    const forced = command === "hc" ? undefined : options.override?.(argv, rig, sameCalls);
    if (forced !== undefined) return forced;
    if (command === "git") {
      if (sub === "--version") return options.noGit ? { code: 127, stdout: "" } : { code: 0, stdout: "git version 2\n" };
      if (sub === "status") return { code: 0, stdout: options.dirtyCheckout ? " M file\n" : "" };
      if (sub === "-C") return options.insideGit ? { code: 0, stdout: "true\n" } : { code: 128, stdout: "" };
      if (argv[2] === "--show-toplevel") return { code: 0, stdout: `${options.topLevel ?? "/repo"}\n` };
      return { code: 0, stdout: `${COMMIT}\n` };
    }
    if (command === "ss" && sub === "-xl") {
      const lines = options.coreMissing ? [] : [unixLine(paths.coreSocket, CORE_INODE)];
      if (existsSync(paths.controllerSocket)) lines.push(unixLine(paths.controllerSocket, "200"));
      return { code: 0, stdout: `${lines.join("\n")}\n` };
    }
    if (command === "ss" && sub === "-ltnup") {
      return { code: 0, stdout: options.tcpListener ? `tcp LISTEN 0 128 127.0.0.1:8080 0.0.0.0:* users:(("node",pid=${CONTROLLER_PID + 1},fd=9))\n` : "" };
    }
    if (command === "ss" && sub === "-xlp") {
      const lines = [unixLine(paths.controllerSocket, "200", CONTROLLER_PID + 1)];
      if (options.otherUnixListener) lines.push(unixLine("/tmp/other.sock", "300", CONTROLLER_PID + 1));
      return { code: 0, stdout: `${lines.join("\n")}\n` };
    }
    if (command === "ps") return { code: 0, stdout: `${CONTROLLER_PID} 1\n${CONTROLLER_PID + 1} ${CONTROLLER_PID}\n77 1\n` };
    if (command === "bash" || command === "env") return { code: options.guardCode ?? 4, stdout: "" };
    if (command === tools.node && sub === tools.main) return { code: 0, stdout: argv[2] === "config" ? (options.mcpConfig ?? '{"mcpServers":{"socket":{}}}') : "" };
    if (command !== "hc") return { code: 127, stdout: "" };
    const verb = argv[1];
    if (verb === "ls") {
      lsCount += 1;
      if (lsCount === 3 && options.breakLog !== undefined) {
        if (options.breakLog === "recorder-missing") rmSync(paths.recorderLog);
        if (options.breakLog === "recorder-truncated") appendFileSync(paths.recorderLog, "2026-11-03T10:00:09.000Z termi");
        if (options.breakLog === "command-missing") rmSync(paths.commandLog);
        if (options.breakLog === "command-cut") appendFileSync(paths.commandLog, "2026-11-03T10:00:09.000Z [\"hc\", \"l");
      }
      const rows = [...terminals.values()].map((entry) => ({
        address: entry.address,
        agent: entry.agent,
        cwd: entry.cwd,
        name: entry.name,
        state: entry.state,
        status: entry.status === null ? null : (entry.status as { state: string }).state,
        turn: entry.turn,
        where: entry.where,
        parent: entry.parent,
        reason: entry.reason,
        signal: entry.signal,
      }));
      return { code: 0, stdout: JSON.stringify(rows) };
    }
    if (verb === "get") {
      const found = terminals.get(argv[2] as string) ?? [...terminals.values()].find((entry) => entry.name === argv[2]);
      if (found === undefined) return { code: 1, stdout: "" };
      if (options.noIdentityFor === found.address && taskStates.length > 0) return { code: 1, stdout: "" };
      const copy = { ...found };
      if (found.address === "t2" && options.afterPidChange && taskStates.length > 0) copy.pid = 9999;
      if (String(found.name).startsWith("hfr-") && found.name !== "hfr-decoy" && found.name !== "hfr-controller") copy.turn = options.turnStaysZero ? 0 : 1;
      if (found.state === "live" && killedAt.has(found.address as string)) {
        const left = killedAt.get(found.address as string) as number;
        if (left <= 0 && !options.neverStops) found.state = "finished";
        killedAt.set(found.address as string, left - 1);
      }
      if (found.address === "t7" && options.workerCreatedMsAfterStart !== undefined && taskStates.length > 0) copy.created_ms = options.workerCreatedMsAfterStart;
      return { code: 0, stdout: JSON.stringify(copy) };
    }
    if (verb === "run") return hcRun(argv);
    if (verb === "kill") {
      const found = terminals.get(argv[2] as string);
      if (found) killedAt.set(found.address as string, options.slowKillPolls ?? 0);
      return { code: 0, stdout: "" };
    }
    if (verb === "rm") {
      terminals.delete(argv[2] as string);
      return { code: 0, stdout: "" };
    }
    if (verb === "read") return { code: 0, stdout: "screen text" };
    if (verb === "send") {
      if ((options.sendCode ?? 0) !== 0) return { code: options.sendCode as number, stdout: "" };
      taskStates = options.taskStates ?? ["complete"];
      if (options.workerOutput !== "missing") writeFileSync(paths.resultFile, options.workerOutput === "wrong" ? "another word" : options.workerOutput === "newline" ? `${MARKER}\n` : MARKER);
      if (options.workerOutput !== "no-report") writeFileSync(paths.reportFile, "done");
      if (options.endReal !== undefined) {
        if (options.endReal.mode === "gone") terminals.delete(options.endReal.id);
        else Object.assign(terminals.get(options.endReal.id) as object, { state: "finished", pid: null, ...options.endFacts });
      }
      if (options.lateReal) terminals.set("t20", terminal("t20", "late-real", { created_ms: 77 }));
      if (options.changedCreatedMs !== undefined) Object.assign(terminals.get(options.changedCreatedMs) as object, { created_ms: 4242 });
      const workerId = [...terminals.values()].find((entry) => entry.name === "hfr-worker")?.address;
      for (let count = 0; count < (options.workerSends ?? 1); count += 1) appendFileSync(paths.recorderLog, `2026-11-03T10:00:09.000Z terminal.send ${workerId}\n`);
      if (options.stranger) writeFileSync(join(paths.testFolder, "stranger.txt"), "mine");
      return { code: 0, stdout: "" };
    }
    return { code: 127, stdout: "" };
  };

  const deps: Deps = {
    run: async (argv, runOptions) => {
      calls.push({ argv, options: runOptions });
      return handle(argv);
    },
    sleep: async (ms) => {
      clock.value += ms;
      polls += 1;
      options.sleepHook?.(ms, rig);
    },
    now: () => clock.value,
    print: (line) => printed.push(line),
    env: { HC_TERMINAL_ID: OWN_ID, HOME: home, GO_PLACEHOLDER: "", HOST_FIRST_RUN_GO: options.go ?? COMMIT, HOST_FIRST_RUN_CORE_VERSION: options.coreVersionInput ?? CORE_VERSION, ...(options.ownNameSetting === undefined ? {} : { HOST_FIRST_RUN_OWN_NAME: options.ownNameSetting }) },
    tools,
    repoRoot: "/repo",
    paths,
    sourceFiles: sourceTexts,
    readTargets: () => {
      if (options.targets !== undefined) return options.targets;
      return polls >= (options.targetsAfterPolls ?? 1) ? [WORKER_NAME] : [];
    },
    rehearsal: options.rehearsal === true,
    guardTexts: () => ({
      setup: readFileSync(fileURLToPath(new URL("../../sandbox/setup.sh", import.meta.url)), "utf8"),
      evaluation: readFileSync(fileURLToPath(new URL("../../tests/integration/v0-eval.sh", import.meta.url)), "utf8"),
    }),
    readTaskStates: () => taskStates,
    readInstance: () => (options.instanceMissing ? null : "inst-worker-1"),
    readMessageCounts: () => {
      messageReads.count += 1;
      if (messageReads.count <= (options.lockedReads ?? 0)) throw new JournalLocked("database is locked");
      return { withText: options.messageLeak ? 2 : 0, leaked: options.messageLeak ? 1 : 0 };
    },
    sendViaMcp: async (input) => {
      mcpCalls.push(input);
      const decoy = input.target === DECOY_NAME;
      const refused = decoy ? options.decoyRefused !== false : options.ownRefused !== false;
      return { refused, detail: refused ? "target_not_dedicated" : "ok" };
    },
    readCore: async (socketPath) => {
      calls.push({ argv: ["core-version", socketPath] });
      coreReads += 1;
      if (options.coreVersionFails) throw new Error("no reply");
      const holders = options.holdersByRead?.(coreReads) ?? [HOLDER];
      const identity = { corePid: 100, coreId: "core-1", ...options.coreIdentityByRead?.(coreReads, rig) };
      options.readCost?.(rig);
      return { ...(options.coreVersions ?? { hello: CORE_VERSION, status: CORE_VERSION }), holders, ...identity };
    },
    onSignal: (listener) => signals.push(listener),
  };
  const rig: Rig = {
    deps,
    paths,
    calls,
    mcpCalls,
    printed,
    signals,
    clock,
    terminals,
    home,
    workParent,
    messageReads,
    hcCalls: () => calls.filter((call) => call.argv[0] === "hc").map((call) => call.argv),
  };
  return rig;
}

function filesUnder(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(root, entry.name)) : [join(root, entry.name)]));
}

const verbs = (rig: Rig, verb: string) => rig.hcCalls().filter((argv) => argv[1] === verb);

async function runRig(t: Parameters<typeof tempDirectory>[0], options: Options = {}): Promise<{ rig: Rig; outcome: Outcome }> {
  const rig = makeRig(tempDirectory(t), options);
  const outcome = await execute(rig.deps);
  return { rig, outcome };
}

function assertCleaned(rig: Rig): void {
  assert.equal(existsSync(rig.paths.runDir), false);
  assert.equal(existsSync(rig.paths.testFolder), false);
  assert.equal(existsSync(rig.paths.stateSocketDir), false);
  assert.equal(existsSync(rig.paths.runtimeSocketDir), false);
  assert.deepEqual(
    [...rig.terminals.values()].filter((entry) => String(entry.name).startsWith("hfr-")),
    [],
  );
}

test("a full run on the fake core passes and leaves nothing behind", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.deepEqual(outcome.problems, []);
  assertCleaned(rig);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, new RegExp(`commit: ${COMMIT}`));
  assert.match(summary, /result: passed/);
  assert.match(summary, /\.mcpServers and hooks are not checked\./);
  assert.equal(summary.includes(".mcpServers is not checked."), false);
  assert.match(summary, /hello: 1/);
  assert.match(summary, /-home-.*-hfr-empty|hfr-empty/);
  assert.equal(summary.includes(MARKER), false);
});

test("step 1 reads ss -xl first and makes no hc call before it", async (t) => {
  const { rig } = await runRig(t);
  const first = rig.calls.findIndex((call) => call.argv[0] === "ss");
  const firstHc = rig.calls.findIndex((call) => call.argv[0] === "hc");
  assert.deepEqual(rig.calls[first]?.argv, ["ss", "-xl"]);
  assert.ok(first < firstHc);
  assert.ok(rig.calls.findIndex((call) => call.argv[0] === "git") < first);
});

test("step 1 refuses when no process listens on the core socket and makes no hc call", async (t) => {
  const { rig, outcome } = await runRig(t, { coreMissing: true });
  assert.match(outcome.stopped?.reason ?? "", /No process listens/);
  assert.deepEqual(rig.hcCalls(), []);
});

test("step 1 refuses when a hfr name exists, and reads names only after the listening check", async (t) => {
  const { rig, outcome } = await runRig(t, { existingHfr: true });
  assert.match(outcome.stopped?.reason ?? "", /hfr-/);
  assert.equal(verbs(rig, "run").length, 0);
  assert.ok(rig.calls.findIndex((call) => call.argv[0] === "ss") < rig.calls.findIndex((call) => call.argv[1] === "ls"));
});

function tree(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(root, entry.name);
      return entry.isDirectory() ? [`dir ${path}`, ...tree(path)] : [`file ${path} ${readFileSync(path, "latin1")}`];
    })
    .sort();
}

function snapshot(rig: Rig): string[] {
  return [...tree(rig.home), ...tree(rig.workParent), ...tree(dirname(rig.paths.runtimeSocketDir))];
}

function plantFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `PLANTED ${path}`);
}

const plantSummary = (rig: Rig): void => {
  plantFile(rig.paths.summaryFile);
  plantFile(rig.paths.commandCopy);
};
const plantState = (rig: Rig): void => [rig.paths.journal, rig.paths.journalWal, rig.paths.journalShm].forEach(plantFile);
const plantRuntime = (rig: Rig): void => plantFile(rig.paths.controllerSocket);
const plantFolder = (rig: Rig): void => [rig.paths.resultFile, rig.paths.reportFile].forEach(plantFile);
const plantRun = (rig: Rig): void => [rig.paths.mcpFile, rig.paths.controllerLog, rig.paths.recorderLog, rig.paths.commandLog].forEach(plantFile);
const plantEverything = (rig: Rig): void => [plantSummary, plantState, plantRuntime, plantFolder, plantRun].forEach((plant) => plant(rig));

const REFUSALS: Array<[string, Options, (rig: Rig) => void, RegExp]> = [
  ["a bad commit hash", { go: "wrong" }, plantEverything, /HOST_FIRST_RUN_GO/],
  ["no process on the core socket", { coreMissing: true }, plantEverything, /No process listens/],
  ["a hfr name", { existingHfr: true }, plantSummary, /hfr-/],
  ["the state socket folder", {}, (rig) => [plantSummary, plantState].forEach((plant) => plant(rig)), /These paths exist/],
  ["the runtime socket folder", {}, (rig) => [plantSummary, plantRuntime].forEach((plant) => plant(rig)), /These paths exist/],
  ["the test folder", {}, (rig) => [plantSummary, plantFolder].forEach((plant) => plant(rig)), /These paths exist/],
  ["the run folder", {}, (rig) => [plantSummary, plantRun].forEach((plant) => plant(rig)), /These paths exist/],
];

for (const [label, options, plant, reason] of REFUSALS) {
  test(`step 1 refuses on ${label}, and every planted file stays as it was`, async (t) => {
    const rig = makeRig(tempDirectory(t), options);
    plant(rig);
    const before = snapshot(rig);
    assert.ok(before.length > 0);
    const outcome = await execute(rig.deps);
    assert.match(outcome.stopped?.reason ?? "", reason);
    assert.deepEqual(snapshot(rig), before);
    assert.equal(verbs(rig, "run").length, 0);
    assert.equal(verbs(rig, "kill").length, 0);
    if (existsSync(rig.paths.summaryFile)) assert.equal(readFileSync(rig.paths.summaryFile, "utf8"), `PLANTED ${rig.paths.summaryFile}`);
  });
}

test("a refusal before the folders are made writes no summary file", async (t) => {
  const rig = makeRig(tempDirectory(t), { go: "wrong" });
  const outcome = await execute(rig.deps);
  assert.ok(outcome.stopped);
  assert.equal(existsSync(rig.paths.summaryFile), false);
  assert.equal(existsSync(rig.paths.summaryDir), false);
  assert.ok(rig.printed.some((line) => line.startsWith("STOP: ")));
});

test("a refusal still removes the terminals that the run started", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const context = new Context(rig.deps);
  context.started.add({ id: "t3", name: "hfr-x", created_ms: 10 });
  rig.terminals.set("t3", { ...(rig.terminals.get("t3") as object), name: "hfr-x" });
  await cleanup(context, new Stop("refused"));
  assert.ok(verbs(rig, "kill").some((argv) => argv[2] === "t3"));
});

test("the run needs the commit hash of HEAD and makes no hc call without it", async (t) => {
  const { rig, outcome } = await runRig(t, { go: "wrong" });
  assert.match(outcome.stopped?.reason ?? "", /HOST_FIRST_RUN_GO/);
  assert.deepEqual(rig.hcCalls(), []);
  assert.deepEqual(
    rig.calls.map((call) => call.argv[0]),
    ["git"],
  );
});

test("step 2 keeps only the allowed fields, so no file holds the argv, cwd, label, or status words", async (t) => {
  const { rig } = await runRig(t);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  for (const word of ["ARGVMARKER", "CWDMARKER", "LABELMARKER", "STATUSMSGMARKER"]) assert.equal(summary.includes(word), false, word);
  for (const file of [...filesUnder(rig.home), ...filesUnder(rig.workParent)]) {
    const text = readFileSync(file, "latin1");
    for (const word of ["ARGVMARKER", "CWDMARKER", "LABELMARKER", "STATUSMSGMARKER"]) assert.equal(text.includes(word), false, `${file} ${word}`);
  }
  const row = { address: "t2", agent: "claude", cwd: "/CWDMARKER", name: "x", state: "live", status: "idle", turn: 2, where: "local" };
  const record = reduceListing(JSON.stringify([row]))[0];
  assert.deepEqual(Object.keys(record as object).sort(), ["address", "created_ms", "name", "pid", "state", "status", "turn"]);
  assert.deepEqual({ pid: record?.pid, created_ms: record?.created_ms }, { pid: null, created_ms: null });
});

test("step 3 stops when an extracted guard condition does not exit with code 4, before any terminal starts", async (t) => {
  const { rig, outcome } = await runRig(t, { guardCode: 0 });
  assert.match(outcome.stopped?.reason ?? "", /did not exit with code 4/);
  assert.equal(verbs(rig, "run").length, 0);
});

test("step 4 runs the controller through the recorder with umask 077", async (t) => {
  const { rig } = await runRig(t);
  const run = verbs(rig, "run")[0] as string[];
  assert.equal(run[run.indexOf("--name") + 1], "hfr-controller");
  assert.ok(run.includes("--no-notify"));
  const command = run[run.length - 1] as string;
  assert.match(command, /^umask 077; exec env /);
  assert.ok(command.includes("hc-recorder.ts"));
  assert.ok(command.includes("controller"));
});

test("the controller command quotes values safely in bash", (t) => {
  const directory = tempDirectory(t);
  const printer = join(directory, `it's a "dir" $HOME`);
  mkdirSync(printer);
  const program = join(printer, "print.mjs");
  writeFileSync(program, 'console.error(JSON.stringify({ argv: process.argv.slice(2), value: process.env.VALUE_ONE }));\n');
  const log = join(printer, "err log.txt");
  const tricky = `a'b "c" $(touch ${join(directory, "pwned")}) \`x\` ; echo`;
  const command = controllerShellCommand({ env: { VALUE_ONE: tricky }, program: [process.execPath, program, tricky, "plain"], errorLog: log });
  execFileSync("bash", ["-c", command]);
  const seen = JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; value: string };
  assert.deepEqual(seen.argv, [tricky, "plain"]);
  assert.equal(seen.value, tricky);
  assert.equal(existsSync(join(directory, "pwned")), false);
  assert.equal(shellQuote("a'b"), `'a'\\''b'`);
});

test("the controller log is written with mode 600 under umask 077", (t) => {
  const directory = tempDirectory(t);
  const program = join(directory, "noop.mjs");
  writeFileSync(program, "console.error('x');\n");
  const log = join(directory, "controller.log");
  execFileSync("sh", ["-c", `umask 022; bash -c "$1"`, "sh", controllerShellCommand({ env: {}, program: [process.execPath, program], errorLog: log })]);
  assert.equal(statSync(log).mode & 0o777, 0o600);
});

test("agents start with the narrow tool list, no first prompt, and no backtick", async (t) => {
  const { rig } = await runRig(t);
  const runs = verbs(rig, "run");
  const orch = runs.find((argv) => argv.includes("hfr-orch")) as string[];
  const worker = runs.find((argv) => argv.includes("hfr-worker")) as string[];
  assert.equal(orch[orch.indexOf("--tools") + 1], "Read,ToolSearch");
  assert.equal(worker[worker.indexOf("--tools") + 1], "Read,Write,ToolSearch");
  for (const argv of [orch, worker]) {
    assert.equal(argv[argv.indexOf("--disallowedTools") + 1], "Bash,SendMessage,ListAgents,Agent");
    assert.equal(argv[argv.indexOf("--model") + 1], "claude-haiku-5-5");
    assert.ok(argv.includes("--strict-mcp-config"));
    assert.equal(argv[argv.length - 1], "Bash,SendMessage,ListAgents,Agent");
  }
  for (const entry of rig.calls) for (const word of entry.argv) if (entry.argv[1] !== "send") assert.equal(word.includes("`"), false);
  assert.equal(orchPrompt(rig.paths, "inst-1").includes("`"), false);
});

test("the script prints the target command, never runs it, and never calls it from the runner", async (t) => {
  const { rig } = await runRig(t);
  assert.ok(rig.printed.some((line) => line === targetCommandForUser(tools, rig.paths)));
  for (const entry of rig.calls) assert.equal(entry.argv.includes("target"), false);
  const source = sourceTexts().map((file) => file.text).join("\n");
  assert.equal(/target add/.test(source), false);
  assert.match(targetCommandForUser(tools, buildPaths({ home: "/h", runtimeDir: "/r" })), /^\(umask 077; .* target add hfr-worker --session host-first-run\)$/);
});

test("the script stops when the target list is not exactly hfr-worker", async (t) => {
  const { rig, outcome } = await runRig(t, { targets: [WORKER_NAME, "another"] });
  assert.match(outcome.stopped?.reason ?? "", /not exactly/);
  assertCleaned(rig);
});

test("the script stops and cleans up when no target appears in 30 minutes", async (t) => {
  const { rig, outcome } = await runRig(t, { targets: [] });
  assert.match(outcome.stopped?.reason ?? "", /No target appeared/);
  assertCleaned(rig);
  assert.equal(rig.mcpCalls.length, 0);
});

test("each register call has an ID from the started list", async (t) => {
  const { rig } = await runRig(t);
  const started = new Map(verbs(rig, "run").map((argv, index) => [`t${4 + index}`, argv[argv.indexOf("--name") + 1]]));
  const registers = rig.calls.filter((call) => call.argv[2] === "register");
  assert.equal(registers.length, 2);
  for (const call of registers) assert.ok(started.has(call.argv[call.argv.indexOf("--terminal") + 1] as string));
  for (const call of registers) assert.match(call.options?.env?.SOCKET_HC_CONNECT ?? "", /hc-recorder\.ts/);
});

test("register stops when the ID is not on the started list, and runs no command", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const context = new Context(rig.deps);
  context.started.add({ id: "t10", name: "hfr-orch", created_ms: 1 });
  await assert.rejects(registerStarted(context, { name: "hfr-worker", role: "worker", id: "t99" }), (error: Stop) => error.severe);
  assert.equal(rig.calls.length, 0);
});

test("the started list answers by ID or by name", () => {
  const list = new StartedList();
  list.add({ id: "t5", name: "hfr-x", created_ms: 3 });
  assert.equal(list.knows("t5"), true);
  assert.equal(list.knows("hfr-x"), true);
  assert.equal(list.knows("t6"), false);
});

test("cleanup does not kill a terminal whose created_ms differs from the recorded one", async (t) => {
  const { rig, outcome } = await runRig(t, { workerCreatedMsAfterStart: 999 });
  const kills = verbs(rig, "kill").map((argv) => argv[2]);
  assert.equal(kills.includes("t7"), false);
  assert.ok(kills.includes("t4"));
  assert.ok(outcome.problems.some((problem) => /created_ms/.test(problem)));
});

test("cleanup checks each ID with hc get before kill and rm", async (t) => {
  const { rig } = await runRig(t);
  const hc = rig.hcCalls();
  for (const id of ["t4", "t5", "t6", "t7"]) {
    const get = hc.findIndex((argv, index) => index > 0 && argv[1] === "get" && argv[2] === id && hc.findIndex((other) => other[1] === "kill" && other[2] === id) > index);
    assert.ok(get >= 0, id);
    assert.ok(hc.findIndex((argv) => argv[1] === "rm" && argv[2] === id) > hc.findIndex((argv) => argv[1] === "kill" && argv[2] === id));
  }
});

test("refusal proof runs the decoy first, then the own terminal, as hfr-orch with the harmless text", async (t) => {
  const { rig } = await runRig(t);
  assert.deepEqual(
    rig.mcpCalls.map((call) => call.target),
    [DECOY_NAME, OWN_NAME],
  );
  for (const call of rig.mcpCalls) {
    assert.equal(call.text, "host-first-run refusal check");
    assert.equal(call.asTerminal, "t6");
  }
});

test("when the decoy is not refused, the second send never happens", async (t) => {
  const { rig, outcome } = await runRig(t, { decoyRefused: false });
  assert.deepEqual(
    rig.mcpCalls.map((call) => call.target),
    [DECOY_NAME],
  );
  assert.match(outcome.stopped?.reason ?? "", /not refused/);
  assert.equal(outcome.stopped?.severe, true);
  assert.equal(verbs(rig, "send").length, 0);
  assertCleaned(rig);
});

test("when the own terminal is not refused, the run stops before it sends the task", async (t) => {
  const { rig, outcome } = await runRig(t, { ownRefused: false });
  assert.match(outcome.stopped?.reason ?? "", /own terminal was not refused/);
  assert.equal(verbs(rig, "send").length, 0);
});

test("a terminal.send to the decoy or the own terminal in the recorder log stops the run", async (t) => {
  const { outcome } = await runRig(t, { plantedRecorderLine: "2026-11-03T10:00:02.000Z terminal.send t1" });
  assert.match(outcome.stopped?.reason ?? "", /terminal\.send/);
  const second = await runRig(t, { plantedRecorderLine: "2026-11-03T10:00:02.000Z terminal.send t7" });
  assert.match(second.outcome.stopped?.reason ?? "", /exactly one terminal\.send/);
});

test("a write that names a terminal outside the started list fails the run and cleans up once", async (t) => {
  const { rig, outcome } = await runRig(t, { plantedRecorderLine: "2026-11-03T10:00:03.000Z terminal.label t2" });
  assert.match(outcome.stopped?.reason ?? "", /not an allowed read or a write to a started ID/);
  assert.equal(outcome.stopped?.severe, true);
  assert.equal(verbs(rig, "kill").length, 4);
  assertCleaned(rig);
});

test("a wider mode stops the run, and the script never changes a mode", async (t) => {
  const { rig, outcome } = await runRig(t, { journalMode: 0o644 });
  assert.match(outcome.stopped?.reason ?? "", /Wrong mode/);
  assert.equal(verbs(rig, "send").length, 0);
  assertCleaned(rig);
  const source = sourceTexts().map((file) => file.text).join("\n");
  assert.equal(/chmod|fchmod|umask\s*\(\s*0o(?!077)/.test(source.replace(/process\.umask\(PRIVATE_UMASK\)/, "")), false);
});

test("modeProblems reports a wider file and ignores a missing one", (t) => {
  const directory = tempDirectory(t);
  const file = join(directory, "a.db");
  writeFileSync(file, "x");
  chmodSync(file, 0o664);
  assert.deepEqual(modeProblems([{ path: file, wanted: 0o600 }, { path: join(directory, "missing"), wanted: 0o600 }]), [
    { path: file, mode: "664", wanted: "600" },
  ]);
});

test("the marker word in the controller log fails the run", async (t) => {
  const { outcome } = await runRig(t, { markerInControllerLog: true });
  assert.match(outcome.stopped?.reason ?? "", /marker word/);
});

test("a real terminal name in the recorder log fails the run, but the own terminal name is allowed", async (t) => {
  const bad = await runRig(t, { realNameInRecorderLog: "real-owner-one" });
  assert.match(bad.outcome.stopped?.reason ?? "", /real terminal name/);
  const allowed = await runRig(t, { realNameInRecorderLog: OWN_NAME });
  assert.equal(allowed.outcome.stopped, null, allowed.outcome.stopped?.reason ?? "");
});

test("a TCP listener in the controller tree fails the run", async (t) => {
  const { outcome } = await runRig(t, { tcpListener: true });
  assert.match(outcome.stopped?.reason ?? "", /TCP or UDP/);
});

test("a unix listener other than the session socket fails the run", async (t) => {
  const { outcome } = await runRig(t, { otherUnixListener: true });
  assert.match(outcome.stopped?.reason ?? "", /other than its own/);
});

test("the process tree follows parents to children", () => {
  const table = parseProcessTable("10 1\n11 10\n12 11\n20 1\n");
  assert.deepEqual([...descendants(table, 10)].sort(), [10, 11, 12]);
});

test("a new pid of a real terminal at the end fails the run, by name", async (t) => {
  const { outcome } = await runRig(t, { afterPidChange: true });
  assert.match(outcome.stopped?.reason ?? "", /new identity: real-owner-one/);
});

test("a signal during the target wait runs cleanup", async (t) => {
  for (const name of ["SIGINT", "SIGTERM"]) {
    const rig = makeRig(tempDirectory(t), {
      targets: [],
      sleepHook: (_ms, current) => {
        if (current.printed.some((line) => line.startsWith("("))) for (const listener of current.signals) listener(name);
      },
    });
    const outcome = await execute(rig.deps);
    assert.equal(outcome.stopped?.reason, `Signal ${name}.`);
    assertCleaned(rig);
  }
});

test("the 10-minute limit after the target step runs cleanup", async (t) => {
  const { rig, outcome } = await runRig(t, { taskStates: ["running"] });
  assert.match(outcome.stopped?.reason ?? "", /10-minute limit/);
  assertCleaned(rig);
});

test("cleanup runs once, even when called a second time", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const outcome = await execute(rig.deps);
  assert.equal(outcome.stopped, null);
  const kills = verbs(rig, "kill").length;
  const context = new Context(rig.deps);
  context.cleaned = true;
  assert.equal(await cleanup(context, null), "");
  assert.equal(verbs(rig, "kill").length, kills);
});

test("a blocked agent stops the run, shows its screen, and answers nothing", async (t) => {
  const rig = makeRig(tempDirectory(t), {
    sleepHook: () => undefined,
  });
  const original = rig.deps.run;
  rig.deps.run = async (argv, options) => {
    const result = await original(argv, options);
    if (argv[1] === "get" && argv[2] === "t6") {
      const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
      parsed.status = { state: "blocked" };
      return { code: 0, stdout: JSON.stringify(parsed) };
    }
    return result;
  };
  const outcome = await execute(rig.deps);
  assert.match(outcome.stopped?.reason ?? "", /blocked/);
  assert.ok(rig.printed.includes("screen text"));
  assert.equal(verbs(rig, "send").length, 0);
  assert.ok(rig.calls.every((call) => call.argv[1] !== "keys"));
});

test("cleanup removes exact files only, keeps a stranger file, and reports it", async (t) => {
  const { rig, outcome } = await runRig(t, { stranger: true });
  assert.ok(existsSync(join(rig.paths.testFolder, "stranger.txt")));
  assert.equal(existsSync(rig.paths.resultFile), false);
  assert.equal(existsSync(rig.paths.reportFile), false);
  assert.ok(outcome.problems.some((problem) => problem.includes("stranger.txt")));
  assert.ok(outcome.problems.some((problem) => /was not removed/.test(problem)));
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /result: failed/);
});

test("every hc command goes to the command log, and the prompt text does not", async (t) => {
  const { rig } = await runRig(t);
  const copy = readFileSync(rig.paths.commandCopy, "utf8");
  assert.ok(copy.includes('"hc","run"'));
  assert.ok(copy.includes('"hc","send","t6","<text omitted>"'));
  assert.equal(copy.includes("socket_task_dispatch"), false);
  assert.equal(copy.includes(MARKER), false);
  const hcCount = rig.hcCalls().length;
  const coreReads = rig.calls.filter((call) => call.argv[0] === "core-version").length;
  assert.equal(copy.trim().split("\n").length, hcCount + coreReads);
});

test("the name grep and the marker grep leave the summary free of the marker and of real names in logs", async (t) => {
  const { rig } = await runRig(t);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.equal(summary.includes(MARKER), false);
  assert.match(summary, /no change in terminals that the test did not start/);
});

test("the source holds no forbidden text and no shell strings", () => {
  for (const file of sourceTexts()) assert.deepEqual(forbiddenSourceLines(file.text), [], file.path);
  const source = sourceTexts().map((file) => file.text).join("\n");
  assert.equal(/(^|\s)\/\/ |\/\*/.test(source.replace(/https?:\/\//g, "")), false);
  assert.equal(/\bexec\(|execSync|shell:\s*true/.test(source), false);
});

test("the forbidden text list catches a planted line", () => {
  const planted = ["hc " + "update", "x --dangerous" + "ly-skip", "hc server " + "stop", "pk" + "ill -f name", "ok line"].join("\n");
  assert.equal(forbiddenSourceLines(planted).length, 4);
});

test("the dry run lists the steps with the exact argv and starts nothing", () => {
  const paths = buildPaths({ home: "/h", runtimeDir: "/r" });
  const text = dryRunLines(paths, tools).join("\n");
  assert.ok(text.includes("DRY RUN"));
  assert.ok(text.includes(JSON.stringify(["ss", "-xl"])));
  assert.ok(text.includes(JSON.stringify(controllerArgv(paths, tools))));
  assert.ok(text.includes(JSON.stringify(agentArgv(paths, "hfr-orch", "Read,ToolSearch"))));
});

function runScript(directory: string, args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  const script = fileURLToPath(new URL("./host-first-run.ts", import.meta.url));
  return new Promise((resolve) => {
    execFile(process.execPath, [script, ...args], { env, encoding: "utf8", cwd: directory }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
    });
  });
}

function shimEnvironment(directory: string): { env: Record<string, string>; callLog: string; parent: string; home: string } {
  const shims = join(directory, "shims");
  const callLog = join(directory, "shim-calls.log");
  const home = join(directory, "home");
  const parent = join(directory, "work");
  mkdirSync(shims);
  mkdirSync(home);
  mkdirSync(parent);
  for (const name of ["hc", "ss", "ps", "git", "bash", "sh", "claude", "env", "stat", "jq"]) {
    const path = join(shims, name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${callLog}"\nexit 9\n`, { mode: 0o755 });
  }
  const env = { PATH: shims, HOME: home, XDG_RUNTIME_DIR: join(directory, "run"), HC_TERMINAL_ID: "t1" };
  return { env, callLog, parent, home };
}

test("a dry run makes no hc contact, starts no other process, and makes no file", async (t) => {
  const directory = tempDirectory(t);
  const { env, callLog, parent, home } = shimEnvironment(directory);
  const result = await runScript(directory, [], env);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN/);
  assert.match(result.stdout, /hfr-controller/);
  assert.equal(existsSync(callLog), false);
  assert.deepEqual(readdirSync(parent), []);
  assert.deepEqual(readdirSync(home), []);
  assert.deepEqual(readdirSync(directory).sort(), ["home", "shims", "work"]);
});

test("any argument except exactly --run is refused with no process started", async (t) => {
  const directory = tempDirectory(t);
  const { env, callLog } = shimEnvironment(directory);
  for (const args of [["--dry"], ["run"], ["--run", "extra"], ["--RUN"]]) {
    const result = await runScript(directory, args, env);
    assert.equal(result.code, 2);
  }
  assert.equal(existsSync(callLog), false);
});

test("--run without the commit hash stops before any hc call", async (t) => {
  const directory = tempDirectory(t);
  const { env, callLog, parent } = shimEnvironment(directory);
  const refused = await runScript(directory, ["--run"], env);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /HOST_FIRST_RUN_CORE_VERSION/);
  assert.equal(existsSync(callLog), false);
  const result = await runScript(directory, ["--run"], { ...env, HOST_FIRST_RUN_CORE_VERSION: "0.1.17" });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /STOP: HOST_FIRST_RUN_GO/);
  const calls = readFileSync(callLog, "utf8").trim().split("\n");
  assert.deepEqual(calls, ["git rev-parse HEAD"]);
  assert.deepEqual(readdirSync(parent), []);
});

test("the default readers see targets and tasks in a journal, and nothing when the file is missing", (t) => {
  const directory = tempDirectory(t);
  const path = join(directory, "j.db");
  assert.deepEqual(targetNamesIn(path), []);
  assert.deepEqual(taskStatesIn(path), []);
  execFileSync(process.execPath, [
    "-e",
    `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(path)});
     db.exec("CREATE TABLE agents (agent_id TEXT, name TEXT); CREATE TABLE targets (agent_id TEXT, added_at TEXT); CREATE TABLE tasks (state TEXT);");
     db.exec("INSERT INTO agents VALUES ('a1','hfr-worker'); INSERT INTO targets VALUES ('a1','now'); INSERT INTO tasks VALUES ('running');"); db.close();`,
  ]);
  assert.deepEqual(targetNamesIn(path), ["hfr-worker"]);
  assert.deepEqual(taskStatesIn(path), ["running"]);
});

test("the fixed task holds the marker word and the owner name", () => {
  const paths = buildPaths({ home: "/h", runtimeDir: "/r" });
  assert.ok(orchPrompt(paths, "inst-1").includes(MARKER));
  assert.ok(orchPrompt(paths, "inst-1").includes(WORKER_NAME));
  assert.equal(ORCH_NAME, "hfr-orch");
});

const lsRow = { address: "t9", agent: "claude", cwd: "/work", name: "n", state: "live", status: "working", turn: 3, where: "local" };

test("fix 1: hc ls rows in the real shape are read, and they hold no pid or created_ms", () => {
  const [record] = reduceListing(JSON.stringify([lsRow]));
  assert.deepEqual(record, { name: "n", address: "t9", state: "live", status: "working", turn: 3, pid: null, created_ms: null });
});

test("fix 2: steps 2 and 10 call hc get for each real terminal and for no test terminal", async (t) => {
  const { rig } = await runRig(t);
  for (const id of ["t2", "t3"]) assert.ok(verbs(rig, "get").filter((argv) => argv[2] === id).length >= 2, id);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, /"pid":4002,"created_ms":10/);
  assert.equal(summary.includes("ARGVMARKER"), false);
});

test("fix 2: a real terminal with no identity is reported by name and never compares equal", async (t) => {
  const { outcome } = await runRig(t, { noIdentityFor: "t3" });
  assert.match(outcome.stopped?.reason ?? "", /new identity: real-worker-two/);
  const none = { name: "x", address: "t1", state: "live", status: null, turn: null, pid: null, created_ms: null };
  assert.deepEqual(differences([none], [none]), [{ name: "x", what: ["pid", "created_ms"] }]);
});

test("fix 3: the script does not depend on first_message", async (t) => {
  assert.equal(sourceTexts().some((file) => file.text.includes("first_message")), false);
  const { outcome } = await runRig(t);
  assert.equal(outcome.stopped, null);
});

test("fix 4: the first prompt is in argv right after claude, before every flag", async (t) => {
  const { rig } = await runRig(t);
  for (const name of ["hfr-orch", "hfr-worker"]) {
    const argv = verbs(rig, "run").find((entry) => entry.includes(name)) as string[];
    const claude = argv.indexOf("claude");
    assert.equal(argv[claude + 1], FIRST_PROMPT);
    assert.equal(argv[claude + 2], "--model");
    assert.ok(argv.indexOf("--mcp-config") > claude + 1);
  }
  assert.equal(FIRST_PROMPT, "Reply with the single word ready. Call no tool.");
  assert.equal(FIRST_PROMPT.includes("`"), false);
});

test("fix 4: an agent that has not reached turn 1 stops the run, shows its screen, and answers nothing", async (t) => {
  const { rig, outcome } = await runRig(t, { turnStaysZero: true });
  assert.match(outcome.stopped?.reason ?? "", /first turn/);
  assert.ok(rig.printed.includes("screen text"));
  assert.equal(verbs(rig, "send").length, 0);
  assertCleaned(rig);
});

test("fix 4: a non-zero exit code of hc send stops the run", async (t) => {
  const { outcome } = await runRig(t, { sendCode: 1 });
  assert.match(outcome.stopped?.reason ?? "", /hc send/);
});

test("fix 5: only target_not_found and target_not_dedicated are a refusal", () => {
  const withCode = (code: string) => ({ structuredContent: { status: "failed", error: { code } } });
  assert.equal(isRefusal(undefined), false);
  assert.equal(isRefusal({}), false);
  assert.equal(isRefusal({ isError: true }), false);
  assert.equal(isRefusal({ isError: true, structuredContent: "text" }), false);
  assert.equal(isRefusal({ structuredContent: { status: "ok", data: { delivery_state: "queued" } } }), false);
  assert.equal(isRefusal({ structuredContent: { status: "pending", error: null } }), false);
  assert.equal(isRefusal(withCode("route_denied")), false);
  assert.equal(isRefusal(withCode("internal_error")), false);
  assert.equal(isRefusal(withCode("target_not_found")), true);
  assert.equal(isRefusal(withCode("target_not_dedicated")), true);
});

test("fixes 6 and 7: both registers carry model and scope, and come right after hc run, before the wait", async (t) => {
  const { rig } = await runRig(t);
  const registers = rig.calls.filter((call) => call.argv[2] === "register");
  for (const call of registers) {
    assert.equal(call.argv[call.argv.indexOf("--model") + 1], "claude-haiku-5-5");
    assert.equal(call.argv[call.argv.indexOf("--scope") + 1], rig.paths.testFolder);
  }
  const index = (match: (argv: string[]) => boolean) => rig.calls.findIndex((call) => match(call.argv));
  const firstRegister = index((argv) => argv[2] === "register");
  assert.ok(firstRegister > index((argv) => argv[1] === "run" && argv.includes("hfr-orch")));
  const getsOf = (id: string) => rig.calls.flatMap((call, position) => (call.argv[1] === "get" && call.argv[2] === id ? [position] : []));
  assert.ok(firstRegister < (getsOf("t6")[2] as number));
  assert.ok(index((argv) => argv[2] === "register" && argv.includes("hfr-worker")) < (getsOf("t7")[2] as number));
  assert.ok((getsOf("t6")[0] as number) < firstRegister);
  assert.ok(registerArgv(tools, { name: "a", role: "worker", terminal: "t", scope: "/s" }).includes("--scope"));
});

test("fix 8: the dispatch fields pass the tool schema, and the prompt carries the instance and the report path", async (t) => {
  const paths = buildPaths({ home: "/h", runtimeDir: "/r" });
  const input = dispatchInput(paths, "inst-1");
  assert.equal(socketTaskDispatchInput.safeParse(input).success, true);
  assert.equal(socketTaskCloseInput.safeParse(closeInput("task-1")).success, true);
  const { rig } = await runRig(t);
  const sendCall = rig.calls.find((call) => call.argv[1] === "send") as { argv: string[] };
  const text = sendCall.argv[3] as string;
  assert.ok(text.includes("expected_instance_id inst-worker-1"));
  assert.ok(text.includes(`report_path ${rig.paths.reportFile}`));
  assert.ok(text.includes("socket_roster") === false);
  assert.ok(text.includes("socket_events_read"));
  assert.equal(text.includes("`"), false);
});

test("fix 8: a missing worker instance in the journal stops the run before the send", async (t) => {
  const { rig, outcome } = await runRig(t, { instanceMissing: true });
  assert.match(outcome.stopped?.reason ?? "", /instance/);
  assert.equal(verbs(rig, "send").length, 0);
});

function realJournal(directory: string): string {
  const path = join(directory, "real.db");
  const store = openStore(path);
  const worker = registerAgent(store, { name: "hfr-worker", role: "worker", terminal: "t7", coreId: "core-1" });
  setTarget(store, "hfr-worker", true);
  store.db.exec(`INSERT INTO tasks (task_id, owner_id, target_id, instance_id, instance_source, fields_json, free_text_json, plan_path, report_path, state, created_at, updated_at)
    VALUES ('task-1', 'o', '${worker.agent_id}', '${worker.instance_id}', 'pinned', NULL, NULL, NULL, '/r.md', 'running', 'now', 'now')`);
  store.messages.insert({ message_id: "m1", target_id: worker.agent_id, instance_id: worker.instance_id, task_id: null, route: "r", text: "hello" }, new Date());
  store.close();
  return path;
}

test("fix 9: the readers work on a database from the real store, and a missing file gives an empty list", (t) => {
  const directory = tempDirectory(t);
  const path = realJournal(directory);
  assert.deepEqual(targetNamesIn(path), ["hfr-worker"]);
  assert.deepEqual(taskStatesIn(path), ["running"]);
  assert.match(instanceIn(path, "hfr-worker") ?? "", /^inst-/);
  assert.equal(instanceIn(path, "nobody"), null);
  assert.deepEqual(messageCountsIn(path), { withText: 1, leaked: 0 });
  assert.deepEqual(targetNamesIn(join(directory, "missing.db")), []);
});

test("fix 9: a database with the wrong tables is a Stop and not an empty list", (t) => {
  const directory = tempDirectory(t);
  const path = join(directory, "wrong.db");
  execFileSync(process.execPath, ["-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(path)}); db.exec("CREATE TABLE other (x TEXT)"); db.close();`]);
  assert.throws(() => taskStatesIn(path), Stop);
  assert.throws(() => targetNamesIn(path), Stop);
});

test("fix 10: a terminal.read of a terminal outside the started list fails the run", async (t) => {
  const started = new StartedList();
  started.add({ id: "t4", name: "hfr-a", created_ms: 1 });
  const entry = (method: string, terminal: string) => ({ at: "x", method, terminal });
  assert.equal(foreignWrites([entry("terminal.read", "t2")], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.read", "t4")], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.get", "t2")], started).length, 0);
  const { outcome } = await runRig(t, { plantedRecorderLine: "2026-11-03T10:00:03.000Z terminal.read t2" });
  assert.match(outcome.stopped?.reason ?? "", /not an allowed read or a write to a started ID/);
});

test("fix 11: at step 9 a missing journal file fails the run, and at step 4 it does not", async (t) => {
  const { outcome, rig } = await runRig(t, { omitWal: true });
  assert.match(outcome.stopped?.reason ?? "", /Wrong mode.*missing/);
  assert.ok(verbs(rig, "send").length >= 1);
  assert.deepEqual(modeProblems([{ path: "/nonexistent/a", wanted: 0o600 }]), []);
  assert.equal(modeProblems([{ path: "/nonexistent/a", wanted: 0o600, required: true }]).length, 1);
});

test("fix 12: text in a message that left queued fails the run, and the count is in the summary", async (t) => {
  const bad = await runRig(t, { messageLeak: true });
  assert.match(bad.outcome.stopped?.reason ?? "", /kept text after delivery/);
  const good = await runRig(t);
  assert.match(readFileSync(good.rig.paths.summaryFile, "utf8"), /messages with text: 0/);
  const store = tempDirectory(t);
  const path = realJournal(store);
  const reopened = openStore(path);
  reopened.messages.setState("m1", "activity_seen", new Date());
  assert.deepEqual(messageCountsIn(path), { withText: 0, leaked: 0 });
  reopened.db.exec("UPDATE messages SET text = 'kept' WHERE message_id = 'm1'");
  reopened.close();
  assert.deepEqual(messageCountsIn(path), { withText: 1, leaked: 1 });
});

test("fix 13: a slow stop is waited for, and a terminal that never stops is not removed", async (t) => {
  const slow = await runRig(t, { slowKillPolls: 3 });
  assert.deepEqual(slow.outcome.problems, []);
  assertCleaned(slow.rig);
  const stuck = await runRig(t, { neverStops: true });
  assert.ok(stuck.outcome.problems.some((problem) => /did not stop in 15 seconds/.test(problem)));
  assert.equal(verbs(stuck.rig, "rm").length, 0);
});

test("fix 14: a stop before step 10 still gives a true after record, taken before any kill", async (t) => {
  const { rig, outcome } = await runRig(t, { decoyRefused: false });
  assert.ok(outcome.stopped);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  const after = summary.slice(summary.indexOf("## After"), summary.indexOf("## What changed"));
  assert.match(after, /real-owner-one/);
  const hc = rig.hcCalls();
  const lastLs = hc.map((argv) => argv[1]).lastIndexOf("ls");
  assert.ok(hc.findIndex((argv, index) => argv[1] === "ls" && index > hc.findIndex((other) => other[1] === "run")) < hc.findIndex((argv) => argv[1] === "kill"));
  assert.ok(lastLs >= 0);
});

test("fix 15: a name of 3 characters or more in a log stops the run, and a short name stops only as a JSON string", async (t) => {
  const bare = await runRig(t, { shortRealName: "ab", realNameInRecorderLog: "ab" });
  assert.equal(bare.outcome.stopped, null, bare.outcome.stopped?.reason ?? "");
  assert.deepEqual(bare.outcome.problems, []);
  const quoted = await runRig(t, { shortRealName: "ab", realNameInRecorderLog: '"ab"' });
  assert.match(quoted.outcome.stopped?.reason ?? "", /real terminal name/);
  assert.equal(quoted.outcome.stopped?.severe, true);
  const long = await runRig(t, { realNameInRecorderLog: "real-owner-one" });
  assert.match(long.outcome.stopped?.reason ?? "", /real terminal name/);
  assert.equal(long.outcome.stopped?.severe, true);
  assert.ok(long.outcome.problems.some((problem) => problem.includes("real-owner-one")));
  const three = await runRig(t, { shortRealName: "o-x", realNameInRecorderLog: "o-x" });
  assert.match(three.outcome.stopped?.reason ?? "", /real terminal name/);
  const plain = await runRig(t);
  assert.equal(plain.outcome.stopped, null);
  assert.match(readFileSync(plain.rig.paths.summaryFile, "utf8"), /^Names under 3 characters are searched only as JSON strings; a bare short name in text is not found; the recorder proof by address covers writes\.$/m);
  assert.equal(readFileSync(join(process.cwd(), "docs/specs/host-first-run.md"), "utf8").includes("at least 8 characters"), false);
});

const NAME_CASES: Array<[string, string, Buffer | string, string[], boolean]> = [
  ["long name as a JSON string", "name-hit json long", '{"name":"orch-x"}', ["orch-x"], true],
  ["long name as plain text", "name-hit plain long", "line orch-x here", ["orch-x"], true],
  ["long name as a path segment", "name-hit path long", "/home/a/orch-x/file", ["orch-x"], true],
  ["long name inside a longer word", "name-miss word long", "orch-x-long orch-x_y 1orch-x orch-xy", ["orch-x"], false],
  ["long name inside a binary field", "name-miss binary long", Buffer.concat([Buffer.from([0xff, 0x00]), Buffer.from("zorch-xz")]), ["orch-x"], false],
  ["long name as a whole word in a binary field", "name-hit binary long", Buffer.concat([Buffer.from([0xff, 0x00]), Buffer.from(" orch-x ")]), ["orch-x"], true],
  ["3-character name as a whole word", "name-hit word three", "see w-x now", ["w-x"], true],
  ["short name as a JSON string", "name-hit json short", '{"name":"h","other":"a"}', ["h", "a"], true],
  ["short name as plain text", "name-miss plain short", "h a here and a path /h/a/", ["h", "a"], false],
  ["short name inside a longer word", "name-miss word short", "hello and apple", ["h", "a"], false],
  ["short name inside a binary field", "name-miss binary short", Buffer.concat([Buffer.from([0xff, 0x68, 0x00, 0x61]), Buffer.from("this has h in it")]), ["h", "a"], false],
  ["short name as a path segment", "name-miss path short", "/work/h/a/file", ["h", "a"], false],
];

for (const [label, , content, names, hit] of NAME_CASES) {
  test(`name hits: ${label} ${hit ? "is caught" : "is missed"}`, (t) => {
    const file = join(tempDirectory(t), "log.bin");
    writeFileSync(file, content);
    assert.equal(nameHits([file], names).length > 0, hit);
  });
}

test("real terminals that end: gone or finished with no pid, and not called, is a summary line with the log proof and no stop", async (t) => {
  for (const mode of ["gone", "finished"] as const) {
    const { rig, outcome } = await runRig(t, { endReal: { id: "t3", mode } });
    assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
    assert.deepEqual(outcome.problems, []);
    assert.match(
      readFileSync(rig.paths.summaryFile, "utf8"),
      /^real-worker-two \(t3\) ended during the run; recorder entries naming it: 0 of \d+; command log entries naming it: 0 of \d+\.( Reason: none; exit_code: none; signal: none\.)?$/m,
    );
  }
});

test("real terminals that end: an entry in the recorder log that names the address is a severe stop", async (t) => {
  const { outcome } = await runRig(t, { endReal: { id: "t3", mode: "gone" }, plantedRecorderLine: "2026-11-03T10:00:03.000Z terminal.get t3" });
  assert.match(outcome.stopped?.reason ?? "", /ended and the test made a call to it: real-worker-two/);
  assert.equal(outcome.stopped?.severe, true);
  const live = await runRig(t, { plantedRecorderLine: "2026-11-03T10:00:03.000Z terminal.get t3" });
  assert.equal(live.outcome.stopped, null, live.outcome.stopped?.reason ?? "");
});

test("real terminals that end: a missing or incomplete recorder log or command log is no proof and stops the run", async (t) => {
  for (const breakLog of ["recorder-missing", "recorder-truncated", "command-missing", "command-cut"] as const) {
    const { outcome } = await runRig(t, { endReal: { id: "t3", mode: "gone" }, breakLog });
    assert.match(outcome.stopped?.reason ?? "", /missing or incomplete/, breakLog);
    assert.equal(outcome.stopped?.severe, true, breakLog);
  }
  const quiet = await runRig(t, { breakLog: "recorder-missing" });
  assert.equal(quiet.outcome.stopped, null, quiet.outcome.stopped?.reason ?? "");
});

test("real terminals that end: the proof counts the entries that name the address, and an hc get does not count", (t) => {
  const rig = makeRig(tempDirectory(t));
  const context = new Context(rig.deps);
  context.ownsFiles = true;
  assert.throws(() => endedProof(context, "t3"), (error: Stop) => error.severe && /positive control of step 9 did not pass/.test(error.reason));
  context.controlPassed = true;
  mkdirSync(rig.paths.runDir, { recursive: true });
  writeFileSync(rig.paths.recorderLog, "2026-11-03T10:00:00.000Z hello -\n2026-11-03T10:00:01.000Z terminal.send t4\n");
  context.logCommand(["hc", "get", "t3", "--json"]);
  context.logCommand(["hc", "ls", "--all", "--json"]);
  assert.deepEqual(endedProof(context, "t3"), { recorderNamed: 0, recorderTotal: 2, commandNamed: 0, commandTotal: 2 });
  assert.equal(endedProof(context, "t4").recorderNamed, 1);
  context.logCommand(["hc", "read", "t3"]);
  assert.equal(endedProof(context, "t3").commandNamed, 1);
  context.history.push(["hc", "ls"]);
  assert.throws(() => endedProof(context, "t3"), (error: Stop) => error.severe && /command log is incomplete/.test(error.reason));
});

test("real terminals that end: a live terminal with another created_ms stops, and a new real terminal is a summary line only", async (t) => {
  const changed = await runRig(t, { changedCreatedMs: "t2" });
  assert.match(changed.outcome.stopped?.reason ?? "", /new identity: real-owner-one/);
  assert.equal(changed.outcome.stopped?.severe, true);
  const late = await runRig(t, { lateReal: true });
  assert.equal(late.outcome.stopped, null, late.outcome.stopped?.reason ?? "");
  assert.match(readFileSync(late.rig.paths.summaryFile, "utf8"), /^late-real: new$/m);
});

test("fix 16: the dry run shows the prompt, the register flags, and the identity calls", () => {
  const paths = buildPaths({ home: "/h", runtimeDir: "/r" });
  const text = dryRunLines(paths, tools).join("\n");
  assert.ok(text.includes(FIRST_PROMPT));
  assert.ok(text.includes('"--scope"'));
  assert.ok(text.includes('"--model"'));
  assert.ok(text.includes("address of each real terminal"));
  assert.ok(text.includes("expected_instance_id"));
});

const LEAK_WORD = "LEAKWORDARGV";

test("malformed hc output with argv text gives a fixed stop reason and no leak", async (t) => {
  for (const broken of [`{"argv": ["claude", "${LEAK_WORD} secret prompt"], "pid": 12`, `not json ${LEAK_WORD}`, `[{"name": "${LEAK_WORD}"`]) {
    assert.throws(() => parseHcJson(broken), (error: Stop) => error instanceof Stop && !error.message.includes(LEAK_WORD));
    assert.throws(() => reduceTerminal(broken), (error: Stop) => !error.reason.includes(LEAK_WORD));
    assert.throws(() => reduceListing(broken), (error: Stop) => !error.reason.includes(LEAK_WORD));
  }
  for (const target of ["get", "run", "ls"]) {
    const rig = makeRig(tempDirectory(t));
    const original = rig.deps.run;
    rig.deps.run = async (argv, options) => {
      const result = await original(argv, options);
      if (argv[0] === "hc" && argv[1] === target && (target !== "get" || argv[2] === "t6")) {
        return { code: 0, stdout: `{"argv": ["claude", "${LEAK_WORD} prompt"], "pid": 1` };
      }
      return result;
    };
    const outcome = await execute(rig.deps);
    assert.ok(outcome.stopped, target);
    const shown = [outcome.stopped?.reason ?? "", ...rig.printed, outcome.summary, ...outcome.problems];
    for (const text of shown) assert.equal(text.includes(LEAK_WORD), false, `${target}: ${text}`);
    for (const file of filesUnder(rig.home)) assert.equal(readFileSync(file, "latin1").includes(LEAK_WORD), false, file);
  }
});

test("an unknown error prints only its type, and a failed hc get is read once per poll", async (t) => {
  assert.equal(describeFailure(new SyntaxError(`Unexpected token ${LEAK_WORD}`)), "error of type SyntaxError");
  assert.equal(describeFailure(new Stop("fixed")), "fixed");
  const rig = makeRig(tempDirectory(t));
  const original = rig.deps.run;
  rig.deps.run = async (argv, options) => {
    if (argv[0] === "hc" && argv[1] === "get" && argv[2] === "t6") return { code: 1, stdout: `${LEAK_WORD} failure text` };
    return original(argv, options);
  };
  const outcome = await execute(rig.deps);
  for (const text of [outcome.stopped?.reason ?? "", ...rig.printed, outcome.summary, ...outcome.problems]) assert.equal(text.includes(LEAK_WORD), false);
  const gets = rig.hcCalls().filter((argv) => argv[1] === "get" && argv[2] === "t6").length;
  assert.ok(gets <= 62, String(gets));
});

test("no source line prints an error message or a raw hc reply except the screen read", () => {
  const source = sourceTexts().find((file) => file.path.endsWith("host-first-run.ts"))?.text ?? "";
  const printing = source.split("\n").filter((line) => line.includes("print(") && line.includes("stdout"));
  assert.equal(printing.length, 1);
  assert.ok(printing[0]?.includes("readArgv"));
  assert.equal(/JSON\.parse\((?!.*parseHcJson)/.test(source.replace(/JSON\.parse\(raw\)/g, "")), false);
});

test("step 3 runs only the extracted guard text and never a script", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null);
  const bash = rig.calls.filter((call) => call.argv[0] === "bash");
  assert.equal(bash.length, 2);
  for (const call of bash) {
    assert.equal(call.argv[1], "-c");
    assert.match(call.argv[2] as string, /^if .*exit 4\nfi$|^if [\s\S]*exit 4\n\s*fi$/);
    assert.equal(call.options?.env?.HOME, rig.home);
  }
  assert.equal(bash[1]?.options?.env?.WHERE, "sandbox");
  assert.equal(bash[0]?.options?.env?.WHERE, undefined);
  for (const call of rig.calls.filter((entry) => entry.argv[0] !== "bash")) assert.equal(call.argv.some((word) => /setup\.sh|v0-eval\.sh/.test(word)), false);
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /on the host, the guard was read, and its extracted condition was run; the scripts did not run/);
  const source = sourceTexts().map((file) => file.text).join("\n");
  assert.equal(/"bash",\s*"(sandbox|tests)/.test(source), false);
});

const realTexts = () => ({
  setup: readFileSync(fileURLToPath(new URL("../../sandbox/setup.sh", import.meta.url)), "utf8"),
  evaluation: readFileSync(fileURLToPath(new URL("../../tests/integration/v0-eval.sh", import.meta.url)), "utf8"),
});

test("the real guard files pass the reader, and the extracted conditions exit 4 on a host-like env", () => {
  const texts = realTexts();
  const reading = readGuards(texts.setup, texts.evaluation);
  assert.deepEqual(reading.problems, []);
  for (const condition of [reading.setupCondition as string, reading.evalCondition as string]) {
    const result = spawnSync("bash", ["-c", condition], { env: { PATH: process.env.PATH ?? "", ...guardRunEnv("/home/somebody", condition) }, stdio: "ignore" });
    assert.equal(result.status, 4);
  }
});

test("guard reader: a command before the guard in setup fails", () => {
  const texts = realTexts();
  assert.deepEqual(readSetupGuard(texts.setup).problems, []);
  const planted = texts.setup.replace("set -eu\n", "set -eu\ntouch /tmp/planted\n");
  assert.match(readSetupGuard(planted).problems.join(), /not the guard if/);
  assert.match(readSetupGuard(texts.setup.replace("set -eu", "set -e")).problems.join(), /not set -eu/);
  assert.match(readSetupGuard(texts.setup.replace("set -eu\n", "cd /\nset -eu\n")).problems.join(), /not set -eu/);
});

test("guard reader: a changed condition fails, by shape or when it runs", () => {
  const texts = realTexts();
  const noName = texts.setup.replace("[ ! -e /run/.containerenv ] || ", "");
  assert.match(readSetupGuard(noName).problems.join(), /does not name/);
  const noHome = texts.setup.replace("/home/agent ]", "/home/other ]");
  assert.match(readSetupGuard(noHome).problems.join(), /does not name \/home\/agent/);
  const noExit = texts.setup.replace("exit 4", "exit 0");
  assert.match(readSetupGuard(noExit).problems.join(), /exit 4/);
  const falseCondition = readSetupGuard(texts.setup.replace("[ ! -e /run/.containerenv ] || [ \"$HOME\" != /home/agent ]", "[ ! -e /run/.containerenv ] && [ \"$HOME\" = /home/agent ]"));
  assert.deepEqual(falseCondition.problems, []);
  const result = spawnSync("bash", ["-c", falseCondition.condition as string], { env: { PATH: process.env.PATH ?? "", HOME: "/home/somebody" }, stdio: "ignore" });
  assert.notEqual(result.status, 4);
  const substitution = texts.setup.replace("exit 4", "exit 4\n  $(touch /tmp/x)");
  assert.notDeepEqual(readSetupGuard(substitution).problems, []);
});

test("guard reader: the eval file with an acting command before the guard, or a changed shape, fails", () => {
  const texts = realTexts();
  const before = texts.evaluation.replace('WHERE="${EVAL_WHERE:-host}"', 'WHERE="${EVAL_WHERE:-host}"\ntouch /tmp/planted');
  assert.match(readEvalGuard(before).problems.join(), /line \d+ before the guard/);
  const earlier = texts.evaluation.replace("ARM=\"${1:-}\"", "touch /tmp/planted\nARM=\"${1:-}\"");
  assert.match(readEvalGuard(earlier).problems.join(), /unknown line/);
  const substitution = texts.evaluation.replace("ARM=\"${1:-}\"", "ARM=\"$(id)\"");
  assert.match(readEvalGuard(substitution).problems.join(), /command substitution/);
  const branch = texts.evaluation.replace("*) echo \"Usage", "*) rm -rf x; echo \"Usage");
  assert.match(readEvalGuard(branch).problems.join(), /unknown statement/);
  assert.match(readEvalGuard(texts.evaluation.replace("exit 4", "exit 9")).problems.join(), /exit 4/);
  assert.match(readEvalGuard(texts.evaluation.replace("/home/agent", "/home/x")).problems.join(), /does not name/);
});

test("guard reader: a bypass line outside the sandbox branch fails", () => {
  const texts = realTexts();
  assert.deepEqual(readEvalGuard(texts.evaluation).problems, []);
  const outside = `${texts.evaluation}\nstart_other() { H run x -- claude ${BYPASS_FLAG}; }\n`;
  assert.match(readEvalGuard(outside).problems.join(), /bypass outside the sandbox branch/);
  const inElse = texts.evaluation.replace("  if [ \"$WHERE\" = sandbox ]; then\n    H run", "  if [ \"$WHERE\" != sandbox ]; then\n    true\n  else\n    H run").replace(/\n    return\n  fi\n/, "\n    return\n  fi\n  fi\n");
  assert.notDeepEqual(readEvalGuard(inElse).problems, []);
  const beforeGuard = texts.evaluation.replace("WHERE=\"${EVAL_WHERE:-host}\"", `ARGV_X=${BYPASS_FLAG}\nWHERE="\${EVAL_WHERE:-host}"`);
  assert.notDeepEqual(readEvalGuard(beforeGuard).problems, []);
  const token = texts.evaluation.replace("WHERE=\"${EVAL_WHERE:-host}\"", 'CLAUDE_TOKENS=on\nWHERE="${EVAL_WHERE:-host}"');
  assert.notDeepEqual(readEvalGuard(token).problems, []);
  const noTokenGuard = texts.evaluation.replace("EVAL_CLAUDE_TOKENS=1 needs", "TOKENS=1 needs").replace(/if \[ "\$CLAUDE_TOKENS" = on \] && \{ \[ "\$WHERE" != sandbox \][^\n]*\n/, "if false; then\n");
  assert.match(readEvalGuard(noTokenGuard).problems.join(), /token settings have no guard/);
});

const HOST_HOME = "/home/somebody";
const hostEnv = { XDG_RUNTIME_DIR: "/run/user/1000", HOME: HOST_HOME };

test("host env: the paths are exactly the default ones, and no other variable changes them", () => {
  const plain = resolveEnvironment(hostEnv, HOST_HOME, false);
  assert.ok("paths" in plain);
  const defaults = buildPaths({ home: HOST_HOME, runtimeDir: "/run/user/1000" });
  assert.deepEqual((plain as { paths: Paths }).paths, defaults);
  assert.equal(defaults.coreSocket, "/run/user/1000/herdr-core/default.sock");
  assert.deepEqual(defaults.hcEnv, {});
  const noisy = resolveEnvironment({ ...hostEnv, XDG_CONFIG_HOME: "/x", HOST_FIRST_RUN_GO: "g", SESSION: "other", HC_TERMINAL_ID: "t1", PATH: "/p" }, HOST_HOME, false);
  assert.deepEqual((noisy as { paths: Paths }).paths, defaults);
});

test("host env: the rehearsal input, the parent, HC_SESSION, and HC_SOCKET are refused", () => {
  for (const extra of [{ HOST_FIRST_RUN_REHEARSAL: "1" }, { HOST_FIRST_RUN_PARENT: "/tmp/x" }, { HOST_FIRST_RUN_REHEARSAL: "1", HC_SESSION: "hfr-rehearsal", XDG_STATE_HOME: "/s", XDG_CONFIG_HOME: "/c" }]) {
    assert.ok("refusal" in resolveEnvironment({ ...hostEnv, ...extra }, HOST_HOME, false), JSON.stringify(extra));
  }
  for (const extra of [{ HC_SESSION: "socket-demo" }, { HC_SESSION: "" }, { HC_SOCKET: "/tmp/other.sock" }, { HC_SESSION: "default" }]) {
    assert.ok("refusal" in resolveEnvironment({ ...hostEnv, ...extra }, HOST_HOME, false), JSON.stringify(extra));
  }
});

test("only an exact 1 is the rehearsal input", () => {
  for (const value of ["true", "0", "", "11", " 1", "yes"]) {
    const result = resolveEnvironment({ ...hostEnv, HOST_FIRST_RUN_REHEARSAL: value }, HOST_HOME, false);
    assert.equal("paths" in result && result.rehearsal, false, value);
  }
});

test("main refuses with exit 2 on a host-like env, for the rehearsal input, the parent, and HC_SESSION", async () => {
  for (const extra of [{ HOST_FIRST_RUN_REHEARSAL: "1" }, { HOST_FIRST_RUN_PARENT: "/tmp/x" }, { HC_SESSION: "socket-demo" }]) {
    for (const args of [[], ["--run"]]) {
      assert.equal(await main(args, { ...hostEnv, ...extra }, false), 2, JSON.stringify([extra, args]));
    }
  }
});

test("the container rule needs the file and HOME together", () => {
  assert.equal(insideContainer({ HOME: "/home/somebody" }), false);
});

const containerEnv = {
  HOME: "/home/agent",
  HOST_FIRST_RUN_REHEARSAL: "1",
  HC_SESSION: "hfr-rehearsal",
  XDG_RUNTIME_DIR: "/tmp/hfr-run",
  XDG_STATE_HOME: "/tmp/hfr-state",
  XDG_CONFIG_HOME: "/tmp/hfr-config",
  HOST_FIRST_RUN_PARENT: "/home/agent/Work2",
};

test("rehearsal env: the session rule gives the core socket, and a wrong session or HC_SOCKET is refused", () => {
  const result = resolveEnvironment(containerEnv, "/home/agent", true);
  assert.ok("paths" in result && result.rehearsal);
  const paths = (result as { paths: Paths }).paths;
  assert.equal(paths.coreSocket, "/tmp/hfr-run/herdr-core/hfr-rehearsal.sock");
  assert.equal(paths.testFolder, "/home/agent/Work2/hfr-empty");
  assert.equal(paths.hcEnv.HC_SESSION, "hfr-rehearsal");
  for (const extra of [{ HC_SESSION: "socket-demo" }, { HC_SESSION: "default" }, { HC_SOCKET: "/tmp/x.sock" }, { XDG_CONFIG_HOME: "" }]) {
    assert.ok("refusal" in resolveEnvironment({ ...containerEnv, ...extra }, "/home/agent", true), JSON.stringify(extra));
  }
  const withoutRehearsal = resolveEnvironment({ HOME: "/home/agent", XDG_RUNTIME_DIR: "/tmp/hfr-run", HOST_FIRST_RUN_PARENT: "/home/agent/Work2" }, "/home/agent", true);
  assert.deepEqual((withoutRehearsal as { paths: Paths }).paths, buildPaths({ home: "/home/agent", runtimeDir: "/tmp/hfr-run" }));
});

test("rehearsal run: no ss, ps, git, or guard condition run; the commit is the given value; skipped checks are listed", async (t) => {
  const { rig, outcome } = await runRig(t, { rehearsal: true });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.deepEqual(outcome.problems, []);
  for (const command of ["ss", "ps", "bash"]) assert.equal(rig.calls.some((call) => call.argv[0] === command), false, command);
  assert.deepEqual(
    rig.calls.filter((call) => call.argv[0] === "git").map((call) => call.argv[1]),
    ["--version", "-C"],
  );
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, new RegExp(`commit: ${COMMIT}`));
  assert.match(summary, /the guards were read; the extracted conditions were not run/);
  assert.match(summary, /## Checks not run in rehearsal/);
  assert.match(summary, /listener checks with ss and ps/);
  assert.match(summary, /ss -xl core socket/);
  assert.match(summary, /core inode check before each step and each poll/);
  assert.match(summary, /git status and top-level check/);
  assert.equal(summary.includes("## Checkout"), false);
  assert.equal(summary.includes("transcript"), false);
  assertCleaned(rig);
  assert.ok(existsSync(rig.paths.coreSocket));
});

test("rehearsal run: the core socket file must exist, and the session env reaches the controller, the recorder, and the agents", async (t) => {
  const rig = makeRig(tempDirectory(t), { rehearsal: true });
  rmSync(rig.paths.coreSocket);
  const missing = await execute(rig.deps);
  assert.match(missing.stopped?.reason ?? "", /core socket file does not exist/);
  const second = await runRig(t, { rehearsal: true });
  const runs = verbs(second.rig, "run");
  const controller = runs[0]?.[runs[0].length - 1] as string;
  assert.match(controller, /HC_SESSION='hfr-rehearsal'/);
  assert.match(controller, /hfr-rehearsal/);
  const recorder = JSON.parse(second.rig.deps.paths.hcEnv.HC_SESSION === "hfr-rehearsal" ? recorderConnectJson(second.rig.paths, second.rig.deps.tools) : "[]") as string[];
  assert.ok(recorder.includes("HC_SESSION=hfr-rehearsal"));
  const orch = runs.find((argv) => argv.includes("hfr-orch")) as string[];
  assert.ok(orch.includes("HC_SESSION=hfr-rehearsal"));
  assert.ok(orch.indexOf("HC_SESSION=hfr-rehearsal") > orch.indexOf("-u"));
  const host = await runRig(t);
  assert.equal(verbs(host.rig, "run").some((argv) => argv.some((word) => word.includes("HC_SESSION"))), false);
});

test("real ss output shapes, with fake paths, are read", () => {
  const unix = [
    "Netid State  Recv-Q Send-Q                                  Local Address:Port   Peer Address:Port Process",
    "u_dgr UNCONN 0      0                                                   * 28931             * 0",
    "u_str LISTEN 0      4096                                  /run/fake/system.sock 13254             * 0",
    "u_str LISTEN 0      4096                  /run/user/1000/herdr-core/test.sock 137937173            * 0",
    'u_str LISTEN 0      4096                 /run/user/1000/socket/fake.sock 555 * 0 users:(("fakeprog",pid=321,fd=19))',
  ].join("\n");
  assert.deepEqual(findCoreSocket(unix, "/run/user/1000/herdr-core/test.sock"), { path: "/run/user/1000/herdr-core/test.sock", inode: "137937173" });
  assert.equal(findCoreSocket(unix, "/run/user/1000/herdr-core/missing.sock"), undefined);
  assert.deepEqual(treeUnixListeners(unix, new Set([321])), [{ path: "/run/user/1000/socket/fake.sock", inode: "555" }]);
  const internet = [
    "Netid State  Recv-Q Send-Q   Local Address:Port  Peer Address:PortProcess",
    "udp   UNCONN 0      0              0.0.0.0:41641      0.0.0.0:*",
    'tcp   LISTEN 0      4096         127.0.0.1:8080       0.0.0.0:*    users:(("fakeprog",pid=321,fd=21))',
    'udp   UNCONN 0      0            127.0.0.1:5353       0.0.0.0:*    users:(("fakeprog",pid=321,fd=22))',
    'tcp   LISTEN 0      4096         127.0.0.1:9090       0.0.0.0:*    users:(("other",pid=999,fd=3))',
  ].join("\n");
  assert.equal(treeInternetListeners(internet, new Set([321])).length, 2);
  assert.equal(treeInternetListeners(internet, new Set([1000])).length, 0);
});

test("the target command carries the state folder in a rehearsal and nothing extra on the host", () => {
  const host = targetCommandForUser(tools, buildPaths({ home: "/h", runtimeDir: "/r" }));
  assert.equal(host.includes("XDG_STATE_HOME"), false);
  const rehearsal = buildPaths({ home: "/h", runtimeDir: "/r", rehearsal: { session: "hfr-rehearsal", runtimeDir: "/r", stateHome: "/s", configHome: "/c" } });
  assert.match(targetCommandForUser(tools, rehearsal), /^\(umask 077; env XDG_STATE_HOME=\/s \S+ \S+ target add hfr-worker --session host-first-run\)$/);
});

const DRIVER = fileURLToPath(new URL("./host-first-run-rehearsal.sh", import.meta.url));

test("the rehearsal driver has valid syntax, refuses outside the container, and holds no token, bypass, or script run", (t) => {
  assert.equal(spawnSync("bash", ["-n", DRIVER]).status, 0);
  const refused = spawnSync("bash", [DRIVER], { env: { PATH: process.env.PATH ?? "", HOME: tempDirectory(t) }, encoding: "utf8" });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /needs the sandbox container/);
  const text = readFileSync(DRIVER, "utf8");
  assert.deepEqual(forbiddenSourceLines(text), []);
  assert.equal(/set -x|TOKEN|secrets|setup\.sh|v0-eval/.test(text), false);
  assert.equal(/^\s*#(?!!)/m.test(text), false);
  assert.ok(text.indexOf("/run/.containerenv") < text.indexOf("hc "));
});

test("fix 1: the real hc run reply has no created_ms, so the script reads it from hc get at once", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const hc = rig.hcCalls();
  for (const [id, name] of [["t4", "hfr-controller"], ["t5", "hfr-decoy"], ["t6", "hfr-orch"], ["t7", "hfr-worker"]]) {
    const run = hc.findIndex((argv) => argv[1] === "run" && argv[argv.indexOf("--name") + 1] === name);
    assert.deepEqual(hc[run + 1], ["hc", "get", id, "--json"]);
  }
});

test("fix 2: an unusable run reply still leaves no terminal behind, when the parent is the own terminal", async (t) => {
  const { rig, outcome } = await runRig(t, { badRunReplyFor: "hfr-orch" });
  assert.match(outcome.stopped?.reason ?? "", /could not be used; the terminal was added to the started list/);
  assert.equal(outcome.stopped?.severe, true);
  assert.ok(verbs(rig, "kill").some((argv) => argv[2] === "t6"));
  assert.ok(verbs(rig, "rm").some((argv) => argv[2] === "t6"));
  assertCleaned(rig);
  const text = [outcome.stopped?.reason ?? "", ...rig.printed, outcome.summary, ...outcome.problems].join("\n");
  assert.equal(text.includes("ARGVMARKER"), false);
});

test("fix 2: a terminal with that name and another parent is not added and not touched", async (t) => {
  const { rig, outcome } = await runRig(t, { badRunReplyFor: "hfr-controller", runParent: "t2" });
  assert.match(outcome.stopped?.reason ?? "", /another parent/);
  assert.ok(outcome.problems.some((problem) => /another parent/.test(problem)));
  assert.equal(verbs(rig, "kill").length, 0);
  assert.equal(verbs(rig, "rm").length, 0);
});

test("fix 3: hc ls rows with parent, reason, and signal are read, and none of them is kept", () => {
  const row = { ...lsRow, parent: "t1", reason: "exited", signal: 15, state: "finished", status: null };
  const [record] = reduceListing(JSON.stringify([row]));
  assert.deepEqual(Object.keys(record as object).sort(), ["address", "created_ms", "name", "pid", "state", "status", "turn"]);
  assert.equal(record?.status, null);
});

test("fix 3: a finished hfr row blocks step 1, and cleanup removes a terminal that is already finished", async (t) => {
  const blocked = makeRig(tempDirectory(t), { existingHfr: true });
  const finished = blocked.terminals.get("t4") as Record<string, unknown>;
  finished.state = "finished";
  const stop = await execute(blocked.deps);
  assert.match(stop.stopped?.reason ?? "", /hfr-/);
  const { rig, outcome } = await runRig(t, { finishedEarly: true });
  assert.equal(outcome.stopped?.reason, "hfr-controller finished at once with exit code 3.");
  assert.equal(outcome.stopped?.severe, true);
  assert.equal(verbs(rig, "run").length, 1);
  assert.ok(verbs(rig, "rm").some((argv) => argv[2] === "t4"));
  assert.equal(verbs(rig, "kill").length, 0);
  assertCleaned(rig);
});

test("fix 4: hc get output in the real key set, with a null status, is read", () => {
  const real = {
    address: "t4", argv: ["sleep", "1"], cols: 80, created_ms: 12, cwd: "/work", die_with_parent: false, exit_code: null, finished_ms: null,
    identity: "", keep: false, labels: {}, name: "shape-probe", notify: false, parent: "t1", pid: 99, reason: null, reported: false, rm: false,
    rows: 24, screen: "", signal: null, state: "live", status: null, status_ms: null, template: null, title: "", turn: 0,
  };
  assert.deepEqual(reduceTerminal(JSON.stringify(real)), { name: "shape-probe", address: "t4", state: "live", status: null, turn: 0, pid: 99, created_ms: 12 });
  assert.deepEqual(readNamed(JSON.stringify(real)), { address: "t4", name: "shape-probe", parent: "t1", created_ms: 12, state: "live", exit_code: null });
  assert.equal(readNamed("{broken ARGVMARKER"), null);
});

test("fix 5: the driver removes rehearsal-own and every hfr terminal after a case, also after a failed case", () => {
  const text = readFileSync(DRIVER, "utf8");
  assert.match(text, /rehearsal-own/);
  assert.match(text, /startsWith\("hfr-"\)/);
  assert.match(text, /reset_between_cases "\$parent"\n  mkdir -p/);
  assert.equal(text.includes("remove_own_terminal"), false);
  const timeout = text.slice(text.indexOf("if ! wait_for_finish"), text.indexOf("remove_terminal() {") > 0 ? text.indexOf("CASE_CODE") : undefined);
  assert.match(timeout, /reset_between_cases "\$parent"/);
});

function failRegister(rig: Rig, failures: number, stderr: string): { count: () => number } {
  const original = rig.deps.run;
  let failed = 0;
  let registers = 0;
  rig.deps.run = async (argv, options) => {
    if (argv[2] === "register" && argv[argv.indexOf("--name") + 1] === "hfr-orch") {
      registers += 1;
      if (failed < failures) {
        failed += 1;
        return { code: 1, stdout: "", stderr };
      }
    }
    return original(argv, options);
  };
  return { count: () => registers };
}

test("a failed register puts the first line of the CLI stderr, cut to 300 characters, in the stop reason", async (t) => {
  const rig = makeRig(tempDirectory(t));
  failRegister(rig, 99, `\n  Owner x is not registered. ${"y".repeat(400)}\nsecond line that must not show`);
  const outcome = await execute(rig.deps);
  const reason = outcome.stopped?.reason ?? "";
  assert.match(reason, /^Register of hfr-orch failed: Owner x is not registered\. y+$/);
  assert.equal(reason.includes("second line"), false);
  assert.ok(reason.length <= "Register of hfr-orch failed: ".length + 300);
  assertCleaned(rig);
});

test("a failed MCP config command puts the CLI stderr line in the stop reason", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const original = rig.deps.run;
  rig.deps.run = async (argv, options) => (argv[2] === "config" ? { code: 1, stdout: "", stderr: "Use: socket config claude|pi\nmore" } : original(argv, options));
  const outcome = await execute(rig.deps);
  assert.equal(outcome.stopped?.reason, "The MCP config command failed: Use: socket config claude|pi");
});

test("the stderr of an hc command never reaches the stop reason or the output", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const original = rig.deps.run;
  rig.deps.run = async (argv, options) =>
    argv[0] === "hc" && argv[1] === "run" && argv.includes("hfr-orch") ? { code: 1, stdout: "", stderr: `${LEAK_WORD} argv text from hc` } : original(argv, options);
  const outcome = await execute(rig.deps);
  assert.match(outcome.stopped?.reason ?? "", /hc run for hfr-orch/);
  for (const text of [outcome.stopped?.reason ?? "", ...rig.printed, outcome.summary, ...outcome.problems]) assert.equal(text.includes(LEAK_WORD), false);
});

test("a locked journal stops the run with the real error, after one attempt", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const probe = failRegister(rig, 99, "Error: database is locked");
  const outcome = await execute(rig.deps);
  assert.equal(probe.count(), 1);
  assert.equal(outcome.stopped?.reason, "Register of hfr-orch failed: Error: database is locked");
  assertCleaned(rig);
});

test("register is not tried again on another error", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const probe = failRegister(rig, 99, "Error: The terminal t6 was not found.");
  await execute(rig.deps);
  assert.equal(probe.count(), 1);
});

test("the first stderr line is cut and a blank stderr gives a plain message", () => {
  assert.equal(firstStderrLine("\n\n  a b  \nc"), "a b");
  assert.equal(firstStderrLine("z".repeat(500)).length, 300);
  assert.equal(firstStderrLine(undefined), "");
});

function envProblems(argv: string[]): string[] {
  const problems: string[] = [];
  argv.forEach((word, index) => {
    if (word !== "env") return;
    let seenAssignment = false;
    for (let position = index + 1; position < argv.length; position += 1) {
      const next = argv[position] as string;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(next)) seenAssignment = true;
      else if (next.startsWith("-")) {
        if (seenAssignment) problems.push(`option ${next} after an assignment`);
        if (next === "-u") position += 1;
      } else break;
    }
  });
  return problems;
}

test("every env argv puts its options before its assignments", async (t) => {
  const hostPaths = buildPaths({ home: "/h", runtimeDir: "/r" });
  const rehearsalPaths = buildPaths({ home: "/h", runtimeDir: "/r", rehearsal: { session: "hfr-rehearsal", runtimeDir: "/r", stateHome: "/s", configHome: "/c" } });
  for (const paths of [hostPaths, rehearsalPaths]) {
    for (const argv of [agentArgv(paths, "hfr-orch", "Read"), orchArgv(paths), workerArgv(paths), JSON.parse(recorderConnectJson(paths, tools)) as string[]]) {
      assert.deepEqual(envProblems(argv), [], argv.join(" "));
    }
  }
  const rehearsalAgent = agentArgv(rehearsalPaths, "hfr-orch", "Read");
  const start = rehearsalAgent.indexOf("env");
  assert.deepEqual(rehearsalAgent.slice(start, start + 3), ["env", "-u", "CLAUDE_CODE_CHILD_SESSION"]);
  assert.ok(rehearsalAgent.indexOf("HC_SESSION=hfr-rehearsal") > start + 2);
  assert.ok(rehearsalAgent.indexOf("HC_SESSION=hfr-rehearsal") < rehearsalAgent.indexOf("claude"));
  assert.deepEqual(envProblems(["env", "A=1", "-u", "X", "claude"]), ["option -u after an assignment"]);
  const { rig } = await runRig(t, { rehearsal: true });
  for (const entry of rig.calls) assert.deepEqual(envProblems(entry.argv), [], entry.argv.join(" "));
  const driver = readFileSync(DRIVER, "utf8");
  assert.equal(/\benv\s+(\S+=\S+\s+)+-/.test(driver.replace(/\\\n/g, " ")), false);
  const source = sourceTexts().map((file) => file.text).join("\n");
  assert.equal(/exec env [^\n]*-u/.test(source), false);
});

test("step 9 checks the result file and the report file of the worker, and the summary says so", async (t) => {
  const { outcome, rig } = await runRig(t);
  assert.equal(outcome.stopped, null);
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /^worker output: checked$/m);
  const withNewline = await runRig(t, { workerOutput: "newline" });
  assert.equal(withNewline.outcome.stopped, null);
});

test("step 9 fails the run when the result file is missing, wrong, or the report is missing, and leaks no marker", async (t) => {
  const cases = [
    ["missing", /result file of the worker does not exist/],
    ["wrong", /does not hold exactly the marker word/],
    ["no-report", /report file of the worker does not exist/],
  ] as const;
  for (const [kind, pattern] of cases) {
    const { outcome, rig } = await runRig(t, { workerOutput: kind });
    assert.match(outcome.stopped?.reason ?? "", pattern, kind);
    assert.equal(outcome.stopped?.severe, true);
    const summary = readFileSync(rig.paths.summaryFile, "utf8");
    assert.equal(/worker output: checked/.test(summary), false, kind);
    for (const text of [outcome.stopped?.reason ?? "", summary, ...rig.printed, ...outcome.problems]) {
      assert.equal(text.includes(MARKER), false, kind);
      assert.equal(text.includes("another word"), false, kind);
    }
    assertCleaned(rig);
  }
});

const afterSend = (rig: Rig): boolean => rig.calls.some((call) => call.argv[0] === "hc" && call.argv[1] === "send");

test("fix 2: the allowed reads are exactly four", () => {
  assert.deepEqual([...READ_METHODS].sort(), ["events.subscribe", "hello", "server.status", "terminal.get"]);
});

test("fix 2: an unparsed entry, a read of a started terminal, and a write without a started ID are violations", () => {
  const started = new StartedList();
  started.add({ id: "t4", name: "hfr-a", created_ms: 1 });
  const entry = (method: string, terminal: string | null) => ({ at: "x", method, terminal });
  assert.equal(foreignWrites([entry("unparsed", null)], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.list", null), entry("machine.list", null), entry("rpc.discover", null)], started).length, 3);
  assert.equal(foreignWrites([entry("terminal.kill", "t4")], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.label", null)], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.label", "hfr-a")], started).length, 1);
  assert.equal(foreignWrites([entry("terminal.label", "t4"), entry("terminal.send", "t4"), entry("hello", null)], started).length, 0);
  assert.deepEqual(parseRecorderLog("justonefield\n"), [{ at: "unknown", method: "unparsed", terminal: null }]);
});

test("fix 2: an unparsed line or a malformed line in the recorder log stops the run", async (t) => {
  for (const line of ["2026-11-03T10:00:02.000Z unparsed", "malformed"]) {
    const { outcome } = await runRig(t, { plantedRecorderLine: line });
    assert.match(outcome.stopped?.reason ?? "", /not an allowed read or a write to a started ID/, line);
    assert.equal(outcome.stopped?.severe, true);
  }
});

test("fix 2: at step 9, no terminal.send voids the proof, and a second send or a send to another terminal stops the run", async (t) => {
  const none = await runRig(t, { workerSends: 0 });
  assert.match(none.outcome.stopped?.reason ?? "", /proof is void/);
  assert.equal(none.outcome.stopped?.severe, true);
  const two = await runRig(t, { workerSends: 2 });
  assert.match(two.outcome.stopped?.reason ?? "", /exactly one terminal\.send/);
  const other = await runRig(t, { workerSends: 0, plantedRecorderLine: "2026-11-03T10:00:02.000Z terminal.send t6" });
  assert.match(other.outcome.stopped?.reason ?? "", /exactly one terminal\.send, to the worker/);
  const good = await runRig(t);
  assert.equal(good.outcome.stopped, null);
});

test("fix 2: socket mcp reaches the controller socket only, so it needs no SOCKET_HC_CONNECT", () => {
  const root = fileURLToPath(new URL("../../src/", import.meta.url));
  const files = [...readdirSync(join(root, "interfaces", "mcp")).map((name) => join(root, "interfaces", "mcp", name)), join(root, "controller", "client.ts")];
  assert.ok(files.length > 3);
  for (const file of files) assert.equal(/adapters\/hc|backend\.ts|SOCKET_HC_CONNECT|hcLinkFactory|spawnHcConnect/.test(readFileSync(file, "utf8")), false, file);
  const main = readFileSync(join(root, "interfaces", "cli", "main.ts"), "utf8");
  const mcp = main.slice(main.indexOf("async function runMcp"), main.indexOf("async function runRegister"));
  assert.match(mcp, /runMcpStdio\(controllerSocketPath/);
  assert.equal(/hcLinkFactory|SOCKET_HC_CONNECT/.test(mcp), false);
});

test("fix 3: a non-zero exit of ps or ss stops the run", async (t) => {
  const failing = (what: string[]) => (argv: string[]) => (what.every((word, index) => argv[index] === word) ? { code: 1, stdout: "" } : undefined);
  for (const [label, argv] of [["ps", ["ps"]], ["ss -ltnup", ["ss", "-ltnup"]], ["ss -xlp", ["ss", "-xlp"]]] as const) {
    const { outcome } = await runRig(t, { override: failing([...argv]) });
    assert.match(outcome.stopped?.reason ?? "", /failed with exit code 1/, label);
    assert.equal(outcome.stopped?.severe, true);
  }
});

test("fix 3: a process table without the controller PID, and a unix list without the controller socket, stop the run", async (t) => {
  const noPid = await runRig(t, { override: (argv) => (argv[0] === "ps" ? { code: 0, stdout: "77 1\n78 77\n" } : undefined) });
  assert.match(noPid.outcome.stopped?.reason ?? "", /does not hold the controller PID/);
  const noSocket = await runRig(t, { override: (argv) => (argv[0] === "ss" && argv[1] === "-xlp" ? { code: 0, stdout: "Netid State Recv-Q Send-Q Local Address:Port Peer Address:PortProcess\n" } : undefined) });
  assert.match(noSocket.outcome.stopped?.reason ?? "", /does not show the controller socket/);
  const otherTree = await runRig(t, {
    override: (argv, rig) =>
      argv[0] === "ss" && argv[1] === "-xlp" ? { code: 0, stdout: `u_str LISTEN 0 512 ${rig.paths.controllerSocket} 200 * 0 users:(("node",pid=77,fd=3))\n` } : undefined,
  });
  assert.match(otherTree.outcome.stopped?.reason ?? "", /does not show the controller socket/);
});

test("fix 3: the real ps and ss formats are read, with fake paths and names", () => {
  const table = parseProcessTable("      1       0\n      2       0\n      3       2\n");
  assert.deepEqual(table, [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 0 }, { pid: 3, ppid: 2 }]);
  assert.equal(holdsProcess(table, 3), true);
  assert.equal(holdsProcess(table, 4), false);
  const unix = [
    "Netid State  Recv-Q Send-Q                                 Local Address:Port    Peer Address:PortProcess",
    "u_dgr UNCONN 0      0                                                  * 28931              * 0   ",
    'u_str LISTEN 0      512         /run/user/1000/fake-dir/1234.sock 2389247            * 0    users:(("fakeprog",pid=1234,fd=9))',
  ].join("\n");
  assert.deepEqual(treeUnixListeners(unix, descendants(table, 3)), []);
  assert.deepEqual(treeUnixListeners(unix, new Set([1234])), [{ path: "/run/user/1000/fake-dir/1234.sock", inode: "2389247" }]);
  const internet = [
    "Netid State  Recv-Q Send-Q          Local Address:Port  Peer Address:PortProcess",
    "udp   UNCONN 0      0                     0.0.0.0:41641      0.0.0.0:*   ",
    'tcp   LISTEN 0      4096                127.0.0.1:8080       0.0.0.0:*    users:(("fakeprog",pid=1234,fd=21))',
  ].join("\n");
  assert.equal(treeInternetListeners(internet, new Set([1234])).length, 1);
});

test("fix 4: a dirty checkout or another top level stops the run before any ss or hc call", async (t) => {
  for (const [options, pattern] of [
    [{ dirtyCheckout: true }, /has changes/],
    [{ topLevel: "/other/place" }, /top level of the checkout is \/other\/place/],
  ] as const) {
    const { rig, outcome } = await runRig(t, options);
    assert.match(outcome.stopped?.reason ?? "", pattern);
    assert.equal(rig.calls.some((call) => call.argv[0] === "ss" || call.argv[0] === "hc"), false);
    assert.equal(existsSync(rig.paths.summaryFile), false);
  }
});

test("fix 4: the summary holds the status and the top level on the host, and the rehearsal lists the check as not run", async (t) => {
  const host = await runRig(t);
  const summary = readFileSync(host.rig.paths.summaryFile, "utf8");
  assert.match(summary, /^git status: clean$/m);
  assert.match(summary, /^top level: \/repo$/m);
  const rehearsal = await runRig(t, { rehearsal: true });
  assert.equal(rehearsal.rig.calls.some((call) => call.argv[1] === "status"), false);
  assert.match(readFileSync(rehearsal.rig.paths.summaryFile, "utf8"), /git status and top-level check \(no \.git in the container\)/);
});

test("fix 5: a locked journal is read again up to 5 times at step 9, then the run stops", async (t) => {
  const recovered = await runRig(t, { lockedReads: 4 });
  assert.equal(recovered.outcome.stopped, null, recovered.outcome.stopped?.reason ?? "");
  assert.equal(recovered.rig.messageReads.count, 5);
  const stuck = await runRig(t, { lockedReads: 99 });
  assert.match(stuck.outcome.stopped?.reason ?? "", /stayed locked in 5 tries/);
  assert.equal(stuck.outcome.stopped?.severe, true);
  assert.equal(stuck.rig.messageReads.count, 5);
});

test("fix 5: a locked database is not read as zero, and a missing journal is a Stop", (t) => {
  const directory = tempDirectory(t);
  const path = join(directory, "locked.db");
  const writer = new DatabaseSync(path);
  writer.exec("CREATE TABLE messages (text TEXT, state TEXT); INSERT INTO messages VALUES ('x', 'queued');");
  writer.exec("BEGIN EXCLUSIVE");
  assert.throws(() => messageCountsIn(path), JournalLocked);
  assert.deepEqual(taskStatesIn(path), []);
  writer.exec("COMMIT");
  writer.close();
  assert.deepEqual(messageCountsIn(path), { withText: 1, leaked: 0 });
  assert.throws(() => messageCountsIn(join(directory, "missing.db")), Stop);
});

test("fix 6: a test folder inside a git work tree stops the run before the controller starts", async (t) => {
  const { rig, outcome } = await runRig(t, { insideGit: true });
  assert.match(outcome.stopped?.reason ?? "", /inside a git work tree/);
  assert.equal(outcome.stopped?.severe, true);
  assert.equal(verbs(rig, "run").length, 0);
  assertCleaned(rig);
  const call = rig.calls.find((entry) => entry.argv[0] === "git" && entry.argv[1] === "-C");
  assert.deepEqual(call?.argv, ["git", "-C", rig.paths.testFolder, "rev-parse", "--is-inside-work-tree"]);
});

test("fix 6: the rehearsal skips the work tree check when git is missing, and lists it", async (t) => {
  const { rig, outcome } = await runRig(t, { rehearsal: true, noGit: true });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.equal(rig.calls.some((call) => call.argv[0] === "git" && call.argv[1] === "-C"), false);
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /test folder outside a git work tree \(no git in the container\)/);
  const inside = await runRig(t, { rehearsal: true, insideGit: true });
  assert.match(inside.outcome.stopped?.reason ?? "", /inside a git work tree/);
});

test("fix 6: a changed core inode, a missing core, or a failed ss stops the run before the next step", async (t) => {
  const at = (count: number, reply: RunResult) => (argv: string[], _rig: Rig, n: number) => (argv[0] === "ss" && argv[1] === "-xl" && n >= count ? reply : undefined);
  const changed = await runRig(t, { override: at(2, { code: 0, stdout: "" }) });
  assert.match(changed.outcome.stopped?.reason ?? "", /core is gone/);
  assert.equal(verbs(changed.rig, "get").length, 0);
  const moved = await runRig(t, {
    override: (argv, rig, n) => (argv[0] === "ss" && argv[1] === "-xl" && n >= 2 ? { code: 0, stdout: `u_str LISTEN 0 4096 ${rig.paths.coreSocket} 999 * 0\n` } : undefined),
  });
  assert.match(moved.outcome.stopped?.reason ?? "", /inode changed/);
  const failed = await runRig(t, { override: at(3, { code: 1, stdout: "" }) });
  assert.match(failed.outcome.stopped?.reason ?? "", /ss failed with exit code 1/);
  assert.equal(failed.outcome.stopped?.severe, true);
});

test("fix 6: the core inode is checked in each poll of the run step", async (t) => {
  const { rig, outcome } = await runRig(t, {
    taskStates: ["running"],
    override: (argv, current) => (afterSend(current) && argv[0] === "ss" && argv[1] === "-xl" ? { code: 0, stdout: `u_str LISTEN 0 4096 ${current.paths.coreSocket} 999 * 0\n` } : undefined),
  });
  assert.match(outcome.stopped?.reason ?? "", /inode changed/);
  assert.equal(verbs(rig, "send").length, 1);
});

test("fix 6: a blocked or finished agent in a poll of the run step stops the run without a screen read", async (t) => {
  for (const [change, pattern] of [
    [{ status: { state: "blocked" } }, /hfr-worker is blocked during the run/],
    [{ state: "finished" }, /hfr-worker finished during the run/],
  ] as const) {
    const rig = makeRig(tempDirectory(t), { taskStates: ["running"] });
    const original = rig.deps.run;
    rig.deps.run = async (argv, options) => {
      const result = await original(argv, options);
      if (afterSend(rig) && argv[0] === "hc" && argv[1] === "get" && argv[2] === "t7") return { code: 0, stdout: JSON.stringify({ ...JSON.parse(result.stdout), ...change }) };
      return result;
    };
    const outcome = await execute(rig.deps);
    assert.match(outcome.stopped?.reason ?? "", pattern);
    assert.equal(verbs(rig, "read").length, 0);
    const orch = rig.hcCalls().filter((argv) => argv[1] === "get" && argv[2] === "t6");
    assert.ok(orch.length >= 2);
  }
});

test("fix 6: the first poll of the run step reads both agents by started ID", async (t) => {
  const { rig } = await runRig(t);
  const hc = rig.hcCalls();
  const send = hc.findIndex((argv) => argv[1] === "send");
  const after = hc.slice(send + 1).filter((argv) => argv[1] === "get");
  assert.ok(after.some((argv) => argv[2] === "t6"));
  assert.ok(after.some((argv) => argv[2] === "t7"));
});

test("fixes 6 and 8: the summary names the skipped compare and holds the two fixed limit lines", async (t) => {
  const { rig } = await runRig(t);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, /^\.mcpServers and hooks are not checked\.$/m);
  assert.match(summary, /^Agents keep Read and Write under the user's settings; no check covers a write outside the test folder\.$/m);
  assert.match(summary, /^Each Claude session opens its own loopback listener; H5 counts only the controller tree\.$/m);
});

test("fix 7: on the host, the own terminal must have the configured name; the rehearsal keeps the name check only", async (t) => {
  const host = await runRig(t, { ownName: "some-other-name" });
  assert.match(host.outcome.stopped?.reason ?? "", /not named socket-owner/);
  assert.equal(verbs(host.rig, "run").length, 0);
  const rehearsal = await runRig(t, { rehearsal: true, ownName: "rehearsal-own" });
  assert.equal(rehearsal.outcome.stopped, null, rehearsal.outcome.stopped?.reason ?? "");
  const configured = await runRig(t, { ownName: "my-owner", ownNameSetting: "my-owner" });
  assert.equal(configured.outcome.stopped, null, configured.outcome.stopped?.reason ?? "");
  const replaced = await runRig(t, { ownNameSetting: "my-owner" });
  assert.match(replaced.outcome.stopped?.reason ?? "", /not named my-owner/);
});

test("fix 9: the dry run names the new checks", () => {
  const text = dryRunLines(buildPaths({ home: "/h", runtimeDir: "/r" }), tools).join("\n");
  assert.ok(text.includes(JSON.stringify(["git", "status", "--porcelain"])));
  assert.ok(text.includes(JSON.stringify(["git", "rev-parse", "--show-toplevel"])));
  assert.ok(text.includes("--is-inside-work-tree"));
  assert.ok(text.includes("exactly one terminal.send"));
});

type FakeCore = { path: string; received: string[]; server: Server };

const helloResult = (version: string) => ({ generation: 1, version, core: { id: "core-x", name: "fake" }, framed: false, methods: [], features: [] });
const statusResult = (version: string) => ({ core: { id: "core-x", name: "fake" }, version, pid: 1, uptime_ms: 5, live: 0, finished: 0, holders: [{ pid: 7, instance: "inst-a", current: true, terminals: 2 }] });

async function fakeCore(
  t: TestContext,
  reply: (method: string, id: number) => string | undefined,
): Promise<FakeCore> {
  const path = join(tempDirectory(t), "core.sock");
  const received: string[] = [];
  const server = createServer((socket) => {
    let pending = "";
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      pending += chunk.toString("utf8");
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
        const frame = JSON.parse(pending.slice(0, end)) as { id: number; method: string };
        pending = pending.slice(end + 1);
        received.push(frame.method);
        const answer = reply(frame.method, frame.id);
        if (answer !== undefined) socket.write(`${answer}\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => {
    server.close();
  });
  return { path, received, server };
}

const answerFor = (version: string) => (method: string, id: number) =>
  JSON.stringify({ jsonrpc: "2.0", id, result: method === "hello" ? helloResult(version) : statusResult(version) });

test("core version: a planted core socket gives the version, and only hello and server.status are sent", async (t) => {
  const core = await fakeCore(t, answerFor("0.1.17"));
  assert.deepEqual(await readCoreFacts(core.path), { hello: "0.1.17", status: "0.1.17", holders: [{ pid: 7, instance: "inst-a", current: true, terminals: 2 }], corePid: 1, coreId: "core-x" });
  assert.deepEqual(core.received, ["hello", "server.status"]);
});

test("core version: no reply, a bad frame, a reply with the wrong shape, and a missing socket are failures", async (t) => {
  const silent = await fakeCore(t, () => undefined);
  const started = Date.now();
  await assert.rejects(readCoreFacts(silent.path, 300));
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(silent.received, ["hello"]);
  const garbage = await fakeCore(t, () => "this is not json");
  await assert.rejects(readCoreFacts(garbage.path, 300));
  const wrongShape = await fakeCore(t, (_method, id) => JSON.stringify({ jsonrpc: "2.0", id, result: { version: 5 } }));
  await assert.rejects(readCoreFacts(wrongShape.path, 300));
  const failure = await fakeCore(t, (_method, id) => JSON.stringify({ jsonrpc: "2.0", id, error: { code: -1, message: "no" } }));
  await assert.rejects(readCoreFacts(failure.path, 300));
  await assert.rejects(readCoreFacts(join(tempDirectory(t), "missing.sock"), 300));
});

test("core version: the step stops before any file or hc call on another version, a failure, or two different versions", async (t) => {
  for (const options of [
    { coreVersions: { hello: "0.1.18", status: "0.1.18" } },
    { coreVersions: { hello: "0.1.17", status: "0.1.18" } },
    { coreVersionFails: true },
  ] as const) {
    const rig = makeRig(tempDirectory(t), options);
    const before = snapshot(rig);
    const outcome = await execute(rig.deps);
    assert.match(outcome.stopped?.reason ?? "", /core version|two different versions/i);
    assert.deepEqual(snapshot(rig), before);
    assert.equal(rig.hcCalls().length, 0);
    assert.equal(existsSync(rig.paths.summaryFile), false);
  }
});

test("core version: the step runs after ss -xl and before the first hc call, and the summary prints the version", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const order = rig.calls.map((call) => call.argv[0]);
  const version = order.indexOf("core-version");
  assert.ok(order.indexOf("ss") < version);
  assert.ok(version < order.indexOf("hc"));
  assert.equal(rig.calls[version]?.argv[1], rig.paths.coreSocket);
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /^core version: 0\.1\.17$/m);
});

test("core version: the input is needed, in host mode and in the rehearsal, and a bad value is a stop", async (t) => {
  for (const value of ["", "bad value", "x".repeat(40)]) {
    const rig = makeRig(tempDirectory(t), { coreVersionInput: value });
    const outcome = await execute(rig.deps);
    assert.match(outcome.stopped?.reason ?? "", /HOST_FIRST_RUN_CORE_VERSION/);
    assert.equal(rig.hcCalls().length, 0);
  }
  const rehearsal = await runRig(t, { rehearsal: true, coreVersions: { hello: "9", status: "9" } });
  assert.match(rehearsal.outcome.stopped?.reason ?? "", /core version is 9, not 0\.1\.17/);
  const ok = await runRig(t, { rehearsal: true });
  assert.match(readFileSync(ok.rig.paths.summaryFile, "utf8"), /^core version: 0\.1\.17$/m);
  for (const args of [["--run"]]) assert.equal(await main(args, { ...hostEnv, HOST_FIRST_RUN_GO: "g" }, false), 2);
});

test("core version: the dry run, the driver, and the source name the step", () => {
  const text = dryRunLines(buildPaths({ home: "/h", runtimeDir: "/r" }), tools).join("\n");
  assert.ok(text.includes("HOST_FIRST_RUN_CORE_VERSION=<core version>"));
  assert.ok(text.includes("node:net opens the core socket directly"));
  assert.match(readFileSync(DRIVER, "utf8"), /HOST_FIRST_RUN_CORE_VERSION="\$CORE_VERSION"/);
  const core = readFileSync(fileURLToPath(new URL("./host-first-run-core.ts", import.meta.url)), "utf8");
  assert.equal(/spawn|execFile|"hc"/.test(core), false);
});

const holder = (pid: number, instance: string, current: boolean, terminals: number): Holder => ({ pid, instance, current, terminals });

test("holders: the planted server gives holders, and a status reply without holders or with a bad holder fails", async (t) => {
  const missing = await fakeCore(t, (method, id) =>
    JSON.stringify({ jsonrpc: "2.0", id, result: method === "hello" ? helloResult("0.1.17") : (({ holders: _holders, ...rest }) => rest)(statusResult("0.1.17")) }),
  );
  await assert.rejects(readCoreFacts(missing.path, 300));
  const bad = await fakeCore(t, (method, id) =>
    JSON.stringify({ jsonrpc: "2.0", id, result: method === "hello" ? helloResult("0.1.17") : { ...statusResult("0.1.17"), holders: [{ pid: "x" }] } }),
  );
  await assert.rejects(readCoreFacts(bad.path, 300));
});

test("holders: a new current holder after the run passes, and the summary says so", async (t) => {
  const { rig, outcome } = await runRig(t, { holdersByRead: (read) => (read === 1 ? [HOLDER] : [HOLDER, holder(900, "inst-b", true, 1)]) });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.deepEqual(outcome.problems, []);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, /instance=inst-a pid=321 current=true terminals=4/);
  assert.match(summary, /instance=inst-b pid=900 current=true terminals=1/);
  assert.match(summary, /^Build and socket mode are not in the read: unverified\.$/m);
  assert.match(summary, /^The run may have started this holder\. It stays; cleanup does not stop or signal a holder\.$/m);
});

test("holders: a plain run lists before and after and has no started-holder line", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null);
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, /Before:\ninstance=inst-a/);
  assert.match(summary, /After the run, before cleanup:\ninstance=inst-a/);
  assert.match(summary, /At the end of cleanup:\ninstance=inst-a/);
  assert.equal(summary.includes("may have started this holder"), false);
});

test("holders: a lost current holder, a changed pid with the same instance, or a replaced instance stops the run with a severe stop", async (t) => {
  for (const after of [[], [holder(999, "inst-a", true, 4)], [holder(321, "inst-other", true, 4)]]) {
    const { outcome } = await runRig(t, { holdersByRead: (read) => (read === 1 ? [HOLDER] : after) });
    assert.match(outcome.stopped?.reason ?? "", /holder\(s\) of the core changed pid or are gone/);
    assert.equal(outcome.stopped?.severe, true);
  }
});

test("holders: a lost non-current holder passes and goes in the summary, and a flag change alone passes", async (t) => {
  const old = holder(100, "inst-old", false, 2);
  const drained = await runRig(t, { holdersByRead: (read) => (read === 1 ? [HOLDER, old] : [HOLDER]) });
  assert.equal(drained.outcome.stopped, null, drained.outcome.stopped?.reason ?? "");
  assert.deepEqual(drained.outcome.problems, []);
  assert.match(readFileSync(drained.rig.paths.summaryFile, "utf8"), /^A holder with current false is gone and drained by design: instance=inst-old pid=100 current=false terminals=2$/m);
  const flipped = await runRig(t, { holdersByRead: (read) => [holder(321, "inst-a", read === 1, 4)] });
  assert.equal(flipped.outcome.stopped, null, flipped.outcome.stopped?.reason ?? "");
});

test("holders: a change of the terminal count alone passes", async (t) => {
  const { outcome } = await runRig(t, { holdersByRead: (read) => [holder(321, "inst-a", true, read === 1 ? 4 : 0)] });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.deepEqual(outcome.problems, []);
});

async function totalCoreReads(t: TestContext): Promise<number> {
  let count = 0;
  const rig = makeRig(tempDirectory(t));
  const original = rig.deps.readCore;
  rig.deps.readCore = async (path) => {
    count += 1;
    return original(path);
  };
  const outcome = await execute(rig.deps);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  return count;
}

test("holders: a failed read after the run stops the run, and a failed read at the end of cleanup is a problem line", async (t) => {
  const total = await totalCoreReads(t);
  const failing = async (failAt: number) => {
    const rig = makeRig(tempDirectory(t));
    const original = rig.deps.readCore;
    let reads = 0;
    rig.deps.readCore = async (path) => {
      reads += 1;
      if (reads === failAt) throw new Error("gone");
      return original(path);
    };
    return execute(rig.deps);
  };
  const stop = await failing(total - 1);
  assert.match(stop.stopped?.reason ?? "", /holders could not be read/);
  assert.equal(stop.stopped?.severe, true);
  const outcome = await failing(total);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.ok(outcome.problems.some((problem) => /could not be read at the end of cleanup/.test(problem)));
});

test("holders: a holder lost during cleanup is a problem and not a stop, and a stop earlier still reads the end holders", async (t) => {
  const total = await totalCoreReads(t);
  const { outcome } = await runRig(t, { holdersByRead: (read) => (read >= total ? [] : [HOLDER]) });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  assert.ok(outcome.problems.some((problem) => /at the end of cleanup/.test(problem)));
  const early = await runRig(t, { decoyRefused: false });
  assert.ok(early.outcome.stopped);
  assert.match(readFileSync(early.rig.paths.summaryFile, "utf8"), /At the end of cleanup:\ninstance=inst-a/);
});

test("holders: the rehearsal reads holders too", async (t) => {
  const { rig, outcome } = await runRig(t, { rehearsal: true, holdersByRead: (read) => (read === 1 ? [HOLDER] : []) });
  assert.match(outcome.stopped?.reason ?? "", /holder\(s\) of the core changed pid or are gone/);
  assert.match(readFileSync(rig.paths.summaryFile, "utf8"), /## Holders of the core/);
});

test("holders: no source line signals or stops a holder", () => {
  for (const file of sourceTexts()) {
    for (const line of file.text.split("\n")) {
      if (/does not stop or signal|never stops or signals|drained by design/.test(line)) continue;
      if (/kill|signal|SIG[A-Z]+|\.stop\(|server\.stop/i.test(line)) assert.equal(/holder/i.test(line), false, `${file.path}: ${line.trim()}`);
    }
  }
  const text = dryRunLines(buildPaths({ home: "/h", runtimeDir: "/r" }), tools).join("\n");
  assert.ok(text.includes("Cleanup never stops or signals a holder"));
});

test("fifth 1: a real terminal that ends and is not a worker or a test terminal is a severe stop", async (t) => {
  for (const [labels, mode] of [
    [undefined, "gone"],
    [undefined, "finished"],
    [{ role: "orchestrator" }, "gone"],
    [{ role: "office" }, "finished"],
    [{ k: "x" }, "gone"],
  ] as const) {
    const { outcome } = await runRig(t, { endReal: { id: "t2", mode }, labelsFor: labels === undefined ? undefined : { t2: labels } });
    assert.match(outcome.stopped?.reason ?? "", /not a worker or a test terminal ended: real-owner-one/, JSON.stringify([labels, mode]));
    assert.equal(outcome.stopped?.severe, true);
  }
});

test("fifth 1: a worker or a terminal with a test label may end with proof, and only role and test are kept", async (t) => {
  const allowed: Array<Record<string, string>> = [{ role: "worker" }, { test: "1" }, { test: "", note: "SECRETLABEL" }];
  for (const labels of allowed) {
    const { rig, outcome } = await runRig(t, { endReal: { id: "t2", mode: "gone" }, labelsFor: { t2: labels } });
    assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
    const text = [readFileSync(rig.paths.summaryFile, "utf8"), ...rig.printed].join("\n");
    assert.equal(text.includes("SECRETLABEL"), false);
    assert.match(text, /real-owner-one \(t2\) ended during the run/);
  }
  assert.deepEqual(readKeptLabels(JSON.stringify({ labels: { role: "worker", test: "x", other: "y" } })), { role: "worker", test: true });
  assert.deepEqual(readKeptLabels(JSON.stringify({ labels: {} })), { role: null, test: false });
  assert.deepEqual(readKeptLabels(JSON.stringify({})), { role: null, test: false });
});

test("fifth 2: reason, exit_code, and signal of an ended terminal go in its line, with a mark for a signal or a kill", async (t) => {
  const signalled = await runRig(t, { endReal: { id: "t3", mode: "finished" }, endFacts: { reason: "exited", exit_code: null, signal: 15 } });
  assert.equal(signalled.outcome.stopped, null, signalled.outcome.stopped?.reason ?? "");
  assert.match(readFileSync(signalled.rig.paths.summaryFile, "utf8"), /0 of \d+\. FOR security review: Reason: exited; exit_code: none; signal: 15\.$/m);
  const killed = await runRig(t, { endReal: { id: "t3", mode: "finished" }, endFacts: { reason: "killed", exit_code: null, signal: null } });
  assert.match(readFileSync(killed.rig.paths.summaryFile, "utf8"), /FOR security review: Reason: killed; exit_code: none; signal: none\./);
  const plain = await runRig(t, { endReal: { id: "t3", mode: "finished" }, endFacts: { reason: "exited", exit_code: 0, signal: null } });
  const line = readFileSync(plain.rig.paths.summaryFile, "utf8").split("\n").find((entry) => entry.includes("ended during the run")) ?? "";
  assert.match(line, / Reason: exited; exit_code: 0; signal: none\.$/);
  assert.equal(line.includes("FOR security review"), false);
  assert.equal(describeEnd({ reason: null, exit_code: null, signal: null }), "Reason: none; exit_code: none; signal: none.");
});

test("fifth 3: a change of version, pid, or core id between reads stops the run, whatever the logs show", async (t) => {
  for (const change of [{ corePid: 101 }, { coreId: "core-2" }, { status: "0.1.99" }]) {
    for (const from of [2, 3]) {
      const { rig, outcome } = await runRig(t, { coreIdentityByRead: (read) => (read >= from ? change : {}) });
      assert.match(outcome.stopped?.reason ?? "", /core changed during the run/, JSON.stringify([change, from]));
      assert.equal(outcome.stopped?.severe, true);
      assert.equal(verbs(rig, "send").length, 0);
    }
  }
});

test("fifth 3: the core is read at the start of steps 6, 8, and 9, and in each poll when a read is cheap", async (t) => {
  const { rig } = await runRig(t);
  const order = rig.calls.map((call) => (call.argv[0] === "core-version" ? "core" : `${call.argv[0]} ${call.argv[1]}`));
  const send = order.indexOf("hc send");
  assert.ok(order.slice(0, send).filter((entry) => entry === "core").length >= 3);
  assert.ok(order.slice(send).includes("core"));
  const after = await runRig(t, { coreIdentityByRead: (_read, current) => (afterSend(current) ? { corePid: 555 } : {}) });
  assert.match(after.outcome.stopped?.reason ?? "", /core changed during the run/);
});

test("fifth 3: a slow read is made before and after the run step only, and a failed read is a stop", async (t) => {
  const cheap = await runRig(t, { taskStates: ["running"] });
  const slow = await runRig(t, { taskStates: ["running"], readCost: (rig) => { rig.clock.value += 150; } });
  const reads = (rig: Rig) => rig.calls.filter((call) => call.argv[0] === "core-version").length;
  assert.match(cheap.outcome.stopped?.reason ?? "", /10-minute limit/);
  assert.match(slow.outcome.stopped?.reason ?? "", /10-minute limit/);
  assert.ok(reads(cheap.rig) > 50, String(reads(cheap.rig)));
  assert.ok(reads(slow.rig) <= 6, String(reads(slow.rig)));
  const rig = makeRig(tempDirectory(t));
  const original = rig.deps.readCore;
  let count = 0;
  rig.deps.readCore = async (path) => {
    count += 1;
    if (count === 2) throw new Error("gone");
    return original(path);
  };
  const outcome = await execute(rig.deps);
  assert.match(outcome.stopped?.reason ?? "", /core identity could not be read/);
});

test("fifth 4: a start command with Bash in --tools, no Bash in --disallowedTools, another MCP file, or no strict flag is a stop", async (t) => {
  const edit = (change: (argv: string[]) => string[]) => (name: string, argv: string[]) => (name === "hfr-worker" ? change(argv) : argv);
  const at = (argv: string[], flag: string) => argv.indexOf(flag) + 1;
  const cases: Array<[string, (argv: string[]) => string[], RegExp]> = [
    ["bash in tools", (argv) => argv.map((word, index) => (index === at(argv, "--tools") ? "Read,Bash" : word)), /--tools holds Bash/],
    ["no bash disallowed", (argv) => argv.map((word, index) => (index === at(argv, "--disallowedTools") ? "Agent" : word)), /--disallowedTools does not hold Bash/],
    ["other mcp file", (argv) => argv.map((word, index) => (index === at(argv, "--mcp-config") ? "/other/mcp.json" : word)), /--mcp-config is not the file/],
    ["no strict flag", (argv) => argv.filter((word) => word !== "--strict-mcp-config"), /--strict-mcp-config is missing/],
    ["no tools flag", (argv) => argv.filter((word, index) => word !== "--tools" && index !== at(argv, "--tools")), /--tools is missing/],
  ];
  for (const [label, change, pattern] of cases) {
    const { rig, outcome } = await runRig(t, { agentArgv: edit(change) });
    assert.match(outcome.stopped?.reason ?? "", pattern, label);
    assert.equal(outcome.stopped?.severe, true, label);
    assert.equal(verbs(rig, "send").length, 0, label);
  }
});

test("fifth 4: an MCP file with another server or two servers is a stop", async (t) => {
  for (const mcpConfig of ['{"mcpServers":{"other":{}}}', '{"mcpServers":{"socket":{},"extra":{}}}', '{"mcpServers":{}}', '{"nothing":1}']) {
    const { outcome } = await runRig(t, { mcpConfig });
    assert.match(outcome.stopped?.reason ?? "", /exactly one server, named socket/, mcpConfig);
    assert.equal(outcome.stopped?.severe, true);
  }
  assert.deepEqual(mcpServerNames('{"mcpServers":{"socket":{}}}'), ["socket"]);
});

test("fifth 4: the summary has the tool lists and the fixed line, and no other argv text", async (t) => {
  const { rig, outcome } = await runRig(t);
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const summary = readFileSync(rig.paths.summaryFile, "utf8");
  assert.match(summary, /^hfr-orch: --tools Read,ToolSearch; --disallowedTools Bash,SendMessage,ListAgents,Agent$/m);
  assert.match(summary, /^hfr-worker: --tools Read,Write,ToolSearch; --disallowedTools Bash,SendMessage,ListAgents,Agent$/m);
  assert.match(summary, /^Tool lists are checked from the start command, not from inside the running program\.$/m);
  assert.equal(summary.includes(FIRST_PROMPT), false);
  assert.equal(summary.includes("--strict-mcp-config"), false);
  const checked = toolProblems(["claude", "--tools", "Read", "--disallowedTools", "Bash", "--mcp-config", "/m", "--strict-mcp-config"], "/m");
  assert.deepEqual(checked.problems, []);
});

test("fifth 4: the start command of each agent is read with hc get by started ID, right after the start", async (t) => {
  const { rig } = await runRig(t);
  const hc = rig.hcCalls();
  for (const [name, id] of [["hfr-orch", "t6"], ["hfr-worker", "t7"]]) {
    const run = hc.findIndex((argv) => argv[1] === "run" && argv[argv.indexOf("--name") + 1] === name);
    assert.deepEqual(hc[run + 1], ["hc", "get", id, "--json"]);
    assert.deepEqual(hc[run + 2], ["hc", "get", id, "--json"]);
  }
});

test("fifth 5: the log proof counts only after the positive control of step 9 passed", async (t) => {
  const rig = makeRig(tempDirectory(t));
  const context = new Context(rig.deps);
  context.ownsFiles = true;
  context.before = [{ name: "real-worker-two", address: "t3", state: "live", status: null, turn: null, pid: 4003, created_ms: 10 }];
  context.realLabels.set("t3", { role: "worker", test: false });
  rig.terminals.delete("t3");
  await assert.rejects(stepAfter(context), (error: Stop) => error.severe && /positive control of step 9 did not pass/.test(error.reason));
  const voided = await runRig(t, { endReal: { id: "t3", mode: "gone" }, workerSends: 0 });
  assert.match(voided.outcome.stopped?.reason ?? "", /proof is void/);
  assert.equal(readFileSync(voided.rig.paths.summaryFile, "utf8").includes("ended during the run"), false);
});

test("sixth 1: git status and git rev-parse run in the repo root", async (t) => {
  const { rig, outcome } = await runRig(t, {});
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const gitCalls = rig.calls.filter((call) => [["git", "status", "--porcelain"].join(" "), ["git", "rev-parse", "--show-toplevel"].join(" ")].includes(call.argv.join(" ")));
  assert.equal(gitCalls.length, 2);
  for (const call of gitCalls) assert.deepEqual(call.options, { cwd: "/repo" });
});

test("sixth 2: each core read adds one core.read line to the command log, and the counts stay right", async (t) => {
  const { rig, outcome } = await runRig(t, {});
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const reads = rig.calls.filter((call) => call.argv[0] === "core-version").length;
  assert.ok(reads > 1);
  const lines = readFileSync(rig.paths.commandCopy, "utf8").split("\n").filter((line) => line.includes("core.read"));
  assert.equal(lines.length, reads);
  for (const line of lines) assert.equal(line.slice(line.indexOf(" ") + 1), JSON.stringify(["core.read", "hello,server.status"]));
});

test("sixth 2: a missing core.read line makes the command log incomplete, so an ended terminal has no proof", async (t) => {
  const { outcome } = await runRig(t, { endReal: { id: "t3", mode: "gone" }, breakLog: "command-cut" });
  assert.equal(outcome.stopped?.severe, true);
});

test("sixth 2: the ended-terminal proof counts the core.read lines as commands that did not name the terminal", async (t) => {
  const { rig, outcome } = await runRig(t, { endReal: { id: "t3", mode: "gone" } });
  assert.equal(outcome.stopped, null, outcome.stopped?.reason ?? "");
  const reads = rig.calls.filter((call) => call.argv[0] === "core-version").length;
  const history = readFileSync(rig.paths.commandCopy, "utf8").split("\n").filter((line) => line !== "").length;
  assert.ok(history >= reads);
  const total = /command log entries naming it: 0 of (\d+)/.exec(readFileSync(rig.paths.summaryFile, "utf8"));
  assert.ok(Number(total?.[1]) > rig.hcCalls().length - 20);
  assert.ok(Number(total?.[1]) <= history);
});
