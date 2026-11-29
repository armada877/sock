import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const SCRIPT = join(ROOT, "scripts/sandbox");
const source = readFileSync(SCRIPT, "utf8");
const SETTING = "SANDBOX_NO_LOCAL_MODELS";

function extract(names: string[]): string {
  return names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");
}

function bash(program: string, env: Record<string, string> = {}) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
}

function functionBody(name: string): string {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}`, "m"));
  assert.ok(match, `function ${name}`);
  return match[1]!;
}

function startScript(env: Record<string, string>, command: string) {
  const home = mkdtempSync(join(tmpdir(), "lm-"));
  try {
    return spawnSync("bash", [SCRIPT, command], { env: { PATH: process.env.PATH ?? "", HOME: home, ...env }, encoding: "utf8" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("SANDBOX_NO_LOCAL_MODELS accepts only unset and 1", () => {
  for (const command of ["status-unknown", "down-unknown", "eval-unknown"]) {
    for (const value of ["", "true", "0", "2", "yes", "1 "]) {
      const result = startScript({ [SETTING]: value }, command);
      assert.equal(result.status, 2, `${command} '${value}'`);
      assert.match(result.stderr, /SANDBOX_NO_LOCAL_MODELS accepts only the value 1/);
    }
  }
  for (const env of [{} as Record<string, string>, { [SETTING]: "1" }]) {
    const result = startScript(env, "unknown-command");
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr, /accepts only the value 1/);
    assert.match(result.stderr, /^Usage:/);
  }
});

test("no file in the container reads SANDBOX_NO_LOCAL_MODELS", () => {
  const files = ["sandbox", "tests/live", "tests/integration", "src", "templates", "integrations"].flatMap((directory) => listFiles(join(ROOT, directory)));
  assert.ok(files.length > 20);
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /(env\.|env\[["']|\$\{?)SANDBOX_NO_LOCAL_MODELS/, file);
  assert.equal(source.includes("-e SANDBOX_NO_LOCAL_MODELS"), false);
});

function listFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (name === "node_modules") return [];
    const path = join(directory, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

test("no proxy file, rule file, or filter reads the mode", () => {
  for (const file of listFiles(join(ROOT, "sandbox/proxy"))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /LOCAL_MODELS/, file);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, "sandbox/Containerfile"), "utf8"), /LOCAL_MODELS/);
});

test("the mode keeps the model server forward, the filter, and the pi model list", () => {
  assert.match(source, /^GATE_NETWORK_OPTIONS="-4,-T,\$LLM_PORT,--no-map-gw"$/m);
  assert.match(source, /^PI_MODEL_WINDOWS="qwen3\.6:35b-a3b-coding=65536"$/m);
  assert.match(source, /^VOLUME=sb-llm-sock$/m);
});

function controlTarget(mode: "on" | "off"): string {
  const line = source.split("\n").find((entry) => entry.startsWith("local_models_off && GATE_CONTROL_TARGET="));
  assert.ok(line);
  return bash(`${extract(["rule_dns_address", "local_models_off"])}
    REPO='${ROOT}'; LOCAL_MODELS=${mode}; GATE_DNS_CONTROL_PORT=53; GATE_CONTROL_TARGET=127.0.0.1:8000
    ${line}
    echo "$GATE_CONTROL_TARGET"`).stdout.trim();
}

test("the control target is the rule DNS address in the mode", () => {
  const address = readFileSync(join(ROOT, "sandbox/proxy/gate.nft"), "utf8").match(/^define DNS_ADDRESS = (.+)$/m)![1];
  assert.equal(controlTarget("off"), `${address}:53`);
  assert.equal(controlTarget("on"), "127.0.0.1:8000");
});

const egressHarness = (mode: "on" | "off", tags: string, gate: string, extra = "") =>
  `${extract(["check_egress", "check_egress_steps", "check_llm_models", "gate_control_failure", "local_models_off"])}
    CONTAINER=socket-demo; GATE=sb-gate; LOCAL_MODELS=${mode}; GATE_CONTROL_TARGET=${mode === "off" ? "9.9.9.9:53" : "127.0.0.1:8000"}
    log() { echo "$*"; }
    egress_fails() { return 0; }
    check_gate_firewall() { return 0; }
    check_gate_dns() { return 0; }
    check_proxy_connect() { return 0; }
    report_probes() { return 0; }
    in_agent() { case "$*" in *v1/models*) echo ${tags} ;; *) echo 403 ;; esac; }
    gate_open_probes() { ${gate}; }
    agent_open_probes() { return 0; }
    ${extra}
    check_egress; echo "status=$?"`;

test("the default control failure names the setting", () => {
  const out = bash(egressHarness("on", "200", "return 3")).stdout;
  assert.match(
    out,
    /egress check: the probe runner in sb-gate cannot connect to its control target 127\.0\.0\.1:8000 \(local models down\? see SANDBOX_NO_LOCAL_MODELS in docs\/specs\/sandbox\.md\)/,
  );
  assert.match(out, /status=1/);
});

test("GET /v1/models in the mode passes only on 502", () => {
  const result = (mode: "on" | "off", code: string) => bash(egressHarness(mode, code, "return 0")).stdout;
  assert.match(result("off", "502"), /status=0/);
  assert.match(result("off", "502"), /egress check: clean/);
  for (const code of ["200", "404", "401", "000"]) {
    const out = result("off", code);
    assert.match(out, /status=1/, code);
    assert.doesNotMatch(out, /egress check: clean/, code);
  }
  assert.match(result("off", "200"), /local models answer, turn the mode off/);
  assert.match(result("on", "200"), /status=0/);
  assert.match(result("on", "502"), /status=1/);
});

test("POST /api/pull must give 403 in the mode", () => {
  const out = bash(egressHarness("off", "502", "return 0").replace("*) echo 403 ;;", "*) echo 200 ;;")).stdout;
  assert.match(out, /the LLM filter answered 200 to a refused path/);
  assert.match(out, /status=1/);
});

function socatHarness(mode: "on" | "off", socat: string, control: string) {
  const dir = mkdtempSync(join(tmpdir(), "lms-"));
  try {
    writeFileSync(join(dir, "podman"), '#!/bin/sh\nshift 3\nexec "$@"\n');
    writeFileSync(join(dir, "socat"), socat);
    chmodSync(join(dir, "podman"), 0o755);
    chmodSync(join(dir, "socat"), 0o755);
    const program = egressHarness(mode, mode === "off" ? "502" : "200", "gate_open_probes_real", `
      ${extract(["gate_open_probes", "connect_probes_from", "record_probes", "fixed_probes"])}
      gate_open_probes_real() { gate_open_probes; }
      host_addresses() { :; }
      host_addresses6() { :; }
      EXTRA_PROBE_ADDRESS=198.51.100.1; HOST_PROBE_PORTS=22; TAILNET_ADDRESS=100.64.0.10; TAILNET_ADDRESS6=fd7a::1; TAILNET_PORTS=9001; BLOCKED_PORTS=8001; LLM_PORT=8000
      GATE_CONTROL_TARGET=${control}`);
    return bash(program, { PATH: `${dir}:${process.env.PATH ?? ""}` }).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a socat that always fails fails check_egress with the control text in both modes", () => {
  for (const [mode, control] of [["on", "127.0.0.1:8000"], ["off", "9.9.9.9:53"]] as const) {
    const out = socatHarness(mode, "#!/bin/sh\nexit 1\n", control);
    assert.match(out, /egress check: the probe runner in sb-gate cannot connect to its control target/, mode);
    assert.match(out, /status=1/, mode);
  }
});

test("a socat that opens only the control passes, and one that opens a probe fails", () => {
  for (const [mode, control] of [["on", "127.0.0.1:8000"], ["off", "9.9.9.9:53"]] as const) {
    const onlyControl = `#!/bin/sh\ncase "$3" in TCP:${control},*) exit 0 ;; esac\nexit 1\n`;
    assert.match(socatHarness(mode, onlyControl, control), /status=0/, mode);
    const leaky = `#!/bin/sh\ncase "$3" in TCP:${control},*|TCP:10.0.0.1:80,*) exit 0 ;; esac\nexit 1\n`;
    const out = socatHarness(mode, leaky, control);
    assert.match(out, /the gate reached host ports: 10\.0\.0\.1:80/, mode);
    assert.match(out, /status=1/, mode);
  }
});

