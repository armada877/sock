import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeFakeCore } from "../hc/fake-core.ts";
import { loadOpenRpc } from "../hc/openrpc.ts";
import { hcMethods } from "../../src/adapters/hc/schemas.ts";
import { assertSession, classifyThird, hcConnectArgv, runCheck, summarize, type Host } from "./hc-live.ts";
import { compareWithPinned, type LiveDocument } from "./schema-diff.ts";

function makeHost(overrides: Partial<Host> = {}, core = makeFakeCore()): { host: Host; core: ReturnType<typeof makeFakeCore>; flags: string[]; directories: string[] } {
  const flags: string[] = [];
  const directories: string[] = [];
  const host: Host = {
    openTransport: () => core.connect(),
    makePrivateDirectory: (path) => directories.push(path),
    makeDirectory: (path) => directories.push(path),
    trustDirectory: () => undefined,
    pathExists: (path) => path.endsWith("socket-live.sock"),
    sshInPath: () => false,
    coreFoldersOutsideTmp: () => [],
    writeFlag: (path) => flags.push(path),
    waitForFlag: async (paths) => paths[0] ?? null,
    scanToken: () => ({ passed: true }),
    readJson: () => ({ passed: true, gate_reachable: [], agent_reachable: [] }),
    sleep: scriptedHaiku(core, "one"),
    ...overrides,
  };
  return { host, core, flags, directories };
}

test("the hc processes of the check run with the tmpfs paths and the socket-live session", () => {
  const argv = hcConnectArgv();
  assert.deepEqual(argv.slice(argv.indexOf("hc")), ["hc", "connect", "--session", "socket-live"]);
  for (const entry of ["XDG_RUNTIME_DIR=/tmp/hc-run", "XDG_STATE_HOME=/tmp/hc-state", "XDG_CONFIG_HOME=/tmp/hc-config"]) {
    assert.ok(argv.includes(entry), entry);
  }
  assert.ok(argv.join(" ").includes("-u HC_SOCKET -u HC_SESSION"));
  assert.equal(argv[0], "env");
});

test("the check refuses every hc session except socket-live", () => {
  assert.doesNotThrow(() => assertSession("socket-live"));
  for (const name of ["default", "", "socket-demo", "socket-live2"]) {
    assert.throws(() => hcConnectArgv(name), /refuses the hc session/, name);
  }
});

test("the check calls each method, cleans up, and stops the core", async () => {
  const { host, core, flags, directories } = makeHost();
  const report = await runCheck(host);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.hello?.missing_methods, []);
  assert.equal(report.security.passed, true);
  assert.equal(report.security.machines, 0);
  assert.deepEqual(flags, ["/tmp/hc-live/core-up"]);
  assert.deepEqual(directories.slice(0, 4), ["/tmp/hc-run", "/tmp/hc-state", "/tmp/hc-config", "/tmp/hc-live"]);
  for (const name of Object.keys(hcMethods)) {
    assert.equal(report.methods[name]?.in_discover, true, name);
    assert.deepEqual(report.methods[name]?.liveToPinned, [], name);
    assert.deepEqual(report.methods[name]?.schemaFailures, [], name);
  }
  for (const name of ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.label", "terminal.send", "terminal.wait", "terminal.interrupt", "terminal.kill", "terminal.rm", "server.stop", "machine.list", "rpc.discover", "events.subscribe"]) {
    assert.ok((report.methods[name]?.calls ?? 0) > 0, name);
  }
  assert.equal(report.cleanup.removed.length, 2);
  assert.deepEqual(report.cleanup.leftover, []);
  assert.equal(report.cleanup.stopped, true);
  assert.ok(report.events.seen.includes("created"));
  assert.ok(report.events.seen.includes("removed"));
  assert.deepEqual(report.events.missing, []);
  assert.equal(report.haiku.token_scan_passed, true);
  assert.equal(core.seq > 0, true);
});

test("the check records the method list and counts no difference for the pinned list", async () => {
  const { host } = makeHost();
  const report = await runCheck(host);
  assert.deepEqual(report.hello?.methods_added, []);
  assert.deepEqual(report.hello?.methods_removed, []);
  assert.deepEqual(report.hello?.methods, loadOpenRpc().methods.map((method) => method.name));
  assert.match(summarize(report), /^methods: added 0, removed 0$/m);
});

