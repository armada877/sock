# Events spec

Scope: milestone 1.

## Socket events

- Socket must give its events a durable sequence number and a cursor.
- A client must be able to read missed events after it reconnects.
- The controller must own timers and background waits. An agent must not.
- MCP does not inject a new user turn into an idle agent. The controller must
  use an owner inbox for imported sessions.
- The controller must coalesce notifications. One completion must not cause
  repeated prompts.
- Events must not contain report content or assistant content.

## Terminal states

- The controller must subscribe before it takes the first snapshot.
- The controller must buffer events during the snapshot. Then it must
  reconcile.
- After a connection gap, the controller must take a new snapshot and
  reconcile.
- The hc states `idle`, `working`, `blocked`, `done`, and `error` are
  lifecycle signals. They are not task results.

## Owner events

- The journal table `events` holds owner events. `seq` is the cursor.
- Kinds: `agent_status_changed`, `agent_exited`, `agent_replaced`,
  `connection_lost`, `connection_restored`.
- `owner_id` is the owner of the record of the agent. A record without an
  owner makes no event. Connection events go once to each owner of a
  registered agent.
- Each event payload has a `summary`, a `source`, the `agent` name, and the
  `instance_id`. The source is `hc event` or `hc reconcile`.
- `socket_events_read` returns only events with the caller's `agent_id` as
  `owner_id`. A different `owner_id` in the input fails with
  `owner_not_permitted`. A call returns at most 64 events.
- With `wait_seconds` above 0 and no event, the call waits for a new row of
  the caller or for the timeout. Then it returns `ok` with an empty list and
  the unchanged cursor.

## hc event connection

The controller reads the hc event stream. The owner events have the kinds that
the owner events section lists.

- The controller opens one dedicated hc link for the stream. It calls `hello`
  and `events.subscribe` with no filter, in this order. It takes the core id
  from `core.id` in the `hello` reply.
- After `events.subscribe`, the controller makes no call on this link. The core
  sends only notifications on a link after it subscribes, and it does not
  answer a call. A call on this link times out and makes a false loss.
- The controller ignores events for an address that no hc record has. It
  ignores events with a `machine` field. It ignores the `doc` event.
- The controller drops each event with a `seq` not above the last seen `seq`.
  `seq` restarts with each core process. The controller takes it again from
  each subscribe reply.
- The status cache is in memory. It is not durable. It has one entry for each
  address and `instance_id`. An entry of another `instance_id` counts as no
  entry, so an agent that registers again on the same terminal gets events.
- A turn number alone makes no cache entry. The controller keeps turns apart.
- The state is one of `idle`, `working`, `blocked`, `done`, and `error`. Any
  other word gives `null`.
- The hc service does not poll. The stream has no filter, so a new
  registration needs no new subscribe.

| hc event | Socket |
|---|---|
| `status` | `agent_status_changed` at once, with `from`, `to`, and `kind` when the state is `blocked`. `to` is `null` when the status is removed. No event when the state and kind equal the cache. Exception: if the cache state is `working` and the new state is `idle`, `done`, `blocked`, or `error`, the controller holds the status. See "Stale turns on hc". |
| `turn` | Settles the held status. It makes one `agent_status_changed` with `turn`, unless the turn is stale. With no held status, it makes an event only when the cache has the address and the state of the `turn` event differs from the cache. |
| `finished` | `agent_exited` with the reason of hc. |
| `lost` | `agent_exited` with reason `lost`. |
| `removed` | `agent_exited` with reason `removed`. |
| `restarted` | `agent_exited` with reason `restarted`. The terminal now runs a shell. |
| `missed` | The controller drops events with a `seq` not above the `seq` of `missed`. It reconciles with the snapshot of `missed`. |
| `heartbeat` | The controller resets the watchdog. |
| other types | Ignored. |

- Each payload has `core_id` and `address`, and the common fields.
- An `agent_exited` event happens once for each instance. The rule is the same
  as follows: the last event of the agent name is not `agent_exited` for the
  same `instance_id`. A restart of the controller makes no second event.

### Stale turns on hc

hc raises a `turn` each time the status leaves `working`. It sends the `turn`
event after the `status` event of the same change.

- A `status` event that leaves `working` to `idle`, `done`, `blocked`, or
  `error` makes no event at once. The controller holds it for that address.
- The next `turn` event for the address settles the held status. The
  controller makes one `agent_status_changed` with `to` from the held status
  and `turn` from the `turn` event.
- The controller finds the newest message of the instance that has a
  `turn_at_send`. If the new turn is at or below it, the turn ended before the
  text went in. The controller makes no event, but it updates the cache.
- A `blocked` or `error` state is never stale.
- A reconcile compares with the cache as before. It drops a held status and
  applies the same stale check with the `turn` of the snapshot.
- If no `turn` event comes in 2 s, the controller makes the event with the
  last known turn. A new `status` event for the address also makes the held
  event at once.
