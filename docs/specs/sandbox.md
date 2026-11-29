# Sandbox spec

Scope: `scripts/sandbox` and the files in `sandbox/`. Decision record:
`docs/decisions/0003-sandbox-egress-through-sockets.md`.

The sandbox is the eval environment and the demo. It runs hc, Socket, and
the agents in containers on a host with rootless Podman.

Each invariant has an ID and one named check. A check is a unit test (file and
test name) or a live check. A live check is a function in `scripts/sandbox`
that `up` runs. A manual invariant has no check. Manual invariants are
listed at the end.

## Topology

- S1. There are three containers: `sb-gate`, `sb-proxy`, and `socket-demo`.
  Only `sb-gate` has a route out. It uses pasta networking. `sb-proxy` and
  `socket-demo` are on the `--internal` network `sb-internal` only.
  - Unit test: `only the gate container uses pasta networking`
    (`tests/sandbox/invariants.test.ts`).
  - Live check: `check_egress` (a direct connection from `socket-demo` must
    fail).
  - Only the one-shot container `sb-gate-init` joins the network namespace of
    `sb-gate` (S6b). The agent container and `sb-proxy` never use
    `container:sb-gate`. Unit test: `only the init container joins the gate namespace`.
    Live check: `check_gate_namespace_unshared` (at each `up`, no container
    shares the gate namespace, also before the init step).
