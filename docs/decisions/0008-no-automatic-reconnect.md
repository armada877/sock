# 0008. No automatic reconnect to hc

Status: accepted. The user agreed on 2026-11-02.

## Context

`hc connect` always starts a core when none runs. hc 0.1.17 has no flag to
skip the start. On Unix, `hc server status` also starts a core. No hc command
on Unix asks if a core runs without starting one.

The event link retried `hc connect` after each close, without end. After a
core crash or `hc update`, each retry started a new core. Socket then kept a
core alive that nobody asked for.

## Decision

- After a close, a watchdog loss, or a failed connect, the event link writes
  `connection_lost` once and stops. It has no retry and no timer.
- The main link has no reconnect, as before. Tools give `hc_unavailable`.
- `socket_status` shows `connection_healthy: false` while either link is
  lost. It calls `server.status` on the existing main link and adds
  `eventService.isLost()`. That call cannot start a core. It uses the
  existing link and never runs `hc connect`. After a close, the call fails
  and the status shows unhealthy.
- `socket reconnect --session <name>` opens both links again. It is the one
  reconnect. It uses a control request on the controller socket. No MCP tool
  exists for it.
- The reconnect request needs no `hello`. Any process of the same user that
  can reach the `0600` controller socket can send it. This adds no reach,
  because that process can already run hc.
- A close of the main link alone writes no owner event. Both links close
  together when a core stops, so the event link then writes
  `connection_lost`.
- Socket can still start a core, but only from a command that a person or a
  script runs on purpose: the start of the controller, `socket register`, and
  `socket reconnect`.

## Consequences

- After a core crash or an update, Socket stays down until someone runs
  `socket reconnect`.
- The alternative is a probe that does not start a core. hc has none on Unix.
  A request to hc upstream can change this later.
- A core restart is not a crash for agents: `hc server restart` keeps programs
  running (source: `hc server restart --help`). Socket still needs `socket
  reconnect`, because its links close.
- The help of `hc connect` has only the options `--json`, `--session`, and
  `--help`. The help of `hc server status` has only `--json` and `--help`.
  Neither has a no-start option (source: `hc connect --help` and `hc server
  status --help`, read on 2026-11-05). The version of the hc that printed this
  help is unverified. The sandbox pin is 0.1.18.
