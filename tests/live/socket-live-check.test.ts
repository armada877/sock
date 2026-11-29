import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import { connectController } from "../../src/controller/client.ts";
import { startControllerRun } from "../../src/interfaces/cli/controller-run.ts";
import { renderClientConfig } from "../../src/interfaces/cli/config.ts";
import { registerAgent, setTarget } from "../../src/interfaces/cli/register.ts";
import { controllerSocketPath, databasePath } from "../../src/paths.ts";
import { openStore } from "../../src/store/index.ts";
import { makeFakeCore } from "../hc/fake-core.ts";
import { hcConnectArgv } from "./hc-live.ts";
import {
  HAIKU_NAME,
  OWNER_NAME,
  PI_NAME,
  REPORT_NAME,
  SOCKET_SESSION,
  runSocketCheck,
  socketEnv,
  summarize,
  type SocketHost,
} from "./socket-live.ts";
import {
  checkDelivery,
  checkGaps,
  checkOwnerEvents,
  countOwnerLines,
  parseOwnerLines,
  checkStale,
  checkStream,
  measureGaps,
  staleViolations,
  thirdPath,
  type HcEventRecord,
  type OwnerEventRecord,
} from "./socket-checks.ts";
import { readJournal } from "./socket-journal.ts";
import { spawnController } from "./socket-process.ts";

type Fake = ReturnType<typeof makeFakeCore>;

type Rig = {
  host: SocketHost;
  core: Fake;
  order: string[];
  files: Map<string, string>;
  cliCalls: string[][];
  directory: string;
};

const STEP_MS = 10;
const scriptErrors: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function makeRig(options: { script?: (rig: Rig) => () => Promise<void>; overrides?: Partial<SocketHost> } = {}): Rig {
  const core = makeFakeCore();
  const directory = mkdtempSync(join(tmpdir(), "sl-"));
  const env: NodeJS.ProcessEnv = { XDG_RUNTIME_DIR: join(directory, "run"), XDG_STATE_HOME: join(directory, "state"), XDG_CONFIG_HOME: join(directory, "config") };
  const order: string[] = [];
  const files = new Map<string, string>();
  const cliCalls: string[][] = [];
  const controllerLog: string[] = [];
  mkdirSync(join(directory, "work"), { recursive: true });
  const rig = { core, order, files, cliCalls, directory } as Rig;
  const flags: string[] = [];
  const inner = {
    openTransport: () => core.connect(),
    makePrivateDirectory: () => undefined,
    makeDirectory: () => undefined,
    trustDirectory: () => undefined,
    pathExists: (path: string) => path.endsWith("socket-live.sock"),
    sshInPath: () => false,
    coreFoldersOutsideTmp: () => [],
    writeFlag: (path: string) => flags.push(path),
    waitForFlag: async (paths: string[]) => paths[0] ?? null,
    scanToken: () => ({ passed: true }),
    readJson: () => ({ passed: true, gate_reachable: [], agent_reachable: [] }),
    sleep: async () => {
      await pause(STEP_MS);
      try {
        await script();
      } catch (error) {
        scriptErrors.push(error instanceof Error ? error.message : "error");
      }
    },
    workDir: join(directory, "work"),
    piModel: () => "pinned-model",
    async runCli(args: string[]) {
      cliCalls.push(args);
      order.push(`cli:${args[0]}`);
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          session: { type: "string" },
          terminal: { type: "string" },
          name: { type: "string" },
          role: { type: "string" },
          owner: { type: "string" },
          provider: { type: "string" },
          model: { type: "string" },
          scope: { type: "string", multiple: true },
        },
      });
      if (positionals[0] === "config") return { code: 0, stdout: renderClientConfig(positionals[1] as "claude" | "pi", SOCKET_SESSION) };
      const store = openStore(databasePath(SOCKET_SESSION, env));
      try {
        if (positionals[0] === "target") setTarget(store, positionals[2] as string, true);
        else {
          registerAgent(store, { name: values.name as string, role: values.role, terminal: values.terminal as string, coreId: core.id, owner: values.owner, provider: values.provider, model: values.model, scope: values.scope });
        }
      } finally {
        store.close();
      }
      return { code: 0, stdout: "" };
    },
    async startController() {
      order.push("controller");
      const run = await startControllerRun({ session: SOCKET_SESSION, openLink: () => makeHcLink(core.connect()), env, log: (line) => controllerLog.push(line) });
      return { stop: () => run.stop() };
    },
    connectOwner: (terminal: string) => connectController(controllerSocketPath(SOCKET_SESSION, env), { terminal }),
    readJournal: () => readJournal(databasePath(SOCKET_SESSION, env), OWNER_NAME),
    readControllerLog: () => controllerLog.join("\n"),
    writeFile: (path: string, text: string) => {
      files.set(path, text);
      if (path.startsWith(directory)) writeFileSync(path, text);
    },
    copyFile: (_from: string, to: string) => files.set(to, "copy"),
    now: () => Date.now(),
  };
  rig.host = { ...inner, ...options.overrides } as SocketHost;
  const script = options.script === undefined ? async () => undefined : options.script(rig);
  const originalConnect = core.connect.bind(core);
  rig.host.openTransport = () => {
    const transport = originalConnect();
    const write = transport.output.write.bind(transport.output);
    transport.output.write = ((chunk: string) => {
      const message = JSON.parse(String(chunk));
      if (message.method === "terminal.run") order.push(`run:${message.params.name}`);
      return write(chunk);
    }) as typeof transport.output.write;
    return transport;
  };
  return rig;
}

