# Tools spec

Scope: milestone 1. The zod schemas in `src/contracts/tools.ts` implement
this spec. The tool names are Socket names. They are not hc commands.

## Request rules

- Every request must carry a unique `request_id`.
- The client adapter must supply the authenticated caller. A model-supplied
  owner, role, or terminal ID is not proof of authority.
- A tool that changes state may carry `expected_instance_id`.
  `socket_agent_read` may also carry it. The field is optional.
- When `expected_instance_id` is absent, the controller must use the live
  instance of the target. It must report `instance_id` and set
  `instance_source` to `pinned`. When the field is present and equal to the
  live instance, `instance_source` is `expected`.
- Inputs must use enums and bounded strings. Unknown fields must be rejected.
- Paths must be absolute. A path must not contain `..` or NUL. The controller
  must also resolve symlinks and check that the path is in the caller's scope.
- A caller must not pass an approval flag. Only the local control interface
  grants approvals.

## Result envelope

Every result must contain these fields:

- `operation_id`: the operation that handled the request.
- `status`: one of `ok`, `pending`, `needs_user`, `conflict`, `uncertain`,
  `failed`.
- `data`: the tool output, or `null`.
- `error`: `null`, or an object with a stable `code`, a `message`, and
  `retry_needs_reconcile`.
- `evidence`: a list of items. Each item must have a `source` and an
  `observed_at` time.

A long operation must return `pending`. The tool call must not stay open.
`retry_needs_reconcile` must be `true` when a retry can repeat a change that
may already have happened.

## Tools

| Tool | Input | Output |
|---|---|---|
| `socket_status` | `repo_id?` | `socket_version`, `host_version`, `compatible`, `caller_id`, `caller_scope`, `connection_healthy` |
| `socket_roster` | `repo_id?`, `owner_id?` | `agents`: each has `agent`, `observed_state`, `blocked_kind?`, `worktree_path?` |
| `socket_role_resolve` | `role`, `repo_id`, `task_override?` | `provider`, `model`, `value_source` |
| `socket_agent_read` | `target`, `expected_instance_id?`, `source`, `line_limit` | `text`, `observed_state`, `truncated`, `instance_id`, `instance_source` |
| `socket_task_dispatch` | `target`, `expected_instance_id?`, `task`, `plan_path?`, `report_path` | `task_id`, `message_id`, `delivery_state`, `task_state`, `instance_id`, `instance_source` |
| `socket_message_send` | `target`, `expected_instance_id?`, `text`, `task_id?` | `message_id`, `route`, `delivery_state`, `instance_id`, `instance_source` |
| `socket_operation_get` | `operation_id` | `state`, `steps`, `unresolved` |
| `socket_events_read` | `cursor`, `owner_id?`, `limit`, `wait_seconds` | `events`, `next_cursor` |
| `socket_report_submit` | `task_id`, `status`, `report_path`, `summary`, `checks` | `report_id`, `task_state`, `owner_event_sequence`, `report_format` |
| `socket_task_close` | `task_id`, `outcome`, `reason` | `task_id`, `task_state`, `stop_message_id`, `delivery_state` |

Every input also carries `request_id`.

Each tool has a real description in `src/interfaces/mcp/descriptions.ts`.
The description says what the tool does, who can call it, and the main error
codes. It must have at most 400 characters.

## Invalid input

- The controller must check each call against the input schema of the tool.
- A call that fails the check returns a normal envelope. `status` is
  `failed` and `error.code` is `invalid_input`. `operation_id` is
  `rejected-<uuid>`, as for `request_id_reused`. The controller records no
  operation.
- `error.message` has one line for each issue, in the form
  `field.path: problem (allowed: a, b)`. The `allowed` part appears only for
  a field with a fixed set of values. The message has at most 500 characters.

## Tool behaviour

### socket_status

- `host_version` must be the hc version, or `null` when hc is not reachable.
- `compatible` must be `true` only when the protocol generation is `1` and hc
  offers every method that Socket uses. See `hc.md`.
- It must report the scope of the caller and the health of the connection.
- If hc is not reachable, it must return `ok` with `connection_healthy`
  `false` and `compatible` `false`. If a reply is invalid, it must return
  `failed` with code `hc_reply_invalid`.
- The output has no `backend` field and no `herdr_protocol` field.

### socket_roster

- It must return only agents inside the caller's scope.
- It must not return assistant agents to a caller that is not the assistant or
  the hypervisor.