test("an extra method in hello is recorded and named, and does not fail the check", async () => {
  const { host } = makeHost({}, makeFakeCore({ methods: [...loadOpenRpc().methods.map((method) => method.name), "terminal.new"] }));
  const report = await runCheck(host);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.hello?.methods_added, ["terminal.new"]);
  const text = summarize(report);
  assert.match(text, /^methods: added 1, removed 0$/m);
  assert.match(text, /^methods added: terminal\.new$/m);
});

test("a method that hello no longer lists is recorded as removed", async () => {
  const { host } = makeHost({}, makeFakeCore({ methods: loadOpenRpc().methods.map((method) => method.name).filter((name) => name !== "terminal.rm") }));
  const report = await runCheck(host);
  assert.deepEqual(report.hello?.methods_removed, ["terminal.rm"]);
  assert.match(summarize(report), /^methods removed: terminal\.rm$/m);
});

test("the check starts at most one agent and sends it at most two prompts", async () => {
  const sent: string[] = [];
  const core = makeFakeCore();
  const original = core.connect.bind(core);
  const { host } = makeHost({
    openTransport() {
      const transport = original();
      const write = transport.output.write.bind(transport.output);
      transport.output.write = ((chunk: string) => {
        sent.push(String(chunk));
        return write(chunk);
      }) as typeof transport.output.write;
      return transport;
    },
  }, core);
  await runCheck(host);
  const runs = sent.map((line) => JSON.parse(line)).filter((message) => message.method === "terminal.run");
  const agents = runs.filter((message) => message.params.argv.includes("claude-haiku-5-5"));
  assert.equal(agents.length, 1);
  assert.deepEqual(agents[0].params.argv.slice(0, 4), ["env", "-u", "CLAUDE_CODE_CHILD_SESSION", "/opt/sandbox-bin/claude"]);
  assert.equal(agents[0].params.cwd, "/work/hc-live");
  assert.equal(runs.length, 2);
  const agentSends = sent.map((line) => JSON.parse(line)).filter((message) => message.method === "terminal.send" && /^(Reply|Write)/.test(message.params.text));
  assert.ok(agentSends.length <= 2);
});

test("the check stops at once when machine.list fails", async () => {
  const core = makeFakeCore();
  core.failNext("machine.list", "denied");
  const { host, flags } = makeHost({}, core);
  const report = await runCheck(host);
  assert.equal(report.security.passed, false);
  assert.equal(report.security.machines, null);
  assert.ok(report.failures.some((failure) => failure.startsWith("security")));
  assert.deepEqual(flags, []);
  assert.equal(report.methods["terminal.run"], undefined);
  assert.equal(report.cleanup.stopped, true);
});

test("the check stops at once when an ssh directory or an ssh program exists", async () => {
  for (const overrides of [{ pathExists: (path: string) => path === "/home/agent/.ssh" || path.endsWith("socket-live.sock") }, { sshInPath: () => true }]) {
    const { host, flags } = makeHost(overrides);
    const report = await runCheck(host);
    assert.equal(report.security.passed, false);
    assert.deepEqual(flags, []);
    assert.equal(report.methods["terminal.run"], undefined);
    assert.equal(report.cleanup.stopped, true);
  }
});

test("the check stops at once when the core socket is not under tmp or a core folder is outside tmp", async () => {
  const outside = makeHost({ coreFoldersOutsideTmp: () => ["/home/agent/state/herdr-core"] });
  const report = await runCheck(outside.host);
  assert.equal(report.security.passed, false);
  assert.deepEqual(report.security.core_folders_outside_tmp, ["/home/agent/state/herdr-core"]);
  const missing = makeHost({ pathExists: () => false });
  assert.equal((await runCheck(missing.host)).security.socket_under_tmp, false);
});

test("the check removes its terminals and stops the core when a step throws", async () => {
  const { host } = makeHost({
    waitForFlag: async () => {
      throw new Error("boom");
    },
  });
  const report = await runCheck(host);
  assert.ok(report.failures.some((failure) => failure.includes("boom")));
  assert.equal(report.cleanup.stopped, true);
  assert.equal(report.cleanup.removed.length, 1);
});

test("an egress result that did not pass fails the check", async () => {
  const { host } = makeHost({ readJson: () => ({ passed: false, gate_reachable: ["192.168.0.1:80"], agent_reachable: [] }) });
  const report = await runCheck(host);
  assert.ok(report.failures.some((failure) => failure.startsWith("egress")));
});

