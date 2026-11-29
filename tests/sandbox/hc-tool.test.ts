import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { tempDirectory } from "../controller-ops/helpers.ts";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
const tool = join(root, "sandbox/hc-tool.mjs");
const hcEnv = join(root, "sandbox/hc-env.sh");
const fakeConnect = join(root, "tests/hc/fake-connect.ts");

type Sent = { method: string; params: Record<string, unknown> };

function runTool(t: TestContext, args: string[], terminals: Array<Record<string, unknown>> = [{}], fail: Record<string, string> = {}, connect: string[] | null = null) {
  const dir = tempDirectory(t);
  const scenario = join(dir, "scenario.json");
  const log = join(dir, "hc.log");
  writeFileSync(scenario, JSON.stringify({ core: { id: "core-9" }, terminals, fail, log }));
  const connectArgv = connect ?? ["node", fakeConnect, scenario, "--session", "socket-test"];
  const env: Record<string, string | undefined> = { ...process.env, XDG_RUNTIME_DIR: "/run/controller", XDG_STATE_HOME: "/state/x", XDG_CONFIG_HOME: "/config/x", SOCKET_HC_CONNECT: JSON.stringify(connectArgv) };
  const result = spawnSync("node", [tool, ...args], { env, encoding: "utf8" });
  const text = (() => {
    try {
      return readFileSync(log, "utf8");
    } catch {
      return "";
    }
  })();
  const sent = text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Sent);
  return { result, sent };
}

const call = (sent: Sent[], method: string) => sent.find((entry) => entry.method === method);

