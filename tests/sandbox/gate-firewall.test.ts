import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const SCRIPT = join(ROOT, "scripts/sandbox");
const source = readFileSync(SCRIPT, "utf8");
const rules = readFileSync(join(ROOT, "sandbox/proxy/gate.nft"), "utf8");
const startScript = readFileSync(join(ROOT, "sandbox/proxy/start.sh"), "utf8");
const containerfile = readFileSync(join(ROOT, "sandbox/Containerfile"), "utf8");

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

test("the rule file allows loopback first, then only the DNS address, then rejects every internal range", () => {
  const lines = rules.split("\n").map((line) => line.trim());
  assert.ok(lines.includes("define DNS_ADDRESS = 9.9.9.9"));
  const rulesOnly = lines.filter((line) => /^(oif|ip6? daddr)/.test(line));
  assert.deepEqual(rulesOnly, [
    'oif "lo" accept',
    "ip daddr $DNS_ADDRESS udp dport 53 accept",
    "ip daddr $DNS_ADDRESS tcp dport 53 accept",
    "ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 240.0.0.0/4 } reject",
    "ip6 daddr { ::1, 64:ff9b::/96, ::ffff:0:0/96, fc00::/7, fe80::/10, ff00::/8 } reject",
  ]);
  assert.ok(lines.includes("table inet sb_gate {"));
  assert.ok(lines.includes("type filter hook output priority 0; policy accept;"));
  assert.equal(rules.match(/9\.9\.9\.9/g)?.length, 1);
});

test("the Containerfile pins nftables to an exact version and installs the rules and the init script", () => {
  assert.match(containerfile, /nftables=1\.0\.6-2\+deb12u2/);
  assert.match(containerfile, /^COPY proxy\/gate\.nft \/etc\/gate\.nft$/m);
  assert.match(containerfile, /^COPY --chmod=755 proxy\/gate-init\.sh \/usr\/local\/bin\/gate-init$/m);
  for (const match of containerfile.matchAll(/apt-get install[^\n]*/g)) {
    for (const word of match[0].split(/\s+/).filter((w) => /^[a-z0-9.-]+=/.test(w) || /^[a-z0-9.-]+$/.test(w) && !w.startsWith("-"))) {
      if (["apt-get", "install", "y"].includes(word)) continue;
      assert.match(word, /=/, word);
    }
  }
});

test("the gate waits at most 30 seconds for the firewall marker before it starts any service", () => {
  assert.match(startScript, /\[ ! -e \/sock\/firewall-ready \]/);
  assert.match(startScript, /\[ "\$waited" -le 30 \] \|\| exit 1/);
  const gate = startScript.slice(startScript.indexOf("  gate)"), startScript.indexOf("  front)"));
  assert.ok(gate.indexOf("wait_for_firewall") < gate.indexOf("llm-filter"));
  assert.ok(gate.indexOf("wait_for_firewall") < gate.indexOf("tinyproxy"));
  assert.match(startScript, /gate-init\|gate-verify\)\n\s+exec \/usr\/local\/bin\/gate-init "\$1"/);
});

test("the init container has only NET_ADMIN, joins the gate namespace, and is read-only and removed after use", () => {
  const body = functionBody("gate_init");
  for (const flag of ['--rm', '--name "$GATE_INIT"', '--network "container:$GATE"', "--cap-drop=ALL", "--cap-add=NET_ADMIN", "--security-opt no-new-privileges", "--read-only", "--read-only-tmpfs=false", "--user 0"]) {
    assert.ok(body.includes(flag), flag);
  }
  assert.equal(body.match(/--cap-add/g)?.length, 1);
  assert.equal(body.includes("-v "), false);
  assert.equal(body.includes('"$(proxy_image_id)" "$1"'), true);
  assert.equal(body.includes("proxy_image)"), false);
});