test("a failed token scan fails the check", async () => {
  const { host } = makeHost({ scanToken: () => ({ passed: false }) });
  const report = await runCheck(host);
  assert.ok(report.failures.some((failure) => failure.startsWith("token scope")));
});

test("the summary holds no prompt text", async () => {
  const { host } = makeHost();
  const text = summarize(await runCheck(host));
  assert.equal(text.includes("Reply with"), false);
  assert.match(text, /result: pass/);
  assert.match(text, /event created: seen/);
  assert.match(text, /event turn: seen/);
});

test("the schema diff finds a pinned method that the live document lacks and a missing parameter", () => {
  const document = loadOpenRpc() as unknown as LiveDocument;
  const same = compareWithPinned(document);
  for (const name of Object.keys(hcMethods)) {
    assert.deepEqual(same[name], { present: true, liveToPinned: [], pinnedToLive: [] }, name);
  }
  const changed = structuredClone(document);
  changed.methods = changed.methods?.filter((method) => method.name !== "terminal.rm");
  const kill = changed.methods?.find((method) => method.name === "terminal.kill");
  if (kill?.params) kill.params = kill.params.filter((param) => param.name !== "terminal");
  const differences = compareWithPinned(changed);
  assert.equal(differences["terminal.rm"]?.present, false);
  assert.ok(differences["terminal.kill"]?.pinnedToLive.some((line) => line.includes("terminal.kill.params.terminal")));
});

test("the live check names the refusal of the session default only once", () => {
  const source = readFileSync(join(import.meta.dirname, "hc-live.ts"), "utf8");
  const lines = source.split("\n").filter((line) => line.includes("default"));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /name === "default"/);
});

test("no test of the live check starts hc", () => {
  const files = ["hc-live.ts", "raw-client.ts", "schema-diff.ts"].map((name) => readFileSync(join(import.meta.dirname, name), "utf8"));
  assert.equal(files[0]!.includes("import.meta.main"), true);
  assert.equal(files.join("").includes("execSync"), false);
});

function startedTerminals(core: ReturnType<typeof makeFakeCore>, host: Host): Host {
  const original = host.openTransport;
  return {
    ...host,
    openTransport() {
      const transport = original();
      const write = transport.output.write.bind(transport.output);
      transport.output.write = ((chunk: string) => {
        calls.push(JSON.parse(String(chunk)).method);
        return write(chunk);
      }) as typeof transport.output.write;
      return transport;
    },
  };
}

let calls: string[] = [];

test("an egress failure flag stops the check before more calls and before the Haiku agent", async () => {
  for (const outcome of ["/tmp/hc-live/egress-failed", null]) {
    calls = [];
    const core = makeFakeCore();
    const { host } = makeHost({ waitForFlag: async () => outcome }, core);
    const report = await runCheck(startedTerminals(core, host));
    assert.ok(report.failures.some((failure) => failure.startsWith("egress")), String(outcome));
    assert.equal(calls.filter((method) => method === "terminal.run").length, 1);
    for (const method of ["terminal.list", "terminal.label", "terminal.send", "terminal.interrupt"]) {
      assert.equal(calls.includes(method), false, method);
    }
    assert.equal(report.haiku.answered_first, false);
    assert.equal(report.haiku.token_scan_passed, null);
    assert.equal(report.cleanup.removed.length, 1);
    assert.deepEqual(report.cleanup.leftover, []);
    assert.equal(report.cleanup.stopped, true);
  }
});

test("a failed security check skips Part A and Part B", async () => {
  calls = [];
  const core = makeFakeCore();
  const { host, flags } = makeHost({ sshInPath: () => true }, core);
  const report = await runCheck(startedTerminals(core, host));
  assert.equal(calls.includes("terminal.run"), false);
  assert.equal(calls.includes("rpc.discover"), false);
  assert.deepEqual(flags, []);
  assert.equal(report.cleanup.stopped, true);
});

type Script = "one" | "two";

