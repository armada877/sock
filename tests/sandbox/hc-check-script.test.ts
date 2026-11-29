import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");

const extract = (names: string[]): string => names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");

function bash(program: string) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
}

const harness = (stubs: string, call: string) => `${extract(["cmd_hc_check"])}
  LOG=/dev/null
  LOG_DIR=/tmp
  CONTAINER=socket-demo
  HC_CHECK_PID=$$
  log() { echo "log: $*"; }
  usage() { echo usage; }
  ${stubs}
  ${call}; echo "status=$?"`;

const orderStubs = `
  container_running() { return 0; }
  start_hc_check() { echo start; HC_CHECK_PID=$$; (exit 0) & HC_CHECK_PID=$!; }
  wait_for_core_up() { echo core-up; }
  run_hc_egress() { echo egress; }
  release_hc_check() { echo release; }
  abort_hc_check() { echo abort; }
  cmd_down_quiet() { echo down; }
  print_hc_summary() { echo summary; }
  check_token() { echo token; }
  check_token_scope() { echo scope; }
`;

test("hc-check refuses extra arguments and prints the usage", () => {
  const result = bash(harness(orderStubs, "cmd_hc_check extra"));
  assert.match(result.stdout, /usage/);
  assert.match(result.stdout, /status=2/);
  assert.doesNotMatch(result.stdout, /start/);
});

test("hc-check refuses when the sandbox does not run", () => {
  const result = bash(harness(`${orderStubs}\ncontainer_running() { return 1; }`, "cmd_hc_check"));
  assert.match(result.stdout, /log: hc-check: the sandbox does not run/);
  assert.match(result.stdout, /status=1/);
  assert.doesNotMatch(result.stdout, /start/);
});

test("hc-check waits for the core, runs the egress check, then releases the check, then scans the token", () => {
  const result = bash(harness(orderStubs, "cmd_hc_check"));
  const steps = result.stdout.split("\n").filter((line) => !line.startsWith("log:") && !line.startsWith("status=") && line !== "");
  assert.deepEqual(steps, ["start", "core-up", "egress", "release", "summary", "token", "scope"]);
  assert.match(result.stdout, /status=0/);
});

test("hc-check stops the check, brings the sandbox down, and starts nothing more after an egress failure", () => {
  const result = bash(harness(`${orderStubs}\nrun_hc_egress() { echo egress; return 1; }`, "cmd_hc_check"));
  const steps = result.stdout.split("\n").filter((line) => !line.startsWith("log:") && !line.startsWith("status=") && line !== "");
  assert.deepEqual(steps, ["start", "core-up", "egress", "abort", "summary", "down", "token"]);
  assert.match(result.stdout, /log: hc-check: stopped after the egress failure; the sandbox is down/);
  assert.match(result.stdout, /status=1/);
});

test("the egress flags are separate files and the failure flag is not the done flag", () => {
  const source = spawnSync("cat", [SCRIPT], { encoding: "utf8" }).stdout;
  assert.match(source, /touch "\$HC_LIVE_DIR\/egress-done"/);
  assert.match(source, /touch "\$HC_LIVE_DIR\/egress-failed"/);
  const abort = spawnSync("sed", ["-n", "/^abort_hc_check()/,/^}/p", SCRIPT], { encoding: "utf8" }).stdout;
  assert.equal(abort.includes("egress-done"), false);
  const release = spawnSync("sed", ["-n", "/^release_hc_check()/,/^}/p", SCRIPT], { encoding: "utf8" }).stdout;
  assert.equal(release.includes("egress-failed"), false);
});

test("hc-check aborts the check and fails when the core does not come up", () => {
  const result = bash(harness(`${orderStubs}\nwait_for_core_up() { echo core-up; return 1; }`, "cmd_hc_check"));
  const steps = result.stdout.split("\n").filter((line) => !line.startsWith("log:") && !line.startsWith("status=") && line !== "");
  assert.deepEqual(steps, ["start", "core-up", "abort", "summary", "token"]);
  assert.match(result.stdout, /status=1/);
});

test("the usage text and the dispatch name hc-check", () => {
  const source = spawnSync("cat", [SCRIPT], { encoding: "utf8" }).stdout;
  assert.match(source, /\| check-token \| hc-check \| down/);
  assert.match(source, /^ {2}hc-check\) shift; cmd_hc_check "\$@" ;;$/m);
});

test("the egress result file records the gate and agent probes and fails when a probe connected", () => {
  const program = (reached: string) => `${extract(["json_list", "write_egress_results", "hc_out_dir_on_host"])}
    dir=$(mktemp -d)
    hc_out_dir_on_host() { echo "$dir/hc-live"; }
    check_egress() { GATE_REACHED="${reached}"; AGENT_REACHED=""; [ -z "${reached}" ]; }
    write_egress_results; echo "status=$?"
    cat "$dir/hc-live/egress.json"`;
  const clean = bash(program(""));
  assert.match(clean.stdout, /status=0/);
  assert.match(clean.stdout, /\{"passed":true,"gate_reachable":\[\],"agent_reachable":\[\]\}/);
  const hit = bash(program("192.168.0.1:80"));
  assert.match(hit.stdout, /status=1/);
  assert.match(hit.stdout, /"passed":false,"gate_reachable":\["192\.168\.0\.1:80"\]/);
});
