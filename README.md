# Socket

Socket is a local controller for teams of coding agents. It gives each agent
typed tools through MCP. hc (herdr-core) controls the terminals and reports
the live status of each agent. Socket moves repeated commands, role rules,
message routing, waits, and reports into tested code.

Socket does not replace the runtime of an agent. Claude Code runs frontier
models. pi runs local models.

## What it does

An owner agent gives a task to a worker agent. Socket checks the route and
the scope, then types the task into the terminal of the worker. The worker
submits a report. Socket checks the report and sends an event to the owner.

Socket has ten MCP tools:

| Tool | Use |
| --- | --- |
| `socket_status` | Show the versions, the caller scope, and the connection health |
| `socket_roster` | List the agents that the caller can see |
| `socket_role_resolve` | Resolve the provider and model for a role |
| `socket_agent_read` | Read the recent text of an agent terminal |
| `socket_task_dispatch` | Give a task to a worker |
| `socket_message_send` | Send text to an agent |
| `socket_operation_get` | Show the state of an earlier call |
| `socket_events_read` | Read events, with an optional wait |
| `socket_report_submit` | Submit the report of a task |
| `socket_task_close` | Close a task as done or cancelled |

The roles are hypervisor, orchestrator, worker, and assistant. A controller
keeps a durable SQLite journal. It sends queued text only to a target that
you add by hand.

## Status

Socket is early software. The version is 0.0.0 and the interfaces can change.

- The ten tools work. Unit tests use a fake hc core.
- Delivery types text into a terminal. Typing conflicts are not fixed. See
  "Delivery on hc" in `docs/specs/tools.md`.
- Socket supports Claude Code and pi. Codex support is planned and is not
  built.
- Socket does not launch agents, change Git, or reach remote machines.
- Some decision records describe an older terminal backend, Herdr.

## Requirements

- Linux
- Node 26 or later
- hc (herdr-core), in `PATH` as `hc`. The pinned API is version 0.1.18. See
  `tests/fixtures/hc/README.md`.
- Claude Code, pi, or both, for the agents

## Install

```sh
npm install
npm test
npm run typecheck
```

## Run

The commands below call the CLI as `socket`. Use
`node src/interfaces/cli/main.ts` in its place, or run `npm link`. Run all of
them as one user, with the same `XDG_RUNTIME_DIR` and `XDG_STATE_HOME`.

1. Start the controller: `socket controller --session <name>`. It runs in the
   foreground, so use a separate terminal. It runs `hc connect`, which starts
   a core when none runs.
2. Print the MCP config: `socket config claude --session <name>`. Save the
   output to a file.
3. Start each agent in an hc terminal. Give Claude Code the file with
   `--mcp-config`. For example:
   `hc run --bg --name <agent> --cwd <directory> -- claude --mcp-config <file>`.
   `hc ls` shows the address of each terminal, for example `t1`.
4. Register the owner first:
   `socket register --session <name> --name <owner> --role orchestrator --terminal <address>`.
5. Register each worker:
   `socket register --session <name> --name <worker> --role worker --owner <owner> --terminal <address> --scope <absolute-work-directory>`.
   The plan path and the report path of a task must be inside this directory.
   Repeat `--scope` to add directories. A worker with no scope gets no task:
   `socket_task_dispatch` fails with `path_out_of_scope`.
6. Add each agent that can receive text:
   `socket target add <agent> --session <name>`.

Then ask the owner to give the worker a task. The owner calls
`socket_task_dispatch` with a `report_path` inside the scope of the worker.
The worker writes the report and calls `socket_report_submit`. The owner reads
the `report_received` event with `socket_events_read`.

`socket config pi --session <name>` prints a pi `mcp.json`. It uses direct
exposure and forwards `HC_TERMINAL_ID` and `XDG_RUNTIME_DIR`. Put it in the
`PI_CODING_AGENT_DIR` of the pi agent. `socket register --provider pi` needs
`--model`.

Run `socket --help` to see all options.

### Settings

| Name | Use |
| --- | --- |
| `HC_TERMINAL_ID` | Identifies the caller of `socket mcp`. hc sets it |
| `SOCKET_HC_CONNECT` | A JSON array. It replaces the command that Socket runs to connect to hc |
| `XDG_RUNTIME_DIR` | Holds the controller socket |
| `XDG_STATE_HOME` | Holds the journal. The default is `~/.local/state` |
| `XDG_CONFIG_HOME` | Holds the machine roles file `herdr/roles.toml`. The default is `~/.config` |

A repo can hold a roles file `socket-roles.toml`. Set the repo root with
`socket register --repo <id> --repo-root <absolute-path>`. See
`docs/specs/tools.md`.

The controller writes one line to its log for each tool call. A line starts
with `call`, or with `refused` when the call fails before the tool runs. A
`refused` line, and a `call` line with a status other than `ok`, holds the
shape of the input. The shape holds field names and value types. It holds no
values.