function cleanup(rig: Rig) {
  rmSync(rig.directory, { recursive: true, force: true });
}

const OWNER = "t1";
const HAIKU = "t2";
const PI = "t3";

function scripted(options: { haikuTurns?: number; pi?: boolean } = {}): (rig: Rig) => () => Promise<void> {
  return (rig) => {
    const { core } = rig;
    const env: NodeJS.ProcessEnv = { XDG_RUNTIME_DIR: join(rig.directory, "run"), XDG_STATE_HOME: join(rig.directory, "state") };
    const texts = () => core.sends.map((send) => String(send.text));
    const has = (address: string): boolean => {
      try {
        core.report(address, { state: "idle", app: "claude-code" });
        return true;
      } catch {
        return false;
      }
    };
    let stage = 0;
    let wait = 0;
    const cycle = (address: string, app: string) => {
      core.report(address, { state: "working", app });
      core.report(address, { state: "idle", app });
    };
    const submit = async () => {
      const client = await connectController(controllerSocketPath(SOCKET_SESSION, env), { terminal: HAIKU });
      const journal = readJournal(databasePath(SOCKET_SESSION, env), OWNER_NAME);
      const task = (await import("node:sqlite")).DatabaseSync;
      const db = new task(databasePath(SOCKET_SESSION, env), { readOnly: true });
      const taskId = (db.prepare("SELECT task_id FROM tasks").get() as { task_id: string }).task_id;
      db.close();
      void journal;
      const submitted = await client.call("socket_report_submit", { request_id: "agent-1", task_id: taskId, status: "done", report_path: join(rig.directory, "work", REPORT_NAME), summary: "done", checks: [] });
      if (submitted.status !== "ok") throw new Error(`submit ${submitted.status} ${submitted.error?.code}`);
      client.close();
    };
    return async () => {
      if (stage === 0 && has(HAIKU)) {
        core.report(HAIKU, { state: "working", app: "claude-code" });
        core.report(HAIKU, { state: "idle", app: "claude-code" });
        stage = 1;
      } else if (stage === 1 && texts().some((text) => text.includes("socket_report_submit"))) {
        core.report(HAIKU, { state: "working", app: "claude-code" });
        stage = 2;
      } else if (stage === 2 && (wait += 1) > 5) {
        await submit();
        core.report(HAIKU, { state: "idle", app: "claude-code" });
        stage = 3;
      } else if (stage === 3 && texts().includes("Reply with the word third.")) {
        cycle(HAIKU, "claude-code");
        stage = 4;
      } else if (stage === 4 && options.pi !== false && has(PI)) {
        cycle(PI, "pi");
        stage = 5;
      } else if (stage === 5 && texts().includes("Reply with the word second.")) {
        cycle(PI, "pi");
        stage = 6;
      }
    };
  };
}