- It must mark each `observed_state` as `idle`, `working`, `blocked`, `done`,
  or `error`, or `null`.
- It must list only records in the identity directory that the caller can
  see. It must join each record to a live terminal by `core_id` and
  `address`. A record with no live terminal must get `null`. A finished terminal is not live. A status word that is not one of
  the five must give `null`.
- `blocked_kind` must be present only when `observed_state` is `blocked` and
  hc gives the kind of the block.
- `repo_id` and `owner_id` narrow the list.
- Visibility rules are in `policy.md`.

### socket_role_resolve

- It must read role files through one parser.
- It must return the source of the value in `value_source`. The order is
  `task_override`, `repo_file` (`<repo>/socket-roles.toml`), `machine_file`
  (`$XDG_CONFIG_HOME/herdr/roles.toml`), then `default`.
- Both files use one format. See `policy.md`.
- With no model, a Claude worker must get `sonnet`. Other Claude roles must
  get `opus`. A pi role with no model must return `needs_user` with code
  `model_unknown`.
- A task override must not raise a model or change a provider unless the
  caller's grant allows it.

### socket_agent_read

- `source` must be `visible`, `recent`, `recent-unwrapped`, or `detection`.
- `line_limit` must be from 1 to 500.
- The caller may read itself or an agent that it owns. The hypervisor may read
  any agent that it can see. A hidden target must return `failed` with code
  `target_not_found`. A visible target that the caller cannot read must
  return `failed` with code `read_not_permitted`.
- If `expected_instance_id` is present, it must check the live target
  against it before it reads. A mismatch must return `conflict` with code `instance_changed`.
  The message must name the live instance and say that nothing was read.
- It must set `truncated` when it cuts the text.
- With `hc`, the live target is the terminal of the record by `core_id` and
  `address`. A terminal that is finished or not found must return `failed`
  with code `target_not_live`. `source` does not change the hc call.
  `truncated` must be set when hc says that the read is not complete.
- After `socket register --replace`, the live terminal belongs to the new
  instance. A read that expects the old instance must return `instance_changed`.

### socket_task_dispatch

- Task fields must be `goal`, `role`, `scope`, `allowed_writes`,
  `constraints`, and `required_checks`. `scope` must have at least one path.
- A caller that cannot see the target must get `failed` with code
  `target_not_found`.
- It must accept only a dedicated target that the user registered through the
  control interface (`socket target add <name>`). Another target must return
  `needs_user` with code `target_not_dedicated`. No text is sent.
- A caller must dispatch only to a target that it owns. A worker must not
  dispatch. Else the result is `conflict` with code `route_denied`.
- A mismatch with a present `expected_instance_id` must return `conflict`
  with code `instance_changed`. The message must name the live instance and
  say that no text was sent.
- The controller must store the resolved instance in the task and the
  message. The deferred delivery must recheck it against the live instance.
  A change after the pin refuses the message with `instance_changed`.
  This holds also when `expected_instance_id` was absent.
- `plan_path` and `report_path` must be inside the scope of the target. Else
  the result is `conflict` with code `path_out_of_scope`.
- It must render `templates/tasks/v2.txt` with the task ID, the owner name,
  the task fields, and the two paths. Without a plan the plan line is
  `Plan: none. The goal above is your task.` The text gives the report
  format: a `status:` line, then the sections `## Summary`, `## Changes`,
  `## Checks`, `## Decisions`, `## Questions`, and `## Follow-ups`. It tells
  the worker to write the report each turn and then call
  `socket_report_submit` with the task ID.
- It must create the task as `queued` and one message pinned to the target
  instance. It must not create a pane or restart an agent.
- The task state is `starting` when the controller submits the prompt. It is
  `running` when hc shows activity.
- Delivery results. Each result below has `data` with `task_id`,
  `message_id`, `delivery_state`, and `task_state`. Each result that is not
  `ok` also has an `error`:
  - `ok`: the controller saw `working` or `blocked` after the submit.
    `delivery_state` is `activity_seen` and `task_state` is `running`.
  - `pending`, code `queued`: the target is busy, hc is not reachable, or
    an older message waits. `delivery_state` is `queued`.
  - `needs_user`, code `target_blocked`: the target is blocked. The message
    stays `queued`. The task is `needs_user`. When the controller sends the
    message later, the task goes to `starting` and then `running`.
  - `conflict`, code `target_replaced`, `target_not_live`, or
    `instance_changed`: the controller sent no text. `delivery_state` is
    `rejected`. The task is `failed`.
  - `uncertain`, code `delivery_uncertain`: the submit stalled, timed out, or
    failed. `delivery_state` and the task are `uncertain`. The controller
    must not resend.