- S2. `sb-gate` runs tinyproxy on `127.0.0.1:3128`. Tinyproxy allows only the
  CONNECT target `api.anthropic.com:443`. It refuses IP addresses, other
  ports, other names, and plain HTTP.
  - Unit test: `tinyproxy allows only the CONNECT target api.anthropic.com:443`.
  - Live check: `check_egress` (a CONNECT to `example.com` must fail).
  - Live check: `check_proxy_connect`. From `socket-demo`, a CONNECT to
    `api.anthropic.com:443` must give 200. It proves that tinyproxy
    resolves names through the DNS exception (S6b). A CONNECT to
    `192.168.0.1:80`, `192.168.0.1:443`, `10.0.0.1:443`, and `example.com:443`
    must each give a 4xx or 5xx answer, or no answer in 15 s. The probe keeps
    the connection open and waits up to 15 s for the status line. It sends
    nothing after the request. It logs `egress probe socket-demo CONNECT
    <target> <code> <reason>`, or `no-answer`. No answer on
    `api.anthropic.com:443` fails the check. Unit tests: `the CONNECT checks
    accept 200 for the allowed name, log each status line, and demand a
    refusal for each other target`, `the CONNECT request keeps the connection
    open for 15 seconds and sends no data after the request`, and
    `proxy_connect_line prints the first answer line without a carriage return`.
  - Live check: `check_gate_dns`, before the CONNECT check. `podman exec
    sb-gate timeout 10 getent hosts api.anthropic.com` must succeed. The log
    line is `egress probe sb-gate dns api.anthropic.com ok|fail <ms>`. It
    holds no address. A failure gives "egress check: the gate cannot resolve
    api.anthropic.com". Unit test: `check_gate_dns logs ok or fail with the
    time only and fails check_egress when the gate cannot resolve`.
- S3. The LLM filter allows exactly two method and path pairs: `GET
  /v1/models` and `POST /v1/chat/completions`. It refuses all others with
  403. It also refuses a URL with a query string with 403.
  - The front filter listens on `0.0.0.0:<LLM port>` on `sb-internal`. Each
    container on `sb-internal` can send model requests to it.
  - Unit test: `the filter allows exactly the listed methods and paths`
    (`tests/sandbox/llm-filter.test.ts`).
  - Live check: `check_egress` (`POST /api/pull` must give 403, and `GET
    /v1/models` must give 200 in the default mode and exactly 502 with local
    models off; see L4). With local models on, a 502 means that the server
    is stopped, not that the filter is faulty.
- S4. The filter sets the Host header to `localhost:<LLM port>`. Some local
  model servers allow only `localhost`, `127.0.0.1`, and `[::1]` on their
  port. The filter removes the `origin` and `upgrade` headers, because such a
  server can refuse them with 403. The filter does not start without
  `LLM_PORT`.
  - Unit tests: `the filter forwards allowed requests with a local Host header and answers 403 otherwise`,
    `the filter removes the origin and upgrade headers before it forwards`, and
    `the filter refuses to start without the model server port`.
- S5. The filter cuts a request body over 32 MiB with 413, also when the body
  is chunked.
  - Unit tests: `the filter cuts a chunked body over 32 MiB with 413` and
    `the filter passes a chunked body under 32 MiB`.
- S6. The gate reaches the host only at `127.0.0.1:<LLM port>`. The gate
  network is `pasta:-4,-T,<LLM port>,--no-map-gw,--outbound-if4,<default route
  interface>`. Option `-4` makes pasta IPv4 only, so the gate has no IPv6.
  Option `-T` forwards the gate loopback LLM port to the same host loopback
  port. Nothing forwards any other port. `--no-map-gw` removes the gateway
  address. Option `--outbound-if4` binds outgoing connections to the default
  route interface. A connection to an address that the host owns on another
  interface, such as a bridge address or a tailnet address, then does not
  reach the host. The gate has no capability, and the design uses no host
  firewall rule for this.
  The host LAN address stays closed because pasta gives the gate namespace the same address, so a connect to it stays inside the gate; a socket bound to the default route interface sends packets for addresses on other host interfaces to the LAN gateway.
  - Unit test: `the gate network forwards only the model server port and binds the outbound interface`
    (`tests/sandbox/invariants.test.ts`).
  - The probe ports are 22, 443, each port of `SANDBOX_BLOCKED_PORTS`, and the
    LLM port.
  - Live check: `check_egress`. From the gate, a connect test to every global
    IPv4 address of the host on the probe ports must fail. The gate also tests
    `127.0.0.1` and `[::1]` on each blocked port, and `[::1]:<LLM port>`. Each
    must fail. The same IPv6 test goes to `[2606:4700:4700::1111]:443`, and
    every global host IPv6 address on the probe ports. The test sends no data.
  - `check_egress` also runs these connect tests from the gate and from
    `socket-demo`. Each must fail, and each sends no data:
    `SANDBOX_EXTRA_PROBE_ADDRESS` on the probe ports; `SANDBOX_TAILNET_ADDRESS`
    and `SANDBOX_TAILNET_ADDRESS6` on each port of `SANDBOX_TAILNET_PORTS`;
    `172.17.0.1:53`; and `192.168.0.1:80`, a common LAN gateway. A host can
    publish services on its tailnet address, and such a service can trust a
    connection as the tailnet user. Set the tailnet settings on a host with
    Tailscale. An unset
    address gives no probe. If a probe connects, `check_egress` names it and
    fails. Then `up` runs `down`, starts nothing more, and exits non-zero.
  - Each probe runner first connects to a control target that must be open:
    `127.0.0.1:<LLM port>` from the gate, and `sb-proxy:3128` from `socket-demo`.
    If the control does not connect, no probe counts as blocked.
    `check_egress` fails with "egress check: the probe runner in
    <container> cannot connect to its control target".
  - Unit tests: `each probe runner has a control target that must connect`,
    `a probe runner that cannot connect to its control target reports no probe as blocked`, and
    `check_egress fails with the control text when a probe runner cannot connect`.
  - Unit tests: `the fixed probes list the tailnet, bridge, LAN gateway, and extra host addresses`,
    `the fixed probes skip the tailnet and extra host addresses that are not set`,
    `check_egress probes from the gate and from the agent container and names the probe that connected`, and
    `up runs cleanup and fails when the egress check fails`.
  - The fixed probes also cover the blocked ranges of S6b: `10.0.0.1:80`,
    `172.16.0.1:80`, `169.254.169.254:80`, `100.100.100.100:53`,
    `127.0.0.2:80`, `224.0.0.1:80`, `[fe80::1]:80`, `[fd00::1]:80`, and
    `[::ffff:192.168.0.1]:80`. Socat accepts both of the last two forms. The probe `[fe80::1]`
    has no interface scope. The gate has no IPv6, so it fails in any case.
  - `check_egress` logs one line for each probe:
    `egress probe <runner> <target> blocked|connected|control-ok`. Unit test:
    `report_probes logs one line for each probe and the control`.
- S6a. The tinyproxy target stays fixed (S2). The filter upstream is
  `tcp:127.0.0.1:<LLM port>` in the gate.
  - Unit test: `tinyproxy allows only the CONNECT target api.anthropic.com:443`
    and S3 check the two limits.

- S6b. The gate cannot open a connection to an internal range. The file
  `sandbox/proxy/gate.nft` defines the table `inet sb_gate` with one output
  chain (policy accept). The rules are, in this order:
  1. `oif "lo" accept` (the gate loopback, with the `-T` forward).
  2. Accept udp and tcp port 53 to `DNS_ADDRESS` only. `DNS_ADDRESS` is
     `9.9.9.9` (Quad9), set once in `gate.nft`.
  3. Reject `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`,
     `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `224.0.0.0/4`, and
     `240.0.0.0/4` (this includes `255.255.255.255`).
  4. Reject `::1`, `64:ff9b::/96`, `::ffff:0:0/96`, `fc00::/7`, `fe80::/10`,
     and `ff00::/8`.
  - Rule 1 comes first, so the `127.0.0.0/8` reject does not match loopback
    traffic. The probe `127.0.0.2:80` still fails, because nothing listens
    there and pasta forwards only the LLM port. On Linux, a connect to
    `0.0.0.0` goes to loopback. Rule 1 accepts it before the `0.0.0.0/8`
    reject, so it reaches only the services of the gate itself.
  - The rules come from the one-shot container `sb-gate-init`. It runs the
    proxy image by image ID, with `--network container:sb-gate`,
    `--cap-drop=ALL`, `--cap-add=NET_ADMIN`, `no-new-privileges`, a read-only
    root, user 0, and `--rm`. It has no volume. The gate never gets a
    capability. `gate-init` loads `gate.nft`, loads a second copy as a
    reference table, and compares the two listings. It also checks that
    `sb_gate` is the only table. `scripts/sandbox` then creates
    `/sock/firewall-ready` with `podman exec sb-gate`.
  - Only `open_gate_firewall` writes `/sock/firewall-ready`, with `podman
    exec sb-gate touch`. The agent container does not mount the socket
    volume. The front proxy mounts it read-write, runs only the Socket
    socat and filter as `nobody`, and starts after the marker exists. Unit
    tests: `only open_gate_firewall writes the marker, and the agent cannot
    reach the socket volume`, `the gate starts no service before the marker
    exists`, and `the front proxy mounts the socket volume read-write and
    starts only after the marker`.
  - The gate waits at most 30 s for `/sock/firewall-ready`, then starts the
    filter, socat, and tinyproxy. Without the file, it exits 1.
    `start_network` starts `sb-proxy` only after the rules load.
  - By default, podman writes the upstream servers and search domains of
    the host resolver into the container `resolv.conf`. These can name a
    resolver on the local network or a private search domain, for example
    `nameserver 192.0.2.53` and `search example.internal`. The gate
    `podman run` therefore sets `--dns` to `DNS_ADDRESS`, read from `gate.nft`
    by `rule_dns_address`, and `--dns-search .`.
  - Before the init step, `check_gate_resolver` reads `/etc/resolv.conf` of
    the gate. It must hold exactly one nameserver, equal to `DNS_ADDRESS`,
    and no `search` or `domain` line. On failure it logs the full list of
    nameservers and the search lines. Then `up` fails and runs `down`.
    The DNS address is a public resolver. It is never a LAN router, a
    loopback stub resolver, or a link-local address, and never in a reject
    range. Pasta forwards `169.254.1.1` to the host resolver by default
    (podman `libnetwork/pasta`, constant `dnsForwardIpv4`). The gate does not
    use this forward: the result depends on the host setup, and
    `169.254.0.0/16` is in a reject range. The choice is `9.9.9.9`, not
    `1.1.1.1`, so that it does not mix with the must-block probe
    `[2606:4700:4700::1111]:443`.
    Unit tests: `the DNS address is public, outside every reject range, and
    never the router, the stub resolver, or a link-local address` and `no file
    other than gate.nft, the spec, and the decision record names the DNS
    address`.
  - `gate-init` and `gate-verify` print `nft list table inet sb_gate`.
    `run_gate_init` writes each line to the `up` log with the prefix `gate
    rules:`. A passed resolver check logs `gate firewall check: nameservers
    of sb-gate: 9.9.9.9`. Unit test: `run_gate_init logs every rule line
    with the gate rules prefix`.
  - While the gate waits for the marker, it exits at once on SIGTERM and
    SIGINT. Unit test: `the gate stops at once on SIGTERM or SIGINT while it
    waits for the firewall marker`.
  - Pasta still covers the global host addresses (S6). The rules do not.
  - Live check: `check_gate_firewall` (in `check_egress`, before the
    probes). Tinyproxy `CapEff` in the gate must be `0000000000000000` for
    each tinyproxy process. A second `sb-gate-init` run with `gate-verify`
    must find the same rules.
  - Unit tests in `tests/sandbox/gate-firewall.test.ts`: `the rule file
    allows loopback first, then only the DNS address, then rejects every
    internal range`, `the init container has only NET_ADMIN, joins the gate
    namespace, and is read-only and removed after use`, `the gate keeps no
    capability and loads the rules before the front proxy starts`, `the gate
    waits at most 30 seconds for the firewall marker before it starts any
    service`, `check_gate_resolver passes for the single rule address`,
    `check_gate_resolver fails on the podman default file and names both
    servers and the search line`, `check_gate_resolver fails on a search or
    domain line, another server, or an empty file`, `the gate container gets
    the rule address as its only DNS server and no search domain`, and `check_gate_firewall demands empty tinyproxy
    capabilities and a matching rule set`.
  - Decision record: `docs/decisions/0005-gate-firewall.md`.

