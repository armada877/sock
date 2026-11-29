# pi status on hc

This spec says how a pi agent reports status on hc. It also says what Socket
does with that status. Socket adds no status writer for pi.

## Facts

- pi 1.4.0 writes OSC 7501 program status itself. Source: the section
  "Program status" in `terminal-setup.md` in the pi docs, and `CHANGELOG.md`
  1.4.0.
- pi sends a report only after the terminal answers the support query
  `ESC]7501;?`. hc answers the query. Source: the `herdr-core` crate
  `ghostty-vt`, and the hc test `m3.rs` "answered once".
- A report never holds a prompt or model output.
- pi names itself in the `app` field of its report. The live check `socket-live` records the value.
- hc counts `turn` each time the status leaves `working`.

## Words

| pi word | cause in pi | what Socket does |
|---|---|---|
| `idle` | start, or a cancel | sends queued text with `if: idle` |
| `working` | a run or a compaction | keeps text queued as `busy` |
| `blocked` | an extension dialog or a login | gives `needs_user` for a dispatch |
| `done` | a run finished | sends queued text with no `if`. The hc schema allows only `idle` or `working`. |
| `error` | a run error that pi does not retry | keeps text queued as `busy` |
| never reported | pi sent nothing | keeps text queued as `no_status` |

Socket gives the same result for a pi terminal and a Claude terminal. The
gate does not read `status.app`.

## Events

- `working` then `done` then the hc `turn` event gives one owner event for
  the turn.
- `blocked` from pi has no `kind`. pi docs name no kind. The owner event has
  no kind. The roster shows `observed_state` and no `blocked_kind`.

## Override

`PI_PROGRAM_STATUS` changes the pi behaviour:

- `1` forces reports.
- `0` turns reports off.

Use `1` when the terminal path does not answer the support query, for example
under tmux.

## Open check

No live check ran yet. The task `socket-live` must show that a real pi agent
on hc reports the five words.

## Tests

`tests/dispatch/hc-pi-status.test.ts` and `tests/events/hc-pi-status.test.ts`
use the fake core with `status.app` set to `pi`.