test("the flow runs the controller, dispatches, sends while working, and passes checks a to d", async () => {
  const rig = makeRig({ script: scripted() });
  try {
    const report = await runSocketCheck(rig.host);
        assert.deepEqual(report.failures, []);
    assert.equal(report.checks.a_gap?.passed, true);
    assert.equal(report.checks.b_owner_events?.passed, true);
    assert.equal(report.checks.c_stale?.passed, true);
    assert.equal(report.checks.d_delivery?.passed, true);
    assert.deepEqual(report.prompts, { haiku: 3, pi: 2 });
    assert.equal(report.haiku.working_seen, true);
    assert.deepEqual(report.calls.map((call) => call.tool).slice(0, 2), ["socket_task_dispatch", "socket_message_send"]);
    assert.ok(report.calls.every((call) => call.status === "ok" || call.error_code === "queued"), JSON.stringify(report.calls));
    assert.ok(["queued_then_delivered", "delivered", "delivered_uncertain"].includes(report.third_path ?? ""));
    assert.ok(report.owner_event_list.some((event) => event.agent === HAIKU_NAME && event.kind === "agent_status_changed"));
    assert.deepEqual([...new Set(report.owner_event_list.filter((event) => event.kind === "agent_status_changed").map((event) => event.source))].sort(), ["hc event"]);
    assert.ok(report.journal.messages.every((message) => typeof message.turn_at_send === "number"));
    assert.equal(report.owner_events.via_fallback, 0);
    assert.ok(report.owner_events.via_turn >= 2);
    assert.equal(report.owner_events.max_gap_ms, Math.max(...report.owner_events.gaps_ms));
    assert.equal(report.controller_stopped, true);
    assert.equal(report.cleanup.stopped, true);
    assert.deepEqual(report.cleanup.leftover, []);
    assert.equal(report.cleanup.removed.length, 3);
    assert.equal(report.pi.started, true);
    assert.equal(report.pi.app, "pi");
    assert.deepEqual(report.pi.status_words, ["idle", "working", "idle", "working", "idle"]);
    assert.ok(report.pi.final_state !== null);
    const text = summarize(report);
    assert.match(text, /result: pass/);
    assert.match(text, /^methods: added 0, removed 0$/m);
    assert.match(text, /check a_gap: pass/);
    assert.match(text, /owner events: via turn \d+, via fallback 0, max gap \d+/);
  } finally {
    cleanup(rig);
  }
});

test("the controller starts and the owner registers before any agent terminal", async () => {
  const rig = makeRig({ script: scripted() });
  try {
    await runSocketCheck(rig.host);
    const index = (entry: string) => rig.order.indexOf(entry);
    assert.ok(index("run:socket-live-owner") < index("controller"));
    assert.ok(index("controller") < index("cli:register"));
    assert.ok(index("cli:register") < index("run:socket-live-haiku"));
    assert.ok(index("run:socket-live-haiku") < index("run:socket-live-pi"));
    const registers = rig.cliCalls.filter((args) => args[0] === "register");
    assert.equal(registers.length, 3);
    assert.deepEqual(registers[0]?.slice(registers[0].indexOf("--name")), ["--name", OWNER_NAME, "--role", "orchestrator"]);
    for (const args of registers) assert.deepEqual(args.slice(0, 3), ["register", "--session", SOCKET_SESSION]);
    const targets = rig.cliCalls.filter((args) => args[0] === "target").map((args) => args[2]);
    assert.deepEqual(targets, [HAIKU_NAME, PI_NAME]);
  } finally {
    cleanup(rig);
  }
});