test("run starts a named terminal with the cwd, the env, the labels, and no parent", (t) => {
  const { result, sent } = runTool(t, ["run", "ev-orch", "--cwd", "/work/x", "--env", "PI_CODING_AGENT_DIR=/p", "--label", "a=b", "--", "env", "-u", "X", "claude", "--model", "opus"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout.trim(), /^t[0-9]+$/);
  const run = call(sent, "terminal.run");
  assert.deepEqual(run?.params.argv, ["env", "-u", "X", "claude", "--model", "opus"]);
  assert.equal(run?.params.cwd, "/work/x");
  assert.equal(run?.params.name, "ev-orch");
  assert.deepEqual(run?.params.labels, { a: "b" });
  assert.deepEqual(run?.params.env, { XDG_RUNTIME_DIR: "/run/controller", XDG_STATE_HOME: "/state/x", XDG_CONFIG_HOME: "/config/x", PI_CODING_AGENT_DIR: "/p" });
  assert.equal(run?.params.no_parent, true);
});

test("run without a program or a name fails with the usage", (t) => {
  assert.equal(runTool(t, ["run", "ev-orch", "--cwd", "/w"]).result.status, 1);
  assert.match(runTool(t, ["run"]).result.stderr, /Usage: hc-tool/);
});

test("status prints the state of the terminal, or unknown", (t) => {
  assert.equal(runTool(t, ["status", "t1"], [{ status: { state: "working" } }]).result.stdout.trim(), "working");
  assert.equal(runTool(t, ["status", "t1"], [{}]).result.stdout.trim(), "unknown");
});

test("send submits the text and prints the turn", (t) => {
  const { result, sent } = runTool(t, ["send", "t1", "hello"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(call(sent, "terminal.send")?.params.text, "hello");
  assert.equal(call(sent, "terminal.send")?.params.force, undefined);
});

test("read asks for the lines", (t) => {
  const { sent } = runTool(t, ["read", "t1", "80"]);
  assert.equal(call(sent, "terminal.read")?.params.lines, 80);
});

test("a missing SOCKET_HC_CONNECT or one without a session is refused before any call", (t) => {
  const unset = runTool(t, ["stop"], [{}], {}, []);
  const env = { ...process.env } as Record<string, string | undefined>;
  delete env.SOCKET_HC_CONNECT;
  const missing = spawnSync("node", [tool, "stop"], { env, encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /SOCKET_HC_CONNECT is not set/);
  assert.equal(unset.result.status, 1);
  assert.match(unset.result.stderr, /names no --session/);
  assert.equal(unset.sent.length, 0);
});

test("machines passes with no machine and fails when machine.list is not empty", (t) => {
  assert.equal(runTool(t, ["machines"]).result.status, 0);
  const dir = tempDirectory(t);
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ machines: [{ name: "m", target: "x", id: "m1", host: "h", version: "1", state: "up" }] }));
  const env = { ...process.env, SOCKET_HC_CONNECT: JSON.stringify(["node", fakeConnect, scenario, "--session", "socket-test"]) };
  const result = spawnSync("node", [tool, "machines"], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /machine.list shows 1 machine/);
});

test("kill still removes the terminal when the kill fails", (t) => {
  const { result, sent } = runTool(t, ["kill", "t1"], [{ state: "finished" }], { "terminal.kill": "unavailable" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /kill failed/);
  assert.deepEqual(sent.map((entry) => entry.method).filter((method) => method.startsWith("terminal.")), ["terminal.kill", "terminal.rm"]);
});

test("wait refuses a seconds value that is not a positive number", (t) => {
  for (const value of ["abc", "0", "-3"]) {
    const { result, sent } = runTool(t, ["wait", "t1", value], [{}]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: hc-tool/);
    assert.equal(sent.filter((entry) => entry.method === "terminal.get").length, 0);
  }
});

test("kill fails when the removal fails", (t) => {
  const { result } = runTool(t, ["kill", "t1"], [{}], { "terminal.rm": "unavailable" });
  assert.equal(result.status, 1);
});

test("wait returns when the terminal is idle or done and fails on a timeout", (t) => {
  assert.equal(runTool(t, ["wait", "t1", "5"], [{ status: { state: "idle" } }]).result.status, 0);
  assert.equal(runTool(t, ["wait", "t1", "5"], [{ status: { state: "done" } }]).result.status, 0);
  const slow = runTool(t, ["wait", "t1", "1"], [{ status: { state: "working" } }]);
  assert.equal(slow.result.status, 1);
  assert.match(slow.result.stderr, /was not ready after 1 s/);
  assert.equal(runTool(t, ["wait", "t1", "1"], [{}]).result.status, 1);
});

test("kill stops and removes the terminal, and stop stops the core", (t) => {
  const kill = runTool(t, ["kill", "t1"]);
  assert.deepEqual(kill.sent.map((entry) => entry.method).filter((method) => method.startsWith("terminal.")), ["terminal.kill", "terminal.rm"]);
  assert.equal(call(runTool(t, ["stop"]).sent, "server.stop") !== undefined, true);
});

test("an unknown command fails with the usage", (t) => {
  const { result } = runTool(t, ["open", "t1"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: hc-tool/);
});

test("hc_connect_json gives the session and the tmpfs paths as a JSON array", () => {
  const program = `. '${hcEnv}'; hc_connect_json socket-demo /tmp`;
  const argv = JSON.parse(spawnSync("bash", ["-c", program], { encoding: "utf8" }).stdout) as string[];
  assert.deepEqual(argv, [
    "env", "-u", "HC_SOCKET", "-u", "HC_SESSION",
    "XDG_RUNTIME_DIR=/tmp/hc-run", "XDG_STATE_HOME=/tmp/hc-state", "XDG_CONFIG_HOME=/tmp/hc-config",
    "hc", "connect", "--session", "socket-demo",
  ]);
});

test("hc_prepare makes the three folders with mode 0700 and exports SOCKET_HC_CONNECT", (t) => {
  const base = tempDirectory(t);
  const program = `. '${hcEnv}'; hc_prepare socket-evT1 '${base}'; printf '%s' "$SOCKET_HC_CONNECT"`;
  const result = spawnSync("bash", ["-c", program], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  for (const folder of ["hc-run", "hc-state", "hc-config"]) assert.equal((statSync(join(base, folder)).mode & 0o777).toString(8), "700");
  assert.deepEqual((JSON.parse(result.stdout) as string[]).slice(-2), ["--session", "socket-evT1"]);
});

test("the entrypoint prepares hc before the controller, and no Claude process starts there", () => {
  const source = readFileSync(join(root, "sandbox/entrypoint.sh"), "utf8");
  assert.ok(source.indexOf('hc_prepare "$SESSION" /tmp') < source.indexOf('node "$MAIN" controller'));
  assert.doesNotMatch(source, /claude --|hc-tool|CLAUDE_CODE_CHILD_SESSION/);
  assert.doesNotMatch(source, /herdr(?!-core)/i);
});

test("every start function waits for the agent before the script goes on", () => {
  for (const file of ["sandbox/setup.sh", "tests/integration/v0-eval.sh", "tests/integration/v0-sandbox.sh"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.match(source, /H wait "\$(name|1)" 120/, file);
  }
});

test("the cleanup counts the core socket and logs a failed stop", () => {
  for (const file of ["tests/integration/v0-eval.sh", "tests/integration/v0-sandbox.sh"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.match(source, /H stop >\/dev\/null 2>&1 \|\| log "cleanup: hc stop failed"/, file);
    assert.match(source, /find "\$STATE\/hc-run" -name "\$SESSION.sock"/, file);
    assert.match(source, /read -r CORES_LEFT STALE_SOCKETS <<< "\$\(core_socket_counts\)"/, file);
    assert.match(source, /socat -u \/dev\/null "UNIX-CONNECT:\$path"/, file);
    assert.match(source, /cleanup: sessions left: \$CORES_LEFT/, file);
    assert.match(source, /cleanup: stale socket files: \$STALE_SOCKETS/, file);
  }
});

test("the agents start with the child-session variable unset and register by terminal", () => {
  for (const file of ["sandbox/setup.sh", "tests/integration/v0-eval.sh", "tests/integration/v0-sandbox.sh"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.match(source, /env -u CLAUDE_CODE_CHILD_SESSION claude/, file);
    assert.match(source, /--terminal "\$\(/, file);
    assert.doesNotMatch(source, /--pane|HERDR|herdr (--session|session)|agent start/, file);
  }
});

test("core_socket_counts counts a live listener as left and a stale file as stale", async (t) => {
  const dir = tempDirectory(t);
  const live = join(dir, "hc-run", "a");
  const stale = join(dir, "hc-run", "b");
  mkdirSync(live, { recursive: true });
  mkdirSync(stale, { recursive: true });
  const server = createServer((connection) => connection.end()).listen(join(live, "s.sock"));
  await once(server, "listening");
  spawnSync("node", ["-e", `require("node:net").createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"))`, join(stale, "s.sock")]);
  assert.ok(existsSync(join(stale, "s.sock")));
  for (const file of ["tests/integration/v0-eval.sh", "tests/integration/v0-sandbox.sh"]) {
    const source = readFileSync(join(root, file), "utf8");
    const body = source.match(/^core_socket_counts\(\) \{\n[\s\S]*?^\}/m)?.[0];
    assert.ok(body, file);
    const run = async (state: string) => (await execFileAsync("bash", ["-c", `${body}\nSTATE='${state}'; SESSION=s; core_socket_counts`], { env: { PATH: process.env.PATH ?? "" } })).stdout.trim();
    assert.equal(await run(dir), "1 1", file);
    assert.equal(await run(join(dir, "none")), "0 0", file);
  }
  server.close();
});

const SCRIPTS = ["tests/integration/v0-eval.sh", "tests/integration/v0-sandbox.sh"];

function shellFunctions(file: string, names: string[]): string {
  const source = readFileSync(join(root, file), "utf8");
  return names.map((name) => source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "m"))?.[0] ?? assert.fail(`${file} lacks ${name}`)).join("\n");
}

function fakeProc(dir: string, pid: number, comm: string, parent: number, start: number, words: string[]) {
  const home = join(dir, String(pid));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "comm"), `${comm}\n`);
  const tail = Array.from({ length: 30 }, (_, index) => (index === 17 ? String(start) : "0"));
  writeFileSync(join(home, "stat"), `${pid} (${comm} x) S ${parent} ${tail.join(" ")}\n`);
  writeFileSync(join(home, "cmdline"), `${words.join("\0")}\0`);
  writeFileSync(join(home, "environ"), "SECRET_TOKEN=abc\0");
}

test("the process log shows pid, ppid, start ticks, three argv words and the session, and no environment", (t) => {
  const dir = tempDirectory(t);
  fakeProc(dir, 41, "hc", 7, 9001, ["hc", "connect", "--session", "socket-x", "--extra", "more"]);
  fakeProc(dir, 42, "herdr-core", 41, 9002, ["herdr-core", "serve"]);
  fakeProc(dir, 43, "node", 7, 9003, ["node", "other"]);
  fakeProc(dir, 77, "node", 7, 9004, ["node", "controller"]);
  for (const file of SCRIPTS) {
    const program = `log() { echo "$*"; }\n${shellFunctions(file, ["hc_process_lines", "log_hc_processes"])}\nPROC_ROOT='${dir}'; CONTROLLER_PID=77; log_hc_processes "before hc stop"`;
    const out = spawnSync("bash", ["-c", program], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }).stdout.trim();
    assert.equal(out, "cleanup: hc processes before hc stop: controller=77 comm=node; 41 7 9001 hc connect --session session=socket-x; 42 41 9002 herdr-core serve", file);
    assert.doesNotMatch(out, /not node/, file);
    assert.doesNotMatch(out, /SECRET_TOKEN|abc|--extra/, file);
  }
});

test("the process log has no controller label without a controller and no entries without a process", (t) => {
  const dir = tempDirectory(t);
  for (const file of SCRIPTS) {
    const program = `log() { echo "$*"; }\n${shellFunctions(file, ["hc_process_lines", "log_hc_processes"])}\nPROC_ROOT='${dir}'; CONTROLLER_PID=; log_hc_processes "after count"`;
    assert.equal(spawnSync("bash", ["-c", program], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }).stdout.trim(), "cleanup: hc processes after count:", file);
  }
});

test("the cleanup logs the processes at three points and stops the controller before hc stop", () => {
  for (const file of SCRIPTS) {
    const source = readFileSync(join(root, file), "utf8");
    const body = source.match(/^cleanup\(\) \{\n[\s\S]*?^\}/m)?.[0] ?? assert.fail(file);
    const order = ['log_hc_processes "before controller kill"', "stop_controller", 'log_hc_processes "before hc stop"', "H stop", "core_socket_counts", 'log_hc_processes "after count"'];
    const positions = order.map((step) => body.indexOf(step));
    assert.ok(positions.every((position) => position >= 0), file);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, file);
  }
});

test("stop_controller ends a controller that exits and forces one that ignores the signal", () => {
  for (const file of SCRIPTS) {
    const functions = shellFunctions(file, ["controller_alive", "stop_controller"]);
    const run = (command: string) =>
      spawnSync("bash", ["-c", `log() { echo "$*"; }\n${functions}\nCONTROLLER_WAIT_TENTHS=10\n${command}\nstop_controller; echo done; kill -0 $CONTROLLER_PID 2>/dev/null && echo alive`], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }).stdout;
    const polite = run("sleep 30 & CONTROLLER_PID=$!");
    assert.doesNotMatch(polite, /forced|alive/, file);
    assert.match(polite, /done/, file);
    const stubborn = run("(trap '' TERM; while :; do sleep 0.1; done) & CONTROLLER_PID=$!; sleep 0.3");
    assert.match(stubborn, /cleanup: controller forced\ndone/, file);
    assert.doesNotMatch(stubborn, /alive/, file);
  }
});

