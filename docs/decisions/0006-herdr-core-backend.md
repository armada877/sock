# 0006. herdr-core backend beside Herdr

Superseded in part by 0007. The Herdr adapter and the default backend are gone.

Status: accepted. The live check passed in the sandbox. The Codex scope line
under "Open items" is superseded: Codex support is planned. It is
not built.

## Context

Socket was built on Herdr. herdr-core (hc) is a second host for agent
terminals. It reports status, turns, and events by itself. The user wants to
test Socket on hc, but all agents use Herdr now.

## Decision

- Socket is a client of hc. It starts no hc process of its own. It connects
  with `hc connect` and talks JSON-RPC. `SOCKET_HC_CONNECT` can change the
  connect command.
- Herdr stays the default backend and is fully supported. The user keeps Herdr
  because all agents use it now. Removing the Herdr adapter is a decision of
  the user, at a time the user picks. It does not follow from hc running live.
- The backend is a port. A host reads live state. A sender types text. An
  event service maps backend events to owner events. Each backend has its own
  adapter. The tools, the policy, and the store do not know the backend.
- Records of hc agents hold `core_id` and `address` in place of a pane id.
  A change of the core id marks the old agents as exited.

## What hc gives

- OSC 7501 status: `idle`, `working`, `blocked`, `done`, `error`.
- A turn number that rises each time the status leaves `working`.
- `terminal.wait`, an event stream, `missed` replay, and labels.
- A refusal when text would go to a blocked program, and `if` checks on the
  status.

## What stays with Socket

- The journal of messages, tasks, and delivery states.
- Owners, routes, roles, scopes, and reports.
- The owner events. Socket drops a turn that ended before its own text went
  in (`turn_at_send`). See `docs/specs/events.md`.

## Live result

The live check ran in the sandbox against hc 0.1.14 and 0.1.15. The 16
methods that Socket uses had 0 schema gaps between the two versions. hc
refused one send with kind `unavailable` ("still starting"). Socket treats
this as "nothing was typed" and queues the message again.

## Open items

- pi must send OSC 7501 status before a pi agent works on hc. This is
  an item for the user.
- A send on `done` has no `if`. See "Delivery on hc" in `docs/specs/tools.md`.
- Remote machines and framed mode are out of scope.
- Codex is out of scope.
