#!/usr/bin/env bash
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SESSION=socket-v0
SANDBOX="$REPO/.sandbox"
RUNTIME=/tmp/sv0
MAIN="$REPO/src/interfaces/cli/main.ts"
HC_TOOL="$REPO/sandbox/hc-tool.mjs"
LOG_DIR="${V0_LOG_DIR:-$HOME/.local/state/herdr-orchestrator/socket/v0-e2e}"
STATE="$(mktemp -d /tmp/sv0-state.XXXXXX)"
LOG="$LOG_DIR/sandbox.log"
WAIT_SECONDS="${V0_WAIT_SECONDS:-420}"
CLAUDE_MODEL=sonnet

mkdir -p "$LOG_DIR" "$SANDBOX" "$RUNTIME"
chmod 700 "$RUNTIME"
: > "$LOG"

log() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*" | tee -a "$LOG"; }

. "$REPO/sandbox/hc-env.sh"

clean_env() {
  env -u HC_SOCKET -u HC_SESSION -u HC_TERMINAL_ID \
    -u XDG_CONFIG_HOME XDG_RUNTIME_DIR="$RUNTIME" XDG_STATE_HOME="$STATE" "$@"
}
H() { clean_env node "$HC_TOOL" "$@"; }
socket() { clean_env node "$MAIN" "$@" --session "$SESSION"; }
events_count() {
  node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind=?").get(process.argv[2]).n)' "$STATE/socket/$SESSION.db" "$1" 2>/dev/null || echo 0
}

CONTROLLER_PID=""
hc_process_lines() {
  local proc="${PROC_ROOT:-/proc}" dir comm stat rest fields words session index out=()
  for dir in "$proc"/[0-9]*; do
    comm="$(cat "$dir/comm" 2>/dev/null)" || continue
    [ "$comm" = hc ] || [ "$comm" = herdr-core ] || continue
    stat="$(cat "$dir/stat" 2>/dev/null)" || continue
    rest="${stat##*) }"
    read -ra fields <<< "$rest"
    words=()
    { mapfile -d '' -t words < "$dir/cmdline"; } 2>/dev/null
    session=""
    for index in "${!words[@]}"; do
      [ "${words[$index]}" = --session ] && session="${words[$((index + 1))]:-}"
    done
    out+=("${dir##*/} ${fields[1]} ${fields[19]} ${words[*]:0:3}${session:+ session=$session}")
  done
  local joined="" entry
  for entry in "${out[@]}"; do
    joined="${joined:+$joined; }$entry"
  done
  echo "$joined"
}

log_hc_processes() {
  local point="$1" controller="" comm
  if [ -n "${CONTROLLER_PID:-}" ]; then
    comm="$(cat "${PROC_ROOT:-/proc}/$CONTROLLER_PID/comm" 2>/dev/null || echo gone)"
    controller="controller=$CONTROLLER_PID comm=$comm; "
    case "$comm" in node*|gone) ;; *) log "cleanup: the controller process is $comm, not node" ;; esac
  fi
  log "cleanup: hc processes $point: $controller$(hc_process_lines)"
}

start_controller() {
  ( exec env -u HC_SOCKET -u HC_SESSION -u HC_TERMINAL_ID -u XDG_CONFIG_HOME XDG_RUNTIME_DIR="$RUNTIME" XDG_STATE_HOME="$STATE" node "$MAIN" controller --session "$SESSION" > "$STATE/controller.log" 2>&1 ) &
  CONTROLLER_PID=$!
}

controller_alive() {
  local state
  kill -0 "$CONTROLLER_PID" 2>/dev/null || return 1
  state="$(sed -n 's/^.*) \(.\) .*$/\1/p' "/proc/$CONTROLLER_PID/stat" 2>/dev/null)"
  [ "$state" != Z ]
}

