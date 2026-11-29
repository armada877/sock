import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHcHost } from "../../src/adapters/hc/host.ts";
import { openHcCore, type HcCore } from "../../src/adapters/hc/core.ts";
import { HcError, makeHcLink } from "../../src/adapters/hc/link.ts";
import { makeFakeCore } from "../hc/fake-core.ts";
import { record } from "../tools/support.ts";

const connect = async (options = {}) => {
  const fake = makeFakeCore(options);
  const core = await openHcCore(() => makeHcLink(fake.connect()));
  return { fake, core, host: makeHcHost(core) };
};

const agentAt = (address: string, coreId = "core-1") => record({ core_id: coreId, address });

const withHello = (core: HcCore, changes: Partial<HcCore["hello"]>): HcCore => ({ ...core, hello: { ...core.hello, ...changes } });

test("list: gives only live terminals with a core key", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const first = fake.addTerminal({ name: "one", cwd: "/work/a" });
  const second = fake.addTerminal({});
  fake.finish(String(second.address));
  const listed = await host.list();
  assert.deepEqual(listed.map((item) => item.key), [{ core_id: "core-1", address: first.address }]);
  assert.equal(listed[0]?.name, "one");
  assert.equal(listed[0]?.cwd, "/work/a");
});

test("list: the foreground directory wins over the terminal directory", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  fake.addTerminal({ cwd: "/work", foreground: { pid: 5, name: "claude", argv: ["claude"], cwd: "/work/deep" } });
  assert.equal((await host.list())[0]?.cwd, "/work/deep");
});

test("get: a live terminal", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const added = fake.addTerminal({});
  const got = await host.get(agentAt(String(added.address)));
  assert.deepEqual(got.key, { core_id: "core-1", address: added.address });
});

test("get: a finished terminal is not found", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const added = fake.addTerminal({});
  fake.finish(String(added.address));
  await assert.rejects(host.get(agentAt(String(added.address))), (error: HcError) => error.code === "hc_not_found");
});

test("get: an unknown address is not found", async (t) => {
  const { core, host } = await connect();
  t.after(() => core.link.close());
  await assert.rejects(host.get(agentAt("t99")), (error: HcError) => error.code === "hc_not_found");
});

test("get: a record for another core is not found", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const added = fake.addTerminal({});
  await assert.rejects(host.get(agentAt(String(added.address), "core-2")), (error: HcError) => error.code === "hc_not_found");
});

test("get: a record with no address is not found", async (t) => {
  const { core, host } = await connect();
  t.after(() => core.link.close());
  const noAddress = record({ core_id: "core-1", address: undefined });
  await assert.rejects(host.get(noAddress), (error: HcError) => error.code === "hc_not_found");
});

test("read: a complete read is not truncated", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const added = fake.addTerminal({ screen: "a\nb\n" });
  const read = await host.read(agentAt(String(added.address)), "recent", 10);
  assert.deepEqual(read, { text: "a\nb\n", truncated: false });
});

test("read: an incomplete read is truncated", async () => {
  const link = {
    call: async () => ({ text: "x", complete: false, how: "screen" }),
    onNotification: () => undefined,
    close: () => undefined,
  } as unknown as HcCore["link"];
  const host = makeHcHost({ link, coreId: () => "core-1", setCoreId: () => undefined, hello: {} as HcCore["hello"] });
  const read = await host.read(agentAt("t1"), "visible", 5);
  assert.deepEqual(read, { text: "x", truncated: true });
});

test("info: a compatible core", async (t) => {
  const { core, host } = await connect();
  t.after(() => core.link.close());
  assert.deepEqual(await host.info(), { version: "0.1.15", compatible: true, healthy: true });
});

test("info: a missing method is not compatible", async (t) => {
  const { core } = await connect();
  t.after(() => core.link.close());
  const methods = core.hello.methods.filter((method) => method !== "terminal.read");
  assert.equal((await makeHcHost(withHello(core, { methods })).info()).compatible, false);
});

test("info: generation 2 is not compatible", async (t) => {
  const { core } = await connect();
  t.after(() => core.link.close());
  const info = await makeHcHost(withHello(core, { generation: 2 })).info();
  assert.equal(info.compatible, false);
});

test("info: an unavailable hc is unhealthy and not compatible", async () => {
  const { core, host } = await connect();
  core.link.close();
  const info = await host.info();
  assert.equal(info.healthy, false);
  assert.equal(info.compatible, false);
});

for (const word of ["idle", "working", "blocked", "done", "error"] as const) {
  test(`status: ${word} is passed through`, async (t) => {
    const { fake, core, host } = await connect();
    t.after(() => core.link.close());
    const added = fake.addTerminal({});
    fake.report(String(added.address), { state: word });
    assert.equal((await host.list())[0]?.status, word);
  });
}

test("status: an unknown word gives null", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const added = fake.addTerminal({});
  fake.report(String(added.address), { state: "sleeping" });
  assert.equal((await host.list())[0]?.status, null);
});

test("status: no status gives null", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  fake.addTerminal({});
  assert.equal((await host.list())[0]?.status, null);
});

test("blocked kind: present only when blocked", async (t) => {
  const { fake, core, host } = await connect();
  t.after(() => core.link.close());
  const blocked = fake.addTerminal({});
  const working = fake.addTerminal({});
  fake.report(String(blocked.address), { state: "blocked", kind: "permission" });
  fake.report(String(working.address), { state: "working", kind: "permission" });
  const byAddress = new Map((await host.list()).map((item) => [(item.key as { address: string }).address, item]));
  assert.equal(byAddress.get(String(blocked.address))?.blocked_kind, "permission");
  assert.equal(byAddress.get(String(working.address))?.blocked_kind, null);
});

test("evidence: names the hc calls", async (t) => {
  const { core, host } = await connect();
  t.after(() => core.link.close());
  assert.equal(host.evidence.info, "hc server.status");
  assert.equal(host.evidence.list, "hc terminal.list");
  assert.equal(host.evidence.get("w"), "hc terminal.get w");
  assert.equal(host.evidence.read("w", "recent", 7), "hc terminal.read w --lines 7");
});