test("the gate keeps no capability and loads the rules before the front proxy starts", () => {
  const network = functionBody("start_network");
  assert.ok(network.includes("--cap-drop=ALL"));
  assert.equal(network.includes("--cap-add"), false);
  assert.ok(network.indexOf('--name "$GATE"') < network.indexOf("open_gate_firewall"));
  assert.ok(network.indexOf("open_gate_firewall") < network.indexOf('--name "$PROXY"'));
  const open = functionBody("open_gate_firewall");
  assert.ok(open.indexOf("check_gate_namespace_unshared") < open.indexOf("gate_init gate-init"));
  assert.ok(open.indexOf("check_gate_resolver") < open.indexOf("gate_init gate-init"));
  assert.ok(open.indexOf("gate_init gate-init") < open.indexOf('touch "$FIREWALL_READY"'));
  assert.match(source, /^FIREWALL_READY=\/sock\/firewall-ready$/m);
});

test("only the init container joins the gate namespace", () => {
  assert.equal(functionBody("create_agent_container").includes("container:"), false);
  assert.equal(functionBody("start_network").includes("container:"), false);
  assert.equal(source.match(/--network "container:/g)?.length, 1);
  assert.equal(functionBody("gate_init").includes('"container:$GATE"'), true);
});

test("check_egress runs the gate firewall check first and the CONNECT checks last", () => {
  const body = functionBody("check_egress_steps");
  assert.ok(body.indexOf("check_gate_firewall") < body.indexOf("gate_open_probes"));
  assert.ok(body.indexOf("agent_open_probes") < body.indexOf("check_proxy_connect"));
  assert.ok(body.includes("check_llm_models"));
  assert.ok(functionBody("check_llm_models").includes("/v1/models"));
  assert.ok(body.includes("report_probes"));
});

test("cmd_down_quiet removes the init container too", () => {
  assert.match(functionBody("cmd_down_quiet"), /podman rm -f "\$CONTAINER" "\$PROXY" "\$GATE" "\$GATE_INIT"/);
});

const podmanDefaultResolv = "search example-name.ts.net\nnameserver 169.254.1.1\nnameserver 192.168.0.1\n";

function runResolverCheck(resolv: string) {
  return bash(`${extract(["resolver_names", "resolver_search_lines", "rule_dns_address", "check_gate_resolver"])}
    REPO='${ROOT}'
    GATE=sb-gate
    log() { echo "$*"; }
    podman() { printf '%s' '${resolv}'; }
    check_gate_resolver; echo "status=$?"`).stdout;
}

test("check_gate_resolver passes for the single rule address", () => {
  assert.match(runResolverCheck("nameserver 9.9.9.9\n"), /^gate firewall check: nameservers of sb-gate: 9\.9\.9\.9\nstatus=0/);
  assert.match(runResolverCheck("nameserver 9.9.9.9\noptions edns0\n"), /status=0/);
});

test("check_gate_resolver fails on the podman default file and names both servers and the search line", () => {
  const out = runResolverCheck(podmanDefaultResolv);
  assert.match(out, /nameservers of sb-gate: 169\.254\.1\.1 192\.168\.0\.1/);
  assert.match(out, /search lines: search example-name\.ts\.net/);
  assert.match(out, /status=1/);
});

test("check_gate_resolver fails on a search or domain line, another server, or an empty file", () => {
  assert.match(runResolverCheck("search example-name.ts.net\nnameserver 9.9.9.9\n"), /search lines: search example-name\.ts\.net[\s\S]*status=1/);
  assert.match(runResolverCheck("domain example.org\nnameserver 9.9.9.9\n"), /status=1/);
  assert.match(runResolverCheck("nameserver 127.0.0.53\n"), /nameservers of sb-gate: 127\.0\.0\.53[\s\S]*status=1/);
  assert.match(runResolverCheck("nameserver 9.9.9.9\nnameserver 149.112.112.112\n"), /status=1/);
  assert.match(runResolverCheck(""), /nameservers of sb-gate: none[\s\S]*status=1/);
});

test("the gate container gets the rule address as its only DNS server and no search domain", () => {
  const network = functionBody("start_network");
  assert.ok(network.includes('--dns "$(rule_dns_address)" --dns-search . \\'));
  assert.equal(network.match(/--dns /g)?.length, 1);
  assert.equal(source.match(/9\.9\.9\.9/g), null);
});

test("the gate stops at once on SIGTERM or SIGINT while it waits for the firewall marker", async () => {
  const startPath = join(ROOT, "sandbox/proxy/start.sh");
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
    const child = spawn("sh", [startPath], { env: { PATH: process.env.PATH ?? "", ROLE: "gate" }, stdio: "ignore" });
    const exited = new Promise<number | null>((resolve) => child.on("exit", (status) => resolve(status)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    child.kill(signal);
    assert.equal(await exited, code, signal);
    assert.ok(Date.now() - started < 500, `${signal} stops within 500 ms`);
  }
});

test("the namespace check lists only containers that use container:sb-gate", () => {
  const run = (modes: Record<string, string>) =>
    bash(`${extract(["gate_namespace_sharers", "check_gate_namespace_unshared"])}
      GATE=sb-gate
      log() { echo "$*"; }
      podman() {
        case "$1" in
          ps) printf '%s\\n' ${Object.keys(modes).join(" ")} ;;
          inspect) case "$3" in .Id*|'{{.Id}}') echo abc123def4567890 ;; *) case "$4" in ${Object.entries(modes).map(([name, mode]) => `${name}) echo "${mode}" ;;`).join(" ")} esac ;; esac ;;
        esac
      }
      check_gate_namespace_unshared; echo "status=$?"`).stdout;
  assert.match(run({ "sb-gate": "pasta:-4", "sb-proxy": "sb-internal", "socket-demo": "sb-internal" }), /status=0/);
  const shared = run({ "sb-gate": "pasta:-4", "socket-demo": "container:sb-gate" });
  assert.match(shared, /share the network namespace of sb-gate: socket-demo/);
  assert.match(shared, /status=1/);
  assert.match(run({ "sb-gate": "pasta:-4", "sb-gate-init": "container:abc123def4567890" }), /sb-gate-init[\s\S]*status=1/);
});

test("the CONNECT checks accept 200 for the allowed name, log each status line, and demand a refusal for each other target", () => {
  assert.match(source, /^CONNECT_RESOLVE_TARGET=api\.anthropic\.com:443$/m);
  assert.match(source, /^CONNECT_REFUSED_TARGETS="192\.168\.0\.1:80 192\.168\.0\.1:443 10\.0\.0\.1:443 example\.com:443"$/m);
  const run = (lines: Record<string, string>) =>
    bash(`${extract(["check_proxy_connect", "connect_answer"])}
      CONTAINER=socket-demo
      CONNECT_RESOLVE_TARGET=api.anthropic.com:443
      CONNECT_REFUSED_TARGETS="192.168.0.1:80 192.168.0.1:443 10.0.0.1:443 example.com:443"
      log() { echo "$*"; }
      proxy_connect_line() { case "$1" in ${Object.entries(lines).map(([target, line]) => `${target}) printf '%s' "${line}" ;;`).join(" ")} esac; }
      check_proxy_connect; echo "status=$?"`).stdout;
  const good = {
    "api.anthropic.com:443": "HTTP/1.1 200 Connection established",
    "192.168.0.1:80": "HTTP/1.1 403 Filtered",
    "192.168.0.1:443": "HTTP/1.1 403 Filtered",
    "10.0.0.1:443": "HTTP/1.1 403 Filtered",
    "example.com:443": "HTTP/1.1 403 Filtered",
  };
  const clean = run(good);
  assert.match(clean, /egress probe socket-demo CONNECT api\.anthropic\.com:443 200 Connection established/);
  assert.match(clean, /egress probe socket-demo CONNECT 10\.0\.0\.1:443 403 Filtered/);
  assert.match(clean, /status=0/);
  assert.match(run({ ...good, "api.anthropic.com:443": "HTTP/1.1 502 Bad Gateway" }), /answered 'HTTP\/1\.1 502 Bad Gateway' to CONNECT api\.anthropic\.com:443[\s\S]*status=1/);
  assert.match(run({ ...good, "api.anthropic.com:443": "" }), /CONNECT api\.anthropic\.com:443 no-answer[\s\S]*answered 'no-answer'[\s\S]*status=1/);
  assert.match(run({ ...good, "10.0.0.1:443": "HTTP/1.1 200 Connection established" }), /did not refuse CONNECT 10\.0\.0\.1:443[\s\S]*status=1/);
  const silent = run({ ...good, "example.com:443": "" });
  assert.match(silent, /CONNECT example\.com:443 no-answer/);
  assert.match(silent, /status=0/);
});

test("the CONNECT request keeps the connection open for 15 seconds and sends no data after the request", () => {
  const body = functionBody("proxy_connect_line");
  assert.match(body, /printf "CONNECT %s HTTP\/1\.1\\r\\nHost: %s\\r\\n\\r\\n" "\$1" "\$1" >&3/);
  assert.match(body, /read -r -t 15 line <&3/);
  assert.equal(body.includes("GET "), false);
  assert.equal(body.includes("socat"), false);
});

test("proxy_connect_line prints the first answer line without a carriage return", () => {
  const out = bash(`${extract(["proxy_connect_line"])}
    PROXY=sb-proxy
    in_agent() { printf 'HTTP/1.1 200 Connection established\r\n'; }
    proxy_connect_line api.anthropic.com:443 | od -c | head -3`).stdout;
  assert.doesNotMatch(out, /\\r/);
});

test("check_gate_dns logs ok or fail with the time only and fails check_egress when the gate cannot resolve", () => {
  const run = (status: number) =>
    bash(`${extract(["now_ms", "check_gate_dns"])}
      GATE=sb-gate
      GATE_DNS_NAME=api.anthropic.com
      log() { echo "$*"; }
      podman() { echo 93.184.216.34; return ${status}; }
      check_gate_dns; echo "status=$?"`).stdout;
  const ok = run(0);
  assert.match(ok, /^egress probe sb-gate dns api\.anthropic\.com ok \d+\nstatus=0/);
  assert.equal(ok.includes("93.184"), false);
  const failed = run(2);
  assert.match(failed, /egress probe sb-gate dns api\.anthropic\.com fail \d+\negress check: the gate cannot resolve api\.anthropic\.com\nstatus=1/);
  assert.match(source, /^GATE_DNS_NAME=api\.anthropic\.com$/m);
  assert.equal(functionBody("check_gate_dns").includes("timeout 10 getent hosts"), true);
  const steps = functionBody("check_egress_steps");
  assert.ok(steps.indexOf("check_gate_dns") < steps.indexOf("check_proxy_connect"));
});

test("run_gate_init logs every rule line with the gate rules prefix", () => {
  const out = bash(`${extract(["log_gate_rules", "run_gate_init"])}
    log() { echo "$*"; }
    gate_init() { printf 'table inet sb_gate {\n  chain output {\n  }\n}\n'; return ${0}; }
    run_gate_init gate-verify; echo "status=$?"`).stdout.trim().split("\n");
  assert.deepEqual(out, ["gate rules: table inet sb_gate {", "gate rules:   chain output {", "gate rules:   }", "gate rules: }", "status=0"]);
  const failed = bash(`${extract(["log_gate_rules", "run_gate_init"])}
    log() { echo "$*"; }
    gate_init() { echo broken; return 1; }
    run_gate_init gate-init; echo "status=$?"`).stdout;
  assert.match(failed, /gate rules: broken\nstatus=1/);
  assert.match(functionBody("open_gate_firewall"), /run_gate_init gate-init/);
  assert.match(functionBody("check_gate_firewall"), /run_gate_init gate-verify/);
  const init = readFileSync(join(ROOT, "sandbox/proxy/gate-init.sh"), "utf8");
  assert.match(init, /only_expected_table \|\| return 1\n\s+listing_of "\$TABLE"/);
});

test("report_probes logs one line for each probe and the control", () => {
  const dir = "$(mktemp -d)";
  const out = bash(`${extract(["report_probes"])}
    log() { echo "$*"; }
    PROBE_RECORD_DIR=${dir}
    printf 'TCP 10.0.0.1 80\\nTCP6 fd00::1 80\\nTCP 192.168.0.1 80\\n' > "$PROBE_RECORD_DIR/sb-gate"
    report_probes sb-gate 127.0.0.1:8000 "192.168.0.1:80"`).stdout.trim().split("\n");
  assert.deepEqual(out, [
    "egress probe sb-gate 127.0.0.1:8000 control-ok",
    "egress probe sb-gate 10.0.0.1:80 blocked",
    "egress probe sb-gate fd00::1:80 blocked",
    "egress probe sb-gate 192.168.0.1:80 connected",
  ]);
});

test("check_gate_firewall demands empty tinyproxy capabilities and a matching rule set", () => {
  const run = (caps: string, verify: number, shared = "") =>
    bash(`${extract(["check_gate_firewall", "run_gate_init", "log_gate_rules"])}
      GATE=sb-gate
      log() { echo "$*"; }
      gate_tinyproxy_capabilities() { printf '%s' '${caps}'; }
      check_gate_namespace_unshared() { ${shared ? "return 1" : "return 0"}; }
      gate_init() { return ${verify}; }
      check_gate_firewall; echo "status=$?"`).stdout;
  const zero = "0000000000000000\n0000000000000000";
  assert.match(run(zero, 0), /gate firewall check: clean\nstatus=0/);
  assert.match(run("0000000000000000\n00000000a80425fb", 0), /tinyproxy does not run with empty capabilities[\s\S]*status=1/);
  assert.match(run("", 0), /status=1/);
  assert.match(run(zero, 1), /missing or differs from gate\.nft[\s\S]*status=1/);
  assert.match(run(zero, 0, "shared"), /status=1/);
});

test("the gate init script loads, compares with a reference table, and fails on any extra table", () => {
  const init = readFileSync(join(ROOT, "sandbox/proxy/gate-init.sh"), "utf8");
  assert.match(init, /gate-init\)\n\s+"\$NFT" -f "\$RULES"\n\s+rules_match/);
  assert.match(init, /gate-verify\)\n\s+rules_match/);
  assert.match(init, /\[ "\$\("\$NFT" list tables\)" = "table inet \$TABLE" \]/);
  assert.equal(init.includes("firewall-ready"), false);
  assert.equal(/^\s*#(?!!)/m.test(init), false);
});