test("the mode logs one line in up.log and none in the default", () => {
  const run = (mode: "on" | "off") =>
    bash(`${extract(["log_local_models", "local_models_off"])}
      LOCAL_MODELS=${mode}; LOCAL_MODELS_LINE='local models: off (SANDBOX_NO_LOCAL_MODELS=1)'
      log() { echo "$*"; }
      log_local_models`).stdout;
  assert.equal(run("off").trim(), "local models: off (SANDBOX_NO_LOCAL_MODELS=1)");
  assert.equal(run("on"), "");
  assert.ok(functionBody("cmd_up").indexOf("log_local_models") < functionBody("cmd_up").indexOf("anything_present"));
});

test("the host passes RUN_LOCAL_MODELS=off to the setup, the checks, and the eval, and nothing else", () => {
  assert.match(source, /^\[ "\$LOCAL_MODELS" = off \] && RUN_FACT_ARGS=\(-e RUN_LOCAL_MODELS=off\)$/m);
  assert.match(functionBody("cmd_up"), /podman exec "\$\{RUN_FACT_ARGS\[@\]\}" "\$CONTAINER" sandbox-setup/);
  assert.match(functionBody("start_hc_check"), /podman exec "\$\{RUN_FACT_ARGS\[@\]\}" "\$CONTAINER" node/);
  assert.match(functionBody("eval_in_container"), /"\$\{RUN_FACT_ARGS\[@\]\}"/);
  assert.equal(functionBody("create_agent_container").includes("LOCAL_MODELS"), false);
});