- A request that the controller refuses before it records a task, for example
  `target_not_found`, `target_not_dedicated`, `route_denied`,
  `instance_changed` at the start, or `path_out_of_scope`, has `data` `null`.

### socket_message_send

- It must route the message by the hierarchy in `identity.md`. The caller
  must own the target (`caller_owns_target`) or the target must own the
  caller (`target_owns_caller`), or a route of `policy.md` must apply. A
  worker must not send to any agent. Else the result is `conflict` with code
  `route_denied`. A name that the caller cannot address gives `failed` with
  code `target_not_found`.
- A worker that sends to its owner gets `conflict` with code
  `worker_must_report`. The message says: "A worker does not send messages to
  its owner. Write needs-input in your report and call socket_report_submit."
  The controller stores and sends nothing.
- The target must be dedicated, as for `socket_task_dispatch`.
- A mismatch with a present `expected_instance_id` must return `conflict`
  with code `instance_changed`. The message must name the live instance and
  say that no text was sent.
- The controller must store the resolved instance in the message.
  The deferred delivery must recheck it against the live instance.
  A change after the pin refuses the message with `instance_changed`.
  This holds also when `expected_instance_id` was absent.
- `task_id` must name a task of the same target. Else the result is `failed`
  with code `task_not_found`, or `conflict` with code `task_mismatch`.
- `text` must be from 1 to 8192 characters.
- It must send no text to a busy, replaced, blocked, or unapproved target.
- It must return a `delivery_state` of `queued`, `submitted`,
  `activity_seen`, `report_received`, `rejected`, or `uncertain`. These states
  are not a runtime acknowledgement. Delivery results are the same as for
  `socket_task_dispatch`. `data` has `message_id`, `route`, and
  `delivery_state` for each recorded message. A message does not change the
  state of a task.

### Delivery queue

- Each target has one queue of messages in order of creation. The controller
  sends only the oldest queued message of a target.
- The controller must have at most one message in flight for each target.
- Before each send, the controller must call `terminal.get` for the address
  of the record. The core ID and the address must equal the registered
  record. Else it rejects the message with code `target_replaced`.
- The controller sends only when the status is `idle` or `done`. It keeps the
  message queued for `working` and an unknown status. It keeps the message
  queued and reports `target_blocked` for `blocked`.
- The controller sends with `terminal.send`. It adds `if: idle` when the
  status is `idle`. It never sends with force.
- The controller records the message as `submitted` before the send. A
  message that stays `submitted` after a restart becomes `uncertain`. It is
  never resent.
- A `hc_blocked` error means that nothing was sent. The message stays
  queued. Any other failure makes the message `uncertain`.
- `drainTargets()` sends the next queued message of each target. The
  controller must call it every 2 seconds.

### socket_operation_get

- It must return the state and the step results of the operation.
- It must list each unresolved action in `unresolved`.
- It must not return the content of reports or assistant content.

### socket_events_read

- `cursor` must be the last `sequence` that the caller saw.
- `limit` must be from 1 to 500. The controller caps it at 64, so a call
  returns at most 64 events. `wait_seconds` must be from 0 to 60.
- It must return only events for owners in the caller's scope.
- It must return `next_cursor`. A caller that reconnects must read missed
  events with its last cursor.

### socket_task_close

- Only the owner of the task can call it. Else the tool returns `conflict`
  with `not_task_owner`. An unknown task returns `failed` with
  `task_not_found`.
- `outcome` must be `done` or `cancelled`. `reason` is owner text of at most
  512 characters.
- A task is closed when `closed_at` is set. A task in any state that has no
  close, also `failed`, can be closed. A closed task returns `conflict` with
  `task_closed` and changes nothing. A repeated `request_id` returns the
  stored result.
- `done` moves the task to `complete`. It sends no message.
- `cancelled` moves the task to `stopped`.
- A cancel while the dispatch message is `queued` settles that message as
  `rejected` and deletes its text. It sends no stop message.
  `stop_message_id` and `delivery_state` are null. The operation of that
  dispatch settles as `failed` with the code `task_cancelled`.
- A cancel after the dispatch was sent inserts a stop message with the route
  `task_cancel`. The message goes to the task target at the task instance.
  The text names the task, the owner, and the reason. It tells the worker to
  stop and not to call `socket_report_submit`.