- After the controller makes the event without a `turn` event, a late `turn`
  event for the address makes no event. The controller keeps its number.
- A held status keeps the record of its instance. If the address has another
  instance when the status is made, the old owner still gets its event.
- An exit, a reconcile, or a change of core id drops a held status.
- For each owner event that comes from a held status, the controller writes
  one log line: `hc owner event via=turn|fallback agent=<name> turn=<n>
  gap_ms=<ms>`. `via=turn` means the `turn` event made the event.
  `via=fallback` means the 2 s timer made it. `gap_ms` is the time from the
  held status to the `turn` event or to the timer. `turn` is `none` when no
  turn is known. The line holds names and numbers only. The event payload and
  the journal do not change. An event that changes nothing writes no line.
  When the stale check drops an owner event, the controller writes
  `hc owner event dropped=stale agent=<name> turn=<n> sent=<turn_at_send>`.
  This line holds names and numbers only.
  - Unit tests: `an owner event from a turn event logs via=turn with the gap`,
    `an owner event from the timer logs via=fallback with the gap to the timer`,
    `a stale turn writes only the dropped=stale line and no via line`,
    `a turn newer than the send turn is not dropped`, and
    `the log line holds no payload text and the journal event is unchanged`
    (`tests/events/hc-owner-line.test.ts`).
- The rule cuts owner wakes. An owner no longer wakes for the end of a turn
  that a Socket message started, so it spends fewer tokens.

### Reconcile

After each subscribe and each `missed`, the controller reconciles each hc
record that has an owner against the snapshot.

- A live terminal with a different state or kind makes `agent_status_changed`
  with source `hc reconcile`.
- A missing terminal makes `agent_exited` with reason `removed`. A finished
  terminal makes `agent_exited` with its reason.
- The first reconcile finds an empty cache. It records the state and makes no
  event.

### Connection loss

- The watchdog treats the link as lost when nothing arrives for 45 s. This is
  three missed heartbeats. A closed link is also a loss, at once.
- A failure of the connect (`openLink`, `hello`, or `events.subscribe`) is a
  loss too. It makes `connection_lost` once, like a later loss.
- After a loss the controller does not retry. It has no timer for a new
  connect. A retry could start a new hc core, because `hc connect` starts a
  core when none runs. See `docs/decisions/0008-no-automatic-reconnect.md`.
- The first loss makes one `connection_lost` event for each owner of an hc
  record.
- `socket reconnect --session <name>` is the one way to connect again. See
  "Reconnect". After a new subscribe and a reconcile, the controller makes
  `connection_restored`.
- While the event link is lost, `connection_healthy` of `socket_status` is
  `false`. `socket_status` calls `server.status` on the existing main link and
  adds the lost state of the event link. The call cannot start a core. It
  never runs `hc connect`.

### Reconnect

- `socket reconnect` sends `{ "method": "reconnect" }` on the controller
  socket. The request needs no `hello` and no caller. The socket has mode
  `0600`, as for the other control commands.
- The controller opens the main link and the event link again. It checks the
  core id with the Core id check below.
- The reply is `{ "ok": true }`, or an error with code `reconnect_failed`.
  The command prints `connected` or the error.
- `hc connect` starts a core when none runs. So `socket reconnect` can start
  a core. `socket register` and the start of the controller can start one too.
  These are commands that a person or a script runs on purpose.
- A second request while one runs shares the same attempt.

### Core restart

- `hc server restart` keeps programs running (source: `hc server restart
  --help`: "programs keep running"). The links of Socket close. The event link
  then writes `connection_lost`. Run `socket reconnect --session <name>`.
- Socket's live behaviour on a core restart is unverified.
- A turn count can repeat across a handover. This is unverified on 0.1.18
  (known gap in `docs/specs/sandbox.md`, S15a). Do not act on a turn count
  alone until a mapper test with repeated reports exists.

### Core id check

After each subscribe, the controller compares the `core.id` of the `hello`
reply on the same link with its core id. If it differs from the core id of the controller, the old terminals are gone.

- Each hc record of the old core id with an owner gets one `agent_exited` with
  reason `core_changed`.
- The controller sets its core id to the new value. It writes one log line.
  It clears the status cache.
- From then on, the controller matches records of the new core id as normal.
  The `hello` request reads the new value. A record of the old id stays
  unmatched.

## Delivery states

On hc, `activity_seen` comes from `started` in the `terminal.send` result.
The owner ignores a `turn` at or below `turn_at_send` for that instance. Such
a turn ended before the text went in.

For terminal submission, the controller must distinguish three states:

- `submitted`: the controller typed the text.
- `activity_seen`: hc showed activity after the submission.
- `report_received`: a valid report arrived.

`activity_seen` is not a durable runtime acknowledgement. The spec does not
claim exactly-once delivery. It does not claim that typing conflicts are
fixed.
