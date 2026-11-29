#!/usr/bin/env bash
set -eu

if [ ! -e /run/.containerenv ] || [ "$HOME" != /home/agent ]; then
  echo "host-first-run-rehearsal.sh needs the sandbox container: /run/.containerenv and HOME=/home/agent" >&2
  exit 2
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/host-first-run.ts"
LOGS=/logs/host-first-run
BASE=/tmp/hfr
SUMMARY_DIR="$HOME/.local/state/herdr-orchestrator/socket/host-first-run"
PARENT_A="$HOME/Work"
PARENT_B="$HOME/Work2"
GO="rehearsal-$(date -u +%Y%m%dT%H%M%SZ)"
CORE_VERSION="${HOST_FIRST_RUN_CORE_VERSION:?set HOST_FIRST_RUN_CORE_VERSION to the version of the core}"
CASE_A_WAIT=420
CASE_B_WAIT=2700

unset HC_SOCKET
export HC_SESSION=hfr-rehearsal
export XDG_RUNTIME_DIR="$BASE/run"
export XDG_STATE_HOME="$BASE/state"
export XDG_CONFIG_HOME="$BASE/config"
export SANDBOX_NO_LOCAL_MODELS=1

log() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }

parse_address() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(typeof j.address!=="string")process.exit(1);console.log(j.address)})'
}

hfr_names() {
  hc ls --all --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const rows=Array.isArray(j)?j:j.terminals;console.log(rows.filter(r=>String(r.name||"").startsWith("hfr-")).map(r=>r.name).join(","))})'
}

prepare_session() {
  mkdir -p -m 700 "$XDG_RUNTIME_DIR" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$LOGS"
  local socket="$XDG_RUNTIME_DIR/herdr-core/$HC_SESSION.sock"
  if [ ! -S "$socket" ]; then
    nohup hc server start > "$LOGS/core-start.log" 2>&1 &
    for _ in $(seq 1 30); do
      [ -S "$socket" ] && break
      sleep 1
    done
  fi
  [ -S "$socket" ] || { echo "the rehearsal core did not start: $socket" >&2; exit 1; }
}

allow_work2() {
  node -e '
const fs = require("node:fs");
const folder = process.argv[1];
const claudeJson = process.env.HOME + "/.claude.json";
const config = JSON.parse(fs.readFileSync(claudeJson, "utf8"));
config.projects = { ...config.projects, [folder]: { hasTrustDialogAccepted: true } };
fs.writeFileSync(claudeJson, JSON.stringify(config));
const settingsPath = process.env.HOME + "/.claude/settings.json";
const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : {};
const rule = "Write(/" + folder + "/**)";
const allow = new Set([...(settings.permissions?.allow ?? []), rule]);
fs.writeFileSync(settingsPath, JSON.stringify({ ...settings, permissions: { ...settings.permissions, allow: [...allow] } }));
' "$1"
}

start_run() {
  local parent="$1" out="$2" status="$3"
  rm -f "$out" "$status"
  hc run --bg --json --name rehearsal-own --no-notify --cwd "$HOME" -- env \
    HC_SESSION="$HC_SESSION" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" XDG_STATE_HOME="$XDG_STATE_HOME" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" \
    HOST_FIRST_RUN_REHEARSAL=1 HOST_FIRST_RUN_GO="$GO" HOST_FIRST_RUN_CORE_VERSION="$CORE_VERSION" HOST_FIRST_RUN_PARENT="$parent" \
    bash -c 'node "$1" --run > "$2" 2>&1; echo $? > "$3"' rehearsal "$SCRIPT" "$out" "$status" | parse_address
}

publish_target_command() {
  local out="$1"
  local line
  line="$(grep -A1 'type this command' "$out" | tail -n 1)"
  if [ -n "$line" ] && [ ! -s "$LOGS/target-command.txt" ]; then
    printf '%s\n' "$line" > "$LOGS/target-command.txt"
    log "the target command is in $LOGS/target-command.txt"
  fi
}

wait_for_finish() {
  local out="$1" status="$2" seconds="$3" waited=0
  while [ ! -s "$status" ] && [ "$waited" -lt "$seconds" ]; do
    [ -f "$out" ] && publish_target_command "$out"
    sleep 2
    waited=$((waited + 2))
  done
  [ -s "$status" ]
}