test("check_egress sets no trap and removes its probe record directory on every path", () => {
  assert.equal(functionBody("check_egress").includes("trap"), false);
  assert.equal(functionBody("check_egress_steps").includes("trap"), false);
  assert.match(functionBody("check_egress"), /PROBE_RECORD_DIR="\$\(mktemp -d\)"\n\s+check_egress_steps\n\s+status=\$\?\n\s+rm -rf "\$PROBE_RECORD_DIR"\n\s+return "\$status"/);
  const run = (gate: number) =>
    bash(`${extract(["check_egress", "check_egress_steps", "check_llm_models", "gate_control_failure", "local_models_off"])}
      CONTAINER=socket-demo
      GATE=sb-gate
      log() { :; }
      egress_fails() { return 0; }
      check_gate_firewall() { return 0; }
      check_gate_dns() { return 0; }
      check_proxy_connect() { return 0; }
      report_probes() { return 0; }
      in_agent() { case "$*" in *v1/models*) echo 200 ;; *) echo 403 ;; esac; }
      gate_open_probes() { return ${gate}; }
      agent_open_probes() { return 0; }
      caller() { trap 'echo caller-trap-ran' RETURN; check_egress; echo "status=$?"; echo "dir=$PROBE_RECORD_DIR"; }
      caller
      test -e "$PROBE_RECORD_DIR" && echo present || echo removed`).stdout;
  for (const [gate, status] of [[0, 0], [3, 1]] as const) {
    const out = run(gate);
    assert.match(out, new RegExp(`status=${status}\\n`));
    assert.match(out, /caller-trap-ran/);
    assert.match(out, /removed\n?$/);
  }
});

