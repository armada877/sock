# 0012. Remove the supervisor role

Status: accepted. The user chose "Remove it (Recommended)" on 2026-11-22.

## Context

The agents repo has no supervisor role since agents PR #50 (agents commit
69e90e7). The hypervisor starts one orchestrator for each goal. Socket still
had the role, the rank 2, the visibility rule, the one-supervisor-for-each-repo
rule in the policy spec, and the route `orchestrator_to_other_supervisor`.

## Decision

Remove the role, the rank, the visibility rule, and the route. Remove the
`[supervisor]` table from the roles files.

Migration 13 moves each agent row with role `supervisor` to `retired_agents`
with reason `supervisor_removed`, as migration 12 did for Codex rows. It
deletes the `targets` rows of those agents.

A row that a supervisor owned gets the `owner_id` of that supervisor. This is
normally the hypervisor. The hypervisor then owns the orchestrator, and the
owner routes apply.

## Consequences

- A database from an older Socket opens and migrates with no manual step.
- A roles file with a `[supervisor]` table is now invalid. Remove the table.
- Tasks and messages that name a retired supervisor stay. A lookup finds no
  agent.
- The routes `orchestrator_to_hypervisor` and `hypervisor_to_orchestrator`
  stay for pairs that have no owner edge.
