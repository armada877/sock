import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { openStore } from "../../src/store/index.ts";
import { agentFor, tempDirectory } from "../controller-ops/helpers.ts";

const main = resolve(import.meta.dirname, "../../src/interfaces/cli/main.ts");
const fakeConnect = resolve(import.meta.dirname, "../hc/fake-connect.ts");

test("controller hc writes agent_status_changed for a registered terminal", async (t) => {
  const dir = tempDirectory(t);
  const scenario = join(dir, "scenario.json");
  writeFileSync(
    scenario,
    JSON.stringify({
      core: { id: "core-9" },
      terminals: [{ address: "t1" }, { address: "t2" }],
      reports: [
        { terminal: "t2", status: { state: "working" }, after_ms: 1500 },
        { terminal: "t2", status: { state: "idle" }, after_ms: 2500 },
      ],
    }),
  );
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(dir, "state"),
    XDG_RUNTIME_DIR: join(dir, "run"),
    SOCKET_HC_CONNECT: JSON.stringify(["node", fakeConnect, scenario]),
  };
  const dbPath = join(dir, "state", "socket", "default.db");
  mkdirSync(dirname(dbPath), { recursive: true });
  const seed = openStore(dbPath);
  seed.agents.add(agentFor("orch", "t1", { role: "orchestrator", core_id: "core-9", address: "t1" }));
  seed.agents.add(agentFor("worker", "t1", { owner_id: "agent-orch", core_id: "core-9", address: "t2" }));
  seed.close();

  const child = spawn("node", [main, "controller"], { env, stdio: "ignore" });
  t.after(() => child.kill());

  const reader = openStore(dbPath);
  t.after(() => reader.close());
  const deadline = Date.now() + 8000;
  let kinds: string[] = [];
  while (Date.now() < deadline) {
    kinds = reader.events.readAfter("agent-orch", 0, 10).map((event) => event.kind);
    if (kinds.length >= 2) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert.deepEqual(kinds, ["agent_status_changed", "agent_status_changed"]);
  const events = reader.events.readAfter("agent-orch", 0, 10);
  assert.equal(events[0]?.payload.source, "hc event");
  assert.equal(events[0]?.payload.to, "working");
  assert.equal(events[1]?.payload.to, "idle");
});