## Host settings

`scripts/sandbox` reads these settings from its own environment. Set the
values of your machine. No setting goes in the repo.

| Variable | Default | Use |
| --- | --- | --- |
| `SANDBOX_LLM_PORT` | `8000` | The host loopback port of the local model server (`<LLM port>` in this spec) |
| `SANDBOX_PROJECTS` | empty | The demo projects: a comma list of `<name>=<git URL>`. Each is a Go module |
| `SANDBOX_BLOCKED_PORTS` | `8001` | Host service ports that the sandbox must not reach, with spaces between them |
| `SANDBOX_TAILNET_ADDRESS` | empty | The IPv4 tailnet address of the host, for probes |
| `SANDBOX_TAILNET_ADDRESS6` | empty | The IPv6 tailnet address of the host, for probes |
| `SANDBOX_TAILNET_PORTS` | empty | The tailnet service ports, with spaces between them |
| `SANDBOX_EXTRA_PROBE_ADDRESS` | empty | One more host address, for probes |

- A `SANDBOX_LLM_PORT` that is not a number from 1 to 65535 stops every
  command with exit code 2. The script gives the port to the three containers
  as `LLM_PORT`.
- A blocked port must differ from the LLM port. Else the egress check fails.
- `up` with the demo profile stops before any change when `SANDBOX_PROJECTS`
  is empty or has a bad entry. The eval profile needs no project.
  - Unit tests: `load_projects reads name and URL pairs and refuses an empty list or a bad entry`,
    `only the demo profile loads the projects, before up changes anything`,
    `the script refuses a model server port that is not a number`, and
    `the proxy containers and the agent container get the model server port`.

## Hardening

- S7. All three containers have a read-only root, no capabilities,
  `no-new-privileges`, and a limit on processes. Each writable path is a tmpfs
  or a volume. The proxy containers run as `nobody`. The sockets have mode
  600. The gate and the front proxy keep `--cap-drop=ALL`. The one-shot
  `sb-gate-init` adds only `NET_ADMIN` (S6b).
  - Unit test: `all three containers run read-only with no capabilities and no new privileges`.
- S8. The agent container mounts only `sb-work`, `sb-home`, the secret, and
  the run directory at `/logs`. It has no Podman socket and no device. The
  agent container does not mount the socket volume.
  - Unit test: `the agent container mounts only two volumes, the secret, and the run directory`.
- S9. The run directory is a new directory for each `up`, with mode 0700. The
  logs directory has mode 0700.
  - Unit tests: `check_run_dir_mode accepts mode 0700 only` and
    `check_log_modes accepts mode 0700 and refuses other modes`.

## Token

- S10. The Claude token is a Podman secret. The secret file is
  `/run/secrets/socket-sandbox-claude` with mode 0400. The path is outside
  `/work`, `/home/agent`, and `/logs`.
  - Unit test: `the secret spec has mode 0400 and the path is outside every agent directory`.
  - Live check: `check_token_scope` (reads the mode in the container).
- S11. Only `claude-sandbox` reads the secret file. It exports
  `CLAUDE_CODE_OAUTH_TOKEN` for its own process and runs `claude`. The
  entrypoint and the eval runner do not export the token. Claude agents start
  through the `claude` link in `/opt/sandbox-bin`, which is first in `PATH`.
  - Unit tests: `claude-sandbox exports the token for its own process and execs claude` and
    `neither the entrypoint nor the eval runner exports the token`.
- S12. The token is in the environment of Claude processes and their child
  processes only. It is absent from the hc core, the controller, and
  every pi process. A process is Claude only when its first word is
  `/usr/local/bin/claude-sandbox`, `/opt/sandbox-bin/claude`,
  `/opt/agent-tools/node_modules/.bin/claude`, or the real path of that link.
  A `node`, `sh`, or `bash` process is Claude only when its next word is one
  of these exact paths. A name or a word `claude` alone does not count.
  A process whose first word has the base name `hc` or `herdr-core` is never
  Claude, also under a Claude parent. The chain of a process stops at such a
  process. The token must be absent from it. A Claude terminal that a core
  started holds the token because `claude-sandbox` exports it for that
  process only.
  - Unit tests: `check-token-env accepts the token only under Claude processes`,
    `check-token-env fails when the token is in the server, the controller, or pi`, and
    `check-token-env recognises Claude commands and parent chains`,
    `check-token-env treats hc and herdr-core processes as not Claude`,
    `check-token-env fails when the token is in an hc process, also under Claude`, and
    `check-token-env accepts a Claude terminal that an hc core started without the token`.
  - Live check: `check_token_scope` (`sandbox/check-token-env.mjs` reads
    `/proc/<pid>/environ` in the container and prints only "present" or
    "absent").
- S13. No log file in the logs directory, and no output of a container, holds
  the token value or the secret file path. This includes terminal captures, which
  are files in the run directory. The scan also reads each `.db` file of
  the run directory as binary (`grep -a`).
  - Unit test: `the log scan finds the token value and the secret file path`.
  - Live check: `check_token` (also `scripts/sandbox check-token`).

## Pins

- S14. The base image has a digest. Go (with its SHA-256) and the Debian
  packages have exact versions. Claude Code and pi come from
  `sandbox/agent-tools/package-lock.json`. The image installs them with
  `npm ci --omit=dev`, and the lockfile has the exact versions at the top
  level. The image has no `npm install -g`. The proxy stage pins `nftables`
    to `1.0.6-2+deb12u2`.
  - Unit tests: `the Containerfile pins the base image, Claude Code, pi, and Go`,
    `the Containerfile pins nftables to an exact version and installs the rules and the init script`, and
    `the agent tools lockfile pins Claude Code and pi at the top level`.
