import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { connectController } from "../../src/controller/client.ts";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { validInputs } from "../contracts/fixtures.ts";

const main = resolve(import.meta.dirname, "../../src/interfaces/cli/main.ts");
const fakeConnect = resolve(import.meta.dirname, "../hc/fake-connect.ts");

const environmentFor = (dir: string) => {
  const scenario = join(dir, "scenario.json");
  writeFileSync(
    scenario,
    JSON.stringify({ core: { id: "core-9" }, terminals: [{}, { screen: "one\ntwo\n" }, { screen: "three\nfour\n" }] }),
  );
  return {
    ...process.env,
    XDG_STATE_HOME: join(dir, "state"),
    XDG_RUNTIME_DIR: join(dir, "run"),
    SOCKET_HC_CONNECT: JSON.stringify(["node", fakeConnect, scenario]),
  };
};

const register = (env: NodeJS.ProcessEnv, args: string[]) => {
  const result = spawnSync("node", [main, "register", ...args], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as { instance_id: string };
};

const waitForSocket = async (path: string, child: ChildProcess) => {
  for (let tries = 0; tries < 200 && !existsSync(path); tries += 1) {
    if (child.exitCode !== null) throw new Error("The controller exited.");
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.ok(existsSync(path), "The controller socket did not appear.");
};

const startHcController = async (t: TestContext) => {
  const dir = tempDirectory(t);
  const env = environmentFor(dir);
  register(env, ["--terminal", "t1", "--name", "orch-a", "--role", "orchestrator"]);
  const worker = register(env, ["--terminal", "t2", "--name", "worker-a", "--role", "worker", "--owner", "orch-a"]);
  const child = spawn("node", [main, "controller"], { env, stdio: "ignore" });
  t.after(() => child.kill());
  const socketPath = join(dir, "run", "socket", "default.sock");
  await waitForSocket(socketPath, child);
  const client = await connectController(socketPath, { terminal: "t1" });
  t.after(() => client.close());
  return { env, client, worker };
};

test("controller hc: status, roster, and agent read work on the fake core", async (t) => {
  const { client, worker } = await startHcController(t);

  const status = await client.call("socket_status", { request_id: "s1" });
  assert.equal(status.status, "ok");
  assert.equal("backend" in (status.data as object), false);

  const roster = await client.call("socket_roster", { request_id: "r1" });
  assert.equal(roster.status, "ok");
  assert.equal((roster.data as { agents: unknown[] }).agents.length, 2);

  const read = await client.call("socket_agent_read", {
    request_id: "a1",
    target: "worker-a",
    expected_instance_id: worker.instance_id,
    source: "recent",
    line_limit: 10,
  });
  assert.equal(read.status, "ok");
  assert.equal((read.data as { text: string }).text, "one\ntwo\n");
});

test("controller hc: instance_changed after register --replace", async (t) => {
  const { env, client, worker } = await startHcController(t);
  register(env, ["--terminal", "t3", "--name", "worker-a", "--replace"]);
  const read = await client.call("socket_agent_read", {
    request_id: "a2",
    target: "worker-a",
    expected_instance_id: worker.instance_id,
    source: "recent",
    line_limit: 10,
  });
  assert.equal(read.status, "conflict");
  assert.equal(read.error?.code, "instance_changed");
});

const targetAdd = (env: NodeJS.ProcessEnv, name: string) => {
  const result = spawnSync("node", [main, "target", "add", name], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
};

const dispatchInput = (dir: string, instanceId: string, requestId: string) => {
  const reportPath = join(dir, "report.md");
  writeFileSync(reportPath, "# report\n\nstatus: done\n");
  return {
    request_id: requestId,
    target: "worker-a",
    expected_instance_id: instanceId,
    task: { goal: "Write the thing", role: "worker", scope: [dir], allowed_writes: [dir], constraints: ["None"], required_checks: ["npm test"] },
    report_path: reportPath,
  };
};

const startDeliveryController = async (t: TestContext, workerTerminal: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const dir = tempDirectory(t);
  const scenario = join(dir, "delivery-scenario.json");
  writeFileSync(scenario, JSON.stringify({ core: { id: "core-9" }, terminals: [{}, workerTerminal], ...extra }));
  const env = { ...environmentFor(dir), SOCKET_HC_CONNECT: JSON.stringify(["node", fakeConnect, scenario]) };
  register(env, ["--terminal", "t1", "--name", "orch-a", "--role", "orchestrator", "--scope", dir]);
  const worker = register(env, ["--terminal", "t2", "--name", "worker-a", "--role", "worker", "--owner", "orch-a", "--scope", dir]);
  targetAdd(env, "worker-a");
  const child = spawn("node", [main, "controller"], { env, stdio: "ignore" });
  t.after(() => child.kill());
  const socketPath = join(dir, "run", "socket", "default.sock");
  await waitForSocket(socketPath, child);
  const owner = await connectController(socketPath, { terminal: "t1" });
  t.after(() => owner.close());
  const workerClient = await connectController(socketPath, { terminal: "t2" });
  t.after(() => workerClient.close());
  return { dir, owner, workerClient, worker };
};

test("controller hc: dispatch reaches an idle terminal and the report comes back", async (t) => {
  const { dir, owner, workerClient, worker } = await startDeliveryController(t, { status: { state: "idle" } });
  const dispatched = await owner.call("socket_task_dispatch", dispatchInput(dir, worker.instance_id, "d1"));
  assert.equal(dispatched.status, "ok", JSON.stringify(dispatched));
  const data = dispatched.data as { task_id: string; delivery_state: string; task_state: string };
  assert.equal(data.delivery_state, "activity_seen");
  assert.equal(data.task_state, "running");
  assert.match(JSON.stringify(dispatched.evidence), /hc terminal\.send worker-a/);

  const report = await workerClient.call("socket_report_submit", {
    request_id: "rp1",
    task_id: data.task_id,
    status: "done",
    report_path: join(dir, "report.md"),
    summary: "Done",
    checks: [{ check: "npm test", passed: true }],
  });
  assert.equal(report.status, "ok");
  const events = await owner.call("socket_events_read", { request_id: "e1", cursor: 0, limit: 10, wait_seconds: 0 });
  assert.match(JSON.stringify(events.data), /report_received/);
});

test("controller hc: a busy terminal stays queued and drains when it is idle", async (t) => {
  const { dir, owner, worker } = await startDeliveryController(
    t,
    { status: { state: "working" } },
    { reports: [{ terminal: "t2", status: { state: "idle" }, after_ms: 1500 }] },
  );
  const dispatched = await owner.call("socket_task_dispatch", dispatchInput(dir, worker.instance_id, "d2"));
  assert.equal(dispatched.status, "pending");
  let state = "";
  for (let tries = 0; tries < 80 && state !== "finished"; tries += 1) {
    await new Promise((done) => setTimeout(done, 100));
    const polled = await owner.call("socket_operation_get", { request_id: `g${tries}`, operation_id: dispatched.operation_id });
    state = (polled.data as { state?: string } | null)?.state ?? "";
  }
  assert.equal(state, "finished");
});