test("the agents start with the pinned argv and the check sends at most three Haiku and two pi prompts", async () => {
  const rig = makeRig({ script: scripted() });
  const runs: Array<{ argv: string[]; name: string; cwd: string }> = [];
  const original = rig.host.openTransport;
  rig.host.openTransport = () => {
    const transport = original();
    const write = transport.output.write.bind(transport.output);
    transport.output.write = ((chunk: string) => {
      const message = JSON.parse(String(chunk));
      if (message.method === "terminal.run") runs.push(message.params);
      return write(chunk);
    }) as typeof transport.output.write;
    return transport;
  };
  try {
    const report = await runSocketCheck(rig.host);
    assert.equal(runs.length, 3);
    const [owner, haiku, pi] = runs;
    assert.deepEqual(owner?.argv, ["sleep", "3600"]);
    assert.deepEqual(haiku?.argv.slice(0, 6), ["env", "-u", "CLAUDE_CODE_CHILD_SESSION", "/opt/sandbox-bin/claude", "--model", "claude-haiku-5-5"]);
    assert.ok(haiku?.argv.includes("--strict-mcp-config"));
    assert.equal(haiku?.argv[haiku.argv.indexOf("--mcp-config") + 1], "/tmp/socket-live/claude-mcp.json");
    assert.equal(haiku?.argv.at(-1), "Reply with the word ready and nothing else.");
    assert.equal(haiku?.cwd, join(rig.directory, "work"));
    assert.deepEqual(pi?.argv, ["env", "PI_CODING_AGENT_DIR=/tmp/socket-live/pi-agent", "pi", "--model", "llm/pinned-model", "Reply with the word ready and nothing else."]);
    assert.ok(report.prompts.haiku <= 3 && report.prompts.pi <= 2);
    const mcp = rig.files.get("/tmp/socket-live/claude-mcp.json") ?? "";
    assert.doesNotMatch(mcp, /--backend/);
    assert.equal(rig.files.get(join(rig.directory, "work", REPORT_NAME))?.startsWith("status: done"), true);
    assert.equal(rig.files.get("/tmp/socket-live/pi-agent/models.json"), "copy");
  } finally {
    cleanup(rig);
  }
});

test("a pi that never reports a status is recorded and does not fail the check", async () => {
  const rig = makeRig({ script: scripted({ pi: false }) });
  try {
    const report = await runSocketCheck(rig.host);
    assert.deepEqual(report.failures, []);
    assert.equal(report.pi.started, true);
    assert.deepEqual(report.pi.status_words, []);
    assert.equal(report.pi.app, null);
    assert.equal(report.pi.send_call_status, "pending");
    assert.equal(report.pi.send_delivery_state, "queued");
    assert.equal(report.pi.final_state, "queued");
    assert.match(summarize(report), /pi \(recorded\): started true, app none/);
  } finally {
    cleanup(rig);
  }
});

test("the report and the summary hold no prompt text and no reply text", async () => {
  const rig = makeRig({ script: scripted() });
  try {
    const report = await runSocketCheck(rig.host);
    const everything = `${JSON.stringify(report)}\n${summarize(report)}`;
    for (const fragment of ["Reply with", "ready", "socket_report_submit for this task", "short sentence", "third.", "PI_CODING_AGENT_DIR", "XDG_"]) {
      assert.equal(everything.includes(fragment), false, fragment);
    }
    assert.equal(Object.hasOwn(report.journal.messages[0] ?? {}, "text"), false);
  } finally {
    cleanup(rig);
  }
});

test("cleanup removes every terminal and stops the controller and the core on each path", async () => {
  const cases: Array<[string, Partial<SocketHost>, (report: Awaited<ReturnType<typeof runSocketCheck>>) => void]> = [
    ["egress failure", { waitForFlag: async () => "/tmp/hc-live/egress-failed" }, (report) => {
      assert.equal(report.controller_stopped, false);
      assert.equal(report.cleanup.removed.length, 1);
      assert.ok(report.failures.some((failure) => failure.startsWith("egress")));
    }],
    ["flag timeout", { waitForFlag: async () => null }, (report) => assert.equal(report.cleanup.removed.length, 1)],
    ["a throw", { waitForFlag: async () => { throw new Error("boom"); } }, (report) => {
      assert.ok(report.failures.some((failure) => failure.includes("boom")));
      assert.equal(report.cleanup.removed.length, 1);
    }],
    ["owner connection fails", { connectOwner: async () => { throw new Error("no owner"); } }, (report) => {
      assert.equal(report.controller_stopped, true);
      assert.equal(report.cleanup.removed.length, 1);
    }],
    ["failed security", { sshInPath: () => true }, (report) => {
      assert.equal(report.cleanup.removed.length, 0);
      assert.equal(report.controller_stopped, false);
    }],
  ];
  for (const [name, overrides, verify] of cases) {
    const rig = makeRig({ overrides });
    try {
      const report = await runSocketCheck(rig.host);
      assert.equal(report.cleanup.stopped, true, name);
      assert.deepEqual(report.cleanup.leftover, [], name);
      assert.ok(report.failures.length > 0, name);
      verify(report);
    } finally {
      cleanup(rig);
    }
  }
});