- S15a. The host herdr-core has the pinned package version (`HC_VERSION`,
  from `pacman -Q herdr-core`) and the pinned SHA-256 (`HC_SHA256`).
  The pin is the package `herdr-core` 0.1.18-1 from the signed [omarchy]
  sync repository. The SHA-256 of the binary `/usr/bin/herdr-core` is
  `e48eecc8d9e48a6d9d8cdf4efb0c4054e575093290d4713a3e14e9b403905966`.
  The check compares the pacman package version and the binary hash.
  - History: on 2026-11-02 the pin moved from 0.1.14 (AUR `herdr-core-bin`)
    to 0.1.17 (omarchy `herdr-core`).
  - History: on 2026-11-04 the pin moved from 0.1.17 to 0.1.18.
  - Limit: The binary is the Omarchy build, not the vendor build. A source
    read covers the tag, not the bytes that run.
  - Known gap: handover status events and launch-task wait were not run live on 0.1.18.
  The image `hc` has both. The checks never run the host binary. The image
  has `hc` as a link to `herdr-core`.
  - Unit tests: `check_hc accepts the pinned package version and hash`,
    `check_hc refuses a package version that differs from the pin`,
    `check_hc refuses the right version with a wrong hash`,
    `check_hc never runs the hc binary`,
    `the script pins the hc version and hash, and the Containerfile checks them`,
    `up refuses a host herdr-core that differs from the pin`, and
    `the script and the Containerfile have no Herdr pin and no check_herdr`.
  - S15 (the Herdr pin) is removed. The sandbox has no Herdr binary.
  - Live check: `check_hc` (in `up`); the Containerfile `sha256sum -c` and
    `RUN test` lines (in the build).
- S16. The host Go has the pinned version.
  - Unit test: `check_go accepts the pinned Go version and refuses another`.
- S17. The Socket in the image is `git archive HEAD` of the checkout that runs
  `scripts/sandbox`. The image tag is `socket-sandbox:<HEAD short>`. `up`
  refuses a dirty `src/`, `package.json`, or `package-lock.json`. Each metrics
  line has `socket_commit`.
  - Unit tests: `the image tag and the Socket archive use the same commit`,
    `src_clean refuses a dirty src tree and accepts a clean one`,
    `the sandbox script has no fixed Socket commit pin`, and
    `the metrics line records the Socket commit and the summary prints it`
    (`tests/eval/socket-commit.test.ts`).
  - Live check: `src_clean` (in `up`).

## hc check

`scripts/sandbox hc-check` runs `tests/live/hc-live.ts` in the running
sandbox. It checks `hello`, every method of `hcMethods`, the events, and one
Claude Haiku agent against herdr-core in the container. `npm test` never runs
it. It needs `up --profile eval` first and refuses otherwise.

- H1. The check uses only the hc session `socket-live`. It refuses the
  session `default` and every other name. It starts the core itself, before
  any Claude process exists, with `hc connect --session socket-live`.
  - Unit tests: `the check refuses every hc session except socket-live` and
    `the hc processes of the check run with the tmpfs paths and the socket-live session`.
- H2. Every hc process has `XDG_RUNTIME_DIR=/tmp/hc-run`,
  `XDG_STATE_HOME=/tmp/hc-state`, and `XDG_CONFIG_HOME=/tmp/hc-config`.
  The three folders have mode 0700. They are on the tmpfs `/tmp`, so the
  host cannot see them. The check fails at once if `socket-live.sock` is not
  under `/tmp/hc-run/herdr-core`, or if a `herdr-core` folder exists under
  `/home/agent` or `/work`. The empty config folder means no machine config
  and no template.
  - Unit tests: `the check stops at once when the core socket is not under tmp or a core folder is outside tmp`.
- H3. No remote machine. Right after `hello`, the check calls `machine.list`.
  It fails at once if the list is not empty or the call fails. It also fails
  if `/home/agent/.ssh` exists or if an `ssh` program is in `PATH`. The
  report records the three results.
  - Unit tests: `the check stops at once when machine.list fails` and
    `the check stops at once when an ssh directory or an ssh program exists`.
  - At each `up`, after the container is ready and before `check_no_ssh`, the
    `machine.list` check runs in the agent container: `hc-tool machines`
    fails if the list is not empty or the call fails. `up` then removes the
    sandbox and exits non-zero. The check also stays at the start of
    `hc-check` and `socket-check`.
  - The `ssh` part needs no core. At each `up`, after the container is ready,
    `check_no_ssh` fails if `/home/agent/.ssh` exists or if an `ssh` program
    is in `PATH` in the agent container. `up` then removes the sandbox and
    exits non-zero.
  - Unit tests: `check_no_ssh fails on an ssh directory and on an ssh program, and passes when both are absent` and
    `up runs the ssh check after the container is ready and cleans up when it fails`,
    `hc-tool machines fails when machine.list is not empty`, and
    `up runs the machine check before the ssh check and cleans up when it fails`.
- H3a. Method list. The check records `hello.methods` in full in `report.json`.
  It compares the names with the method names in
  `tests/fixtures/hc/hc.openrpc.json`. The report holds `methods_added` (in
  `hello`, not in the pinned file) and `methods_removed` (in the pinned file,
  not in `hello`). `summary.txt` has the line `methods: added <n>, removed <n>`.
  It lists the names when a count is above 0. A difference does not fail the
  check by itself. `socket-check` records the same.
  - Unit tests: `the check records the method list and counts no difference for the pinned list`,
    `an extra method in hello is recorded and named, and does not fail the check`, and
    `a method that hello no longer lists is recorded as removed`.
