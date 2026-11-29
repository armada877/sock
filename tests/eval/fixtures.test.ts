import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { fixturesRoot, tasks, type TaskId } from "../integration/eval-tasks.ts";

function copyFixture(t: TestContext, id: TaskId): string {
  const sandbox = tempDirectory(t, "socket-fixture-");
  const fixture = tasks[id].fixture;
  if (fixture !== null) cpSync(join(fixturesRoot, fixture), sandbox, { recursive: true });
  return sandbox;
}

test("T1, T4, T5, and O1 start without any output file", (t) => {
  for (const id of ["T1", "T4", "T5", "O1"] as const) {
    const sandbox = copyFixture(t, id);
    assert.deepEqual(readdirSync(sandbox), []);
    assert.notDeepEqual(tasks[id].check(sandbox), []);
  }
});

test("T2 starts with a failing test and the check names it", (t) => {
  const sandbox = copyFixture(t, "T2");
  assert.deepEqual(tasks.T2.check(sandbox), ["node --test fails"]);
});

test("T2 passes after the fix and fails when the test file changes", (t) => {
  const sandbox = copyFixture(t, "T2");
  const fixed = "export function average(numbers) {\n  if (numbers.length === 0) return 0;\n  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;\n}\n";
  writeFileSync(join(sandbox, "average.js"), fixed);
  assert.deepEqual(tasks.T2.check(sandbox), []);
  writeFileSync(join(sandbox, "average.test.js"), "import { test } from 'node:test';\ntest('x', () => {});\n");
  assert.deepEqual(tasks.T2.check(sandbox), ["test file changed"]);
});

test("T3 starts with the old name and a failing test", (t) => {
  const sandbox = copyFixture(t, "T3");
  const reasons = tasks.T3.check(sandbox);
  assert.equal(reasons.length, 2);
  assert.match(reasons[0]!, /old name present in .*pricing\.js/);
  assert.equal(reasons[1], "node --test fails");
});

test("T3 passes after the rename in all three files", (t) => {
  const sandbox = copyFixture(t, "T3");
  for (const name of ["pricing.js", "invoice.js", "summary.js"]) {
    const path = join(sandbox, name);
    assert.ok(existsSync(path));
    writeFileSync(path, readFileText(path).replaceAll("computeTotal", "sumPrices"));
  }
  assert.deepEqual(tasks.T3.check(sandbox), []);
});

test("T4 prompt gives the old instance and the role worker, and T5 has two workers", () => {
  const prompt = tasks.T4.orchestratorPrompt("/box", { "ev-worker": "inst-old" });
  assert.match(prompt, /expected_instance_id inst-old/);
  assert.match(prompt, /role worker/);
  assert.doesNotMatch(prompt, /developer/);
  assert.deepEqual(tasks.T5.workers, ["ev-worker", "ev-worker2"]);
  const t5 = tasks.T5.orchestratorPrompt("/box", { "ev-worker": "inst-1", "ev-worker2": "inst-2" });
  assert.match(t5, /inst-1/);
  assert.match(t5, /inst-2/);
});

function readFileText(path: string): string {
  return readFileSync(path, "utf8");
}

test("the owner prompts give no instance ID, request_id, scope, or write list", () => {
  for (const id of ["O1", "O2", "O3"] as const) {
    const prompt = tasks[id].orchestratorPrompt("/box", { "ev-worker": "inst-1" });
    assert.doesNotMatch(prompt, /inst-1|instance|request_id|scope|allowed_writes|socket_|expected_/i);
    assert.match(prompt, /ev-worker/);
    assert.match(prompt, /\/box\/report\.md/);
  }
});

test("the owner tasks use the fixtures and checks of T1 to T3", (t) => {
  assert.equal(tasks.O1.fixture, null);
  assert.equal(tasks.O2.fixture, "T2");
  assert.equal(tasks.O3.fixture, "T3");
  assert.deepEqual(tasks.O2.check(copyFixture(t, "O2")), ["node --test fails"]);
});

test("the rename check fails on an empty directory", (t) => {
  const sandbox = tempDirectory(t, "socket-empty-");
  assert.ok(tasks.O3.check(sandbox).includes("new name absent"));
});