test("a failed token scan or a failed egress result fails the check", async () => {
  const rig = makeRig({ script: scripted(), overrides: { scanToken: () => ({ passed: false }), readJson: () => ({ passed: false }) } });
  try {
    const report = await runSocketCheck(rig.host);
    assert.ok(report.failures.some((failure) => failure.startsWith("token scope")));
    assert.ok(report.failures.some((failure) => failure.startsWith("egress")));
  } finally {
    cleanup(rig);
  }
});

const status = (seq: number, state: string, at: number, agent = "a"): HcEventRecord => ({ seq, type: "status", agent, state, app: null, turn: null, at });
const turn = (seq: number, number: number, at: number, agent = "a"): HcEventRecord => ({ seq, type: "turn", agent, state: null, app: null, turn: number, at });

test("rule a passes when every leave-working status has a turn event under 2000 ms", () => {
  const gaps = measureGaps([status(1, "working", 0), status(2, "idle", 1000), turn(3, 1, 1040), status(4, "working", 2000), status(5, "idle", 3000), turn(6, 2, 4999)], "a");
  assert.deepEqual(gaps.map((gap) => gap.gap_ms), [40, 1999]);
  assert.equal(checkGaps(gaps).passed, true);
  assert.match(checkGaps(gaps).detail, /max gap ms 1999/);
});

test("rule a fails on a gap of 2000 ms, on a status with no turn, and on no leave-working status", () => {
  assert.equal(checkGaps(measureGaps([status(1, "working", 0), status(2, "idle", 10), turn(3, 1, 2010)], "a")).passed, false);
  assert.equal(checkGaps(measureGaps([status(1, "working", 0), status(2, "idle", 10)], "a")).passed, false);
  assert.equal(checkGaps([]).passed, false);
});

test("rule a ignores other agents and a first status that is not a leave", () => {
  const gaps = measureGaps([status(1, "idle", 0), status(2, "working", 5, "b"), status(3, "idle", 6, "b"), turn(4, 1, 7, "b")], "a");
  assert.deepEqual(gaps, []);
});

const ownerEvent = (seq: number, from: string, to: string, turnNumber: number | null, at: number, agent = "a"): OwnerEventRecord => ({
  seq,
  kind: "agent_status_changed",
  agent,
  from,
  to,
  turn: turnNumber,
  source: "hc event",
  at,
});

test("rule b needs one owner event per finished turn and no inferred fallback", () => {
  const gaps = measureGaps([status(1, "working", 0), status(2, "idle", 10), turn(3, 1, 20)], "a");
  const viaTurn = parseOwnerLines("x hc owner event via=turn agent=a turn=1 gap_ms=10");
  const viaFallback = parseOwnerLines("x hc owner event via=fallback agent=a turn=none gap_ms=2000");
  const done = [ownerEvent(1, "idle", "working", null, 0), ownerEvent(2, "working", "idle", 1, 20)];
  assert.equal(checkOwnerEvents(done, "a", gaps, viaTurn).passed, true);
  assert.equal(checkOwnerEvents([ownerEvent(1, "idle", "working", null, 0)], "a", gaps, viaTurn).passed, false);
  assert.equal(checkOwnerEvents([ownerEvent(2, "working", "idle", 1, 20), ownerEvent(3, "working", "idle", 1, 21)], "a", gaps, viaTurn).passed, false);
  assert.equal(checkOwnerEvents(done, "a", gaps, viaFallback).passed, false);
  assert.equal(checkOwnerEvents(done, "a", gaps, []).passed, false);
  assert.deepEqual(countOwnerLines([...viaTurn, ...viaFallback]), { via_turn: 1, via_fallback: 1, gaps_ms: [10, 2000], max_gap_ms: 2000 });
  assert.deepEqual(parseOwnerLines("noise\nhc owner event via=sideways agent=a turn=1 gap_ms=1"), []);
});

