import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HcError, makeHcLink, spawnHcConnect, type HcTransport } from "../../src/adapters/hc/link.ts";
import type { HcNotification } from "../../src/adapters/hc/schemas.ts";
import { makeFakeCore } from "../hc/fake-core.ts";

const linkTo = (core: ReturnType<typeof makeFakeCore>, timeoutMs?: number) => makeHcLink(core.connect(), { timeoutMs });

const scriptedTransport = () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const written: string[] = [];
  output.on("data", (chunk: Buffer) => written.push(chunk.toString()));
  const transport: HcTransport = { input, output, close: () => input.end() };
  return { transport, input, written };
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("hello, server.status, terminal.list and terminal.get work through the fake core", async () => {
  const core = makeFakeCore({ id: "core-9", name: "host" });
  const added = core.addTerminal({ labels: { role: "worker" } });
  const link = linkTo(core);
  assert.equal((await link.call("hello", {})).core.name, "host");
  assert.equal((await link.call("server.status", {})).live, 1);
  const list = await link.call("terminal.list", {});
  assert.equal(list.terminals[0]?.address, added.address);
  assert.deepEqual((await link.call("terminal.list", { labels: { role: "other" } })).terminals, []);
  assert.equal((await link.call("terminal.get", { terminal: String(added.address) })).labels.role, "worker");
  link.close();
});

test("two parallel calls get the right replies", async () => {
  const core = makeFakeCore();
  const first = core.addTerminal();
  const second = core.addTerminal();
  const link = linkTo(core);
  const [a, b] = await Promise.all([
    link.call("terminal.get", { terminal: String(second.address) }),
    link.call("terminal.get", { terminal: String(first.address) }),
  ]);
  assert.equal(a.address, second.address);
  assert.equal(b.address, first.address);
  link.close();
});

test("each error kind maps to its HcError code", async () => {
  const core = makeFakeCore();
  core.addTerminal();
  const link = linkTo(core);
  const cases: Array<[string, string]> = [
    ["not_found", "hc_not_found"],
    ["conflict", "hc_conflict"],
    ["blocked", "hc_blocked"],
    ["finished", "hc_finished"],
    ["invalid_params", "hc_rejected"],
  ];
  for (const [kind, code] of cases) {
    core.failNext("terminal.list", kind);
    await assert.rejects(link.call("terminal.list", {}), (error: HcError) => {
      assert.equal(error.code, code);
      assert.equal(error.kind, kind);
      assert.equal(error.hint, "injected");
      return true;
    });
  }
  await assert.rejects(link.call("terminal.get", { terminal: "t99" }), { code: "hc_not_found" });
  link.close();
});

test("a result that breaks the schema gives hc_reply_invalid", async () => {
  const { transport, input, written } = scriptedTransport();
  const link = makeHcLink(transport);
  const pending = link.call("server.status", {});
  await tick();
  const id = (JSON.parse(written.join("")) as { id: number }).id;
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: { nope: true } })}\n`);
  await assert.rejects(pending, { code: "hc_reply_invalid" });
  link.close();
});

test("parameters that break the schema give hc_params_invalid without a write", async () => {
  const { transport, written } = scriptedTransport();
  const link = makeHcLink(transport);
  await assert.rejects(link.call("terminal.get", {} as never), { code: "hc_params_invalid" });
  assert.deepEqual(written, []);
  link.close();
});

test("ids start at 1 and rise by one", async () => {
  const { transport, written } = scriptedTransport();
  const link = makeHcLink(transport, { timeoutMs: 20 });
  const first = link.call("server.status", {}).catch(() => undefined);
  const second = link.call("server.status", {}).catch(() => undefined);
  await Promise.all([first, second]);
  const ids = written.join("").trim().split("\n").map((line) => (JSON.parse(line) as { id: number }).id);
  assert.deepEqual(ids, [1, 2]);
});

test("a timeout rejects only the call that timed out", async () => {
  const { transport, input, written } = scriptedTransport();
  const link = makeHcLink(transport, { timeoutMs: 1000 });
  const slow = link.call("server.status", {}, 20);
  const other = link.call("hello", {});
  await assert.rejects(slow, { code: "hc_unavailable" });
  const id = (JSON.parse(written.join("").trim().split("\n")[1] as string) as { id: number }).id;
  const core = { id: "c", name: "n" };
  input.write(
    `${JSON.stringify({ jsonrpc: "2.0", id, result: { generation: 1, version: "1", core, framed: false, methods: [], features: [] } })}\n`,
  );
  assert.equal((await other).core.name, "n");
  link.close();
});

test("a closed transport rejects all pending calls with hc_unavailable", async () => {
  const { transport, input } = scriptedTransport();
  const link = makeHcLink(transport);
  const pending = [link.call("server.status", {}), link.call("hello", {})].map((call) => assert.rejects(call, { code: "hc_unavailable" }));
  input.end();
  await Promise.all(pending);
});

test("a subscriber gets event, heartbeat and missed notifications in order", async () => {
  const core = makeFakeCore();
  const terminal = core.addTerminal();
  const address = String(terminal.address);
  const link = linkTo(core);
  const received: HcNotification[] = [];
  link.onNotification((notification) => received.push(notification));
  const snapshot = await link.call("events.subscribe", {});
  assert.equal(snapshot.terminals.length, 1);

  core.report(address, { state: "working" });
  core.heartbeat();
  core.dropEvents(2);
  core.report(address, { state: "done" });
  core.label(address, { role: "worker" });
  await tick();

  assert.deepEqual(
    received.map((notification) => notification.method),
    ["event", "heartbeat", "missed", "event"],
  );
  const first = received[0];
  assert.ok(first?.method === "event" && first.params.type === "status");
  const last = received[2];
  assert.ok(last?.method === "missed" && last.params.terminals.length === 1);
  link.close();
});

test("two links reach one core", async () => {
  const core = makeFakeCore();
  const terminal = core.addTerminal();
  const one = linkTo(core);
  const two = linkTo(core);
  const seen: string[] = [];
  two.onNotification((notification) => seen.push(notification.method));
  await two.call("events.subscribe", {});
  await one.call("terminal.label", { terminal: String(terminal.address), labels: { a: "b" } });
  await tick();
  assert.deepEqual(seen, ["event"]);
  one.close();
  two.close();
});

test("spawnHcConnect talks to the fake core script", async () => {
  const directory = mkdtempSync(join(tmpdir(), "hc-scenario-"));
  const scenario = join(directory, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ core: { id: "core-s", name: "spawned" }, terminals: [{ labels: { role: "worker" } }] }));
  const script = fileURLToPath(new URL("../hc/fake-connect.ts", import.meta.url));
  const link = makeHcLink(spawnHcConnect(["node", script, scenario]));
  assert.equal((await link.call("hello", {})).core.name, "spawned");
  assert.equal((await link.call("terminal.list", {})).terminals.length, 1);
  link.close();
});

test("spawnHcConnect with a missing program gives hc_unavailable", async () => {
  const link = makeHcLink(spawnHcConnect(["socket-no-such-program-hc"]));
  await assert.rejects(link.call("hello", {}), { code: "hc_unavailable" });
  link.close();
});

test("onClose runs once at the end and at once after the end", async () => {
  const { transport, input } = scriptedTransport();
  const link = makeHcLink(transport);
  let calls = 0;
  link.onClose(() => {
    calls += 1;
  });
  input.end();
  input.destroy();
  await tick();
  assert.equal(calls, 1);
  let late = 0;
  link.onClose(() => {
    late += 1;
  });
  assert.equal(late, 0);
  await tick();
  assert.equal(late, 1);
});
