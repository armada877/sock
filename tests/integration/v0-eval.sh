#!/usr/bin/env bash
set -u

ARM="${1:-}"
case "${2:-}" in
  T[1-5]|O[1-3]) TASK="$2"; RUNS="${3:-3}" ;;
  *) TASK=T1; RUNS="${2:-3}" ;;
esac
case "$ARM" in
  A) ORCH_KIND=claude; WORKER_KIND=claude ;;
  B) ORCH_KIND=pi; WORKER_KIND=pi ;;
  C) ORCH_KIND=claude; WORKER_KIND=pi ;;
  *) echo "Usage: v0-eval.sh <A|B|C> [T1..T5|O1..O3] [runs]" >&2; exit 2 ;;
esac

WHERE="${EVAL_WHERE:-host}"
if [ "$WHERE" = sandbox ] && { [ ! -e /run/.containerenv ] || [ "$HOME" != /home/agent ]; }; then
  echo "EVAL_WHERE=sandbox needs the sandbox container: /run/.containerenv and HOME=/home/agent" >&2
  exit 4
fi
case "${EVAL_CLAUDE_TOKENS+set}:${EVAL_CLAUDE_TOKENS-}" in
  :) CLAUDE_TOKENS=off ;;
  set:1) CLAUDE_TOKENS=on ;;
  *) echo "EVAL_CLAUDE_TOKENS accepts only the value 1, not '${EVAL_CLAUDE_TOKENS}'" >&2; exit 6 ;;
esac
if [ "$CLAUDE_TOKENS" = on ] && { [ "$WHERE" != sandbox ] || [ ! -e /run/.containerenv ] || [ "$HOME" != /home/agent ]; }; then
  echo "EVAL_CLAUDE_TOKENS=1 needs the sandbox container: EVAL_WHERE=sandbox, /run/.containerenv, and HOME=/home/agent" >&2
  exit 4
fi
if [ "$WHERE" != sandbox ] && [[ "$TASK" =~ ^[TO][23]$ ]] && [ "$WORKER_KIND" = claude ]; then
  echo "T2 and T3 need the sandbox: scripts/sandbox eval" >&2
  exit 3
fi

TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${EVAL_REPO:-$(cd "$TOOLS_DIR/../.." && pwd)}"
MAIN="$REPO/src/interfaces/cli/main.ts"
SOCKET_COMMIT="${EVAL_SOCKET_COMMIT:-$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null)}"
METRICS_TOOL="$TOOLS_DIR/eval-metrics.ts"
HC_TOOL="$REPO/sandbox/hc-tool.mjs"
PROMPT_TOOL="$TOOLS_DIR/eval-prompt.ts"
FIXTURES="${EVAL_FIXTURES:-$REPO/tests/fixtures/eval}"
SANDBOX_ROOT="${EVAL_SANDBOX_ROOT:-$REPO/.sandbox}"
EVAL_DIR="${EVAL_DIR:-$HOME/.local/state/herdr-orchestrator/socket/eval-v2}"
PANES_DIR="$EVAL_DIR/panes"
PANE_LINES=80
TOKENS_TOOL="$TOOLS_DIR/eval-claude-tokens.ts"
TOKENS_PORTS=(9464 9465 9466)
REFUSED_CONTROL=refused-control.invalid
PROXY_WAIT_SECONDS=60
TELEMETRY_UNSET=(OTEL_LOG_USER_PROMPTS OTEL_LOG_TOOL_DETAILS OTEL_LOG_TOOL_CONTENT OTEL_LOG_RAW_API_BODIES OTEL_LOG_ASSISTANT_RESPONSES OTEL_RESOURCE_ATTRIBUTES OTEL_EXPORTER_OTLP_ENDPOINT OTEL_EXPORTER_OTLP_HEADERS OTEL_EXPORTER_OTLP_PROTOCOL OTEL_EXPORTER_OTLP_METRICS_ENDPOINT OTEL_EXPORTER_OTLP_LOGS_ENDPOINT OTEL_EXPORTER_OTLP_TRACES_ENDPOINT OTEL_LOGS_EXPORTER OTEL_TRACES_EXPORTER)
METRICS_FILE="$EVAL_DIR/metrics.jsonl"
TIMEOUT_SECONDS="${EVAL_TIMEOUT_SECONDS:-900}"
CLAUDE_MODEL="${EVAL_CLAUDE_MODEL:-sonnet}"
PI_MODEL="${EVAL_PI_MODEL:-qwen3.6:35b-a3b-coding}"
PI_MODELS_FILE="${EVAL_PI_MODELS_FILE:-$HOME/.pi/agent/models.json}"
OWNER_DISALLOWED_TOOLS="Edit,Write,MultiEdit,NotebookEdit,Bash"
OWNER_PI_TOOLS='read,grep,find,ls,mcp__socket__*'
OWNER_ROLE_CARD="$REPO/templates/roles/orchestrator.txt"

