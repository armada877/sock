# Identity spec

Scope: milestone 1. See `src/contracts/agent.ts`.

## Agent record

A Socket agent record must contain: `agent_id`, `instance_id`, `name`,
`role`, `owner_id`, `repo_id`, `scope`, `provider`, `model`, `transport`, and
`created_at`.

It may contain a machine ID. It may contain `core_id`
and `address`. These stay separate fields. The record has no turn ID and no
Herdr field.

## Rules

- `role` must be `hypervisor`, `orchestrator`, `worker`, or
  `assistant`.
- `provider` must be `claude` or `pi`. `pi` is the runtime for local
  models. A `pi` agent must have a model.
- `transport` must be `terminal_prompt` or `managed_runtime`. Milestone 1
  uses `terminal_prompt` only.
- A name is a display alias. A name must not give authority.
- A new process or a provider replacement must get a new `instance_id`.
- The controller must resolve an alias once and pin queued actions to the
  `instance_id`.
- The controller must check the live target again before each submission.
  A reused name must not receive a message for its former occupant.
- Role labels in hc are for display. The controller must keep authority
  in its own records. A model must not edit these records.
- `socket register --replace` must give an existing name the new terminal
  and other fields. The `agent_id` and the owner edges
  that point to it stay. The `instance_id` must be new. Queued items for the
  old `instance_id` then get `instance_changed`.
- `socket register` without `--replace` must fail with a clear message when
  the name or the terminal is in use. A terminal in use by another name fails
  also with `--replace`.
- A connection must be bound to its caller instance and its allowed actions.
  The controller must not use one inherited terminal ID for every caller.

## Imported and managed agents

- An imported agent is an existing interactive agent in an hc terminal. It keeps the
  limits of the terminal.
- A managed agent is an agent that Socket starts through a structured
  adapter. Milestone 1 has no managed agents.
- Socket must not send a prompt to an imported terminal that the user also
  uses. Only dedicated automation terminals can receive text.

## Caller binding

See `docs/decisions/0002-caller-binding.md`.

- `socket mcp` must send its own `HC_TERMINAL_ID` in `hello`. Tool input
  must not carry a caller identity.
- The controller must find the record with the core ID and the address. If no
  record has the terminal, the controller must refuse the connection with code `caller_unknown`.
- Only the control CLI can register an agent. The command is
  `socket register --name <name> --role <role> --terminal <address>`. It also
  takes `--owner`, `--repo`, `--repo-root`, `--scope` (can repeat),
  `--provider`, `--model`, `--replace`, and `--session`. No tool can register
  an agent.
- `--replace` on a registered name keeps the `agent_id`. It starts from the
  old record and changes only the fields that the command gives. The owner
  and the scope never become empty by omission. `--role` is optional with
  `--replace`. The terminal and the `instance_id` are new.
- `--replace` on an unknown name registers a new agent. Then `--role` is
  required.
- A local process of the same user can claim a terminal. This limit is accepted
  for milestone 1.

## Backend

- hc is the only backend. See `docs/decisions/0007-hc-only-backend.md`.
- `socket controller`, `socket mcp`, `socket register`, and `socket config`
  have no `--backend` option. An argument `--backend` must fail with
  `Socket has one backend: hc.`
- The hc connect command comes from `SOCKET_HC_CONNECT`. It must be a
  non-empty JSON array of strings. Without it, the command is `hc connect`.
  Any other value must fail with a clear message.

## hc terminal key

- The key of an hc terminal is `core_id` and `address`. `core_id` is the
  `core.id` from `server.status` of the local core.
- `core_id` and `address` must be unique together. A record has no `pane_id`.
- Socket supports only local terminals. An address with `/` must be refused.
  `machine_name` is not part of the key.
- An address must match `^t[0-9]+$` and have 1 to 64 characters.
- Each `socket register` must make a new `instance_id`. The end of an
  instance is in `events.md`.
- Socket must not store live facts in the journal: status, foreground,
  screen, size, or title.

## Status words

- `observed_state` is `idle`, `working`, `blocked`, `done`, `error`, or
  `null`. The word `unknown` is not used in tool output.

## Turn

- The `messages` table and the `tasks` table have a nullable integer column
  `turn_at_send`. Delivery writes it after a send with a turn. The task column
  gets it for a dispatch. When hc gives no turn, the column stays `null`.

## Register with hc

`socket register --terminal <address>` is the only way to give a place.

- `--pane` must fail as an unknown option.
- Register must open one hc link, call `server.status`, and call
  `terminal.get`. A terminal that is not found or not `live` must be refused.
- A terminal in use by another name must fail, also with `--replace`.
  `--replace` keeps `agent_id` and gives a new `instance_id`.
- Register must set the labels `role=<role>` and `rank=<n>` with
  `terminal.label`. The ranks are: hypervisor 1, assistant 1.5,
  orchestrator 3, worker 4. Register must send only these two labels. Other labels stay.
- The labels are for display. Socket must never read a label to decide a
  route or a permission.
- A label failure must print a warning. It must not fail the register.
- Register must close the link.

## Handoff and restart

- After a handoff or a restart, the agent registers with `--replace`. The
  `agent_id` stays and the `instance_id` is new. Or the agent registers under
  a new name.
- The owner decides what happens to open tasks of the old instance. The
  instance rules end queued messages with `instance_changed`.
- Register sets only `role` and `rank`. Other labels stay and Socket does not
  read them. An example is `board`.
- A name, a label, or a parent is not proof of the sender. Socket decides by
  the record that the caller binding finds.

## Ranks of the skills

- At agents `69e90e7`, the skills use the ranks 1, 1.5, 3, and 4. Each worker
  has rank 4. Register sets the same ranks
  (`src/interfaces/cli/hc-register.ts:5-11`).
- Socket has no supervisor role and no rank 2. See decision 0012.
- Rank is for display only. It has no effect on authority.

## Caller binding with hc

- The `hello` request must have `terminal`. A `hello` with `pane_id` is
  `invalid_request`.
- The controller must open an hc link at start and keep `core.id` as one
  shared value. The controller reads it at each `hello`. The event service
  sets it to the new value when the core id changes (see `events.md`). If hc
  does not answer, the controller must exit 1 with
  `hc is not reachable: <reason>`.
- `hello` with `terminal` must find the record by `core_id` and `address`.
  No record gives `caller_unknown`.
- `socket mcp` reads `HC_TERMINAL_ID`. A missing variable must fail with
  `HC_TERMINAL_ID is not set`.

## Old Herdr rows

- The journal can hold agent rows from before the removal of Herdr. Their
  `record_json` can have `pane_id`, `workspace_id`, `tab_id`, and
  `herdr_session_id`, and `provider_session_id`. The `agents` table keeps its
  `pane_id` column. No migration changes a Herdr row. Migration 12 moves only
  Codex rows.
- The store must parse such a row with these five fields removed. It must not
  reject the row.
- An agent row with a `pane_id` and no `address` has no terminal. It cannot
  say `hello`. The agent must register again with `--terminal`. That makes a
  new `instance_id`.
- Open tasks and queued messages that name the old `instance_id` end by the
  instance rules: `instance_changed`.