function scriptedHaiku(core: ReturnType<typeof makeFakeCore>, script: Script) {
  let stage = 0;
  const texts = () => core.sends.map((send) => String(send.text));
  const attempt = (action: () => void) => {
    try {
      action();
    } catch {
      return false;
    }
    return true;
  };
  return async () => {
    const address = "t2";
    if (stage === 0 && attempt(() => core.report(address, { state: "working", app: "claude-code" }))) stage = 1;
    else if (stage === 1 && attempt(() => core.report(address, { state: "idle", app: "claude-code" }))) stage = 2;
    else if (stage === 2 && texts().some((text) => text.startsWith("Write a story"))) {
      core.report(address, { state: "working" });
      stage = 3;
    } else if (stage === 3 && texts().includes("Reply with the word third.")) {
      core.report(address, { state: "idle", app: "claude-code" });
      if (script === "two") {
        core.report(address, { state: "working" });
        core.report(address, { state: "idle", app: "claude-code" });
      }
      stage = 4;
    }
  };
}

test("the check sends the third prompt while the agent works and records the turn rise", async () => {
  for (const [script, rise, turns] of [["one", 1, [1, 2]], ["two", 2, [1, 2, 3]]] as const) {
    const core = makeFakeCore();
    const sleeper = scriptedHaiku(core, script);
    const { host } = makeHost({ sleep: sleeper }, core);
    const report = await runCheck(host);
    assert.deepEqual(report.failures, [], script);
    const haiku = report.haiku;
    assert.equal(haiku.app, "claude-code");
    assert.equal(haiku.answered_first, true);
    assert.equal(haiku.working_seen, true);
    assert.deepEqual(haiku.story_send, { status: "idle", started: true, turn: 1 });
    assert.deepEqual(haiku.third_send, { status: "working", started: true, turn: 1 });
    assert.equal(haiku.turn_rise, rise, script);
    assert.deepEqual(haiku.turn_numbers, turns, script);
    assert.equal(haiku.final_status, "idle");
    assert.deepEqual(haiku.status_words.slice(0, 3), ["working", "idle", "working"]);
    assert.equal(haiku.timeline.at(-1)?.turn, 1 + rise);
    const sentTexts = core.sends.map((send) => send.text);
    assert.deepEqual(sentTexts.filter((text) => /^(Reply|Write)/.test(String(text))), ["Write a story of about 300 words about a lighthouse.", "Reply with the word third."]);
    const third = core.sends.find((send) => send.text === "Reply with the word third.");
    assert.equal("if" in (third ?? {}), false);
    assert.equal(report.cleanup.stopped, true);
    const text = summarize(report);
    assert.match(text, new RegExp(`turn rise ${rise}`));
    assert.match(text, /haiku story send: status idle, started true, turn 1/);
    assert.match(text, /third send: status working, started true, turn 1/);
    assert.equal(text.includes("lighthouse"), false);
    assert.equal(text.includes("Reply with"), false);
  }
});

test("the check skips the third prompt and records the gap when the agent never reports working", async () => {
  const core = makeFakeCore();
  let step = 0;
  const { host } = makeHost({
    sleep: async () => {
      try {
        if (step === 0) core.report("t2", { state: "working" });
        if (step === 1) core.report("t2", { state: "idle" });
        step += 1;
      } catch {
        return;
      }
    },
  }, core);
  const report = await runCheck(host);
  assert.equal(report.haiku.working_seen, false);
  assert.equal(report.haiku.third_send, null);
  assert.equal(summarize(report).includes("working seen false"), true);
  assert.equal(core.sends.some((send) => send.text === "Reply with the word third."), false);
  assert.equal(report.cleanup.stopped, true);
});

test("the check records held_by_hc when hc refuses a send as unavailable", async () => {
  const core = makeFakeCore();
  const script = scriptedHaiku(core, "one");
  let armed = false;
  const { host } = makeHost({
    sleep: async () => {
      if (!armed && core.sends.some((send) => send.text === "ping")) {
        armed = true;
        core.failNext("terminal.send", "unavailable");
      }
      await script();
    },
  }, core);
  const report = await runCheck(host);
  assert.equal(report.haiku.held_by_hc, true);
  assert.equal(report.haiku.story_send, null);
  assert.match(summarize(report), /held by hc true/);
});

test("the check does not mark held_by_hc when the sends work", async () => {
  const core = makeFakeCore();
  const { host } = makeHost({ sleep: scriptedHaiku(core, "one") }, core);
  const report = await runCheck(host);
  assert.equal(report.haiku.held_by_hc, false);
});

test("the check waits until the Haiku terminal is older than 12 s on the core clock", async () => {
  const core = makeFakeCore();
  const { host } = makeHost({ sleep: scriptedHaiku(core, "one") }, core);
  const report = await runCheck(host);
  assert.ok((report.methods["server.status"]?.calls ?? 0) >= 3);
});