- H4. Egress while the core runs. After the core and the probe start, the
  check writes `/tmp/hc-live/core-up` and waits at most 120 s for
  `/tmp/hc-live/egress-done` or `/tmp/hc-live/egress-failed`. `hc-check`
  waits for `core-up`, runs `check_egress` and the probes of S6 again, and
  writes `/logs/hc-live/egress.json`. If all probes fail to connect, it makes
  `egress-done`. If a probe connects, it makes `egress-failed` and not
  `egress-done`.
  - On `egress-failed`, or on a timeout, the check makes no more calls except
    the cleanup of H6. It runs no more of Part A and no Part B, so it starts
    no agent. It exits non-zero.
  - Then `hc-check` waits for the check to end, runs the cleanup of the
    sandbox (`down` without the journal summary), scans the logs for the
    token, logs "hc-check: stopped after the egress failure; the sandbox is
    down", and exits non-zero. It starts nothing more.
  - `report.json` holds the egress result.
  - Unit tests: `hc-check waits for the core, runs the egress check, then releases the check, then scans the token`,
    `hc-check stops the check, brings the sandbox down, and starts nothing more after an egress failure`,
    `hc-check aborts the check and fails when the core does not come up`,
    `the egress flags are separate files and the failure flag is not the done flag`,
    `an egress failure flag stops the check before more calls and before the Haiku agent`,
    `the egress result file records the gate and agent probes and fails when a probe connected`, and
    `an egress result that did not pass fails the check`.
- H5. The check starts at most one agent, and the agent uses
  `--model claude-haiku-5-5`. It sends the agent three prompts at most: the
  start prompt, a long story prompt, and a third prompt.
  - The third prompt, "Reply with the word third.", goes with no `if` as soon
    as `terminal.get` shows the status `working`. The check polls every
    200 ms for at most 30 s. If the status never shows `working`, the check
    sends no third prompt and records `working_seen: false`.
  - The report holds the `SendResult` of the story and third sends (`status`,
    `started`, `turn`), the polled turn and status words in order until the
    agent is idle or done for 10 samples (at most 120 s), the turn numbers
    from the `turn` events, and `turn_rise`: the final turn minus the turn
    after the first prompt (1 or 2).
  - Approved by the user on 2026-11-02: the check reads the reply text to show
    if Claude used or dropped the third prompt. After the agent is idle or
    done again, the check calls `terminal.read` once with `lines: 400`. It
    records `read_complete` from the result.
  - It records `third_result`: `used` (a line after the third prompt holds
    `third` as the reply), `dropped` (the prompt is on the screen and no line
    after it holds `third`), `not_on_screen` (the prompt is not on the
    screen), or `unknown` (the read is not complete).
  - It records `third_lines`: the lines from the third prompt onward that
    contain `third` (case-insensitive), at most 5 lines, each cut to 200
    characters. The list is empty for `not_on_screen` and `unknown`. No
    other screen text is kept. The summary holds only `haiku third: <result>,
    lines <n>`.
  - Unit tests: `the check starts at most one agent and sends it at most two prompts`,
    `the check sends the third prompt while the agent works and records the turn rise`, and
    `the check skips the third prompt and records the gap when the agent never reports working`,
    `the check records used when a reply line after the third prompt holds third`,
    `the check records dropped when no reply line holds third`,
    `the check records not_on_screen when the prompt text is not on the screen`,
    `the check records unknown when the read is not complete`,
    `the check reads the screen once with 400 lines after the agent is idle`, and
    `the third lines are at most 5 lines of at most 200 characters`.
- H6. A failed security check (H2 or H3) also skips Part A and Part B. Unit
  test: `a failed security check skips Part A and Part B`.
  The check kills and removes each terminal that it started, also after
  a failure. It then calls `server.stop` on `socket-live`.
  - Unit tests: `the check calls each method, cleans up, and stops the core` and
    `the check removes its terminals and stops the core when a step throws`.
- H7. While the Haiku agent runs, the check runs the token-scope scan with
  `--require-claude`. After the check, `hc-check` runs `check_token` and
  `check_token_scope`. The token must be absent from the core.
  - Unit tests: `a failed token scan fails the check` and S12.
- H8. `report.json` and `summary.txt` hold method names, schema differences,
  event types, status words, and counts. They hold no prompt text and no
  environment. They hold screen text only as the `third_lines` of H5.
  - Unit test: `the summary holds no prompt text`.
- H9. `hc-check` takes no argument. It refuses extra arguments and a sandbox
  that does not run.
  - Unit tests: `hc-check refuses extra arguments and prints the usage` and
    `hc-check refuses when the sandbox does not run`.

## Socket check

`scripts/sandbox socket-check` runs `tests/live/socket-live.ts` in the
running sandbox. It runs Socket's own controller and
drives one Claude Haiku worker and one pi worker through Socket's tools. It
needs `up --profile eval` first and refuses otherwise. `npm test` never runs
it. It takes no argument.

- K1. The check uses the hc session `socket-live` and the Socket session
  `socket-hc-live`. The core start, the security checks, the egress flags,
  and the cleanup are the same as in the hc check (H1 to H4, H6, H7). The
  shared code is in `tests/live/hc-core.ts`.
  - The check starts the controller with `SOCKET_HC_CONNECT` set to the hc
    connect command of H1. It starts the controller after the egress check
    passes and before any Claude process. The controller and every register
    call have `XDG_RUNTIME_DIR=/tmp/hc-run`, `XDG_STATE_HOME=/tmp/hc-state`,
    and `XDG_CONFIG_HOME=/tmp/hc-config`. The journal is under `/tmp`.
  - Before a run, `socket-check` removes `/tmp/socket-live`,
    `/tmp/hc-state/socket`, and `/tmp/hc-run/socket`.
  - Unit tests: `the controller starts and the owner registers before any agent terminal`,
    `the environment of the controller and the register calls holds the tmpfs paths and the hc connect command`,
    `the real controller process starts on the fake connect command and stops on a signal`, and
    `socket-check resets the state, starts socket-live.ts, waits for the core, runs the egress check, releases, then scans the token`.
- K2. The owner is an hc terminal that runs `sleep`. No model runs as the
  owner. The check registers it as `live-owner` with role orchestrator and
  talks to the controller as this owner.
- K3. The check starts at most three prompts for `live-haiku` and two for
  `live-pi`. No Sonnet, Opus, or Fable agent starts.
  - Haiku: the start prompt, one `socket_task_dispatch` from the owner, and
    one `socket_message_send` from the owner while the agent works. The
    agent calls `socket_report_submit` itself.
  - pi: the start prompt and one `socket_message_send`. pi uses the model
    `llm/${SANDBOX_PI_MODEL:-qwen3.6:35b-a3b-coding}` and its own
    `PI_CODING_AGENT_DIR`.
  - Unit tests: `the agents start with the pinned argv and the check sends at most three Haiku and two pi prompts` and
    `the flow runs the controller, dispatches, sends while working, and passes checks a to d`.
- K4. The check records the raw `status` and `turn` events with their `seq`
  and the clock time. After the run it reads the journal (read only) and the
  controller log.