mkdir -p "$EVAL_DIR" "$PANES_DIR"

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
seen_count() { H read ev-orch 300 2>/dev/null | grep -c REPORT_EVENT_SEEN; }
agent_status() { H status "$1" 2>/dev/null; }

poll_status() {
  while true; do
    for name in "$@"; do
      printf '%s %s %s\n' "$(( $(date +%s%N) / 1000000 ))" "$name" "$(agent_status "$name")" >> "$STATE/status.log"
    done
    sleep 1
  done
}

instance_of() {
  node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(JSON.parse(db.prepare("SELECT record_json FROM agents WHERE name=?").get(process.argv[2]).record_json).instance_id)' "$STATE/socket/$SESSION.db" "$1"
}

token_scope_ok() {
  local flag=""
  [ "$ORCH_KIND" = claude ] || [ "$WORKER_KIND" = claude ] && flag=--require-claude
  node "$REPO/sandbox/check-token-env.mjs" $flag >> "$LOG" 2>&1
}

pane_capture_path() { echo "$PANES_DIR/$RUN_TAG.$1${2:+.$2}.txt"; }

capture_pane() {
  H read "$1" "$PANE_LINES" > "$(pane_capture_path "$1" "${2:-}")" 2>&1 || true
}

trust_directory() {
  node -e 'const fs=require("node:fs");const path=process.env.HOME+"/.claude.json";const config=JSON.parse(fs.readFileSync(path,"utf8"));config.projects={...config.projects,[process.argv[1]]:{hasTrustDialogAccepted:true}};fs.writeFileSync(path,JSON.stringify(config))' "$1"
}

claude_port() {
  case "$1" in
    ev-orch) echo "${TOKENS_PORTS[0]}" ;;
    ev-worker) echo "${TOKENS_PORTS[1]}" ;;
    *) echo "${TOKENS_PORTS[2]}" ;;
  esac
}

telemetry_unset_args() {
  local name
  for name in "${TELEMETRY_UNSET[@]}"; do printf -- '-u\n%s\n' "$name"; done
}

telemetry_env_args() {
  [ "$CLAUDE_TOKENS" = on ] || return 0
  printf -- '--env\n%s\n' \
    CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=prometheus OTEL_EXPORTER_PROMETHEUS_HOST=127.0.0.1 \
    "OTEL_EXPORTER_PROMETHEUS_PORT=$(claude_port "$1")" OTEL_METRICS_INCLUDE_ACCOUNT_UUID=false \
    OTEL_METRICS_INCLUDE_SESSION_ID=false OTEL_METRICS_INCLUDE_REPOSITORY=false
}

start_claude() {
  local role_args=() env_args=() unset_args=()
  mapfile -t env_args < <(telemetry_env_args "$1")
  mapfile -t unset_args < <(telemetry_unset_args)
  if [ "$3" = owner ]; then
    role_args=(--disallowedTools "$OWNER_DISALLOWED_TOOLS" --append-system-prompt-file "$OWNER_ROLE_CARD")
  fi
  if [ "$WHERE" = sandbox ]; then
    H run "$1" --cwd "$2" "${env_args[@]}" -- env -u CLAUDE_CODE_CHILD_SESSION "${unset_args[@]}" claude --model "$CLAUDE_MODEL" \
      --mcp-config "$STATE/mcp-claude.json" --strict-mcp-config --dangerously-skip-permissions "${role_args[@]}" > "$STATE/terminal-$1"
    H wait "$1" 120
    return
  fi
  H run "$1" --cwd "$2" -- env -u CLAUDE_CODE_CHILD_SESSION claude --model "$CLAUDE_MODEL" \
    --mcp-config "$STATE/mcp-claude.json" --strict-mcp-config --allowedTools 'mcp__socket__*' \
    --permission-mode acceptEdits "${role_args[@]}" > "$STATE/terminal-$1"
  H wait "$1" 120
}

