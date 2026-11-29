import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  claudeTokenUse,
  filterTokenMetrics,
  formatTokenLines,
  listenerVerdict,
  parseFilteredLines,
  parseListeners,
  portSettingVerdict,
  proxyConnectVerdict,
  KNOWN_START_NAMES,
  refusedLines,
  splitAtMark,
  refusedNames,
  refusedVerdict,
} from "../integration/eval-claude-tokens.ts";
import { tokensForRole } from "../integration/eval-measures.ts";

const TOOL = join(import.meta.dirname, "../integration/eval-claude-tokens.ts");
const EVAL_SCRIPT = join(import.meta.dirname, "../integration/v0-eval.sh");
const SANDBOX_SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");

const SAMPLE = [
  "# HELP claude_code_token_usage_tokens_total Number of tokens used",
  "# TYPE claude_code_token_usage_tokens_total counter",
  'claude_code_token_usage_tokens_total{type="input",model="claude-haiku-5-5",user_email="a@b.c",organization_id="org-1"} 12 1700000000',
  'claude_code_token_usage_tokens_total{type="output",model="claude-haiku-5-5",account_uuid="u-1"} 30',
  'claude_code_token_usage_tokens_total{type="cacheRead",model="claude-haiku-5-5"} 100',
  'claude_code_token_usage_tokens_total{type="cacheCreation",model="claude-haiku-5-5"} 7',
  'claude_code_session_count_total{user_email="a@b.c"} 1',
  'claude_code_token_usage_tokens_total{type="input",model="my secret prompt text"} 5',
  'target_info{prompt="please read my diary"} 1',
].join("\n");

test("the metric filter keeps type, model, and number and drops every other label and line", () => {
  const output = formatTokenLines(filterTokenMetrics(SAMPLE));
  assert.equal(
    output,
    [
      "type=input model=claude-haiku-5-5 value=12",
      "type=output model=claude-haiku-5-5 value=30",
      "type=cacheRead model=claude-haiku-5-5 value=100",
      "type=cacheCreation model=claude-haiku-5-5 value=7",
      "",
    ].join("\n"),
  );
  for (const forbidden of ["a@b.c", "org-1", "u-1", "diary", "secret"]) assert.ok(!output.includes(forbidden), forbidden);
});