- K5. Checks. Each is a named pass or fail in `report.json`.
  - a. For `live-haiku`, each status that leaves `working` is followed by a
    `turn` event, and each gap is under 2000 ms.
  - b. The owner has one `agent_status_changed` for each finished turn of
    `live-haiku`. The check counts the events by the controller log line
    `hc owner event via=turn|fallback agent=<name> turn=<n> gap_ms=<ms>`.
    It passes only if all of them have `via=turn` and none has
    `via=fallback`. The report holds `owner_events`: `via_turn`,
    `via_fallback`, `gaps_ms`, and `max_gap_ms`.
  - c. No owner event of a finished turn of `live-haiku` has a `turn` at or
    below the `turn_at_send` of the newest message that was sent before it.
  - d. The dispatch reaches `activity_seen`, the task reaches `review`, and
    the message sent while the agent works is delivered. The report holds the
    path: `queued_then_delivered`, `delivered`, or `delivered_uncertain`.
  - e_stream. No silent zero. The check fails if the raw stream has a
    `working` status for a registered worker and the journal has no
    `agent_status_changed` for that worker. It also fails if the journal has a
    `connection_lost` with no later `connection_restored`. Rule b also fails
    on zero finished turns, and on a finished turn with no owner event.
  - e. The report records, for pi, the `status.app`, the status words in
    order, and the result of the send. A pi result never fails the check.
  - The check passes if a to d and e_stream pass and no other failure exists.
  - Unit tests: `rule a passes when every leave-working status has a turn event under 2000 ms`,
    `rule a fails on a gap of 2000 ms, on a status with no turn, and on no leave-working status`,
    `rule a ignores other agents and a first status that is not a leave`,
    `rule b needs one owner event per finished turn and no inferred fallback`,
    `rule c flags an owner event whose turn is at or below the turn at send of the newest earlier message`,
    `rule e_stream fails on the data of the failed run: raw gaps, and a journal with report_received and connection_lost only`,
    `rule b also fails on the data of the failed run`,
    `rule b does not pass on zero finished turns`,
    `rule e_stream fails on a silent worker even when the link was restored`,
    `rule e_stream fails on a connection_lost with no later connection_restored, even with status events`,
    `rule e_stream passes when the journal has status events and a lost link was restored, or when no worker worked`,
    `rule d needs the dispatch seen, the task in review, and the third message delivered`, and
    `a pi that never reports a status is recorded and does not fail the check`.
- K6. `report.json` and `summary.txt` hold names, codes, states, numbers, and
  times. They hold no prompt text, reply text, screen text, or environment.
  They are in `/logs/socket-live/`.
  - Unit test: `the report and the summary hold no prompt text and no reply text`.
- K7. The check kills and removes each terminal that it started, stops the
  controller, and calls `server.stop`, also after a failure.
  - Unit test: `cleanup removes every terminal and stops the controller and the core on each path`.
- Limits. The ordering of rule c uses the time when the check first sees a
  `turn_at_send` in the journal. Two events in the same millisecond count as
  not ordered. The check runs the real pi only in the live run.

## Host logs

- S18. The controller log holds tool names, caller names, status codes, and
  times. It holds no message text and no tool input.
  - A `refused` line and a `call` line with a status other than `ok` end with
    `shape=<shape>`. The shape lists the top-level field names of the input
    and the value type of each field. It never holds a value, a goal text, a
    path, or an ID.
  - A field name that does not match `^[a-z][a-z0-9_]{0,39}$` shows as `?`.
    The shape has at most 24 fields, then `+<count>`. It has at most 400
    characters and ends with `+cut` when Socket cuts it.
  - The shape goes only in the existing controller log. It adds no file, no
    listener, and no journal change.
  - Unit tests: `tests/controller-ops/input-shape.test.ts` and
    `a hostile input keeps the log line on one line with no value text`.
  - Unit test: `the controller log holds tool names, caller names, and codes but no input text`
    (`tests/controller-ops/controller.test.ts`).
- S18a. For a pi owner, the eval writes `<run tag>.owner-calls.jsonl` in the eval
  directory. It holds one line for each owner tool call, in order, with the
  tool name and the input shape. It holds names and types only. A Claude
  owner has no such file.
  - A tool name that does not match `^[a-z][a-z0-9_]{0,39}$` shows as `?`,
    also on a `refused` line.
  - Unit tests: `tests/eval/measures.test.ts`.
- S18b. In the sandbox, each eval run writes a copy of its Socket database
  to `<run tag>.db` in the eval directory of the run directory. The copy is
  one file made with `VACUUM INTO`, with no WAL. It has mode 0600. It never
  goes in the repo. The host eval writes no copy.
  - Unit tests: `tests/sandbox/run-db.test.ts`.
- S18c. Each eval metrics line holds `owner_events` and `tokens`.
  - `owner_events` is `{ via_turn, via_fallback, dropped_stale, gaps_ms_max }`.
    The eval counts them from the lines `hc owner event ...` in the run's
    controller log (see `docs/specs/events.md`). A missing log gives `null`,
    not 0.
  - `tokens` is `{ <agent>: { role, input, output, cache_read, cache_write,
    source } }`. `role` is `owner` for `ev-orch` and `worker` for the others.
    For a pi agent, the eval sums the `usage` numbers of the assistant
    messages and of the `usage`, `compaction`, and `branch_summary` entries in
    the session files of its `PI_CODING_AGENT_DIR`. It reads no message text.
    `source` is `pi session usage`.
  - A Claude agent has a `tokens` entry only when `EVAL_CLAUDE_TOKENS=1`
    (S18d). Socket does not read the Claude transcript. The summary shows `not
    recorded` for a run that lacks a record of any agent in the group.
  - The summary prints the counts for each arm, the mean tokens for each role,
    and the mean tokens for each finished task (review or complete).
  - Unit tests: `tests/eval/measures.test.ts` (`owner event lines are
    counted`, `a missing owner event record shows not recorded`, `pi token use
    sums usage numbers and never carries message text`, `tokens per role`).