test("eval refuses arms B and C in the mode before up", () => {
  const refuse = (mode: "on" | "off", arm: string) =>
    bash(`${extract(["eval_refuse_local_arms", "eval_arm_needs_local_models", "local_models_off"])}
      LOCAL_MODELS=${mode}
      eval_refuse_local_arms '${arm}'; echo "status=$?"`);
  for (const arm of ["B", "C", "A,B", "C,A"]) {
    const result = refuse("off", arm);
    assert.match(result.stdout, /status=1/, arm);
    assert.match(result.stderr, /arm [BC] needs local models; SANDBOX_NO_LOCAL_MODELS=1 is set/, arm);
  }
  for (const arm of ["A", "all"]) assert.match(refuse("off", arm).stdout, /status=0/, arm);
  for (const arm of ["A", "B", "C", "all"]) assert.match(refuse("on", arm).stdout, /status=0/, arm);
  const body = functionBody("cmd_eval");
  assert.ok(body.indexOf("eval_refuse_local_arms") < body.indexOf("cmd_up"));
});

test("the arm all runs only arm A in the mode", () => {
  const arms = (mode: "on" | "off", arm: string) =>
    bash(`${extract(["eval_arms_to_run", "eval_arm_needs_local_models", "local_models_off"])}
      LOCAL_MODELS=${mode}; EVAL_ARMS=(A B C)
      eval_arms_to_run '${arm}'`).stdout.trim().split(/\s+/);
  assert.deepEqual(arms("off", "all"), ["A"]);
  assert.deepEqual(arms("on", "all"), ["A", "B", "C"]);
  assert.deepEqual(arms("on", "B,C"), ["B", "C"]);
});

test("setup.sh starts no pi agent in the mode", () => {
  const setup = readFileSync(join(ROOT, "sandbox/setup.sh"), "utf8");
  assert.match(setup, /local_models_off\(\) \{ \[ "\$\{RUN_LOCAL_MODELS:-\}" = off \]; \}/);
  const afterGuard = setup.slice(setup.indexOf("if local_models_off; then"), setup.indexOf("else", setup.indexOf("if local_models_off; then")));
  assert.equal(afterGuard.includes("start_pi"), false);
  assert.match(afterGuard, /local-\$project not started: local models off/);
  assert.match(setup, /local_models_off \|\| register_agent "local-\$project"/);
  assert.match(setup, /local_models_off \|\| socket target add "local-\$project"/);
});

const windowsHarness = (windows: string, env = "", mode: "on" | "off" = "on") =>
  `${extract(["pi_window_ids", "pi_windows_problem", "check_pi_windows", "local_models_off"])}
    LOCAL_MODELS=${mode}; DEFAULT_PI_MODEL=m1; PI_MODEL_WINDOWS='${windows}'
    ${env}
    log() { echo "$*"; }
    check_pi_windows; echo "status=$?"`;

test("an empty PI_MODEL_WINDOWS fails up with local models on and passes with them off", () => {
  const on = bash(windowsHarness("")).stdout;
  assert.match(on, /up: PI_MODEL_WINDOWS is not set; pi would assume 128000/);
  assert.match(on, /status=1/);
  const off = bash(windowsHarness("", "", "off")).stdout;
  assert.match(off, /status=0/);
  assert.doesNotMatch(off, /PI_MODEL_WINDOWS/);
});