test("the filter command reads the pipe and prints only the filtered lines", () => {
  const result = spawnSync("node", [TOOL, "filter-metrics"], { input: SAMPLE, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.includes("@"), false);
  assert.equal(parseFilteredLines(result.stdout).length, 4);
});

test("claude token use sums the four types", () => {
  assert.deepEqual(claudeTokenUse(filterTokenMetrics(SAMPLE)), { input: 12, output: 30, cache_read: 100, cache_write: 7 });
});

test("a claude token entry makes the role mean recorded", () => {
  const row = {
    task_state_counts: undefined,
    agents: { "ev-orch": {}, "ev-worker": {} },
    tokens: {
      "ev-orch": { role: "owner", input: 1, output: 1, cache_read: 0, cache_write: 0, source: "otel-prometheus" },
      "ev-worker": { role: "worker", input: 2, output: 2, cache_read: 0, cache_write: 0, source: "otel-prometheus" },
    },
  };
  assert.equal(tokensForRole([row], "owner"), "2");
  assert.equal(tokensForRole([{ ...row, tokens: { "ev-orch": row.tokens["ev-orch"] } }], null), "not recorded");
});

const TABLE = (rows: string[]) => ["  sl  local_address rem_address   st", ...rows].join("\n");
const row = (address: string, port: number, state = "0A") => `   0: ${address}:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${state} 00000000:00000000`;

test("listeners parse only the listen state", () => {
  const listeners = parseListeners(TABLE([row("0100007F", 9464), row("0100007F", 9465, "01")]));
  assert.deepEqual(listeners, [{ address: "0100007F", port: 9464 }]);
});

test("the listener check passes with each port once on loopback", () => {
  const before = parseListeners(TABLE([row("0100007F", 3000)]));
  const after = parseListeners(TABLE([row("0100007F", 3000), row("0100007F", 9464), row("0100007F", 9465)]));
  assert.equal(listenerVerdict(before, after, [9464, 9465]).ok, true);
});

test("the listener check fails on an empty list, a wide address, a double, and a new port", () => {
  const before = parseListeners(TABLE([]));
  const check = (rows: string[], ports = [9464]) => listenerVerdict(before, parseListeners(TABLE(rows)), ports);
  assert.equal(check([]).ok, false);
  assert.equal(check([row("00000000", 9464)]).ok, false);
  assert.equal(check([row("0100007F", 9464), row("00000000", 9464)]).ok, false);
  assert.equal(check([row("0000000000000000", 9464)]).ok, false);
  assert.equal(check([row("0100007F", 9464), row("0100007F", 4444)]).ok, false);
  assert.equal(check([row("0100007F", 9464), row("0100007F", 9464)]).ok, false);
});

test("refused names come from the proxy log and the control must be present", () => {
  const log = [
    'NOTICE Apr 1 12:00:00 [1]: Proxying refused on filtered domain "refused-control.invalid"',
    'NOTICE Apr 1 12:00:01 [1]: Proxying refused on filtered domain "refused-control.invalid"',
    "INFO unrelated line",
  ].join("\n");
  const names = refusedNames(log);
  assert.deepEqual(names, ["refused-control.invalid", "refused-control.invalid"]);
  assert.equal(refusedVerdict(names, "refused-control.invalid").ok, true);
  assert.equal(refusedVerdict([], "refused-control.invalid").ok, false);
  const extra = refusedVerdict([...names, "telemetry.example.net"], "refused-control.invalid");
  assert.equal(extra.ok, false);
  assert.deepEqual(extra.problems, ["refused name telemetry.example.net"]);
});

test("the sb-proxy connect check needs a resolving name and a refused or timed out result", () => {
  assert.equal(proxyConnectVerdict({ resolves: true, result: "refused" }).ok, true);
  assert.equal(proxyConnectVerdict({ resolves: true, result: "timed out" }).ok, true);
  assert.equal(proxyConnectVerdict({ resolves: true, result: "connected" }).ok, false);
  assert.equal(proxyConnectVerdict({ resolves: false, result: "refused" }).ok, false);
});

test("the port check fails on a silent port and on equal counts on two ports", () => {
  const lines = (value: number) => [{ type: "input", model: "m", value }];
  assert.equal(portSettingVerdict([{ port: 9464, lines: lines(1) }, { port: 9465, lines: lines(2) }]).ok, true);
  assert.equal(portSettingVerdict([{ port: 9464, lines: lines(1) }, { port: 9465, lines: null }]).ok, false);
  assert.equal(portSettingVerdict([{ port: 9464, lines: lines(1) }, { port: 9465, lines: lines(1) }]).ok, false);
});

test("the eval accepts EVAL_CLAUDE_TOKENS only as unset or exactly 1", () => {
  const run = (value: string | undefined) =>
    spawnSync("bash", [EVAL_SCRIPT, "A", "T1", "1"], {
      env: { PATH: process.env.PATH ?? "", ...(value === undefined ? {} : { EVAL_CLAUDE_TOKENS: value }) },
      encoding: "utf8",
    });
  for (const bad of ["", "0", "true", "11", " 1"]) {
    const result = run(bad);
    assert.equal(result.status, 6, JSON.stringify(bad));
    assert.match(result.stderr, /accepts only the value 1/);
  }
  const host = run("1");
  assert.equal(host.status, 4);
  assert.match(host.stderr, /EVAL_CLAUDE_TOKENS=1 needs the sandbox container/);
});

test("the eval guard stops EVAL_CLAUDE_TOKENS=1 when the sandbox facts are missing, also with EVAL_WHERE=sandbox", () => {
  const result = spawnSync("bash", [EVAL_SCRIPT, "A", "T1", "1"], {
    env: { PATH: process.env.PATH ?? "", EVAL_CLAUDE_TOKENS: "1", EVAL_WHERE: "sandbox", HOME: "/home/someone" },
    encoding: "utf8",
  });
  assert.equal(result.status, 4);
});

test("the sandbox script refuses a bad EVAL_CLAUDE_TOKENS before any podman call", () => {
  const result = spawnSync("bash", [SANDBOX_SCRIPT, "status"], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", EVAL_CLAUDE_TOKENS: "yes" },
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /EVAL_CLAUDE_TOKENS accepts only the value 1/);
});

test("the eval removes every telemetry log and export variable and sets only the metrics exporter", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  for (const name of ["OTEL_LOG_USER_PROMPTS", "OTEL_LOG_TOOL_DETAILS", "OTEL_LOG_TOOL_CONTENT", "OTEL_LOG_RAW_API_BODIES", "OTEL_LOG_ASSISTANT_RESPONSES", "OTEL_RESOURCE_ATTRIBUTES", "OTEL_EXPORTER_OTLP_ENDPOINT"]) {
    assert.match(source, new RegExp(`TELEMETRY_UNSET=\\(.*\\b${name}\\b`));
  }
  assert.match(source, /OTEL_METRICS_EXPORTER=prometheus/);
  assert.match(source, /OTEL_EXPORTER_PROMETHEUS_HOST=127\.0\.0\.1/);
  assert.doesNotMatch(source, /OTEL_LOGS_EXPORTER=|OTEL_TRACES_EXPORTER=[a-z]/);
});

