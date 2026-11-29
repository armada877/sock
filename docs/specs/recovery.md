# Recovery spec

Scope: milestone 1.

## Operations

- The controller must record each request before the first change.
- A repeated `request_id` with identical arguments must return the recorded
  operation.
- A repeated `request_id` with different arguments must be rejected.
- The controller must record each created resource at once.
- The controller must use a queue and a lock for each target.
- The controller must store the final result of an operation with the
  operation. A repeated request must return that stored result.
- A repeated `request_id` with identical arguments, while the operation has
  no result, must return `pending`.
- The same `request_id` from a different caller must be rejected like
  different arguments. The error code is `request_id_reused`.
- The `args_hash` is the SHA-256 of the arguments as canonical JSON with
  sorted keys.
- The `operations` table must not store the arguments of a call. It stores
  only the `args_hash`. Then message text, task goals, and report summaries,
  also from the assistant, do not stay in this general log. Migration 5
  drops the old `args_json` column and its data.
- The `operations` table must not store the `data` of a read result. The
  read tools are `socket_status`, `socket_roster`, `socket_role_resolve`,
  `socket_agent_read`, `socket_events_read`, and `socket_operation_get`. A
  repeated `request_id` of a read runs the read again and returns the new
  result with the same `operation_id`. Write tools keep their full result,
  because it holds only IDs and states.
- The journal is a SQLite database. Its schema version is in
  `PRAGMA user_version`. The tables are `agents`, `operations`,
  `operation_steps`, `events`, `targets`, `tasks`, `messages`, `reports`, and
  `retired_agents`.
  Migration 6 drops the table `observations`.
- `openDatabase` must set a busy timeout of 5000 ms before its first
  statement. A write that finds the journal locked waits up to this time, and
  then fails with "database is locked". The controller is single-threaded, so
  a wait blocks it for up to 5 s.
- The journal must keep only the state that only Socket has. It must not
  keep content that the agent transcripts or hc already have.
- The `messages` table keeps the text of a message only while the state is
  `queued` or `submitted`. The `UPDATE` that moves a message to another
  state must set `text` to `NULL`. A crash during `submitted` ends as
  `uncertain`, so the text is deleted then. Socket never resends it.
- The `tasks` table keeps the goal and the constraints in `free_text_json`.
  The `UPDATE` that moves the dispatch message out of `queued` or
  `submitted` must set `free_text_json` to `NULL` in the same transaction.
- The `tasks` table keeps `role`, `scope`, `allowed_writes`, and
  `required_checks` in `fields_json`. The `UPDATE` that sets the task state
  to `complete`, `stopped`, or `failed` must set `fields_json` and
  `free_text_json` to `NULL`. The task record then has `fields: undefined`.
- Migration 8 adds `instance_source` to `tasks`. Old rows get `expected`.
  The dispatch writes `expected` or `pinned`.
- Migration 9 adds the nullable columns `tasks.close_reason` and
  `tasks.closed_at`. Old rows get null.
- Migration 10 adds `reports.report_format` (`herdr-worker` or `other`). Old
  rows get `other`.
- Migration 12 creates `retired_agents` with the columns `agent_id` (primary
  key), `name`, `record_json`, `retired_at`, and `reason`, all `TEXT NOT NULL`.
  It moves each `agents` row whose provider is `codex` into the table, with
  reason `codex_removed`. It deletes the `targets` rows of those agents. Only
  migrations 12 and 13 write `retired_agents`. No code reads it. Tasks and messages
  that name a retired agent stay. A lookup finds no agent, so delivery gives
  the not-found and instance rules.
- Migration 13 moves each `agents` row whose role is `supervisor` into
  `retired_agents`, with reason `supervisor_removed`. It deletes the
  `targets` rows of those agents. It sets the `owner_id` of each row that a
  supervisor owned to the `owner_id` of that supervisor. Tasks and messages that name a retired supervisor
  stay.
- Migration 6 must split old task rows and delete content by the same rules.
- hc observations are a cache in memory. The controller rebuilds the cache
  at each reconnect with a reconcile. After a restart, the cache is empty.
