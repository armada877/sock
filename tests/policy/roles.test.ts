import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { makeSocketRoleResolve } from "../../src/tools/socket-role-resolve.ts";
import { parseRoles, resolveRole, RolesFileError } from "../../src/policy/roles.ts";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { contextFor, worker } from "../tools/support.ts";

const machineFixture = readFileSync(new URL("../fixtures/roles/machine-roles.toml", import.meta.url), "utf8");
const repoClaudeWorker = `[worker]\nkind = "claude"\n`;

const workspace = (t: TestContext, files: { repo?: string; machine?: string }) => {
  const directory = tempDirectory(t, "socket-roles-");
  if (files.repo !== undefined) writeFileSync(`${directory}/socket-roles.toml`, files.repo);
  if (files.machine !== undefined) writeFileSync(`${directory}/machine.toml`, files.machine);
  return { repoRoot: () => directory, machineRolesPath: `${directory}/machine.toml` };
};

const resolve = (deps: ReturnType<typeof workspace>, role: "worker" | "orchestrator", extra = {}) =>
  makeSocketRoleResolve(deps)({ request_id: "r1", role, repo_id: "socket", ...extra }, contextFor(worker));

test("default: Claude worker gets sonnet and other roles get opus", async (t) => {
  const deps = workspace(t, {});
  const workerResult = await resolve(deps, "worker");
  assert.deepEqual(workerResult.data, { provider: "claude", model: "sonnet", value_source: "default" });
  const orchestratorResult = await resolve(deps, "orchestrator");
  assert.deepEqual(orchestratorResult.data, { provider: "claude", model: "opus", value_source: "default" });
});

test("the machine file alone gives a pi worker with no model", async (t) => {
  const result = await resolve(workspace(t, { machine: machineFixture }), "worker");
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "model_unknown");
});

test("the machine file sets Claude roles with default models", async (t) => {
  const result = await resolve(workspace(t, { machine: machineFixture }), "orchestrator");
  assert.deepEqual(result.data, { provider: "claude", model: "opus", value_source: "machine_file" });
});

test("the repo file plus the machine file gives a Claude worker", async (t) => {
  const result = await resolve(workspace(t, { repo: repoClaudeWorker, machine: machineFixture }), "worker");
  assert.deepEqual(result.data, { provider: "claude", model: "sonnet", value_source: "repo_file" });
});

test("a model from a layer with another provider is skipped", async (t) => {
  const deps = workspace(t, { repo: `[worker]\nkind = "pi"\nmodel = "gpt-x"\n`, machine: `[worker]\nkind = "claude"\nmodel = "haiku"\n` });
  const result = await resolve(deps, "worker");
  assert.deepEqual(result.data, { provider: "pi", model: "gpt-x", value_source: "repo_file" });
  const skipped = await resolve(workspace(t, { repo: `[worker]\nkind = "claude"\n`, machine: `[worker]\nkind = "pi"\nmodel = "gpt-x"\n` }), "worker");
  assert.deepEqual(skipped.data, { provider: "claude", model: "sonnet", value_source: "repo_file" });
});

test("a task override with only a model keeps the machine provider", async (t) => {
  const result = await resolve(workspace(t, { machine: machineFixture }), "worker", { task_override: { model: "gpt-x" } });
  assert.deepEqual(result.data, { provider: "pi", model: "gpt-x", value_source: "task_override" });
});

test("task_override beats repo_file", async (t) => {
  const result = await resolve(workspace(t, { repo: `[worker]\nkind = "claude"\nmodel = "haiku"\n` }), "worker", {
    task_override: { provider: "claude", model: "opus" },
  });
  assert.deepEqual(result.data, { provider: "claude", model: "opus", value_source: "task_override" });
});

test("repo_file model beats machine_file model", async (t) => {
  const result = await resolve(
    workspace(t, { repo: `[worker]\nmodel = "haiku"\n`, machine: `[worker]\nkind = "claude"\nmodel = "opus"\n` }),
    "worker",
  );
  assert.deepEqual(result.data, { provider: "claude", model: "haiku", value_source: "repo_file" });
});

test("needs_user: pi with no model", async (t) => {
  const result = await resolve(workspace(t, { machine: `[worker]\nkind = "pi"\n` }), "worker");
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "model_unknown");
});

test("failed: an invalid file", async (t) => {
  const bad = await resolve(workspace(t, { repo: "[roles.worker\n" }), "worker");
  assert.equal(bad.status, "failed");
  assert.equal(bad.error?.code, "roles_file_invalid");
  const unknownRole = await resolve(workspace(t, { machine: `[boss]\nmodel = "x"\n` }), "worker");
  assert.equal(unknownRole.error?.code, "roles_file_invalid");
  const unknownKey = await resolve(workspace(t, { machine: `[worker]\nprovider = "claude"\n` }), "worker");
  assert.equal(unknownKey.error?.code, "roles_file_invalid");
  const oldFormat = await resolve(workspace(t, { repo: `[roles.worker]\nkind = "claude"\n` }), "worker");
  assert.equal(oldFormat.error?.code, "roles_file_invalid");
});

test("the parser and the resolver work without files", () => {
  assert.deepEqual(parseRoles(""), {});
  assert.throws(() => parseRoles("= nope"), RolesFileError);
  assert.equal(resolveRole("worker", {}).model, "sonnet");
});

test("a pi worker with no model needs the user", async (t) => {
  const result = await resolve(workspace(t, { repo: `[worker]\nkind = "pi"\n` }), "worker");
  assert.equal(result.status, "needs_user");
  assert.equal(result.error?.code, "model_unknown");
});

test("a pi worker with a model resolves", async (t) => {
  const result = await resolve(workspace(t, { repo: `[worker]\nkind = "pi"\nmodel = "qwen3.6:35b-a3b-coding"\n` }), "worker");
  assert.deepEqual(result.data, { provider: "pi", model: "qwen3.6:35b-a3b-coding", value_source: "repo_file" });
});
