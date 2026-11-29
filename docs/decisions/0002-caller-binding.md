# 0002: Caller binding

Status: accepted.

Superseded in part by 0007. `socket mcp` now reads `HC_TERMINAL_ID`, and the
controller finds the record by the hc core ID and the terminal address. The
parts about Herdr panes and `HERDR_PANE_ID` are history. See "Caller binding
with hc" in `docs/specs/identity.md`.

## Context

Each tool call must act for one known agent. The controller must not trust a
caller identity that comes from tool input. A model could write any value
there.

## Decisions

1. **The MCP process sends `hello` first.** `socket mcp` reads
   `HERDR_PANE_ID` from its own environment. It sends the value in `hello`.
   Tool input never carries the pane ID.
2. **The controller maps the pane to a record.** It calls
   `IdentityDirectory.byPaneId`. The record gives the caller, the role, and
   the scope for the whole connection.
3. **An unknown pane is refused.** The controller answers with code
   `caller_unknown` and closes the connection. It accepts no `tool.call`
   before a successful `hello`.
4. **Only the control CLI makes records.** `socket register` writes the
   agent records. No tool can create or change a record.
5. **The socket is private.** The runtime directory has mode `0700`. The
   socket has mode `0600`.

## Limit

A local process of the same user can claim a pane. That process can set
`HERDR_PANE_ID` to any value and send `hello`. The socket modes stop other
users only. This limit is accepted for milestone 1, because all agents run as
the same user. A later design can add a per-agent secret that Socket passes
to the agent at start.

## Consequences

- A tool call has no spoofable caller field.
- A pane that Herdr reuses can reach a record that names it. Replace the
  record when you replace the agent.