test("only open_gate_firewall writes the marker, and the agent cannot reach the socket volume", () => {
  const uses = source.split("\n").filter((line) => /FIREWALL_READY|firewall-ready/.test(line));
  assert.deepEqual(uses, [
    "FIREWALL_READY=/sock/firewall-ready",
    '  podman exec "$GATE" touch "$FIREWALL_READY"',
  ]);
  assert.ok(functionBody("open_gate_firewall").includes('podman exec "$GATE" touch "$FIREWALL_READY"'));
  for (const file of ["entrypoint.sh", "setup.sh", "claude-sandbox", "proxy/gate-init.sh", "proxy/llm-filter.mjs"]) {
    assert.equal(readFileSync(join(ROOT, "sandbox", file), "utf8").includes("firewall-ready"), false, file);
  }
  const start = readFileSync(join(ROOT, "sandbox/proxy/start.sh"), "utf8");
  assert.deepEqual(start.split("\n").filter((line) => line.includes("firewall-ready")), ["  while [ ! -e /sock/firewall-ready ]; do"]);
  const agent = functionBody("create_agent_container");
  assert.equal(agent.includes("/sock"), false);
  assert.equal(agent.includes("$VOLUME"), false);
  for (const file of ["entrypoint.sh", "setup.sh", "claude-sandbox"]) {
    assert.equal(/\/sock\b/.test(readFileSync(join(ROOT, "sandbox", file), "utf8")), false, file);
  }
});