start_pi() {
  local agent_dir="$STATE/pi-$1"
  mkdir -p "$agent_dir"
  cp "$PI_MODELS_FILE" "$agent_dir/models.json"
  local role_args=()
  if [ "$3" = owner ]; then
    cp "$OWNER_ROLE_CARD" "$agent_dir/AGENTS.md"
    role_args=(--tools "$OWNER_PI_TOOLS")
  fi
  socket config pi > "$agent_dir/mcp.json"
  H run "$1" --cwd "$2" --env "PI_CODING_AGENT_DIR=$agent_dir" -- env -u CLAUDE_CODE_CHILD_SESSION pi --model "llm/$PI_MODEL" "${role_args[@]}" > "$STATE/terminal-$1"
  H wait "$1" 120
}

listener_table() { cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; }

claude_agent_names() {
  local name kind
  for name in ev-orch $WORKERS; do
    kind="$WORKER_KIND"; [ "$name" = ev-orch ] && kind="$ORCH_KIND"
    [ "$kind" = claude ] && echo "$name"
  done
}

claude_ports() {
  local name
  for name in $(claude_agent_names); do claude_port "$name"; done
}

control_connect() {
  local proxy="${HTTPS_PROXY#http://}"
  exec 3<> "/dev/tcp/${proxy%:*}/${proxy#*:}" || return 1
  printf 'CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\n\r\n' "$REFUSED_CONTROL" "$REFUSED_CONTROL" >&3
  IFS= read -r -t 15 line <&3 && printf '%s\n' "$line"
  exec 3<&-
}

proxy_request_path() { echo "$EVAL_DIR/$RUN_TAG.proxy-request"; }
proxy_result_path() { echo "$EVAL_DIR/$RUN_TAG.proxy-result"; }

request_proxy_mark() {
  local base="$EVAL_DIR/$RUN_TAG" waited=0
  rm -f "$base.proxy-mark-lines" "$base.proxy-refused.log" "$(proxy_result_path)"
  : > "$base.proxy-mark"
  while [ -e "$base.proxy-mark" ] && [ "$waited" -lt "$PROXY_WAIT_SECONDS" ]; do sleep 1; waited=$((waited + 1)); done
  [ -s "$base.proxy-mark-lines" ]
}

request_proxy_checks() {
  claude_ports > "$(proxy_request_path)"
  local waited=0
  while [ ! -e "$(proxy_result_path)" ] && [ "$waited" -lt "$PROXY_WAIT_SECONDS" ]; do sleep 1; waited=$((waited + 1)); done
  [ -e "$(proxy_result_path)" ]
}

check_proxy_side() {
  local answer
  answer="$(control_connect 2>/dev/null | tr -d '\r' | head -n 1)"
  log "claude tokens: control CONNECT $REFUSED_CONTROL ${answer:-no-answer}"
  if ! request_proxy_checks; then log "claude tokens: the proxy-side check did not answer"; return 1; fi
  local resolves="" connect="" refused_text="" ok=0 line
  resolves="$(sed -n 's/^resolves=//p' "$(proxy_result_path)")"
  connect="$(sed -n 's/^connect=//p' "$(proxy_result_path)")"
  log "claude tokens: sb-proxy resolves socket-demo: ${resolves:-no}; connect: ${connect:-none}"
  while IFS= read -r line; do log "claude tokens: gate log: $line"; done < <(sed -n 's/^refusedline=//p' "$(proxy_result_path)")
  [ "$resolves" = yes ] || ok=1
  case "$connect" in refused|"timed out") ;; *) ok=1 ;; esac
  refused_text="$(sed -n 's/^refused=//p' "$(proxy_result_path)" | tr ',' '\n' | clean_env node "$TOKENS_TOOL" refused-check "$REFUSED_CONTROL")" || ok=1
  while IFS= read -r line; do log "claude tokens: $line"; done <<< "$refused_text"
  return "$ok"
}