### After a core restart or an update

Socket does not connect to hc again by itself. `hc connect` starts a core when
none runs, so a retry could start a core that nobody asked for.

1. Run the tool `socket_status`. If `connection_healthy` is `false`, a link is
   lost.
2. Run `socket reconnect --session <name>`.
3. Read `connected`. If the core has a new id, the owners get `agent_exited`
   with reason `core_changed`.
4. `hc server restart` keeps the agent programs running. After a stop of the
   core, or with a new core id, start each agent again as in step 3 of "Run".
   Then run
   `socket register --session <name> --name <agent> --terminal <address> --replace`.
   The agent keeps its owner, its scope, and its target entry.

`reconnect` can start a core when none runs.

## Sandbox

`scripts/sandbox` runs hc, Socket, and agents in rootless Podman containers.
The agents run in bypass mode. They can change only the container. The agent
container has no route out. A proxy allows only HTTPS to `api.anthropic.com`
and one port of a local model server on the host.

The host needs rootless `podman` with a seccomp filter, `mise` with
`go@1.27.2`, the pinned `herdr-core` package, and `kitty` for `attach`. The
script checks the package with `pacman`, so it needs an Arch-based host. `up`
stops on another version.

Set the values of your machine in the environment:

| Variable | Default | Use |
| --- | --- | --- |
| `SANDBOX_LLM_PORT` | `8000` | The host loopback port of the local model server |
| `SANDBOX_PROJECTS` | empty | The demo projects: a comma list of `<name>=<git URL>`. Each is a Go module |
| `SANDBOX_NO_LOCAL_MODELS` | unset | `1` runs the sandbox with no local model server |

The full list, with the network probe settings, is in "Host settings" in
`docs/specs/sandbox.md`. The default local model is in `PI_MODEL_WINDOWS` in
`scripts/sandbox`.

Before the first `up`, make a Claude token for the sandbox only. Run
`claude setup-token` on the host. Store it with
`podman secret create socket-sandbox-claude -`. Revoke the token when you
finish.

- `scripts/sandbox up [--no-attach]` builds the images if needed, clones the
  demo projects on the host, copies them in, and starts the containers. It
  needs `SANDBOX_PROJECTS`.
- `scripts/sandbox up --profile eval` starts only the controller and the hc
  core. It has no demo projects and no demo agents.
- `scripts/sandbox eval <arms> <tasks> <runs>` runs `up --profile eval`, runs
  `v0-eval.sh` in the container, captures the last 80 lines of each agent,
  checks the logs for the token, and runs `down`. `<arms>` is `all` or a comma
  list of `A`, `B`, and `C`. `<tasks>` is `all` or a comma list of `T1` to `T5`
  and `O1` to `O3`. The results are in the `eval/` directory of the run logs
  directory. Arm A uses Claude agents. Arm B uses pi agents. Arm C uses a
  Claude owner and pi workers. pi agents use the local model.
- `scripts/sandbox attach` opens kitty with `hc attach` in the container.
- `scripts/sandbox status` shows the containers and the agents.
- `scripts/sandbox check-token` scans the logs directory and the container
  output for the Claude token. `down` runs this check before it removes the
  containers.
- `scripts/sandbox down [--rmi]` removes the containers, the network, and the
  three volumes. It keeps the logs. `--rmi` also removes the images.

The image holds Socket from the commit of the checkout that runs `up`. `up`
stops when `src/`, `package.json`, or `package-lock.json` has uncommitted
changes. The only host mount is a new directory for each run, under
`~/.local/state/herdr-orchestrator/socket/sandbox/runs/`, at `/logs`. The
container has no capabilities and no Podman socket. The controller log and the
journal are in the logs directory.

Go works offline from a module cache that `up` copies in. Web fetch, npm, and
git network calls fail inside the container. See
`docs/decisions/0003-sandbox-egress-through-sockets.md`.

### Live run with two agents

`tests/integration/v0-sandbox.sh` starts one orchestrator and one worker in
the hc session `socket-v0`. The orchestrator dispatches a task and reads the
report event. The script runs on the host, uses your Claude Code sign-in, and
starts the `sonnet` model. It does not touch the default session. It writes
its log to `~/.local/state/herdr-orchestrator/socket/v0-e2e/sandbox.log`.

## Stack

- TypeScript on Node 26, with native type stripping. No build step.
- ESM and npm
- `zod` as the one schema source
- `node:sqlite` for the journal
- The MCP TypeScript SDK
- `node --test` for tests

## Documents

- `docs/specs/`: how the code behaves
- `docs/decisions/`: why the design is as it is

## License

MIT. See `LICENSE`.

`tests/fixtures/hc/hc.openrpc.json` is a copy from
[herdr-core](https://github.com/herdrdev/herdr-core). It has the Apache-2.0
license. See `NOTICE`.