test("the eval filters the scrape in the same pipe as curl and writes no raw metrics", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(source, /curl -s -m 5 "http:\/\/127\.0\.0\.1:\$port\/metrics" \| clean_env node "\$TOKENS_TOOL" filter-metrics >/);
  assert.doesNotMatch(source, /curl [^\n]*\/metrics[^|\n]*>/);
  assert.doesNotMatch(source, /curl [^\n]*\/metrics[^\n]*tee/);
});

test("the default eval adds no telemetry environment", () => {
  const program = `CLAUDE_TOKENS=off\n${["claude_port", "telemetry_env_args"].map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${EVAL_SCRIPT}')"`).join("\n")}\ntelemetry_env_args ev-orch`;
  const result = spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
  assert.equal(result.stdout, "");
});

test("the eval gives each Claude agent its own port when the setting is on", () => {
  const program = `CLAUDE_TOKENS=on\n${["claude_port", "telemetry_env_args"].map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${EVAL_SCRIPT}')"`).join("\n")}\nTOKENS_PORTS=(9464 9465 9466)\nfor n in ev-orch ev-worker ev-worker2; do telemetry_env_args $n | grep PROMETHEUS_PORT; done`;
  const result = spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
  assert.equal(result.stdout, "OTEL_EXPORTER_PROMETHEUS_PORT=9464\nOTEL_EXPORTER_PROMETHEUS_PORT=9465\nOTEL_EXPORTER_PROMETHEUS_PORT=9466\n");
});

test("tinyproxy logs at Notice and a failed token check names the check", () => {
  const conf = readFileSync(join(import.meta.dirname, "../../sandbox/proxy/tinyproxy.conf"), "utf8");
  assert.match(conf, /^LogLevel Notice$/m);
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(source, /claude tokens check failed: /);
  assert.match(source, /CLAUDE_TOKENS_FAILED="\$CLAUDE_TOKENS_FAILED,port setting"/);
});

test("refused names come from both tinyproxy texts and the port is removed", () => {
  const url = 'NOTICE Nov 03 12:00:00 [7]: Proxying refused on filtered url "refused-control.invalid:443"';
  const domain = 'NOTICE Nov 03 12:00:01 [7]: Proxying refused on filtered domain "refused-control.invalid"';
  assert.deepEqual(refusedNames([url, domain].join("\n")), ["refused-control.invalid:443", "refused-control.invalid"]);
  assert.equal(refusedVerdict(refusedNames(url), "refused-control.invalid").ok, true);
});

test("a refused line that does not parse counts as an unparsed name and fails", () => {
  const odd = 'NOTICE [7]: Proxying refused on filtered url "http://x.example/path?q=1"';
  assert.deepEqual(refusedNames(odd), ["unparsed"]);
  assert.equal(refusedVerdict(["refused-control.invalid", "unparsed"], "refused-control.invalid").ok, false);
});

