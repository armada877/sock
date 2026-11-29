# Policy spec

Scope: milestone 1. The controller must check policy at the tool boundary.

## Routes

- The hypervisor manages orchestrators and its own task workers.
- An orchestrator manages workers in its topic.
- A worker submits reports to its owner. A worker must not launch agents.
  A worker must not approve a request of another agent. A worker must not
  report outside its report scope.
- The assistant reports to the hypervisor. The assistant keeps its own
  content scope.
- An orchestrator has no route to another orchestrator.

## Send and dispatch routes

- A message is allowed only along a route. A worker has no send route, also
  to its owner. A worker makes each reversible choice inside its task. It
  writes `needs-input` in its report only for the items of the task text.
- The owner edges are `caller_owns_target` and `target_owns_caller`.
- Two more routes exist. On 2026-11-17, the user chose to keep them. They match
  how the hypervisor sends to owners in hc.
  - `orchestrator_to_hypervisor`: an orchestrator sends to the hypervisor.
  - `hypervisor_to_orchestrator`: the hypervisor sends to any orchestrator.
- All other pairs have no route. This includes orchestrator to orchestrator
  and the assistant in the new routes.
- The target of a message must be dedicated. The new routes do not add any
  automatic target. The hypervisor receives a message only when the user has
  added it.
- `socket_message_send` resolves the target first. It finds a record that the
  caller can see or can send to. A name that the caller cannot address gets
  `target_not_found`, with the same message as an unknown name. No other
  check runs before it. So `target_not_dedicated` reaches only a caller that
  can address the target.
- The message route is stored as free text in `messages.route`. The send result
  holds no field of a record that the caller cannot see.
- A dispatch is allowed only when the caller owns the target and the caller
  is not a worker.
- A target must be dedicated. The user adds and removes dedicated targets with
  `socket target add <name>` and `socket target remove <name>`. A tool must
  not change this list.
- The controller compares the core ID and the address of the record with
  the live terminal before each send.
- A task plan path and report path must be inside the scope of the target.

## Review route

- A reviewer is a worker of the owner, so the owner edge covers it. Source:
  `skills/hc-orchestrator/SKILL.md` at agents commit 69e90e7.
- The old open request for a route to a review orchestrator is closed. The
  agents repo no longer sends reviews to an orchestrator of another repo.

## Visibility

- The hypervisor sees all records except the assistant.
- The assistant sees itself and the hypervisor.
- An orchestrator sees itself, its owner, and the records that it owns.
- A worker sees itself and its owner.
- Every caller sees its own record.
- `canAddress` is true when `canSee` is true or a send route exists. Only
  `socket_message_send` uses it. Roster, agent read, events, status, dispatch,
  and task close use `canSee` and `canRead`. So a route does not show the
  record of the target.

## Role resolution

- The machine file and the repo file use top-level tables, one for each role.
  A table has an optional `kind` (`claude` or `pi`) and an optional
  `model`. `kind` maps to `provider`.
- The parser must reject an unknown role, an unknown key, and invalid TOML
  with `RolesFileError`. The tool returns `roles_file_invalid`.
- The provider is the `kind` of the first layer that sets it. If no layer sets
  it, the provider is `claude`.
- The model is the first layer that sets a model and has no `kind` or the
  same `kind` as the resolved provider. If no layer qualifies, the default
  model applies: `sonnet` for a Claude worker, `opus` for other Claude roles.
  pi has no default model and gives `needs_user` with code `model_unknown`.
- `value_source` is the source of the provider, or the source of the model if
  that source is higher in the order.

## Scope

- Migration 7 adds the table `repos` with `repo_id` and `root`.
  `socket register --repo --repo-root <path>` sets the root. The path must
  be absolute and must exist. `socket_role_resolve` reads `socket-roles.toml`
  from the root of the `repo_id`. A `repo_id` with no row has no repo file.
  The controller must not use the first scope path as the root.
- The controller must resolve repo paths before it checks scope. This
  includes symlinks and linked worktrees.
- A tool must reject a path outside the caller's granted scope.
- A worker that has write ownership must be the only writer of that place.
  The controller must check this when it grants ownership.

## Approvals

- An approval record must name the exact action, the target instance, the
  arguments, and an expiry time.
- Only the authenticated local control interface of the user can grant an
  approval.
- A tool input must not carry an approval flag.
- Socket must keep provider permission rules and the existing authorization.
- Socket must not answer a trust dialog. It must not raise a model. It must
  not change a permission mode. It must return `needs_user` with the target
  and the prompt evidence.

## Excluded actions

- The tools must not expose a shell command, a raw socket method, or free key
  injection.
- Milestone 1 must not include merge, push, PR changes, remote branch
  delete, agent launch, or worktree removal.
- Assistant content must not enter general event logs, rosters, or
  messages between agents.

## Task state

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Starting: owner dispatches
    Starting --> NeedsUser: trust or permission request
    NeedsUser --> Starting: User resolves startup
    Starting --> Running: runtime accepts task
    Running --> NeedsUser: runtime requests permission
    NeedsUser --> Running: User resolves active request
    Running --> Review: report arrives
    Review --> Running: owner requests correction
    Review --> Complete: required checks pass
    Starting --> Failed: startup fails
    Running --> Failed: runtime fails
    Running --> Uncertain: delivery or connection fails
    Starting --> Uncertain: startup outcome is unknown
    Uncertain --> Running: reconcile evidence
    Uncertain --> NeedsUser: evidence stays unclear
    Running --> Stopping: authorized stop
    Stopping --> Stopped: owned work stops
    Stopping --> NeedsUser: work remains
    Complete --> [*]
    Stopped --> [*]
    Failed --> [*]
```

- An `idle` or `done` event from hc must not complete a task.
- A valid report and the required checks of the task decide completion.
- An `unknown` state must stay `uncertain` until evidence resolves it.
- The task state enum in `src/contracts/task.ts` must have these states:
  `queued`, `starting`, `needs_user`, `running`, `review`, `complete`,
  `failed`, `uncertain`, `stopping`, `stopped`.

## Launch profiles

An owner has no write tool.

| role | Claude | pi | working directory |
| --- | --- | --- | --- |
| owner | `--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash` | `--tools read,grep,find,ls,'mcp__socket__*'` | its own directory, not the worker's |
| worker | default tools | default tools | the work directory |

- The eval script and `sandbox/setup.sh` apply these profiles today.
- `socket_agent_launch` applies them later.
- An owner also gets the role card `templates/roles/orchestrator.txt`. Claude
  gets it with `--append-system-prompt-file`. pi gets it as `AGENTS.md` in its
  directory. A worker gets neither.
- On the host, a Claude owner in its own directory can show a trust prompt.
  Nobody answers that prompt for the agent. Only the sandbox writes trust, in
  its own `~/.claude.json`.