- At start, the controller must set each operation in `recorded`, `checked`,
  or `submitted` with no result to `uncertain`. The result has code
  `controller_restarted` and `retry_needs_reconcile` is true.
- A handler that throws must leave the operation `uncertain`. The result
  has code `handler_error` and `retry_needs_reconcile` is true.
- `socket_operation_get` must show only the operations of the caller.
- The controller must delete the `operation_steps` rows of an operation that
  is `finished` or `rejected` and older than 7 days. It must keep the
  `operations` row, because idempotency needs it. The controller runs this
  at start and each hour.

## Operation state

```mermaid
stateDiagram-v2
    [*] --> Recorded
    Recorded --> Checked: validate scope and target
    Checked --> AwaitingUser: action needs permission
    AwaitingUser --> Checked: valid grant arrives
    Checked --> Submitted: send once
    Submitted --> Accepted: target confirms acceptance
    Submitted --> Uncertain: response is lost
    Submitted --> Rejected: queued delivery is refused
    Accepted --> Finished: result arrives
    Uncertain --> Finished: evidence proves result
    Uncertain --> AwaitingUser: evidence cannot prove result
    Checked --> Rejected: target or scope changed
    Checked --> Finished: read-only result
    Finished --> [*]
    Rejected --> [*]
```

The operation state enum in `src/contracts/operation.ts` must have these
states: `recorded`, `checked`, `awaiting_user`, `submitted`, `accepted`,
`uncertain`, `finished`, `rejected`.

## Queued delivery

- A dispatch or a send that finds the target busy returns `pending`. The
  message stores the `operation_id`. The operation stays `submitted`.
- When the drain later moves the message to `activity_seen`, the operation
  must go `submitted`, `accepted`, `finished`. The stored result becomes `ok`
  with the new `delivery_state` and `task_state`.
- When the drain rejects the message, the operation must go `submitted`,
  `rejected`. The operation state is `rejected` for every reject code. The
  stored status depends on the code: `target_replaced`, `target_not_live`,
  and `instance_changed` give `conflict`; `target_not_dedicated` gives
  `needs_user`; other codes give `failed`. A direct reject uses the same map.
- A dispatch or a send that finds the target blocked returns `needs_user`.
  The operation goes to `awaiting_user`. When the drain later settles the
  message, the operation must go `checked`, `submitted`, and then follow the
  outcome path of the other rules.
- A message in `submitted` at the start of a drain is a crash during a send.
  The drain must set the message and its operation to `uncertain` with code
  `interrupted` and `retry_needs_reconcile` true. It must not send the
  message again.
- When the drain cannot confirm the delivery, the operation must go to
  `uncertain`. The stored result has `retry_needs_reconcile` set to true.
- A repeated `request_id` after the delivery must return the final result.
- Migration 7 adds the nullable column `messages.operation_id`.

## File modes

- The CLI and `startController` must set the process umask to 0o077 before
  they make a file or a socket.
- The database, its `-wal` and `-shm` files, logs, and sockets must have no
  group or other access. Folders keep mode 0700.

## Rules

- A lost response must produce `uncertain`. The controller must not resend
  automatically.
- A timeout can follow a successful submission. The controller must reconcile
  before it sends again.
- A busy, replaced, blocked, or unapproved target must receive no queued
  text.
- After a reconnect, the controller must recover the live state from hc and
  Git. It must keep the pending operation records.
- A core restart is not a crash for agents: programs keep running (source:
  `hc server restart --help`). Socket's links close, so run `socket
  reconnect`. Socket's live behaviour on a restart is unverified.
- A turn count can repeat across a handover (unverified on 0.1.18; known gap
  in `docs/specs/sandbox.md`, S15a). Do not act on a turn count alone until a
  mapper test with repeated reports exists.
- hc is the authority for live layout. Git is the authority for branches
  and worktrees.

## Stop

- The controller must hold stop timers. The agent must not.
- Milestone 1 has no stop tool. Process and file checks for imported sessions
  are weak evidence. Equal file sizes do not prove a shutdown.