stop_controller() {
  [ -n "$CONTROLLER_PID" ] || return 0
  local waited=0
  kill "$CONTROLLER_PID" 2>/dev/null
  while controller_alive && [ "$waited" -lt "${CONTROLLER_WAIT_TENTHS:-50}" ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  if controller_alive; then
    kill -KILL "$CONTROLLER_PID" 2>/dev/null
    log "cleanup: controller forced"
  fi
  wait "$CONTROLLER_PID" 2>/dev/null
  return 0
}

core_socket_counts() {
  local path live=0 stale=0
  while IFS= read -r path; do
    if socat -u /dev/null "UNIX-CONNECT:$path" 2>/dev/null; then live=$((live + 1)); else stale=$((stale + 1)); fi
  done < <(find "$STATE/hc-run" -name "$SESSION.sock" 2>/dev/null)
  echo "$live $stale"
}

cleanup() {
  log "cleanup: start"
  for name in v0-orch v0-worker; do
    H kill "$name" >/dev/null 2>&1 || true
  done
  log_hc_processes "before controller kill"
  stop_controller
  log_hc_processes "before hc stop"
  H stop >/dev/null 2>&1 || log "cleanup: hc stop failed"
  sleep 2
  read -r CORES_LEFT STALE_SOCKETS <<< "$(core_socket_counts)"
  log_hc_processes "after count"
  cp "$STATE/controller.log" "$LOG_DIR/controller.log" 2>/dev/null
  rm -rf "$SANDBOX" "$RUNTIME" "$STATE"
  log "cleanup: sessions left: $CORES_LEFT"
  log "cleanup: stale socket files: $STALE_SOCKETS"
}
trap cleanup EXIT

log "start: session $SESSION"
hc_prepare "$SESSION" "$STATE"

socket config claude > "$STATE/mcp.json"
log "claude config: $(tr -d '\n ' < "$STATE/mcp.json")"

start_controller
for _ in $(seq 1 30); do [ -S "$RUNTIME/socket/$SESSION.sock" ] && break; sleep 1; done
log "controller: pid $CONTROLLER_PID socket $([ -S "$RUNTIME/socket/$SESSION.sock" ] && echo up || echo missing)"

start_claude() {
  H run "$1" --cwd "$SANDBOX" -- env -u CLAUDE_CODE_CHILD_SESSION claude --model "$CLAUDE_MODEL" \
    --mcp-config "$STATE/mcp.json" --strict-mcp-config --allowedTools 'mcp__socket__*' \
    --permission-mode acceptEdits > "$STATE/terminal-$1"
  H wait "$1" 120
}
start_claude v0-orch && log "agent v0-orch started" || log "agent v0-orch FAILED to start"
start_claude v0-worker && log "agent v0-worker started" || log "agent v0-worker FAILED to start"

socket register --name v0-orch --role orchestrator --model "$CLAUDE_MODEL" --terminal "$(cat "$STATE/terminal-v0-orch")" --scope "$SANDBOX" --repo socket > /dev/null
socket register --name v0-worker --role worker --model "$CLAUDE_MODEL" --terminal "$(cat "$STATE/terminal-v0-worker")" --owner v0-orch --scope "$SANDBOX" --repo socket > /dev/null
socket target add v0-worker
log "registered v0-orch, v0-worker (target)"
ROSTER_MODELS="$(node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});for(const r of db.prepare("SELECT name,record_json FROM agents WHERE name IN (?,?) ORDER BY name").all("v0-orch","v0-worker"))console.log(r.name+"="+JSON.parse(r.record_json).model)' "$STATE/socket/$SESSION.db" | tr '\n' ' ')"
if [ "$ROSTER_MODELS" = "v0-orch=$CLAUDE_MODEL v0-worker=$CLAUDE_MODEL " ]; then log "roster models match started model: $ROSTER_MODELS"; else log "roster model MISMATCH: $ROSTER_MODELS"; fi

WORKER_INSTANCE="$(node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(JSON.parse(db.prepare("SELECT record_json FROM agents WHERE name=?").get("v0-worker").record_json).instance_id)' "$STATE/socket/$SESSION.db")"

ORCH_PROMPT="You are the orchestrator v0-orch. Use only the Socket MCP tools. First call socket_roster to find v0-worker and its instance_id. Then call socket_task_dispatch with target v0-worker, expected_instance_id ${WORKER_INSTANCE}, a fresh request_id, report_path ${SANDBOX}/report.md, and a task with goal 'Write the word hello to ${SANDBOX}/out.txt, then write a short report to ${SANDBOX}/report.md', role worker, scope [${SANDBOX}], allowed_writes [${SANDBOX}], constraints [], required_checks []. Then call socket_events_read with cursor 0, limit 10, and wait_seconds 60. Repeat with the returned next_cursor until you see an event of kind report_received. Then print the line REPORT_EVENT_SEEN and the event summary."
H send v0-orch "$ORCH_PROMPT" > /dev/null
log "prompted v0-orch"

deadline=$(( $(date +%s) + WAIT_SECONDS ))
RESULT=timeout
while [ "$(date +%s)" -lt "$deadline" ]; do
  if [ "$(events_count report_received)" -gt 0 ]; then RESULT=report_received; break; fi
  blocked="$(H status v0-orch 2>/dev/null)"
  [ "$blocked" = blocked ] && { RESULT=orch_blocked; break; }
  blocked="$(H status v0-worker 2>/dev/null)"
  [ "$blocked" = blocked ] && { RESULT=worker_blocked; break; }
  sleep 5
done
log "claude result: $RESULT"
log "journal events: $(node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});for(const r of db.prepare("SELECT seq,kind,owner_id,payload_json FROM events ORDER BY seq").all())console.log(JSON.stringify(r))' "$STATE/socket/$SESSION.db" | tr '\n' ' ')"
log "task states: $(node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});for(const r of db.prepare("SELECT task_id,state FROM tasks").all())console.log(JSON.stringify(r))' "$STATE/socket/$SESSION.db" | tr '\n' ' ')"
log "out.txt: $(cat "$SANDBOX/out.txt" 2>/dev/null || echo missing)"
log "report.md exists: $([ -f "$SANDBOX/report.md" ] && echo yes || echo no)"
if [ "$RESULT" = report_received ]; then sleep 20; fi
log "orch pane tail:"; H read v0-orch 40 2>&1 | tee -a "$LOG" > /dev/null
log "worker pane tail:"; H read v0-worker 40 2>&1 | tee -a "$LOG" > /dev/null

log "done"