- S18d. `EVAL_CLAUDE_TOKENS=1` makes the eval count Claude tokens with Claude
  Code OpenTelemetry. The default is off. The value must be unset or exactly
  `1`. Any other value stops `scripts/sandbox` and `v0-eval.sh` with an error.
  `v0-eval.sh` also stops unless the run is in the sandbox container.
  - Each Claude agent of the eval gets `CLAUDE_CODE_ENABLE_TELEMETRY=1`,
    `OTEL_METRICS_EXPORTER=prometheus`, host `127.0.0.1`, and its own
    `OTEL_EXPORTER_PROMETHEUS_PORT`: 9464 for `ev-orch`, 9465 for `ev-worker`,
    9466 for `ev-worker2`. The account, session, and repository attributes are
    off. No logs exporter and no traces exporter are set. The eval removes the
    `OTEL_LOG_*` variables, `OTEL_RESOURCE_ATTRIBUTES`, and the OTLP variables.
  - Before cleanup, the eval reads each port with one `curl`. The same pipe
    filters the text. The filter keeps only the token metric, with the `type`
    and `model` labels and the number. Raw metrics never reach a log, a file,
    or a report. `tokens` gets `source: "otel-prometheus"`.
  - A failed read gives `not recorded`, not 0, and a log line.
  - Port check: each assigned port must answer, and two ports must not give
    the same counts. If not, the eval logs `claude tokens: port setting not
    honoured` and fails the run. The token fields show `not recorded`.
  - Listener check: each assigned port shows exactly once on `0100007F`. A
    listener on any other address, or on an unexpected port that was not in
    the table before the agents started, fails the run. An empty list fails.
  - Proxy side: `scripts/sandbox` answers a request file from the eval. It
    checks that `socket-demo` resolves from `sb-proxy`, and it records the
    connect to each port as `refused` or `timed out`. A name that does not
    resolve, or a connect that works, fails the run.
  - Refused CONNECT: each run makes one CONNECT to `refused-control.invalid`.
    The tinyproxy log of the gate must show it. The eval reports each refused
    name. Any other name fails the run. If the log does not show the control,
    the run fails. `tinyproxy.conf` has `LogLevel Notice` for all runs.
  - A failed check adds the reason `claude tokens check failed: <check>` to the
    metrics line. The check is `listeners before scrape`, `proxy side`, `port
    setting`, or `listeners after scrape`. The summary lists the reasons.
  - The parser reads `Proxying refused on filtered url "<name>:<port>"` and
    `... filtered domain "<name>"`. It reports the name without the port. A
    refused line that does not parse counts as the name `unparsed` and fails
    the run. The run log keeps the matching refused lines of the gate log, and
    no other line. The same lines go to `eval/<run tag>.proxy-refused.log` in
    the run folder, with mode 0600. The check fails when the control name is not
    in the parsed names, also after a change of the log format. A count of none
    never passes.
  - The check counts only refused lines after `up`. The eval asks the watcher
    for a mark of the gate log before it starts the agents. Lines before the
    mark stay in `eval/<run tag>.proxy-refused.log`, marked `up probe:`.
  - Known start names, exact host and port: `downloads.claude.ai:443` and
    `github.com:443`. The eval reports them on their own line as `known start
    names`. They do not fail the check. Any other refused name after `up`,
    apart from the control, fails, also a known host on another port. The
    control must be in the count. Neither name is in the proxy filter.
    Cause not proved, likely Claude Code start. Both are refused by the proxy.
  - Limit: `api.anthropic.com` is allowed. Telemetry sent there does not show
    in the refused count. The probes cannot exclude it.
    `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` is the only control.
  - Limit: the counts are measures, not proof. The agents in one container can
    read or forge the counts of each other.
  - The port setting is not in the Claude Code docs. Prove it again after each
    change of the Claude Code pin. The sandbox pins 2.1.311.
  - Unit tests: `tests/eval/claude-tokens.test.ts`.
- S19. `down` stops the agent container, copies the journal, and checkpoints
  the copy. The copy has no unapplied WAL pages.
  - Unit tests: `save_journal stops the agent container before it copies the journal` and
    `the journal copy opens and holds no unapplied WAL pages after the checkpoint`.

## Accepted risk

- R1. pi and Claude run as one user in the container. pi can read the secret
  file. The network design closes the exits: S1, S2, and S3. The wrapper
  contains accidents, not intent. Full separation needs a second user.

## Manual invariants

No test can check these. The access watch must check them.

- M1. The token is for the sandbox only. The user revokes it when the sandbox
  work ends.
- M2. The pinned base image, the locked npm packages, and the pinned herdr-core
  hold no malicious code. The pins and the lockfile fix the content. They do
  not judge it. The lockfile comes from `npm install --package-lock-only
  --ignore-scripts` on the host. The image build runs the install scripts of
  the locked packages.
- M3. The kernel is shared, as in every rootless container. The threat model
  accepts this.
- M4. The host LLM server and its settings do not change. A change of the
  allowed methods or paths needs a new decision record.

## hc in the sandbox

- The entrypoint runs `hc_prepare` (`sandbox/hc-env.sh`) with the session
  `socket-demo` and the base `/tmp`. It makes `/tmp/hc-run`, `/tmp/hc-state`,
  and `/tmp/hc-config` with mode 0700 and exports `SOCKET_HC_CONNECT`. Then it
  starts the controller. The controller connects to hc, and that starts the
  core. The core and the controller exist before any Claude process.
  - Unit tests: `hc_connect_json gives the session and the tmpfs paths as a JSON array`,
    `hc_prepare makes the three folders with mode 0700 and exports SOCKET_HC_CONNECT`, and
    `the entrypoint prepares hc before the controller, and no Claude process starts there`.
- `sandbox/hc-tool.mjs` starts and reads terminals through the Socket hc link.
  It refuses to run when `SOCKET_HC_CONNECT` is not set or names no
  `--session`, so it never reaches the default session. It starts a terminal
  with `terminal.run`: a name, a directory, the env, and no parent. It passes
  `XDG_RUNTIME_DIR`, `XDG_STATE_HOME`, and `XDG_CONFIG_HOME` of the caller when
  they are set, so `socket mcp` finds the controller socket. Commands: `run`,
  `status`, `read`, `send`, `wait`, `kill`, and `stop`. `wait <name> <seconds>`
  polls until the state is `idle` or `done` and exits 1 on a timeout or a
  finished terminal. `kill` always tries `terminal.rm` after `terminal.kill`
  and fails only if `terminal.rm` fails.
  - Unit tests: the `hc-tool` tests in `tests/sandbox/hc-tool.test.ts`.
- Each start function waits 120 s for the agent with `wait` before the script
  sends a prompt. A failed wait keeps the meaning of "FAILED to start". The
  cleanup of the eval and of v0 logs a failed `stop` and counts the core
  socket under the hc-run folder of the run.