test("rule c flags an owner event whose turn is at or below the turn at send of the newest earlier message", () => {
  const sent = [{ messageId: "m1", turnAtSend: 2, sentAt: 100 }, { messageId: "m2", turnAtSend: 4, sentAt: 200 }];
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 3, 300)], "a", sent).passed, false);
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 4, 300)], "a", sent).passed, false);
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 5, 300)], "a", sent).passed, true);
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 2, 150)], "a", sent).passed, false);
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 3, 150)], "a", sent).passed, true);
  assert.equal(checkStale([ownerEvent(1, "working", "idle", 3, 50)], "a", sent).passed, true);
  assert.equal(checkStale([ownerEvent(1, "idle", "working", 1, 300)], "a", sent).passed, true);
  assert.deepEqual(staleViolations([ownerEvent(1, "working", "idle", 1, 300, "other")], "a", sent), []);
});

test("rule d needs the dispatch seen, the task in review, and the third message delivered", () => {
  const messages = (dispatch: string, third: string) => [
    { message_id: "d", agent: "a", route: "dispatch", state: dispatch, error: null, turn_at_send: 1 },
    { message_id: "t", agent: "a", route: "message", state: third, error: null, turn_at_send: 1 },
  ];
  const input = (dispatch: string, task: string, third: string, callState = "queued") => ({
    messages: messages(dispatch, third),
    tasks: [{ task_id: "k", state: task }],
    dispatchTaskId: "k",
    thirdMessageId: "t",
    thirdCallState: callState,
  });
  assert.equal(checkDelivery(input("activity_seen", "review", "activity_seen")).third_path, "queued_then_delivered");
  assert.equal(checkDelivery(input("report_received", "review", "activity_seen", "submitted")).third_path, "delivered");
  assert.equal(checkDelivery(input("activity_seen", "review", "uncertain")).third_path, "delivered_uncertain");
  assert.equal(checkDelivery(input("activity_seen", "review", "uncertain")).passed, true);
  assert.equal(checkDelivery(input("submitted", "review", "activity_seen")).passed, false);
  assert.equal(checkDelivery(input("activity_seen", "running", "activity_seen")).passed, false);
  assert.equal(checkDelivery(input("activity_seen", "review", "queued")).passed, false);
  assert.equal(checkDelivery(input("activity_seen", "review", "rejected")).passed, false);
  assert.equal(thirdPath(null, null), "not_delivered");
});

test("the real controller process starts on the fake connect command and stops on a signal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sl-"));
  try {
    const scenario = join(directory, "scenario.json");
    writeFileSync(scenario, JSON.stringify({}));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_RUNTIME_DIR: join(directory, "run"),
      XDG_STATE_HOME: join(directory, "state"),
      XDG_CONFIG_HOME: join(directory, "config"),
      SOCKET_HC_CONNECT: JSON.stringify([process.execPath, join(import.meta.dirname, "..", "hc", "fake-connect.ts"), scenario]),
    };
    const socketPath = controllerSocketPath("socket-hc-live", env);
    const process_ = await spawnController({
      main: join(import.meta.dirname, "..", "..", "src", "interfaces", "cli", "main.ts"),
      session: "socket-hc-live",
      env,
      socketPath,
      logPath: join(directory, "controller.log"),
    });
    assert.equal(existsSync(socketPath), true);
    await process_.stop();
    assert.equal(readFileSync(join(directory, "controller.log"), "utf8").includes("password"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the environment of the controller and the register calls holds the tmpfs paths and the hc connect command", () => {
  const env = socketEnv();
  assert.equal(env.XDG_RUNTIME_DIR, "/tmp/hc-run");
  assert.equal(env.XDG_STATE_HOME, "/tmp/hc-state");
  assert.equal(env.XDG_CONFIG_HOME, "/tmp/hc-config");
  assert.equal(env.HC_SOCKET, undefined);
  assert.equal(env.HC_SESSION, undefined);
  assert.deepEqual(JSON.parse(env.SOCKET_HC_CONNECT ?? "[]"), hcConnectArgv());
});

