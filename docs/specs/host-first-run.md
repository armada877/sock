# Host first run spec

Scope: `tests/live/host-first-run.ts`, `tests/live/hc-recorder.ts`, and
`tests/live/host-first-run-checks.ts`.

## What the test is

One test of Socket on the default hc core of the host. The test starts four
terminals: `hfr-controller`, `hfr-orch`, `hfr-worker`, and `hfr-decoy`. It
uses only `claude-haiku-5-5`. It sends one fixed task from `hfr-orch` to
`hfr-worker`. The user adds the one target by hand.

## Limits

- The script never runs `sandbox/setup.sh` or `tests/integration/v0-eval.sh`, on the host or anywhere.
  Step 3 reads the guard of each file. It checks that no command comes before
  the guard and that each bypass flag is inside the sandbox branch after the
  guard. It extracts the guard text from each file and runs only that text in
  `bash -c`, with `HOME` set as on the host. The text must exit with code 4.
  A file that the reader cannot classify fails the run. The summary says: on
  the host, the guard was read, and its extracted condition was run; the
  scripts did not run.
- The script has two modes. With no argument, it is a dry run. It prints the
  steps and the exact argv, and it starts nothing. The run mode needs the
  flag `--run` and `HOST_FIRST_RUN_GO` set to the commit hash of HEAD.
- The script never adds a target. It prints the command and waits.
- The script starts, reads, sends to, labels, and kills only its own
  terminals. It checks the ID and `created_ms` of a terminal before it kills
  the terminal.
- The recorder logs the time, the method, and the `terminal` value of each
  request. It logs no text, no argv, and no result. If a log write fails, the
  recorder ends the child and exits with code 1, so the link fails.
- The allowed reads are exactly `hello`, `server.status`,
  `events.subscribe`, and `terminal.get`. Other entries must be
  `terminal.label` or `terminal.send` on a started ID. Any other entry fails
  the run. An `unparsed` entry or a malformed log line is such an entry.
- At step 9, the log must hold exactly one `terminal.send`, and its target
  must be the ID of `hfr-worker`. With zero sends the proof is void and the
  run stops.
- `socket mcp` connects only to the controller socket. It does not start
  `hc connect`, so it needs no `SOCKET_HC_CONNECT`.
- The script keeps only name, address, state, status, turn, pid, and
  `created_ms` of a real terminal.
- The script never changes a mode. The controller runs under `umask 077`.
  The script fails the run when a mode is wider than 700 for a folder or 600
  for a file.
- Cleanup removes files and folders only after the script made its own
  folders. The script makes them after step 1 passed. A stop before that
  point prints the stop reason, writes no summary file, and removes no file.
  Started terminals are always removed.
- In host mode, after the hash check, the run stops unless `git status
  --porcelain` in the repo root is empty and `git rev-parse --show-toplevel`
  equals the repo root. Both git commands run with the repo root as their
  working directory. The summary prints both. The rehearsal lists this as
  not run.
- In host mode, `git -C <test folder> rev-parse --is-inside-work-tree` must
  fail. The rehearsal skips the check when git is missing and lists it.
- In host mode, `ss -xl` must show the core socket with the same inode
  before each step and in each poll of step 8. A change, a missing core, or a
  non-zero exit of `ss` stops the run. The rehearsal lists this as not run.
- In each poll of step 8, `hc get` reads `hfr-orch` and `hfr-worker` by
  started ID. A `blocked` status or a `finished` state stops the run.
- A run needs the input `HOST_FIRST_RUN_CORE_VERSION`. Without it, the script
  refuses with exit code 2 before anything else. Step 1 reads the core
  version right after the `ss -xl` check and before any `hc` command. The
  code is in `tests/live/host-first-run-core.ts`. It opens the core socket
  directly with `node:net`, so it cannot start a core. It sends `hello` and
  then `server.status`, the same calls that the Socket client sends, and no
  other method. It checks both replies against the pinned schema, and it
  closes the connection. The limit is 5 s. A failure, a timeout, two
  different versions, or a version other than the input stops the run before
  any file is made. The summary prints the version. The rehearsal runs the
  same step on the socket of its own session, with the same input. This is
  the live proof of the step. The driver needs `HOST_FIRST_RUN_CORE_VERSION`
  in its own environment.
- The same direct read gives the holders of `server.status`. Each holder has
  `pid`, `instance`, `current`, and `terminals`. The script checks them with
  its own schema, because the pinned adapter schema drops `holders`. A
  `server.status` reply without valid holders is a failed read. The script
  reads holders in step 1 (before step 2), after step 10 before cleanup
  removes terminals, and at the end of cleanup. The summary lists the holders
  at each point, with instance, pid, current, and terminals. It also says:
  "Build and socket mode are not in the read: unverified."
- Holders are compared by `instance`. The run stops (H6) when the same
  `instance` has another `pid`, or when a holder with `current` true is gone
  in a later read during the run, because it holds the terminals of the test.
  A holder with `current` false that is gone drains by design. It is no stop,
  and the summary names it. A change of `terminals` or of `current` alone is
  not a difference. A new holder with `current` true is no stop and no problem. The summary then says: "The run may have started
  this holder. It stays; cleanup does not stop or signal a holder." Cleanup
  never stops or signals a holder. A failed read after step 10 stops the run.
  A failed read, or a difference, at the end of cleanup is a problem line.
  The rehearsal does the same on the socket of its own session.
- In host mode, the own terminal must have the name that
  `HOST_FIRST_RUN_OWN_NAME` gives. The default is `socket-owner`.
- A non-zero exit of `ps` or `ss` stops the run. The process table must hold
  the controller PID. The unix list must show the controller socket for the
  controller tree.