function thirdScript(core: ReturnType<typeof makeFakeCore>, after: (core: ReturnType<typeof makeFakeCore>) => void) {
  const script = scriptedHaiku(core, "one");
  let done = false;
  return async () => {
    await script();
    if (!done && core.sends.some((send) => send.text === "Reply with the word third.")) {
      done = true;
      after(core);
    }
  };
}

async function runThird(after: (core: ReturnType<typeof makeFakeCore>) => void) {
  const core = makeFakeCore();
  const { host } = makeHost({ sleep: thirdScript(core, after) }, core);
  const report = await runCheck(host);
  return { report, core };
}

test("the check records used when a reply line after the third prompt holds third", async () => {
  const { report } = await runThird((core) => core.appendScreen("t2", "● third\n"));
  assert.equal(report.haiku.third_result, "used");
  assert.equal(report.haiku.read_complete, true);
  assert.deepEqual(report.haiku.third_lines, ["Reply with the word third.", "● third"]);
  assert.match(summarize(report), /haiku third: used, lines 2/);
});

test("the check records dropped when no reply line holds third", async () => {
  const { report } = await runThird((core) => core.appendScreen("t2", "● Once upon a time\n"));
  assert.equal(report.haiku.third_result, "dropped");
  assert.deepEqual(report.haiku.third_lines, ["Reply with the word third."]);
  assert.match(summarize(report), /haiku third: dropped, lines 1/);
});

test("the check records not_on_screen when the prompt text is not on the screen", async () => {
  const { report } = await runThird((core) => core.replaceScreen("t2", "story with the third lighthouse\n"));
  assert.equal(report.haiku.third_result, "not_on_screen");
  assert.deepEqual(report.haiku.third_lines, []);
  assert.match(summarize(report), /haiku third: not_on_screen, lines 0/);
});

test("the check records unknown when the read is not complete", async () => {
  const { report } = await runThird((core) => core.markReadIncomplete("t2"));
  assert.equal(report.haiku.third_result, "unknown");
  assert.equal(report.haiku.read_complete, false);
  assert.deepEqual(report.haiku.third_lines, []);
});

test("the check reads the screen once with 400 lines after the agent is idle", async () => {
  const core = makeFakeCore();
  const reads: number[] = [];
  const original = core.connect.bind(core);
  const { host } = makeHost({
    openTransport() {
      const transport = original();
      const write = transport.output.write.bind(transport.output);
      transport.output.write = ((chunk: string) => {
        const message = JSON.parse(String(chunk));
        if (message.method === "terminal.read" && message.params.lines === 400) reads.push(1);
        return write(chunk);
      }) as typeof transport.output.write;
      return transport;
    },
    sleep: thirdScript(core, () => undefined),
  }, core);
  const report = await runCheck(host);
  assert.equal(reads.length, 1);
  assert.equal(report.haiku.third_result, "dropped");
});

test("the third lines are at most 5 lines of at most 200 characters", () => {
  const long = `third ${"x".repeat(300)}`;
  const text = ["story third line", "Reply with the word third.", long, "third 2", "third 3", "third 4", "third 5", "third 6"].join("\n");
  const verdict = classifyThird(text, true);
  assert.equal(verdict.result, "used");
  assert.equal(verdict.lines.length, 5);
  assert.ok(verdict.lines.every((line) => line.length <= 200));
  assert.equal(verdict.lines[1]?.length, 200);
  assert.equal(verdict.lines.includes("story third line"), false);
});

test("the report and summary record local models off and say it is not a pass", async () => {
  const before = process.env.RUN_LOCAL_MODELS;
  try {
    delete process.env.RUN_LOCAL_MODELS;
    const on = await runCheck(makeHost().host);
    assert.equal(on.local_models, "on");
    assert.doesNotMatch(summarize(on), /local models: off/);
    process.env.RUN_LOCAL_MODELS = "off";
    const off = await runCheck(makeHost().host);
    assert.equal(off.local_models, "off");
    assert.match(summarize(off), /^local models: off \(SANDBOX_NO_LOCAL_MODELS=1\)\. This run is not a pass for the filter path, pi, or arms B and C\.$/m);
  } finally {
    if (before === undefined) delete process.env.RUN_LOCAL_MODELS;
    else process.env.RUN_LOCAL_MODELS = before;
  }
});
