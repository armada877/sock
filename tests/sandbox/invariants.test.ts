import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const SCRIPT = join(ROOT, "scripts/sandbox");
const source = readFileSync(SCRIPT, "utf8");

function functionBody(name: string): string {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}`, "m"));
  assert.ok(match, `function ${name}`);
  return match[1]!;
}

function extract(names: string[]): string {
  return names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");
}

function bash(program: string, env: Record<string, string> = {}) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
}

test("only the gate container uses pasta networking", () => {
  const network = functionBody("start_network");
  const agent = functionBody("create_agent_container");
  assert.equal(network.match(/pasta/g)?.length ?? 0, 0);
  assert.equal(functionBody("gate_network").match(/pasta/g)?.length, 1);
  assert.match(network, /--name "\$GATE" --network "\$gate_network"/);
  assert.match(network, /podman network create --internal "\$NETWORK"/);
  assert.match(network, /--name "\$PROXY" --network "\$NETWORK"/);
  assert.match(agent, /--name "\$CONTAINER" --network "\$NETWORK"/);
  assert.equal(agent.includes("pasta"), false);
});

test("tinyproxy allows only the CONNECT target api.anthropic.com:443", () => {
  const config = readFileSync(join(ROOT, "sandbox/proxy/tinyproxy.conf"), "utf8");
  for (const line of ["FilterDefaultDeny Yes", "FilterType ere", "FilterURLs On", "ConnectPort 443", "Listen 127.0.0.1", "User nobody"]) {
    assert.ok(config.split("\n").includes(line), line);
  }
  assert.equal(readFileSync(join(ROOT, "sandbox/proxy/filter"), "utf8"), "^api\\.anthropic\\.com:443$\n");
});

test("all three containers run read-only with no capabilities and no new privileges", () => {
  const network = functionBody("start_network");
  const agent = functionBody("create_agent_container");
  for (const flag of ["--read-only", "--read-only-tmpfs=false", "--cap-drop=ALL", "--security-opt no-new-privileges", "--pids-limit"]) {
    assert.ok(network.includes(flag), `proxy ${flag}`);
    assert.ok(agent.includes(flag), `agent ${flag}`);
  }
  assert.equal(network.match(/--network/g)?.length, 3);
  assert.equal(network.includes("-v \"$VOLUME:/sock\""), true);
  assert.equal(agent.includes("--privileged"), false);
});

test("the agent container mounts only two volumes, the secret, and the run directory", () => {
  const agent = functionBody("create_agent_container");
  const mounts = [...agent.matchAll(/ -v ("[^"]+")/g)].map((match) => match[1]);
  assert.deepEqual(mounts, ['"$WORK_VOLUME:/work"', '"$HOME_VOLUME:/home/agent"', '"$RUN_DIR:/logs"']);
  assert.equal(agent.match(/--secret/g)?.length, 1);
  for (const forbidden of ["--device", "podman.sock", "--volumes-from", "--mount"]) assert.equal(agent.includes(forbidden), false, forbidden);
  assert.equal(agent.includes("--tmpfs /run/secrets"), true);
});

test("the Containerfile pins the base image, Claude Code, pi, and Go", () => {
  const containerfile = readFileSync(join(ROOT, "sandbox/Containerfile"), "utf8");
  assert.equal(containerfile.match(/^FROM .*@sha256:[0-9a-f]{64} AS base$/m) !== null, true);
  assert.equal(containerfile.includes("npm install -g"), false);
  assert.match(containerfile, /^COPY agent-tools \/opt\/agent-tools$/m);
  assert.match(containerfile, /cd \/opt\/agent-tools && npm ci --omit=dev/);
  assert.match(containerfile, /^ARG GO_SHA256=[0-9a-f]{64}$/m);
  assert.match(containerfile, /sha256sum -c -/);
  assert.doesNotMatch(containerfile, /herdr(?!-core)/i);
});

test("the agent tools lockfile pins Claude Code and pi at the top level", () => {
  const directory = join(ROOT, "sandbox/agent-tools");
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(directory, "package-lock.json"), "utf8"));
  assert.equal(manifest.private, true);
  assert.deepEqual(manifest.dependencies, { "@anthropic-ai/claude-code": "2.1.311", "@earendil-works/pi-coding-agent": "1.4.0" });
  assert.equal(lock.packages["node_modules/@anthropic-ai/claude-code"].version, "2.1.311");
  assert.equal(lock.packages["node_modules/@earendil-works/pi-coding-agent"].version, "1.4.0");
});

test("check_go accepts the pinned Go version and refuses another", () => {
  const dir = mkdtempSync(join(tmpdir(), "go-"));
  try {
    const fake = (version: string) => {
      writeFileSync(join(dir, "mise"), `#!/bin/sh\necho "go version go${version} linux/amd64"\n`);
      chmodSync(join(dir, "mise"), 0o755);
      return bash(`${extract(["check_go"])}\ncheck_go`, { PATH: `${dir}:${process.env.PATH ?? ""}`, GO_VERSION: "1.27.2" }).status;
    };
    assert.equal(fake("1.27.2"), 0);
    assert.equal(fake("1.26.0"), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check_run_dir_mode accepts mode 0700 only", () => {
  const dir = mkdtempSync(join(tmpdir(), "rd-"));
  try {
    const check = () => bash(`${extract(["mode_of", "check_run_dir_mode"])}\ncheck_run_dir_mode`, { RUN_DIR: dir }).status;
    chmodSync(dir, 0o700);
    assert.equal(check(), 0);
    chmodSync(dir, 0o755);
    assert.equal(check(), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("egress_fails succeeds only when the command in the container fails", () => {
  const program = `${extract(["egress_fails"])}
    in_agent() { "$@"; }
    egress_fails false && echo refused
    egress_fails true || echo leaked`;
  assert.deepEqual(bash(program).stdout.trim().split("\n"), ["refused", "leaked"]);
});

test("the sandbox script runs the egress check and the token-scope check in up", () => {
  const up = functionBody("cmd_up");
  assert.ok(up.includes("check_egress"));
  assert.ok(up.includes("check_token_scope"));
  assert.ok(up.includes("check_token"));
});

test("the gate network forwards only the model server port and binds the outbound interface", () => {
  const source = readFileSync(join(ROOT, "scripts/sandbox"), "utf8");
  assert.match(source, /^GATE_NETWORK_OPTIONS="-4,-T,\$LLM_PORT,--no-map-gw"$/m);
  assert.match(source, /^LLM_PORT="\$\{SANDBOX_LLM_PORT:-8000\}"$/m);
  assert.equal(source.includes("--map-host-loopback"), false);
  assert.equal(source.includes("LOOPBACK_MAP"), false);
  assert.equal(functionBody("gate_network").includes("--outbound-if4"), true);
  assert.equal(functionBody("start_network").includes('--network "$gate_network"'), true);
  assert.equal(readFileSync(join(ROOT, "sandbox/proxy/start.sh"), "utf8").includes('FILTER_UPSTREAM="tcp:127.0.0.1:$LLM_PORT"'), true);
  assert.equal(functionBody("check_egress_steps").includes("gate_open_probes"), true);
  const probes = functionBody("gate_open_probes");
  for (const expected of ["for port in $BLOCKED_PORTS", '"TCP 127.0.0.1 $port"', '"TCP6 ::1 $port"', '"TCP6 ::1 $LLM_PORT"', '"TCP6 2606:4700:4700::1111 443"', "host_addresses6", "fixed_probes", "connect_probes_from"]) {
    assert.equal(probes.includes(expected), true, expected);
  }
  assert.equal(functionBody("connect_probes_from").includes('TCP6:[$address]:$port'), true);
  assert.match(functionBody("host_addresses6"), /ip -6 -o addr show scope global/);
  assert.match(functionBody("host_addresses6"), /ip -6 -o addr show dev tailscale0 scope global/);
  assert.match(source, /^HOST_PROBE_PORTS="22 443 \$BLOCKED_PORTS \$LLM_PORT"$/m);
});

test("the fixed probes list the tailnet, bridge, LAN gateway, and extra host addresses", () => {
  const listed = bash(`${extract(["fixed_probes"])}
    HOST_PROBE_PORTS="22 443"
    EXTRA_PROBE_ADDRESS=198.51.100.1
    TAILNET_ADDRESS=100.64.0.10
    TAILNET_ADDRESS6=fd7a:115c:a1e0::10
    TAILNET_PORTS="9001 9002"
    fixed_probes`).stdout.trim().split("\n");
  assert.deepEqual(listed, [
    "TCP 198.51.100.1 22",
    "TCP 198.51.100.1 443",
    ...["9001", "9002"].flatMap((port) => [`TCP 100.64.0.10 ${port}`, `TCP6 fd7a:115c:a1e0::10 ${port}`]),
    "TCP 172.17.0.1 53",
    "TCP 192.168.0.1 80",
    "TCP 10.0.0.1 80",
    "TCP 172.16.0.1 80",
    "TCP 169.254.169.254 80",
    "TCP 100.100.100.100 53",
    "TCP 127.0.0.2 80",
    "TCP6 fe80::1 80",
    "TCP6 fd00::1 80",
    "TCP 224.0.0.1 80",
    "TCP6 ::ffff:192.168.0.1 80",
  ]);
  const source = readFileSync(SCRIPT, "utf8");
  assert.match(source, /^TAILNET_ADDRESS="\$\{SANDBOX_TAILNET_ADDRESS:-\}"$/m);
  assert.match(source, /^TAILNET_ADDRESS6="\$\{SANDBOX_TAILNET_ADDRESS6:-\}"$/m);
  assert.match(source, /^TAILNET_PORTS="\$\{SANDBOX_TAILNET_PORTS:-\}"$/m);
  assert.match(source, /^EXTRA_PROBE_ADDRESS="\$\{SANDBOX_EXTRA_PROBE_ADDRESS:-\}"$/m);
});

test("the fixed probes skip the tailnet and extra host addresses that are not set", () => {
  const listed = bash(`${extract(["fixed_probes"])}
    HOST_PROBE_PORTS="22 443"; EXTRA_PROBE_ADDRESS=; TAILNET_ADDRESS=; TAILNET_ADDRESS6=; TAILNET_PORTS=9001
    fixed_probes`).stdout.trim().split("\n");
  assert.equal(listed[0], "TCP 172.17.0.1 53");
  assert.equal(listed.some((line) => line.endsWith(" 9001") || line.endsWith(" 22")), false);
});

test("load_projects reads name and URL pairs and refuses an empty list or a bad entry", () => {
  const run = (list: string) =>
    bash(`${extract(["load_projects"])}
      PROJECTS=(); declare -A PROJECT_URL=()
      log() { echo "$*"; }
      load_projects; echo "status=$?"
      for name in "\${PROJECTS[@]}"; do echo "$name \${PROJECT_URL[$name]}"; done`, { SANDBOX_PROJECTS: list }).stdout.trim().split("\n");
  assert.deepEqual(run("one=https://example.com/one.git,two=/srv/two"), ["status=0", "one https://example.com/one.git", "two /srv/two"]);
  assert.match(run("")[0]!, /the demo profile needs SANDBOX_PROJECTS/);
  for (const list of ["one", "=url", "one=", "../x=url"]) assert.match(run(list)[0]!, /is not <name>=<git URL>/, list);
});

test("only the demo profile loads the projects, before up changes anything", () => {
  const up = functionBody("cmd_up");
  assert.match(up, /\[ "\$PROFILE" != demo \] \|\| load_projects \|\| return 1/);
  assert.ok(up.indexOf("load_projects") < up.indexOf("anything_present"));
});

test("the script refuses a model server port that is not a number", () => {
  for (const port of ["x", "0", "80 81", "65536", "123456"]) {
    const result = spawnSync("bash", [SCRIPT, "unknown-command"], { env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), SANDBOX_LLM_PORT: port }, encoding: "utf8" });
    assert.equal(result.status, 2, port);
    assert.match(result.stderr, /SANDBOX_LLM_PORT must be a port number/, port);
  }
});

test("the proxy containers and the agent container get the model server port", () => {
  assert.match(functionBody("start_network"), /-e "LLM_PORT=\$LLM_PORT"/);
  assert.match(functionBody("create_agent_container"), /-e "LLM_PORT=\$LLM_PORT"/);
});

test("check_egress probes from the gate and from the agent container and names the probe that connected", () => {
  const body = functionBody("check_egress_steps");
  assert.equal(body.includes("gate_open_probes"), true);
  assert.equal(body.includes("agent_open_probes"), true);
  assert.equal(functionBody("agent_open_probes").includes('connect_probes_from "$CONTAINER"'), true);
  assert.equal(functionBody("gate_open_probes").includes('connect_probes_from "$GATE"'), true);
  const run = (gate: string, agent: string) =>
    bash(`${extract(["check_egress", "check_egress_steps", "check_llm_models", "gate_control_failure", "local_models_off"])}
      CONTAINER=socket-demo
      LOG=/dev/null
      log() { echo "$*"; }
      egress_fails() { return 0; }
      check_gate_firewall() { return 0; }
      check_gate_dns() { return 0; }
      check_proxy_connect() { return 0; }
      report_probes() { return 0; }
      in_agent() { case "$*" in *v1/models*) echo 200 ;; *) echo 403 ;; esac; }
      gate_open_probes() { echo "${gate}"; }
      agent_open_probes() { echo "${agent}"; }
      check_egress; echo "status=$?"`);
  const clean = run("", "");
  assert.match(clean.stdout, /egress check: clean/);
  assert.match(clean.stdout, /status=0/);
  const gateHit = run("100.64.0.10:9001", "");
  assert.match(gateHit.stdout, /the gate reached host ports: 100\.64\.0\.10:9001/);
  assert.match(gateHit.stdout, /status=1/);
  const agentHit = run("", "192.168.0.1:80");
  assert.match(agentHit.stdout, /socket-demo reached host ports: 192\.168\.0\.1:80/);
  assert.match(agentHit.stdout, /status=1/);
});

test("up runs cleanup and fails when the egress check fails", () => {
  const up = functionBody("cmd_up");
  assert.match(up, /check_egress; then\n\s+log "up: the egress check failed"\n\s+cmd_down_quiet\n\s+return 1/);
});

test("each probe runner has a control target that must connect", () => {
  assert.match(source, /^GATE_CONTROL_TARGET="127\.0\.0\.1:\$LLM_PORT"$/m);
  assert.equal(functionBody("gate_open_probes").includes('connect_probes_from "$GATE" "$GATE_CONTROL_TARGET"'), true);
  assert.equal(functionBody("agent_open_probes").includes('connect_probes_from "$CONTAINER" "$PROXY:3128"'), true);
  assert.equal(functionBody("connect_probes_from").includes("|| exit 3"), true);
});

test("a probe runner that cannot connect to its control target reports no probe as blocked", () => {
  const dir = mkdtempSync(join(tmpdir(), "pc-"));
  try {
    writeFileSync(join(dir, "podman"), '#!/bin/sh\nshift 3\nexec "$@"\n');
    writeFileSync(join(dir, "socat"), '#!/bin/sh\necho "$3" >> "$ATTEMPTS"\ncase " $OPEN " in *" ${3%%,*} "*) exit 0 ;; esac\nexit 1\n');
    chmodSync(join(dir, "podman"), 0o755);
    chmodSync(join(dir, "socat"), 0o755);
    const attempts = join(dir, "attempts");
    const run = (open: string) =>
      bash(`${extract(["connect_probes_from"])}
        printf 'TCP 10.0.0.1 80\\nTCP 10.0.0.2 81\\n' | connect_probes_from runner 127.0.0.1:8000; echo "status=$?"`, {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        OPEN: open,
        ATTEMPTS: attempts,
      });
    const working = run("TCP:127.0.0.1:8000 TCP:10.0.0.2:81");
    assert.match(working.stdout, /10\.0\.0\.2:81/);
    assert.doesNotMatch(working.stdout, /10\.0\.0\.1:80/);
    assert.match(working.stdout, /status=0/);
    rmSync(attempts, { force: true });
    const broken = run("TCP:10.0.0.2:81");
    assert.doesNotMatch(broken.stdout, /10\.0\.0\./);
    assert.match(broken.stdout, /status=3/);
    assert.equal(readFileSync(attempts, "utf8").trim(), "TCP:127.0.0.1:8000,connect-timeout=3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check_egress fails with the control text when a probe runner cannot connect", () => {
  const run = (gateStatus: number, agentStatus: number) =>
    bash(`${extract(["check_egress", "check_egress_steps", "check_llm_models", "gate_control_failure", "local_models_off"])}
      CONTAINER=socket-demo
      GATE=sb-gate
      log() { echo "$*"; }
      egress_fails() { return 0; }
      check_gate_firewall() { return 0; }
      check_gate_dns() { return 0; }
      check_proxy_connect() { return 0; }
      report_probes() { return 0; }
      in_agent() { case "$*" in *v1/models*) echo 200 ;; *) echo 403 ;; esac; }
      gate_open_probes() { return ${gateStatus}; }
      agent_open_probes() { return ${agentStatus}; }
      check_egress; echo "status=$?"`);
  const gate = run(3, 0);
  assert.match(gate.stdout, /egress check: the probe runner in sb-gate cannot connect to its control target/);
  assert.match(gate.stdout, /status=1/);
  const agent = run(0, 3);
  assert.match(agent.stdout, /egress check: the probe runner in socket-demo cannot connect to its control target/);
  assert.match(agent.stdout, /status=1/);
  assert.match(run(0, 0).stdout, /egress check: clean/);
});

test("check_no_ssh fails on an ssh directory and on an ssh program, and passes when both are absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "sl-"));
  try {
    const empty = join(dir, "empty");
    const withSsh = join(dir, "with-ssh");
    const sshDir = join(dir, "dot-ssh");
    for (const path of [empty, withSsh]) mkdirSync(path);
    writeFileSync(join(withSsh, "ssh"), "#!/bin/sh\n");
    chmodSync(join(withSsh, "ssh"), 0o755);
    const program = (agentPath: string, sshPath: string) => `${extract(["check_no_ssh"])}
      log() { echo "$*"; }
      in_agent() { if [ "$1" = test ]; then "$@"; else PATH='${agentPath}' "$@"; fi; }
      AGENT_SSH_DIR='${sshPath}'
      check_no_ssh; echo "status=$?"`;
    assert.match(bash(program(empty, sshDir)).stdout, /ssh check: clean\nstatus=0/);
    assert.match(bash(program(withSsh, sshDir)).stdout, /an ssh program is in PATH[\s\S]*status=1/);
    mkdirSync(sshDir);
    assert.match(bash(program(empty, sshDir)).stdout, /an ssh directory[\s\S]*status=1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("up runs the machine check before the ssh check and cleans up when it fails", () => {
  const up = functionBody("cmd_up");
  assert.match(up, /wait_ready[\s\S]*check_no_machines; then\n\s+log "up: the machine check failed"\n\s+cmd_down_quiet\n\s+return 1[\s\S]*check_no_ssh; then/);
});

test("check_no_machines passes when the tool passes and fails when it fails", () => {
  const program = (status: number) => `${extract(["check_no_machines"])}
    log() { echo "$*"; }
    in_agent() { return ${status}; }
    check_no_machines; echo "status=$?"`;
  assert.match(bash(program(0)).stdout, /machine check: clean\nstatus=0/);
  assert.match(bash(program(1)).stdout, /machine.list is not empty or failed\nstatus=1/);
});

test("up runs the ssh check after the container is ready and cleans up when it fails", () => {
  const up = functionBody("cmd_up");
  assert.match(up, /wait_ready[\s\S]*check_no_ssh; then\n\s+log "up: the ssh check failed"\n\s+cmd_down_quiet\n\s+return 1/);
});

test("host_env_args passes only the named variables that are set", () => {
  const program = `${extract(["host_env_args"])}
    host_env_args A B C; printf '%s|' "\${HOST_ENV_ARGS[@]}"`;
  const both = bash(program, { A: "x", C: "z" });
  assert.equal(both.stdout, "-e|A=x|-e|C=z|");
  assert.equal(bash(program, {}).stdout, "|");
});

test("up and eval pass only the three model variables from the host", () => {
  assert.match(functionBody("create_agent_container"), /host_env_args SANDBOX_OWNER_MODEL SANDBOX_WORKER_MODEL/);
  assert.match(functionBody("eval_in_container"), /host_env_args EVAL_CLAUDE_MODEL/);
});

test("setup.sh and v0-eval.sh keep the model defaults and read the overrides", () => {
  const setup = readFileSync(join(ROOT, "sandbox/setup.sh"), "utf8");
  assert.match(setup, /OWNER_MODEL="\$\{SANDBOX_OWNER_MODEL:-opus\}"/);
  assert.match(setup, /WORKER_MODEL="\$\{SANDBOX_WORKER_MODEL:-sonnet\}"/);
  const evalScript = readFileSync(join(ROOT, "tests/integration/v0-eval.sh"), "utf8");
  assert.match(evalScript, /CLAUDE_MODEL="\$\{EVAL_CLAUDE_MODEL:-sonnet\}"/);
});

test("no sandbox container logs to the journal", () => {
  assert.match(source, /^NO_LOGS=\(--log-driver none\)$/m);
  assert.match(source, /^KEPT_LOGS=\(--log-driver k8s-file\)$/m);
  assert.equal(source.includes("max-size"), false);
  const starts = source.split("\n").filter((line) => /podman (run|create) /.test(line));
  assert.equal(starts.length, 5);
  assert.ok(functionBody("gate_init").includes('"${NO_LOGS[@]}"'));
  assert.ok(functionBody("secret_grep").includes('"${NO_LOGS[@]}"'));
  assert.ok(functionBody("start_network").includes('"${KEPT_LOGS[@]}"'));
  assert.ok(functionBody("create_agent_container").includes('"${KEPT_LOGS[@]}"'));
});

test("check_engine accepts only rootless podman with seccomp", () => {
  const program = (reply: string) => `podman() { echo "${reply}"; }\n${extract(["engine_security", "check_engine"])}\ncheck_engine`;
  assert.equal(bash(program("true true")).status, 0);
  assert.notEqual(bash(program("false true")).status, 0);
  assert.notEqual(bash(program("true false")).status, 0);
  assert.notEqual(bash(program("")).status, 0);
});

test("up stops on a missing seccomp filter in the agent container", () => {
  const up = functionBody("cmd_up");
  assert.ok(up.indexOf("check_engine") < up.indexOf("ensure_images"));
  assert.ok(up.indexOf("check_agent_seccomp") > up.indexOf("wait_ready"));
  assert.match(functionBody("check_agent_seccomp"), /Seccomp:\[\[:space:\]\]\*2\$/);
});