check_listeners() {
  local after="$STATE/listeners-after" problems
  listener_table > "$after"
  problems="$(clean_env node "$TOKENS_TOOL" listener-check "$STATE/listeners-before" "$after" $(claude_ports))" && { log "claude tokens: listeners clean: $(clean_env node "$TOKENS_TOOL" listeners < "$after" | tr '\n' ' ')"; return 0; }
  log "claude tokens: listener check FAILED: $(echo "$problems" | tr '\n' ';')"
  return 1
}

scrape_claude_tokens() {
  local name port statuses
  TOKEN_FILES=()
  PORT_ARGS=()
  for name in $(claude_agent_names); do
    port="$(claude_port "$name")"
    PORT_ARGS+=("$port=$STATE/tokens-$name.txt")
    curl -s -m 5 "http://127.0.0.1:$port/metrics" | clean_env node "$TOKENS_TOOL" filter-metrics > "$STATE/tokens-$name.txt"
    statuses=("${PIPESTATUS[@]}")
    if [ "${statuses[0]}" != 0 ] || [ "${statuses[1]}" != 0 ]; then
      rm -f "$STATE/tokens-$name.txt"
      log "claude tokens: read of port $port for $name failed"
      continue
    fi
    TOKEN_FILES+=(--claude-tokens "$name=$STATE/tokens-$name.txt")
  done
  local problems
  problems="$(clean_env node "$TOKENS_TOOL" port-check "${PORT_ARGS[@]}")" && return 0
  log "claude tokens: port setting not honoured: $(echo "$problems" | tr '\n' ';')"
  TOKEN_FILES=()
  return 1
}

terminal_of() { cat "$STATE/terminal-$1"; }

start_kind() {
  if [ "$1" = claude ]; then start_claude "$2" "$3" "$4"; else start_pi "$2" "$3" "$4"; fi
}

model_for() { if [ "$1" = claude ]; then echo "$CLAUDE_MODEL"; else echo "$PI_MODEL"; fi; }

save_run_db() {
  [ "$WHERE" = sandbox ] || return 0
  local target="$EVAL_DIR/$RUN_TAG.db"
  rm -f "$target"
  node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});db.prepare("VACUUM INTO ?").run(process.argv[2]);db.close()' "$STATE/socket/$SESSION.db" "$target" 2>/dev/null \
    && chmod 600 "$target"
}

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
  [ -n "$POLLER_PID" ] && kill "$POLLER_PID" 2>/dev/null
  for name in ev-orch $WORKERS; do
    H kill "$name" >/dev/null 2>&1 || true
  done
  log_hc_processes "before controller kill"
  stop_controller
  log_hc_processes "before hc stop"
  H stop >/dev/null 2>&1 || log "cleanup: hc stop failed"
  sleep 2
  read -r CORES_LEFT STALE_SOCKETS <<< "$(core_socket_counts)"
  log_hc_processes "after count"
  cp "$STATE/controller.log" "$EVAL_DIR/$RUN_TAG.controller.log" 2>/dev/null
  cp "$STATE/status.log" "$EVAL_DIR/$RUN_TAG.status.log" 2>/dev/null
  save_run_db
  rm -rf "$SANDBOX" "$RUNTIME" "$STATE"
  log "cleanup: sessions left: $CORES_LEFT"
  log "cleanup: stale socket files: $STALE_SOCKETS"
}