test("the shipped PI_MODEL_WINDOWS names the default model and up checks it before any build", () => {
  assert.match(source, /^PI_MODEL_WINDOWS="qwen3\.6:35b-a3b-coding=65536"$/m);
  const body = functionBody("cmd_up");
  assert.ok(body.indexOf("check_pi_windows") < body.indexOf("anything_present"));
  assert.ok(body.indexOf("check_pi_windows") < body.indexOf("ensure_images"));
});

test("PI_MODEL_WINDOWS refuses bad windows and entries and names the model", () => {
  const cases: Array<[string, RegExp]> = [
    ["m1=0", /window of model m1 is '0'/],
    ["m1=-5", /window of model m1 is '-5'/],
    ["m1=1.5", /window of model m1 is '1.5'/],
    ["m1=abc", /window of model m1 is 'abc'/],
    ["m1=", /window of model m1 is ''/],
    ["m1=65536,m2", /entry 'm2' is not <model>=<window>/],
    ["=4", /entry '=4' is not/],
  ];
  for (const [windows, message] of cases) {
    const out = bash(windowsHarness(windows)).stdout;
    assert.match(out, message, windows);
    assert.match(out, /status=1/, windows);
  }
});

test("PI_MODEL_WINDOWS accepts positive integers for the chosen models", () => {
  const out = bash(windowsHarness("m1=65536,m2:x.y=32768")).stdout;
  assert.match(out, /status=0/);
  assert.doesNotMatch(out, /up:/);
});

test("a chosen model that is not in PI_MODEL_WINDOWS fails the run", () => {
  const setup = bash(windowsHarness("m2=1000", "SANDBOX_PI_MODEL=m2")).stdout;
  assert.match(setup, /no window for the chosen model m1/);
  const evalModel = bash(windowsHarness("m1=1000", "EVAL_PI_MODEL=zz")).stdout;
  assert.match(evalModel, /no window for the chosen model zz/);
  assert.match(evalModel, /status=1/);
  assert.match(bash(windowsHarness("m1=1000,zz=2000", "EVAL_PI_MODEL=zz")).stdout, /status=0/);
});

test("the host passes the chosen pi models and the windows to the container", () => {
  assert.match(functionBody("create_agent_container"), /host_env_args .*SANDBOX_PI_MODEL\b/);
  assert.match(functionBody("create_agent_container"), /SANDBOX_PI_MODELS=\$PI_MODELS_ENV/);
  assert.match(functionBody("eval_in_container"), /host_env_args .*EVAL_PI_MODEL\b/);
  assert.match(source, /^local_models_off && PI_MODELS_ENV=""$/m);
});

function entrypointModels(value: string | undefined) {
  const script = readFileSync(join(ROOT, "sandbox/entrypoint.sh"), "utf8");
  const code = [...script.matchAll(/node -e '\n([\s\S]*?)\n'(?: |\n)/g)].map((match) => match[1]!).find((block) => block.includes("SANDBOX_PI_MODELS"))!;
  const home = mkdtempSync(join(tmpdir(), "ep-"));
  try {
    mkdirSync(join(home, "pi-agent"));
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home };
    if (value !== undefined) env.SANDBOX_PI_MODELS = value;
    const result = spawnSync("node", ["-e", code], { env, encoding: "utf8" });
    const file = join(home, "pi-agent/models.json");
    const config = result.status === 0 ? JSON.parse(readFileSync(file, "utf8")) : null;
    return { result, models: config?.providers.llm.models };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("the entrypoint writes id and contextWindow for each model", () => {
  const { models } = entrypointModels("qwen3.6:35b-a3b-coding=65536,other-model=32768");
  assert.deepEqual(models, [
    { id: "qwen3.6:35b-a3b-coding", contextWindow: 65536 },
    { id: "other-model", contextWindow: 32768 },
  ]);
});

test("the entrypoint writes an empty model file for an empty list", () => {
  assert.deepEqual(entrypointModels("").models, []);
  assert.deepEqual(entrypointModels(undefined).models, []);
});

test("the entrypoint fails and names the model for a bad entry", () => {
  for (const entry of ["m1=0", "m1=-1", "m1=2.5", "m1=", "m1=x", "m1", "=5"]) {
    const { result } = entrypointModels(`ok=10,${entry}`);
    assert.notEqual(result.status, 0, entry);
    assert.match(result.stderr, new RegExp(`model ${entry.split("=")[0] || "=5"} needs a positive integer`), entry);
  }
});