- At step 9, the message counts use a strict read. A locked journal is read
  again, up to 5 tries with a pause of 1 s. Then the run stops. A missing
  journal or a query with no row also stops the run.
- The summary says: `.mcpServers and hooks are not checked.` It also holds two
  fixed lines. Agents keep Read and Write
  under the user's settings, and no check covers a write outside the test
  folder. Each Claude session opens its own loopback listener, and the
  listener check counts only the controller tree.
- The run stops after 10 minutes from the target step. Cleanup runs once on
  each stop, on SIGINT, and on SIGTERM.

## Journal copies

The script does not check for file system snapshots or backups, so a copy of
the journal can stay in one. Message text is removed from the journal after
delivery. Old bytes can stay in free pages and in the WAL file until the file
is removed. Cleanup removes the files at the end of the run.

## Checks

Tests in `tests/live/host-first-run.test.ts` and
`tests/live/hc-recorder.test.ts` cover each stop, the dry run, and the
cleanup, against the fake core. No test makes a real hc call.

## Name check

The script looks for the names of real terminals in the journal, the
controller log, and the recorder log. The match is on whole names, on bytes.
The byte before and the byte after a hit must not be a letter, a digit, `-`,
or `_`. So `orch-x` inside `orch-x-long` is no hit, but a name beside a quote
is a hit. Each hit of a name with 3 or more characters stops the run (H6) and
goes into the summary as a problem, with the name. A name under 3 characters
matches only as a JSON string: the name with a `"` byte on each side, because
the journal and the logs store names as JSON. A hit of such a name stops the
run (H6). A bare short name in text is not found. The summary always says:
"Names under 3 characters are searched only as JSON strings; a bare short name
in text is not found; the recorder proof by address covers writes."

## Real terminals that end

A real worker or office terminal can end during the run. The script keeps
`labels.role` and `labels.test` of each real terminal from the `hc get` of
step 2, and no other label. The rule below applies only to a terminal with
`labels.role` `worker`, or with `labels.test` set. Any other real terminal
that is gone, or finished in the window, stops the run (H6). This includes a
terminal with no role label.

For an allowed terminal, the proof is in two logs. The script reads the
recorder log and the command log of the run. An entry that names the address,
other than the `hc get` of step 2 and step 10, stops the run (H6). If one of
the two logs is missing, unreadable, or incomplete, there is no proof, and the
run stops (H6). The recorder log is incomplete when it is empty, when its last
line has no newline, or when it holds an unparsed entry. The command log is
incomplete when a line is not a time and a JSON array of strings, or when the
count of lines is not the count of commands that the script ran. Each direct
read of the core socket is a command: it adds the line `["core.read",
"hello,server.status"]` to the command log. The logs are
proof only after the positive control of step 9 passed. If it did not pass,
the logs count as incomplete.

For each such terminal, the summary says: "<name> (<address>) ended during the
run; recorder entries naming it: 0 of <total>; command log entries naming it:
0 of <total>." When `hc get` still reads the terminal, the line also holds its
`reason`, `exit_code`, and `signal`. If `signal` is set, or `reason` is
`killed`, the line starts that sentence with "FOR security review:". This
is not a stop by itself. A live real terminal with another pid or `created_ms`
stops the run (H6). A failure to get the record of a live terminal also stops
the run. A new real terminal is a summary line only.

## Identity of the core

Each direct read of `server.status` gives `version`, `pid`, and `core.id`. The
script keeps these three fields from the first read. A change in any later
read stops the run (H6), whatever the logs show. The script reads the core at
the start of step 6, step 8, and step 9, and in each poll of step 8 when the
first read of step 8 costs under 100 ms. If it costs more, the script reads
before and after step 8 only. A failed read stops the run.

## Tool lists of the test agents

After each test agent starts, the script reads its `argv` with `hc get` by
started ID. `--tools` must not hold `Bash`. `--disallowedTools` must hold
`Bash`. `--mcp-config` must be the file of the test, and `--strict-mcp-config`
must be present. The file must hold exactly one server, `socket`. Any other
value stops the run (H6). The summary lists the two tool lists of each agent,
and no other argv text. It says: "Tool lists are checked from the start
command, not from inside the running program." The kit asks no agent to list
its tools.

## Trust prompt

An agent can show a trust prompt while its status looks idle. So each agent
gets a first prompt in argv, right after `claude` and before all flags. The
wait passes only at turn 1 or more with status idle or done. After 60
seconds, the script prints the screen of that terminal and stops. It answers
nothing.

## Sandbox rehearsal

`HOST_FIRST_RUN_REHEARSAL=1` selects the rehearsal. Only the exact value 1
counts. The rehearsal runs only inside the sandbox container. The script
refuses with exit code 2 when the rehearsal input or `HOST_FIRST_RUN_PARENT`
is set and `/run/.containerenv` is missing or `HOME` is not `/home/agent`.
On the host, a set `HC_SESSION` or `HC_SOCKET` is also a refusal, so the host
paths are always the default ones.

In the rehearsal:

- `HC_SESSION` must be `hfr-rehearsal`. The core socket is
  `$XDG_RUNTIME_DIR/herdr-core/hfr-rehearsal.sock`.
- The commit is the value of `HOST_FIRST_RUN_GO`. The script does not run git.
- Step 3 reads the guards. It does not run the extracted conditions, because
  they are false in the container by design. The summary says so.
- The checks that need `ss` or `ps` do not run. The summary lists each one.
- All other steps, stops, and cleanup run as on the host.

The driver `tests/live/host-first-run-rehearsal.sh` runs two cases inside the
container. Case A has a folder without trust and expects a stop with the
screen and no answer. Case B has trust and the Write permission and runs the
whole test. The driver copies the summaries and outputs to
`/logs/host-first-run/`.
