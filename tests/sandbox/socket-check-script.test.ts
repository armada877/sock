import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");

const extract = (names: string[]): string => names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");

function bash(program: string) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
}

const harness = (stubs: string, call: string) => `${extract(["cmd_socket_check"])}
  LOG=/dev/null
  LOG_DIR=/tmp
  CONTAINER=socket-demo
  SOCKET_LIVE_OUT=/logs/socket-live
  HC_CHECK_PID=$$
  log() { echo "log: $*"; }
  usage() { echo usage; }
  ${stubs}
  ${call}; echo "status=$?"`;

const orderStubs = `
  container_running() { return 0; }
  reset_socket_check() { echo reset; }
  start_hc_check() { echo "start $HC_CHECK_SCRIPT $HC_OUT $HC_OUT_NAME"; (exit 0) & HC_CHECK_PID=$!; }
  wait_for_core_up() { echo core-up; }
  run_hc_egress() { echo egress; }
  release_hc_check() { echo release; }
  abort_hc_check() { echo abort; }
  cmd_down_quiet() { echo down; }
  print_hc_summary() { echo summary; }
  check_token() { echo token; }
  check_token_scope() { echo scope; }
`;

const steps = (stdout: string) => stdout.split("\n").filter((line) => !line.startsWith("log:") && !line.startsWith("status=") && line !== "");

test("socket-check refuses extra arguments and prints the usage", () => {
  const result = bash(harness(orderStubs, "cmd_socket_check extra"));
  assert.match(result.stdout, /usage/);
  assert.match(result.stdout, /status=2/);
  assert.doesNotMatch(result.stdout, /start/);
});

test("socket-check refuses when the sandbox does not run", () => {
  const result = bash(harness(`${orderStubs}\ncontainer_running() { return 1; }`, "cmd_socket_check"));
  assert.match(result.stdout, /log: socket-check: the sandbox does not run/);
  assert.match(result.stdout, /status=1/);
  assert.doesNotMatch(result.stdout, /start/);
});

test("socket-check resets the state, starts socket-live.ts, waits for the core, runs the egress check, releases, then scans the token", () => {
  const result = bash(harness(orderStubs, "cmd_socket_check"));
  assert.deepEqual(steps(result.stdout), ["reset", "start socket-live.ts /logs/socket-live socket-live", "core-up", "egress", "release", "summary", "token", "scope"]);
  assert.match(result.stdout, /status=0/);
});

test("socket-check stops the check, brings the sandbox down, and starts nothing more after an egress failure", () => {
  const result = bash(harness(`${orderStubs}\nrun_hc_egress() { echo egress; return 1; }`, "cmd_socket_check"));
  assert.deepEqual(steps(result.stdout), ["reset", "start socket-live.ts /logs/socket-live socket-live", "core-up", "egress", "abort", "summary", "down", "token"]);
  assert.match(result.stdout, /log: socket-check: stopped after the egress failure; the sandbox is down/);
  assert.match(result.stdout, /status=1/);
});

test("socket-check aborts the check and fails when the core does not come up", () => {
  const result = bash(harness(`${orderStubs}\nwait_for_core_up() { echo core-up; return 1; }`, "cmd_socket_check"));
  assert.deepEqual(steps(result.stdout), ["reset", "start socket-live.ts /logs/socket-live socket-live", "core-up", "abort", "summary", "token"]);
  assert.match(result.stdout, /status=1/);
});

test("the usage text and the dispatch name socket-check, and hc-check keeps its own script and folder", () => {
  const source = spawnSync("cat", [SCRIPT], { encoding: "utf8" }).stdout;
  assert.match(source, /\| status \| socket-check \| check-token \| hc-check \| down/);
  assert.match(source, /^ {2}socket-check\) shift; cmd_socket_check "\$@" ;;$/m);
  assert.match(source, /^HC_CHECK_SCRIPT=hc-live\.ts$/m);
  assert.match(source, /^HC_OUT_NAME=hc-live$/m);
  assert.match(source, /^HC_OUT=\/logs\/hc-live$/m);
});

test("the reset removes only the socket-live state and the hc state folders", () => {
  const source = spawnSync("cat", [SCRIPT], { encoding: "utf8" }).stdout;
  assert.match(source, /^SOCKET_LIVE_RESET="\/tmp\/socket-live \/tmp\/hc-state\/socket \/tmp\/hc-run\/socket"$/m);
  const program = `${extract(["reset_socket_check"])}
    in_agent() { echo "$@"; }
    SOCKET_LIVE_RESET="/a /b"
    reset_socket_check`;
  assert.equal(bash(program).stdout.trim(), "rm -rf /a /b");
});

test("the sandbox spec does not name a backend option", () => {
  const spec = readFileSync(join(import.meta.dirname, "../../docs/specs/sandbox.md"), "utf8");
  assert.doesNotMatch(spec, /--backend/);
});