copy_results() {
  local label="$1" out="$2" status="$3"
  cp "$out" "$LOGS/$label-output.txt" 2> /dev/null || true
  cp "$status" "$LOGS/$label-exit-code.txt" 2> /dev/null || true
  cp "$SUMMARY_DIR/summary.md" "$LOGS/$label-summary.md" 2> /dev/null || true
  cp "$SUMMARY_DIR/commands.log" "$LOGS/$label-commands.log" 2> /dev/null || true
}

leftovers() {
  local parent="$1" found=""
  [ -e "$parent/hfr-empty" ] && found="$found test-folder"
  [ -e "$XDG_STATE_HOME/socket" ] && found="$found socket-state-folder"
  [ -e "$XDG_RUNTIME_DIR/socket" ] && found="$found socket-runtime-folder"
  [ -e "$SUMMARY_DIR/run" ] && found="$found run-folder"
  local names
  names="$(hfr_names)"
  [ -n "$names" ] && found="$found terminals:$names"
  printf '%s' "${found# }"
}

test_terminal_names() {
  hc ls --all --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const rows=Array.isArray(j)?j:j.terminals;console.log(rows.map(r=>String(r.name||"")).filter(n=>n==="rehearsal-own"||n.startsWith("hfr-")).join(" "))})'
}

remove_terminal() {
  hc kill "$1" > /dev/null 2>&1 || true
  sleep 2
  hc rm "$1" > /dev/null 2>&1 || true
}

clean_test_terminals() {
  local name
  for name in $(test_terminal_names); do
    remove_terminal "$name"
  done
}

reset_between_cases() {
  local parent="$1"
  clean_test_terminals
  rm -rf "$XDG_STATE_HOME/socket" "$XDG_RUNTIME_DIR/socket" "$SUMMARY_DIR/run" "$parent/hfr-empty"
}

run_case() {
  local label="$1" parent="$2" seconds="$3"
  local out="$LOGS/$label-live-output.txt" status="$LOGS/$label-live-exit-code.txt"
  rm -f "$LOGS/target-command.txt"
  reset_between_cases "$parent"
  mkdir -p "$parent"
  start_run "$parent" "$out" "$status" > /dev/null
  if ! wait_for_finish "$out" "$status" "$seconds"; then
    copy_results "$label" "$out" "$status"
    if [ -s "$LOGS/target-command.txt" ]; then
      log "case $label: the run waits at the target step"
    else
      log "case $label: the run did not end in $seconds seconds; the test terminals are removed"
      reset_between_cases "$parent"
    fi
    return 1
  fi
  copy_results "$label" "$out" "$status"
  CASE_CODE="$(cat "$status")"
  CASE_LEFT="$(leftovers "$parent")"
  reset_between_cases "$parent"
  CASE_STOP="$(grep -m1 '^STOP:' "$out" || true)"
  return 0
}

prepare_session
log "core ready for session $HC_SESSION; commit value $GO"

CASE_A_TARGET=0
if run_case case-a "$PARENT_A" "$CASE_A_WAIT"; then
  if [ -s "$LOGS/target-command.txt" ]; then
    CASE_A_TARGET=1
  fi
  log "case A (no trust): exit code $CASE_CODE; ${CASE_STOP:-no STOP line}; leftovers: ${CASE_LEFT:-none}"
else
  log "case A (no trust): the run is still waiting. If the target command is in $LOGS/target-command.txt, no trust prompt showed: type it, and treat this run as case B."
  if [ -s "$LOGS/target-command.txt" ]; then
    CASE_A_TARGET=1
    if wait_for_finish "$LOGS/case-a-live-output.txt" "$LOGS/case-a-live-exit-code.txt" "$CASE_B_WAIT"; then
      copy_results case-a "$LOGS/case-a-live-output.txt" "$LOGS/case-a-live-exit-code.txt"
      log "case A ran as case B (no prompt showed): exit code $(cat "$LOGS/case-a-live-exit-code.txt"); leftovers: $(leftovers "$PARENT_A" || true)"
      reset_between_cases "$PARENT_A"
      exit 0
    fi
  fi
  exit 1
fi

if [ "$CASE_A_TARGET" = 1 ]; then
  log "case B skipped: case A ran to the target step because no trust prompt showed"
  exit 0
fi

allow_work2 "$PARENT_B/hfr-empty"
log "case B: trust and Write permission set for $PARENT_B/hfr-empty in the container files"
if run_case case-b "$PARENT_B" "$CASE_B_WAIT"; then
  log "case B (full run): exit code $CASE_CODE; ${CASE_STOP:-no STOP line}; leftovers: ${CASE_LEFT:-none}"
else
  log "case B (full run): the run did not end in time"
  exit 1
fi
