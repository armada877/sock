# herdr-core adapter

hc (herdr-core) is the only backend of Socket. This spec describes the link and
the host. `socket_status`, `socket_roster`, and `socket_agent_read` use the
host. See `docs/decisions/0007-hc-only-backend.md`.

## Pinned schema

- The pinned API is `tests/fixtures/hc/hc.openrpc.json`.
- It comes from herdr-core commit `3965a46` (tag `v0.1.18`), hc 0.1.18,
  protocol generation 1. Socket does not send `features` and does not use
  `terminal.attach`. The schema requires `automatic_input` in the
  `terminal.attach` result. This has no effect, because Socket does not call
  `terminal.attach` (schema `AttachResult`).
- `tests/fixtures/hc/README.md` tells how to refresh it.
- A drift test compares each Socket schema with the pinned file.

## Connection

- `spawnHcConnect` starts `hc connect` without a shell. The argument list is a
  parameter, for example `["ssh", "<host>", "hc", "connect"]`.
- The link uses plain mode. One JSON-RPC 2.0 message is one line.
- Framed mode and `terminal.attach` are not supported.
- Call ids are integers from 1. Calls can run in parallel.

## Methods

Socket validates the params and the result of each method with zod:

- `hello`
- `rpc.discover`
- `server.status`, `server.stop`
- `machine.list`
- `terminal.list`, `terminal.get`, `terminal.read`
- `terminal.send`, `terminal.wait`, `terminal.interrupt`
- `terminal.kill`, `terminal.rm`, `terminal.run`, `terminal.label`
- `events.subscribe`

Reply schemas allow extra fields. The hc API only grows.

## Notifications

After `events.subscribe`, the connection carries only notifications. A
notification has no id. A call on this connection gets no reply. Make each
other call on a second connection.

- `event`: `seq`, `type`, optional `terminal`, optional `machine`, `data`.
- `heartbeat`: `seq`.
- `missed`: `seq` and a fresh snapshot of terminals.

The link passes each valid notification to the handler. It ignores a
notification that does not match its schema.

`onClose(handler)` calls the handler once, when the stream ends. If the stream
has ended already, it calls the handler at once, in a microtask.

## Errors

`HcError` has a `code`, and the `kind` and `hint` from hc when they exist.

| code | cause |
|---|---|
| `hc_unavailable` | timeout of one call, closed stream, child exit, or a missing program |
| `hc_reply_invalid` | a result that does not match the schema |
| `hc_params_invalid` | parameters that do not match the schema (a Socket bug) |
| `hc_not_found` | `data.kind` is `not_found` |
| `hc_conflict` | `data.kind` is `conflict` |
| `hc_blocked` | `data.kind` is `blocked` |
| `hc_finished` | `data.kind` is `finished` |
| `hc_rejected` | any other `data.kind`, or no kind |

A timeout rejects only the call that timed out. The link stays open. A closed
stream, a child exit, a stream error, or a line that is too large rejects every
pending call and ends the link. The default timeout is 10 000 ms.

## Holders

- `server.status` lists holders. Each holder has `pid`, `instance`, `current`,
  and `terminals` (schema `HolderInfo` in `tests/fixtures/hc/hc.openrpc.json`).
- `current` is `true` for the build that matches the core. That holder takes
  new terminals. Other holders drain (schema `HolderInfo.current`).
- Socket never stops a holder.

## Identity

The key of an hc terminal is `core_id` and `address`. See `identity.md`.

## Host

`TerminalHost` (`src/adapters/host.ts`) is the port that the three read tools
use. `makeHcHost` wraps the hc core, and it is the only adapter. A terminal has
a key, a name, a status, a `blocked_kind`, and a directory. The key is
`{ core_id, address }`. The tools join records to terminals by key.

The hc host works as follows:

- `list` calls `terminal.list` and keeps live terminals.
- `get` needs a record with an `address` and a `core_id` that is the id of the
  core. Else it throws `hc_not_found`. A finished terminal also gives
  `hc_not_found`.
- `read` calls `terminal.read` with `lines`. `source` is not used. `truncated`
  is `true` when hc says `complete` is `false`.
- `info` gives the hc version. `compatible` is
  `true` only when the generation is `1` and `hello.methods` has every method
  in the pinned schema. `healthy` is `true` when `server.status` answers. If
  hc is unavailable, `healthy` and `compatible` are `false`. The controller
  also sets `connection_healthy` to `false` while the event link is lost.
- The directory is the foreground directory of the terminal, or else its
  directory.
- The status is `status.state` when it is `idle`, `working`, `blocked`,
  `done`, or `error`. Else it is `null`. `blocked_kind` is `status.kind` only
  when the state is `blocked`.
- The evidence sources are `hc server.status`, `hc terminal.list`,
  `hc terminal.get <name>`, `hc terminal.send <name>`, and
  `hc terminal.read <name> --lines <n>`.

The tool codes are the hc error codes: `hc_*`.

## Delivery

The text sender is a port in `src/adapters/sender.ts`. The hc sender calls
`terminal.send`, and it is the only adapter. Delivery uses the
host for the live check and the sender for the text. `docs/specs/tools.md`
has the rules.

## pi status

A pi terminal reports its own status. See `pi-status.md`.

## Live check

`scripts/sandbox hc-check` checks the pinned schema against herdr-core in the
sandbox. See "hc check" in `docs/specs/sandbox.md`. `rpc.discover` returns a
free-form record because the pinned file refers to an outside meta schema.

## Fake core

`tests/hc/fake-core.ts` is an in-memory core for tests. It checks each reply
against the pinned result schema. A wrong reply throws. `terminal.send` refuses
when `if` differs from the status. It gives `started` `true` unless
`startedAnswer` sets another value. `sends` lists the accepted calls.
`tests/hc/fake-connect.ts` runs one fake core on stdin and stdout.