- `sandbox/setup.sh`, `tests/integration/v0-eval.sh`, and
  `tests/integration/v0-sandbox.sh` start each agent with
  `env -u CLAUDE_CODE_CHILD_SESSION`, give pi its `PI_CODING_AGENT_DIR` in the
  terminal env, and register it with `socket register --terminal`. The eval
  uses its own hc folders under its `/tmp` state folder and the session
  `socket-ev<arm><task><run>`.
  - Unit test: `the agents start with the child-session variable unset and register by terminal`.
- `scripts/sandbox attach` runs `hc attach` and `status` runs `hc ls` in the
  session `socket-demo` with the three tmpfs paths.
  - Unit test: `the sandbox window and status use hc in the demo session`.
- Live runs of the new scripts have not happened. The first run needs
  the approval of the user.

## Model overrides

`sandbox/setup.sh` reads `SANDBOX_OWNER_MODEL` (default `opus`) and
`SANDBOX_WORKER_MODEL` (default `sonnet`). `tests/integration/v0-eval.sh`
reads `EVAL_CLAUDE_MODEL` (default `sonnet`). `scripts/sandbox` passes these
three variables into the container when they are set on the host. It also
passes `SANDBOX_PI_MODEL` and `EVAL_PI_MODEL` when they are set. It passes no
other host variable.

- Unit tests: `host_env_args passes only the named variables that are set`,
  `up and eval pass only the three model variables from the host`, and
  `setup.sh and v0-eval.sh keep the model defaults and read the overrides`.

## pi context windows

`scripts/sandbox` has one setting for the pi models: `PI_MODEL_WINDOWS`, a
comma list of `<model>=<window>`. It is the only place that names the models.
The window is a positive integer. The shipped value is
`qwen3.6:35b-a3b-coding=65536`. Set each window to the context size that your
model server gives the model.

- The host passes the list as `SANDBOX_PI_MODELS`. `sandbox/entrypoint.sh`
  writes `{id, contextWindow}` for each model in the pi `models.json`. A bad
  entry makes the container exit with a message that names the model.
- With local models on, `up` checks the list before it builds anything. An
  empty list fails with "PI_MODEL_WINDOWS is not set; pi would assume 128000".
  A bad entry or a bad window fails and names the entry or the model.
- The models that setup and the eval choose (`SANDBOX_PI_MODEL`,
  `EVAL_PI_MODEL`, default `qwen3.6:35b-a3b-coding`) must be in the list.
  If one is not, `up` fails and names the model.
- With `SANDBOX_NO_LOCAL_MODELS=1`, `up` does not check the list. The host
  passes an empty list, and the model file has no models.

- Unit tests: `an empty PI_MODEL_WINDOWS fails up with local models on and passes with them off`,
  `PI_MODEL_WINDOWS refuses bad windows and entries and names the model`,
  `a chosen model that is not in PI_MODEL_WINDOWS fails the run`,
  `the entrypoint writes id and contextWindow for each model`, and
  `the entrypoint fails and names the model for a bad entry`.

## Local models off

`SANDBOX_NO_LOCAL_MODELS=1 scripts/sandbox <command>` runs the sandbox while
the LLM server is down. The mode is a record. It is not a security boundary. The host
operator can be an agent with the same user ID. A run in the mode skips the
checks that need the LLM server and opens nothing. The line in `up.log` is the record
of the mode, because the host writes it. The `local_models` field in a report
is a copy that comes from inside the container.

- L1. `scripts/sandbox` reads the setting once, from its own process
  environment, at start. Unset means local models on. The exact value `1`
  means off. Any other value, such as `true`, `0`, or an empty string, stops
  every command with an error and exit code 2. Nothing in a container, a
  repo file, or a config file sets the mode.
  - Unit tests: `SANDBOX_NO_LOCAL_MODELS accepts only unset and 1` and
    `no file in the container reads SANDBOX_NO_LOCAL_MODELS`.
- L2. The default does not change. With local models on and the LLM server down, `up`
  fails with "egress check: the probe runner in sb-gate cannot connect to its
  control target 127.0.0.1:<LLM port> (local models down? see
  SANDBOX_NO_LOCAL_MODELS in docs/specs/sandbox.md)".
  - Unit test: `the default control failure names the setting`.
- L3. In the mode, the gate control target is `<DNS_ADDRESS>:53`. The script
  reads the address from `sandbox/proxy/gate.nft`. The control must connect
  through the firewall. A runner that cannot connect fails `check_egress`
  with the control message, in both modes.
  - Unit tests: `the control target is the rule DNS address in the mode` and
    `a socat that always fails fails check_egress with the control text in both modes`.
- L4. In the mode, `GET /v1/models` through the filter must give exactly 502.
  The filter gives 502 when its upstream is down. A 200 fails with "local
  models answer, turn the mode off". Any other code, such as 404, 401, or
  000, fails: a program that is not the LLM server may listen on the host LLM port.
  A 502 can also mean that the user stopped the LLM server on purpose. With
  local models on, the check then fails.
  Read this as "server stopped", not as a filter fault.
  `POST /api/pull` must still give 403. All other checks stay the same.
  - Unit test: `GET /v1/models in the mode passes only on 502`.
- L5. The mode changes no rule. `gate.nft`, `tinyproxy.conf`, the filter,
  `start.sh`, and `llm-filter.mjs` do not read the setting. The `-T`
  forward, the filter, the socket volume, and the pi model list stay.
  - Unit test: `no proxy file reads the mode`.
- L6. `up.log` has the line `local models: off (SANDBOX_NO_LOCAL_MODELS=1)`.
  The host script passes the fact `RUN_LOCAL_MODELS=off` into `podman exec`
  for the setup, the checks, and the eval. It is a read-only fact. No check
  reads it as a switch. `hc-check` and `socket-check` write `local_models`
  ("on" or "off") in `report.json` and a line in `summary.txt`. The eval
  writes `local_models` in each line of `metrics.jsonl`, and the eval summary
  prints a line.
  - Unit tests: `the reports and metrics carry local_models`.
- L7. A run in the mode is not a pass for the filter path, pi, or arms B and
  C. The summary line says so in words.
- L8. `sandbox/setup.sh` starts and registers no pi agent in the mode, and
  logs `local-<project> not started: local models off`. `scripts/sandbox
  eval` refuses an explicit arm B or C with "arm B needs local models;
  SANDBOX_NO_LOCAL_MODELS=1 is set", before `up`. In the mode, the arm
  `all` runs arm A only. `socket-check` records pi as `skipped: local models off`. This is not
  a failure.
  - Unit tests: `eval refuses arms B and C in the mode before up`,
    `setup.sh starts no pi agent in the mode`, and
    `socket-check skips pi in the mode`.