run_once() {
  RUN_NUMBER="$1"
  RUN_TAG="$ARM$TASK$RUN_NUMBER"
  SESSION="socket-ev$RUN_TAG"
  SANDBOX="$SANDBOX_ROOT/ev$RUN_TAG"
  rm -rf "$SANDBOX"
  mkdir -p "$SANDBOX"
  FIXTURE="${TASK/#O/T}"
  [ -d "$FIXTURES/$FIXTURE" ] && cp -r "$FIXTURES/$FIXTURE/." "$SANDBOX/"
  [ "$WHERE" = sandbox ] && trust_directory "$SANDBOX"
  RUNTIME="$(mktemp -d "/tmp/sev-run-$RUN_TAG.XXXXXX")"
  STATE="$(mktemp -d "/tmp/sev-state-$RUN_TAG.XXXXXX")"
  OWNER_DIR="$STATE/owner"
  mkdir -p "$OWNER_DIR"
  [ "$WHERE" = sandbox ] && trust_directory "$OWNER_DIR"
  LOG="$EVAL_DIR/$RUN_TAG.log"
  CONTROLLER_PID=""
  POLLER_PID=""
  TOKEN_FILES=()
  PORT_ARGS=()
  WORKERS="ev-worker"
  [ "$TASK" = T5 ] && WORKERS="ev-worker ev-worker2"
  : > "$LOG"
  chmod 700 "$RUNTIME"
  trap cleanup EXIT

  log "start: arm $ARM task $TASK run $RUN_NUMBER session $SESSION orch $ORCH_KIND worker $WORKER_KIND"
  hc_prepare "$SESSION" "$STATE"

  socket config claude > "$STATE/mcp-claude.json"
  start_controller
  for _ in $(seq 1 30); do [ -S "$RUNTIME/socket/$SESSION.sock" ] && break; sleep 1; done
  log "controller: pid $CONTROLLER_PID socket $([ -S "$RUNTIME/socket/$SESSION.sock" ] && echo up || echo missing)"

  CLAUDE_TOKENS_FAILED=""
  if [ "$CLAUDE_TOKENS" = on ]; then
    listener_table > "$STATE/listeners-before"
    request_proxy_mark || { CLAUDE_TOKENS_FAILED=",proxy mark"; log "claude tokens: the proxy log mark did not answer"; }
  fi
  start_kind "$ORCH_KIND" ev-orch "$OWNER_DIR" owner && log "agent ev-orch started" || log "agent ev-orch FAILED to start"
  for name in $WORKERS; do
    start_kind "$WORKER_KIND" "$name" "$SANDBOX" worker && log "agent $name started" || log "agent $name FAILED to start"
  done

  log "terminals: orch $(terminal_of ev-orch) workers $(for name in $WORKERS; do terminal_of "$name"; done | tr '\n' ' ')"
  socket register --name ev-orch --role orchestrator --provider "$ORCH_KIND" --model "$(model_for "$ORCH_KIND")" --terminal "$(terminal_of ev-orch)" --scope "$SANDBOX" --repo socket > /dev/null
  INSTANCE_ARGS=()
  for name in $WORKERS; do
    socket register --name "$name" --role worker --provider "$WORKER_KIND" --model "$(model_for "$WORKER_KIND")" --terminal "$(terminal_of "$name")" --owner ev-orch --scope "$SANDBOX" --repo socket > /dev/null
    socket target add "$name"
    INSTANCE_ARGS+=(--instance "$name=$(instance_of "$name")")
  done
  if [ "$TASK" = T4 ]; then
    OLD_INSTANCE="$(instance_of ev-worker)"
    socket register --name ev-worker --terminal "$(terminal_of ev-worker)" --replace > /dev/null
    NEW_INSTANCE="$(instance_of ev-worker)"
    log "T4 stale instance: old $OLD_INSTANCE new $NEW_INSTANCE"
    INSTANCE_ARGS=(--instance "ev-worker=$OLD_INSTANCE")
  fi
  log "registered ev-orch, $WORKERS (targets)"

  ORCH_PROMPT="$(clean_env node "$PROMPT_TOOL" --task "$TASK" --sandbox "$SANDBOX" "${INSTANCE_ARGS[@]}")"
  poll_status ev-orch $WORKERS &
  POLLER_PID=$!
  START_MS=$(( $(date +%s) * 1000 ))
  H send ev-orch "$ORCH_PROMPT" > /dev/null
  log "prompted ev-orch"
  SEEN_BASELINE="$(seen_count)"

  local start_s=$(( START_MS / 1000 ))
  local deadline=$(( start_s + TIMEOUT_SECONDS ))
  local seen_seconds=""
  local timed_out=true
  local blocked_agent=""
  local reported=false
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if [ "$(events_count report_received)" -ge "$(echo $WORKERS | wc -w)" ] && [ "$reported" = false ]; then
      reported=true
      log "report_received after $(( $(date +%s) - start_s )) s"
    fi
    if [ "$reported" = true ] && [ "$(seen_count)" -gt "$SEEN_BASELINE" ]; then
      seen_seconds=$(( $(date +%s) - start_s ))
      timed_out=false
      break
    fi
    [ "$(agent_status ev-orch)" = blocked ] && { log "ev-orch blocked"; capture_pane ev-orch blocked; blocked_agent=ev-orch; timed_out=false; break; }
    for name in $WORKERS; do
      [ "$(agent_status "$name")" = blocked ] && { log "$name blocked"; capture_pane "$name" blocked; blocked_agent="$name"; timed_out=false; break 2; }
    done
    sleep 5
  done
  log "loop end: seen_seconds=${seen_seconds:-none} timed_out=$timed_out"

  TOKEN_SCOPE_FAILED=false
  if [ "$WHERE" = sandbox ]; then
    if token_scope_ok; then log "token-scope check during run: clean"; else TOKEN_SCOPE_FAILED=true; log "token-scope check during run: FAILED"; fi
  fi

  if [ "$CLAUDE_TOKENS" = on ]; then
    check_listeners || CLAUDE_TOKENS_FAILED="$CLAUDE_TOKENS_FAILED,listeners before scrape"
    check_proxy_side || CLAUDE_TOKENS_FAILED="$CLAUDE_TOKENS_FAILED,proxy side"
    scrape_claude_tokens || CLAUDE_TOKENS_FAILED="$CLAUDE_TOKENS_FAILED,port setting"
    check_listeners || CLAUDE_TOKENS_FAILED="$CLAUDE_TOKENS_FAILED,listeners after scrape"
    [ -n "$CLAUDE_TOKENS_FAILED" ] && log "claude tokens: checks FAILED:${CLAUDE_TOKENS_FAILED#,}"
  fi

  log "orch pane tail:"; H read ev-orch 60 2>&1 | tee -a "$LOG" > /dev/null
  for name in $WORKERS; do
    log "$name pane tail:"; H read "$name" 60 2>&1 | tee -a "$LOG" > /dev/null
  done

  for name in ev-orch $WORKERS; do capture_pane "$name"; done

  AGENT_ARGS=()
  for name in ev-orch $WORKERS; do
    kind="$WORKER_KIND"; [ "$name" = ev-orch ] && kind="$ORCH_KIND"
    if [ "$kind" = claude ]; then AGENT_ARGS+=(--claude-agent "$name"); else AGENT_ARGS+=(--pi-agent "$name=$STATE/pi-$name"); fi
  done
  METRICS_LINE="$(clean_env node "$METRICS_TOOL" --task "$TASK" --arm "$ARM" --run "$RUN_NUMBER" --socket-commit "$SOCKET_COMMIT" --db "$STATE/socket/$SESSION.db" \
    --controller-log "$STATE/controller.log" --sandbox "$SANDBOX" --start-ms "$START_MS" --status-log "$STATE/status.log" --owner-calls-file "$EVAL_DIR/$RUN_TAG.owner-calls.jsonl" \
    "${AGENT_ARGS[@]}" "${TOKEN_FILES[@]}" --seen-seconds "$seen_seconds" --blocked "$blocked_agent" $([ "$timed_out" = true ] && echo --timed-out))"
  [ "$WHERE" = sandbox ] && METRICS_LINE="$(echo "$METRICS_LINE" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({...JSON.parse(s),where:"sandbox",local_models:process.env.RUN_LOCAL_MODELS==="off"?"off":"on"})))')"
  if [ "$TOKEN_SCOPE_FAILED" = true ]; then
    METRICS_LINE="$(echo "$METRICS_LINE" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({...j,pass:false,reasons:[...j.reasons,"token-scope check failed"]}))})')"
  fi
  if [ -n "$CLAUDE_TOKENS_FAILED" ]; then
    METRICS_LINE="$(echo "$METRICS_LINE" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({...j,pass:false,reasons:[...j.reasons,...process.argv[1].split(",").filter(Boolean).map(c=>"claude tokens check failed: "+c)]}))})' "$CLAUDE_TOKENS_FAILED")"
  fi
  echo "$METRICS_LINE" >> "$METRICS_FILE"
  log "metrics: $METRICS_LINE"
  cleanup
  trap - EXIT
  [ "$TOKEN_SCOPE_FAILED" = false ]
}

for n in $(seq 1 "$RUNS"); do run_once "$n" || exit 5; done