- Socket delivers the stop message with `deliverNext`, so the instance check
  applies. If the target instance changed, the task is still `stopped`. The
  result then carries the refusal, for example `instance_changed`, and the
  `delivery_state` of the stop message.
- The tool sends no key and stops no process.
- The tool stores `close_reason` and `closed_at` in `tasks`. It does not copy
  the reason to `operations`.
- It must write the owner event `task_closed` with the task ID and the
  outcome. The event has no reason.
- After a close, `socket_report_submit` for the task returns `conflict` with
  `task_closed`. The check runs before the file checks. A report after a
  worker report with status `failed` is not refused.

### socket_report_submit

- Only the owner of the task's worker can receive the report event.
- `status` must be `done`, `needs-input`, `failed`, or `in-progress`.
- `report_path` must be the path that the task named. It must exist and be
  inside the caller's scope.
- `checks` must list each check and whether it passed.
- A report with status `done` must move the task to `review`. It must not
  move the task to `complete`.
- The caller must be the task's target, with the same instance as the task.
- `report_path` must equal the task's report path after `realpath`. It must
  be inside the caller's scope. It must be a regular UTF-8 file of at most
  256 KiB. Else the tool returns `conflict` with one of these codes:
  `not_task_target`, `report_not_found`, `report_path_mismatch`,
  `path_out_of_scope`, `report_not_file`, `report_too_large`, or
  `report_not_utf8`, or `report_status_mismatch`. An unknown task returns `failed` with `task_not_found`.
- The controller must find the first line of the report that matches
  `^status:\s*(\S+)\s*$`. If the value differs from the `status` of the
  call, the result is `conflict` with code `report_status_mismatch`. The
  message names both values and tells the worker to make them the same.
  Nothing is stored. If the values are equal, `report_format` is
  `herdr-worker`. This name stays, because a database constraint and old
  rows hold it.
  If the file has no status line, the controller accepts the
  report and `report_format` is `other`.
- The task state follows the status: `done` to `review`, `needs-input` to
  `needs_user`, `failed` to `failed`, and `in-progress` to `running`.
- The dispatch message of the task moves to `report_received`.
- The `reports` table keeps `report_id`, `task_id`, `status`, `path`,
  `summary`, `checks_json`, `report_format`, and the time. It never keeps
  the file content.
- It must write the owner event `report_received` with the task ID, the
  report ID, the status, and the summary. It must return the event sequence.

## Delivery on hc

`socket_task_dispatch`, `socket_message_send`, and `socket_task_close` use the
states and codes of the delivery queue.

- The live check calls `terminal.get` for the address of the record. A
  missing or finished terminal gives `target_not_live`. A record of another
  core gives `target_not_live`. An unavailable hc keeps the message queued.
- The status gate is the same on both backends. `blocked` gives `needs_user`
  with code `target_blocked`. `idle` and `done` may receive. `working` and
  `error` keep the message queued. A status that is `null` keeps the message
  queued. Socket does not type into a program that cannot say if it is busy.
- Socket sends with `terminal.send` and waits at most 20 s. Socket sets `if`
  to `idle` when the live status is `idle`. hc then refuses if the status
  changed. hc accepts no `if` for `done`, so Socket sets none for `done`.
- Socket never sets `force`.
- A send on `done` has no `if`, because the schema of `if` allows only `idle`
  or `working`. The status can change to `working` between the check and the
  send. Then the text types into a working agent. hc refuses a `blocked`
  program without `force`, and Socket never sends `force`. So the risk is one
  queued prompt in a working agent. The live check measures what Claude Code
  does with it.
- `started` `true` gives `activity_seen`. `started` `false` or `null` gives
  `uncertain`. A `blocked` error gives no send. The
  message stays queued and the task needs the user. A `status_mismatch` error
  gives no send. The program became busy, so the message and the task go back
  to `queued` and the result waits as `busy`. An `unavailable` error kind
  means hc typed nothing, for example "still starting". It gives the same
  `busy` result, and the next drain checks again. An unavailable hc link, a
  timeout, or any other error gives `uncertain`.
- After no send, Socket types nothing until a new live check sees `idle` or
  `done`.
- Socket stores the turn of `terminal.send` as `turn_at_send`, also after an
  `uncertain` result, on the message
  and on the task of a dispatch.
- The evidence sources are `hc terminal.get <name>` and
  `hc terminal.send <name>`.
- `socket_task_close` sends the stop text as a message.