test("the raw record holds only matching refused lines", () => {
  const log = [
    'NOTICE [7]: Proxying refused on filtered url "refused-control.invalid:443"',
    "INFO [7]: Connect (file descriptor 9): 10.0.0.1 secret-looking-line",
    'NOTICE [7]: Proxying refused on filtered url "http://x.example/path?token=abc"',
  ].join("\n");
  assert.deepEqual(refusedLines(log), ['NOTICE [7]: Proxying refused on filtered url "refused-control.invalid:443"']);
});

test("the refused check command fails on none, on only unparsed lines, and passes on the control", () => {
  const run = (input: string) => spawnSync("node", [TOOL, "refused-check", "refused-control.invalid"], { input, encoding: "utf8" });
  assert.equal(run("").status, 1);
  assert.match(run("").stdout, /not in the refused count/);
  assert.equal(run("unparsed\n").status, 1);
  assert.equal(run("refused-control.invalid\n").status, 0);
});

test("the watcher writes the refused lines to a file of the run folder", () => {
  const source = readFileSync(SANDBOX_SCRIPT, "utf8");
  assert.match(source, /\$\{request%\.proxy-request\}\.proxy-refused\.log/);
  assert.match(source, /\} > "\$refused_file"/);
  assert.match(source, /sed 's\/\^\/up probe: \/'/);
});

const REAL_LOG = [
  'NOTICE    Nov 03 03:21:13.417 [1]: Proxying refused on filtered url "example.com:443"',
  'NOTICE    Nov 03 03:21:14.405 [1]: Proxying refused on filtered url "192.168.0.1:443"',
  'NOTICE    Nov 03 03:21:14.518 [1]: Proxying refused on filtered url "10.0.0.1:443"',
  'NOTICE    Nov 03 03:21:14.629 [1]: Proxying refused on filtered url "example.com:443"',
  'NOTICE    Nov 03 03:21:17.476 [1]: Proxying refused on filtered url "downloads.claude.ai:443"',
  'NOTICE    Nov 03 03:21:17.509 [1]: Proxying refused on filtered url "github.com:443"',
  'NOTICE    Nov 03 03:21:35.673 [1]: Proxying refused on filtered url "refused-control.invalid:443"',
].join("\n");

test("the real refusal lines of a proof run parse", () => {
  assert.deepEqual(refusedNames(REAL_LOG), [
    "example.com:443", "192.168.0.1:443", "10.0.0.1:443", "example.com:443", "downloads.claude.ai:443", "github.com:443", "refused-control.invalid:443",
  ]);
  assert.equal(refusedLines(REAL_LOG).length, 7);
});

test("only lines after the mark count, and the lines before stay as up probes", () => {
  const log = ["INFO start", ...REAL_LOG.split("\n")].join("\n");
  const { before, after } = splitAtMark(log, 5);
  assert.deepEqual(refusedNames(before), ["example.com:443", "192.168.0.1:443", "10.0.0.1:443", "example.com:443"]);
  const verdict = refusedVerdict(refusedNames(after), "refused-control.invalid");
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.known, ["downloads.claude.ai:443", "github.com:443"]);
  assert.deepEqual(verdict.names, ["refused-control.invalid"]);
});

test("the known start names pass each alone and a known name on another port fails", () => {
  assert.deepEqual(KNOWN_START_NAMES, ["downloads.claude.ai:443", "github.com:443"]);
  const control = "refused-control.invalid:443";
  for (const known of KNOWN_START_NAMES) assert.equal(refusedVerdict([control, known], "refused-control.invalid").ok, true, known);
  const other = refusedVerdict([control, "github.com:8443"], "refused-control.invalid");
  assert.equal(other.ok, false);
  assert.deepEqual(other.problems, ["refused name github.com:8443"]);
  assert.equal(refusedVerdict([control, "github.com"], "refused-control.invalid").ok, false);
  assert.equal(refusedVerdict([control, "evil.example:443"], "refused-control.invalid").ok, false);
});

test("known start names alone do not replace the control", () => {
  assert.equal(refusedVerdict(["github.com:443", "downloads.claude.ai:443"], "refused-control.invalid").ok, false);
});

test("the refused check command prints the known start names on their own line", () => {
  const result = spawnSync("node", [TOOL, "refused-check", "refused-control.invalid"], { input: "refused-control.invalid:443\ngithub.com:443\n", encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "refused names: refused-control.invalid\nknown start names: github.com:443\n");
});
