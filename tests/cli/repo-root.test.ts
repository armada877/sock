import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { registerAgent } from "../../src/interfaces/cli/register.ts";
import { openStore } from "../../src/store/index.ts";
import { makeSocketRoleResolve } from "../../src/tools/socket-role-resolve.ts";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { contextFor, worker } from "../tools/support.ts";

const base = { name: "worker-a", role: "worker", terminal: "t2", coreId: "core-1", repo: "socket" };

const resolveWith = (store: ReturnType<typeof openStore>, machineRolesPath: string) =>
  makeSocketRoleResolve({ repoRoot: (id) => store.repos.rootOf(id), machineRolesPath })(
    { request_id: "r1", role: "worker", repo_id: "socket" },
    contextFor(worker),
  );

test("--repo-root stores the root and role resolve reads the repo file from it", async (t) => {
  const root = tempDirectory(t, "socket-root-");
  writeFileSync(`${root}/socket-roles.toml`, `[worker]\nkind = "claude"\nmodel = "haiku"\n`);
  const store = openStore(":memory:");
  registerAgent(store, { ...base, scope: ["/somewhere/else"], repoRoot: root });
  assert.equal(store.repos.rootOf("socket"), root);
  const result = await resolveWith(store, `${root}/none.toml`);
  assert.deepEqual(result.data, { provider: "claude", model: "haiku", value_source: "repo_file" });
});

test("with no root row, role resolve uses no repo file, not the first scope path", async (t) => {
  const scope = tempDirectory(t, "socket-scope-");
  writeFileSync(`${scope}/socket-roles.toml`, `[worker]\nkind = "claude"\nmodel = "haiku"\n`);
  const store = openStore(":memory:");
  registerAgent(store, { ...base, scope: [scope] });
  const result = await resolveWith(store, `${scope}/none.toml`);
  assert.deepEqual(result.data, { provider: "claude", model: "sonnet", value_source: "default" });
});

test("--repo-root must be absolute, must exist, and needs --repo", () => {
  const store = openStore(":memory:");
  const args = { ...base, scope: ["/tmp/x"] };
  assert.throws(() => registerAgent(store, { ...args, repoRoot: "relative/dir" }), /not an absolute path/);
  assert.throws(() => registerAgent(store, { ...args, repoRoot: "/no/such/dir-socket" }), /not an existing directory/);
  assert.throws(() => registerAgent(store, { name: "w", role: "worker", terminal: "t5", coreId: "core-1", scope: [], repoRoot: tmpdir() }), /needs --repo/);
  assert.equal(store.agents.list().length, 0);
});
