#!/usr/bin/env bash
set -eu

if [ ! -e /run/.containerenv ] || [ "$HOME" != /home/agent ]; then
  echo "sandbox/setup.sh needs the sandbox container: /run/.containerenv and HOME=/home/agent" >&2
  exit 4
fi

SESSION=socket-demo
MAIN=/opt/socket/src/interfaces/cli/main.ts
PI_MODEL="${SANDBOX_PI_MODEL:-qwen3.6:35b-a3b-coding}"
OWNER_MODEL="${SANDBOX_OWNER_MODEL:-opus}"
WORKER_MODEL="${SANDBOX_WORKER_MODEL:-sonnet}"
STATE="${XDG_STATE_HOME:-/home/agent/state}/setup"
TOOL=/opt/socket/sandbox/hc-tool.mjs
. /opt/socket/sandbox/hc-env.sh
OWNER_DISALLOWED_TOOLS="Edit,Write,MultiEdit,NotebookEdit,Bash"
OWNER_ROLE_CARD=/opt/socket/templates/roles/orchestrator.txt
PROJECTS=()
for dir in /work/*/; do
  [ -d "$dir/.git" ] && PROJECTS+=("$(basename "$dir")")
done

local_models_off() { [ "${RUN_LOCAL_MODELS:-}" = off ]; }

H() { node "$TOOL" "$@"; }
socket() { node "$MAIN" "$@" --session "$SESSION"; }
log() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }

trust_directory() {
  node -e 'const fs=require("node:fs");const path=process.env.HOME+"/.claude.json";const config=JSON.parse(fs.readFileSync(path,"utf8"));config.projects={...config.projects,[process.argv[1]]:{hasTrustDialogAccepted:true}};fs.writeFileSync(path,JSON.stringify(config))' "$1"
}

terminal_of() { cat "$STATE/terminal-$1"; }

start_claude() {
  local name="$1" cwd="$2" model="$3" role="${4:-worker}"
  local role_args=()
  if [ "$role" = owner ]; then
    role_args=(--disallowedTools "$OWNER_DISALLOWED_TOOLS" --append-system-prompt-file "$OWNER_ROLE_CARD")
  fi
  H run "$name" --cwd "$cwd" -- env -u CLAUDE_CODE_CHILD_SESSION claude --model "$model" \
    --mcp-config "$XDG_RUNTIME_DIR/mcp-claude.json" --strict-mcp-config \
    --dangerously-skip-permissions "${role_args[@]}" > "$STATE/terminal-$name"
  H wait "$name" 120
}

start_pi() {
  local name="$1" cwd="$2"
  local agent_dir
  agent_dir="$(mktemp -d /home/agent/pi-agent-XXXXXX)"
  cp /home/agent/pi-agent/models.json "$agent_dir/models.json"
  socket config pi > "$agent_dir/mcp.json"
  H run "$name" --cwd "$cwd" --env "PI_CODING_AGENT_DIR=$agent_dir" -- env -u CLAUDE_CODE_CHILD_SESSION pi --model "llm/$PI_MODEL" > "$STATE/terminal-$name"
  H wait "$name" 120
}

register_agent() {
  local name="$1" role="$2" provider="$3" model="$4" owner="$5" project="$6"
  local args=(register --name "$name" --role "$role" --terminal "$(terminal_of "$name")" --provider "$provider" --model "$model" --scope "/work/$project" --repo "$project")
  [ -n "$owner" ] && args+=(--owner "$owner")
  socket "${args[@]}" > /dev/null
}

setup_project() {
  local project="$1"
  mkdir -p "/work/owners/$project"
  trust_directory "/work/owners/$project"
  start_claude "orch-$project" "/work/owners/$project" "$OWNER_MODEL" owner && log "started orch-$project"
  start_claude "worker-$project" "/work/$project" "$WORKER_MODEL" && log "started worker-$project"
  if local_models_off; then
    log "local-$project not started: local models off"
    log "$project terminals: orch $(terminal_of "orch-$project") worker $(terminal_of "worker-$project")"
  else
    start_pi "local-$project" "/work/$project" && log "started local-$project"
    log "$project terminals: orch $(terminal_of "orch-$project") worker $(terminal_of "worker-$project") local $(terminal_of "local-$project")"
  fi
  register_agent "orch-$project" orchestrator claude "$OWNER_MODEL" "" "$project"
  register_agent "worker-$project" worker claude "$WORKER_MODEL" "orch-$project" "$project"
  local_models_off || register_agent "local-$project" worker pi "$PI_MODEL" "orch-$project" "$project"
  socket target add "worker-$project"
  local_models_off || socket target add "local-$project"
  log "registered agents of $project"
}

hc_prepare "$SESSION" /tmp
mkdir -p "$STATE"
socket config claude > "$XDG_RUNTIME_DIR/mcp-claude.json"
for project in "${PROJECTS[@]}"; do
  setup_project "$project"
done
log "setup done"