test("the process log names a controller that is not node and one that is gone", (t) => {
  const dir = tempDirectory(t);
  fakeProc(dir, 88, "bash", 7, 1, ["bash"]);
  fakeProc(dir, 89, "node-MainThread", 7, 2, ["node"]);
  for (const file of SCRIPTS) {
    const run = (pid: number) => spawnSync("bash", ["-c", `log() { echo "$*"; }\n${shellFunctions(file, ["hc_process_lines", "log_hc_processes"])}\nPROC_ROOT='${dir}'; CONTROLLER_PID=${pid}; log_hc_processes "before hc stop"`], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }).stdout;
    assert.match(run(88), /cleanup: the controller process is bash, not node\ncleanup: hc processes before hc stop: controller=88 comm=bash;/, file);
    assert.doesNotMatch(run(89), /not node/, file);
    assert.match(run(89), /controller=89 comm=node-MainThread;/, file);
    assert.match(run(99), /^cleanup: hc processes before hc stop: controller=99 comm=gone;/, file);
  }
});

test("start_controller makes the controller pid the program itself, so the kill leaves no process", () => {
  for (const file of SCRIPTS) {
    const functions = shellFunctions(file, ["start_controller", "controller_alive", "stop_controller"]);
    const program = `log() { echo "$*"; }
${functions}
d=$(mktemp -d); mkdir "$d/bin"
printf '#!/bin/bash\\nwhile :; do :; done\\n' > "$d/bin/node"; chmod +x "$d/bin/node"
PATH="$d/bin:$PATH"; RUNTIME=$d; STATE=$d; MAIN=x; SESSION=s; CONTROLLER_PID=
start_controller; sleep 0.5
echo "comm=$(cat /proc/$CONTROLLER_PID/comm)"
echo "running=$(pgrep -fc "$d/bin/node")"
stop_controller
echo "left=$(pgrep -fc "$d/bin/node")"
rm -rf "$d"`;
    const out = spawnSync("bash", ["-c", program], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" }, timeout: 20000 }).stdout;
    assert.match(out, /comm=node/, file);
    assert.match(out, /running=1/, file);
    assert.match(out, /left=0/, file);
  }
});

test("the controller start uses exec and no script starts it through a function with an ampersand", () => {
  for (const file of SCRIPTS) {
    const source = readFileSync(join(root, file), "utf8");
    assert.match(source, /\( exec env .* node "\$MAIN" controller .*\) &\n  CONTROLLER_PID=\$!/, file);
    assert.doesNotMatch(source, /clean_env node "\$MAIN" controller/, file);
  }
});