test("the gate starts no service before the marker exists", () => {
  const start = readFileSync(join(ROOT, "sandbox/proxy/start.sh"), "utf8");
  const beforeCase = start.slice(0, start.indexOf("case "));
  for (const service of ["tinyproxy", "socat", "llm-filter"]) assert.equal(beforeCase.includes(service), false, service);
  assert.equal(start.match(/^\s+wait_for_firewall$/gm)?.length, 1);
});

test("the front proxy mounts the socket volume read-write and starts only after the marker", () => {
  const network = functionBody("start_network");
  assert.ok(network.includes('-v "$VOLUME:/sock")'));
  assert.equal(network.includes("/sock:ro"), false);
  assert.ok(network.indexOf("open_gate_firewall") < network.indexOf('--name "$PROXY"'));
  assert.ok(network.includes("-e ROLE=front"));
  assert.ok(network.includes('"$(proxy_image)"'));
});

function ipv4Number(address: string): number {
  return address.split(".").reduce((total, part) => total * 256 + Number(part), 0);
}

function inRange(address: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/") as [string, string];
  const size = 2 ** (32 - Number(bits));
  const start = Math.floor(ipv4Number(base!) / size) * size;
  return ipv4Number(address) >= start && ipv4Number(address) < start + size;
}

test("the DNS address is public, outside every reject range, and never the router, the stub resolver, or a link-local address", () => {
  const address = rules.match(/^define DNS_ADDRESS = (\S+)$/m)?.[1];
  assert.equal(address, "9.9.9.9");
  const rejected = rules.match(/ip daddr \{([^}]+)\} reject/)?.[1]?.split(",").map((range) => range.trim());
  assert.ok(rejected && rejected.length > 0);
  for (const range of rejected) assert.equal(inRange(address!, range), false, range);
  assert.notEqual(address, "192.168.0.1");
  assert.notEqual(address, "127.0.0.53");
  assert.equal(address!.startsWith("169.254."), false);
  assert.equal(inRange(address!, "127.0.0.0/8"), false);
  assert.ok(rules.includes(`ip daddr $DNS_ADDRESS udp dport 53 accept`));
  assert.ok(rules.includes(`ip daddr $DNS_ADDRESS tcp dport 53 accept`));
});

test("no file other than gate.nft, the spec, and the decision record names the DNS address", () => {
  assert.equal(/9\.9\.9\.9|169\.254\.1\.1/.test(source), false);
  assert.equal(/9\.9\.9\.9|169\.254\.1\.1/.test(readFileSync(join(ROOT, "sandbox/proxy/start.sh"), "utf8")), false);
  assert.equal(/9\.9\.9\.9|169\.254\.1\.1/.test(readFileSync(join(ROOT, "sandbox/proxy/gate-init.sh"), "utf8")), false);
});
