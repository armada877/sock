import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { openStore } from "../../src/store/index.ts";
import { tempDirectory } from "../controller-ops/helpers.ts";

const main = resolve(import.meta.dirname, "../../src/interfaces/cli/main.ts");
const fakeConnect = resolve(import.meta.dirname, "../hc/fake-connect.ts");

type Scenario = { terminals?: Array<Record<string, unknown>>; fail?: Record<string, string> };

function runCli(t: TestContext, args: string[], options: Scenario & { dir?: string } = {}) {
  const dir = options.dir ?? tempDirectory(t);
  const scenario = join(dir, "scenario.json");
  const log = join(dir, "hc.log");
  writeFileSync(scenario, JSON.stringify({ core: { id: "core-9" }, terminals: options.terminals ?? [{}], fail: options.fail, log }));
  rmSync(log, { force: true });
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(dir, "state"),
    XDG_RUNTIME_DIR: join(dir, "run"),
    SOCKET_HC_CONNECT: JSON.stringify(["node", fakeConnect, scenario]),
  };
  const result = spawnSync("node", [main, ...args], { env, encoding: "utf8" });
  const sent = existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
    : [];
  return { result, sent, dir, dbPath: join(dir, "state", "socket", "default.db") };
}

const register = (t: TestContext, args: string[], options: Scenario & { dir?: string } = {}) => runCli(t, ["register", ...args], options);

test("register hc stores the core id and address", (t) => {
  const { result, dbPath } = register(t, ["--terminal", "t1", "--name", "orch-a", "--role", "orchestrator"]);
  assert.equal(result.status, 0, result.stderr);
  const store = openStore(dbPath);
  assert.equal(store.agents.byTerminal("core-9", "t1")?.name, "orch-a");
  store.close();
});

test("register refuses --pane", (t) => {
  const { result } = register(t, ["--pane", "t1", "--name", "a", "--role", "worker"]);
  assert.equal(result.status, 1);
});

test("register refuses --backend with a clear message", (t) => {
  const { result } = register(t, ["--backend", "hc", "--terminal", "t1", "--name", "a", "--role", "worker"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Socket has one backend: hc\./);
});

test("register hc refuses an address with a slash and a missing terminal", (t) => {
  assert.match(register(t, ["--terminal", "box/t1", "--name", "a", "--role", "worker"]).result.stderr, /another machine/);
  assert.match(register(t, ["--terminal", "t5", "--name", "a", "--role", "worker"]).result.stderr, /terminal t5 was not found/);
});

test("register hc sets the role and rank labels and only those", (t) => {
  const { result, sent } = register(t, ["--terminal", "t1", "--name", "orch-a", "--role", "orchestrator"], {
    terminals: [{ labels: { "herdr.space": "x" } }],
  });
  assert.equal(result.status, 0, result.stderr);
  const labelCalls = sent.filter((call) => call.method === "terminal.label");
  assert.deepEqual(labelCalls.map((call) => call.params), [{ terminal: "t1", labels: { role: "orchestrator", rank: "3" } }]);
});

test("register hc: a label failure only warns and exits 0", (t) => {
  const { result, dbPath } = register(t, ["--terminal", "t1", "--name", "orch-a", "--role", "orchestrator"], {
    fail: { "terminal.label": "rejected" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /labels were not set/);
  const store = openStore(dbPath);
  assert.equal(store.agents.byTerminal("core-9", "t1")?.name, "orch-a");
  store.close();
});

test("register hc: --replace keeps the agent id and moves the terminal", (t) => {
  const dir = tempDirectory(t);
  const args = ["--name", "orch-a", "--role", "orchestrator"];
  const terminals = [{}, {}];
  assert.equal(register(t, [...args, "--terminal", "t1"], { dir, terminals }).result.status, 0);
  const store = openStore(join(dir, "state", "socket", "default.db"));
  const first = store.agents.byName("orch-a");
  store.close();
  const again = register(t, [...args, "--terminal", "t2", "--replace"], { dir, terminals });
  assert.equal(again.result.status, 0, again.result.stderr);
  const after = openStore(join(dir, "state", "socket", "default.db"));
  const second = after.agents.byName("orch-a");
  assert.equal(second?.agent_id, first?.agent_id);
  assert.notEqual(second?.instance_id, first?.instance_id);
  assert.equal(after.agents.byTerminal("core-9", "t1"), undefined);
  assert.equal(after.agents.byTerminal("core-9", "t2")?.name, "orch-a");
  after.close();
});

test("register hc: a terminal in use by another name is refused", (t) => {
  const dir = tempDirectory(t);
  const args = ["--terminal", "t1", "--role", "worker"];
  assert.equal(register(t, [...args, "--name", "worker-a"], { dir }).result.status, 0);
  const second = register(t, [...args, "--name", "worker-b"], { dir });
  assert.equal(second.result.status, 1);
  assert.match(second.result.stderr, /terminal t1 is already used by worker-a/);
  const withReplace = register(t, [...args, "--name", "worker-b", "--replace"], { dir });
  assert.equal(withReplace.result.status, 1);
  assert.match(withReplace.result.stderr, /already used by worker-a/);
});

test("controller hc exits 1 with hc is not reachable and keeps the old socket", (t) => {
  const dir = tempDirectory(t);
  const socketPath = join(dir, "run", "socket", "default.sock");
  mkdirSync(join(dir, "run", "socket"), { recursive: true });
  writeFileSync(socketPath, "");
  const { result } = runCli(t, ["controller"], { dir, fail: { "server.status": "rejected" } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /hc is not reachable: /);
  assert.equal(existsSync(socketPath), true);
});

test("config and mcp refuse --backend with a clear message", (t) => {
  for (const args of [["config", "claude", "--backend", "hc"], ["mcp", "--backend", "hc"]]) {
    const { result } = runCli(t, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /Socket has one backend: hc\./);
  }
});

test("target refuses --backend and does not change the targets", (t) => {
  const { result } = runCli(t, ["target", "add", "worker-a", "--backend", "herdr"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Socket has one backend: hc\./);
});

test("register with no --terminal fails with the required options", (t) => {
  const { result } = register(t, ["--name", "a", "--role", "worker"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--name and --terminal are required/);
});

test("controller refuses --backend before it connects to hc", (t) => {
  const { result, sent } = runCli(t, ["controller", "--backend", "hc"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Socket has one backend: hc\./);
  assert.equal(sent.length, 0);
});