test("the check never starts hc and has no shell calls", () => {
  for (const name of ["socket-live.ts", "socket-checks.ts", "socket-journal.ts", "socket-process.ts", "hc-core.ts"]) {
    const source = readFileSync(join(import.meta.dirname, name), "utf8");
    assert.equal(source.includes("execSync"), false, name);
    assert.equal(/spawn(Sync)?\(\s*"hc"/.test(source), false, name);
  }
  assert.equal(readFileSync(join(import.meta.dirname, "socket-live.ts"), "utf8").includes("import.meta.main"), true);
});

const journalEvent = (seq: number, kind: string, at: number, agent = ""): OwnerEventRecord => ({ seq, kind, agent, from: null, to: null, turn: null, source: null, at });

const failedRunRaw = [status(1, "working", 0), status(2, "idle", 10), turn(3, 1, 20), status(4, "working", 100), status(5, "idle", 110), turn(6, 2, 120)];
const failedRunJournal = [journalEvent(1, "connection_lost", 5), journalEvent(2, "report_received", 130, "a")];

test("rule e_stream fails on the data of the failed run: raw gaps, and a journal with report_received and connection_lost only", () => {
  const result = checkStream(failedRunRaw, failedRunJournal, ["a"]);
  assert.equal(result.passed, false);
  assert.match(result.detail, /workers with working in the raw stream and no agent_status_changed in the journal a/);
  assert.match(result.detail, /link NOT RESTORED/);
});

test("rule b also fails on the data of the failed run", () => {
  const gaps = measureGaps(failedRunRaw, "a");
  assert.equal(gaps.length, 2);
  assert.equal(checkOwnerEvents(failedRunJournal, "a", gaps, []).passed, false);
});

test("rule b does not pass on zero finished turns", () => {
  assert.equal(checkOwnerEvents([], "a", [], []).passed, false);
});

test("rule e_stream fails on a silent worker even when the link was restored", () => {
  const journal = [journalEvent(1, "connection_lost", 5), journalEvent(2, "connection_restored", 6)];
  assert.equal(checkStream(failedRunRaw, journal, ["a"]).passed, false);
});

test("rule e_stream fails on a connection_lost with no later connection_restored, even with status events", () => {
  const journal = [ownerEvent(1, "idle", "working", null, 0), journalEvent(2, "connection_restored", 3), journalEvent(3, "connection_lost", 4)];
  assert.equal(checkStream(failedRunRaw, journal, ["a"]).passed, false);
});

test("rule e_stream passes when the journal has status events and a lost link was restored, or when no worker worked", () => {
  const journal = [journalEvent(1, "connection_lost", 5), journalEvent(2, "connection_restored", 6), ownerEvent(3, "idle", "working", null, 7)];
  assert.equal(checkStream(failedRunRaw, journal, ["a"]).passed, true);
  assert.equal(checkStream([status(1, "idle", 0)], [], ["a", "b"]).passed, true);
  assert.equal(checkStream(failedRunRaw, [ownerEvent(1, "idle", "working", null, 0)], ["a", "b"]).passed, true);
});

test("the socket check skips pi without a failure when local models are off", async () => {
  const before = process.env.RUN_LOCAL_MODELS;
  process.env.RUN_LOCAL_MODELS = "off";
  const rig = makeRig({ script: scripted() });
  try {
    const report = await runSocketCheck(rig.host);
    assert.equal(report.local_models, "off");
    assert.deepEqual(report.failures, []);
    assert.equal(report.pi.started, false);
    assert.equal(report.prompts.pi, 0);
    const text = summarize(report);
    assert.match(text, /^local models: off \(SANDBOX_NO_LOCAL_MODELS=1\)\. This run is not a pass for the filter path, pi, or arms B and C\.$/m);
    assert.match(text, /^pi: skipped: local models off$/m);
    assert.match(text, /result: pass/);
  } finally {
    if (before === undefined) delete process.env.RUN_LOCAL_MODELS;
    else process.env.RUN_LOCAL_MODELS = before;
    cleanup(rig);
  }
});
