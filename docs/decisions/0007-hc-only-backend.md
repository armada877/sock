# 0007. hc is the only backend

Status: accepted. The user ordered it on 2026-11-02. It supersedes the Herdr
parts of 0006.

## Context

0006 kept Herdr as the default backend beside hc. All agents now use
hc. The user said: remove the Herdr adapter and its tests, and make hc the
only backend.

## Decision

- hc is the only backend. The Herdr adapter, its event service, its mapper,
  its host, its sender, and its tests are gone.
- `--backend` is gone. An argument `--backend` fails with
  `Socket has one backend: hc.` Old scripts get a clear error.
- `TerminalHost` and `TextSender` stay as ports. Each has one adapter.
- `hello` has only the `terminal` form. `register` has only `--terminal`.
  `socket mcp` reads only `HC_TERMINAL_ID`.
- `socket_status` has no `backend` field and no `herdr_protocol` field.
- The agent record has no `herdr_session_id`, `workspace_id`, `tab_id`,
  `pane_id`, or `provider_session_id`. Nothing set the last one after Herdr
  left.
- The decision keeps three Herdr names that are not part of the adapter: the
  roles file `~/.config/herdr/roles.toml`, the report format `herdr-worker`,
  and the `pane_id` column of the `agents` table.

## Old rows

- No migration changes a Herdr row. Migration 12 moves only Codex rows (see
  Codex).
- The store parses an old agent row with the four Herdr fields and
  `provider_session_id` removed. It
  does not reject the row.
- An agent with a `pane_id` and no `address` has no terminal. It cannot say
  `hello`. It must register again with `--terminal`. That makes a new
  instance.
- Open tasks and queued messages that name the old instance end by the
  instance rules: `instance_changed`.

## Not in this decision

- The port of the sandbox and eval files to hc. This branch does it in
  separate commits. The sandbox spec (`docs/specs/sandbox.md`) holds the
  behaviour.

## Open items

- The 2 s fallback and the stale-turn drop have not fired in a live run.
- In the live run, the hc turn event came 0 to 1 ms after the status event.
  This is one sample: 5 turns came by the turn event and 0 by the fallback.
- No forced test and no test-only hook exists for these two paths.
- The eval summary counts both paths from the controller logs. The metrics
  line holds `owner_events` (see S18c in `docs/specs/sandbox.md`). No live run
  has used the counts yet.

## Codex

The user ordered the removal of all Codex code on 2026-11-02.

- Removed: `integrations/codex/`, the `codex` client kind of `socket config`,
  the `codex` provider value, the `V0_CODEX` path of `v0-sandbox.sh`, and the
  Codex lines in tests and fixtures.
- Migration 12 creates `retired_agents` (`agent_id`, `name`, `record_json`,
  `retired_at`, `reason`). It moves each agent row with provider `codex` into
  it with reason `codex_removed`, and it deletes the `targets` rows of those
  agents. Tasks and messages that name them stay. A lookup finds no agent, so
  delivery gives the not-found and instance rules.
- Only migration 12 writes `retired_agents`. No code reads it. A test opens a
  version 11 database with one Codex row and one Claude row. The Claude row
  loads and the Codex row is in `retired_agents`.

## Consequences

- The tools, the policy, and the store do not change for hc.
- The token cost of `socket_status` falls by two fields. The text of its MCP
  description is shorter.
