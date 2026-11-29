#!/usr/bin/env bash
set -eu

SESSION=socket-demo
MAIN=/opt/socket/src/interfaces/cli/main.ts
PI_HOME=/home/agent/pi-agent
. /opt/socket/sandbox/hc-env.sh
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_STATE_HOME" "$HOME/.claude" "$PI_HOME"
chmod 700 "$XDG_RUNTIME_DIR"

PROJECT_PATHS=()
for dir in /work/*/; do
  [ -d "$dir/.git" ] && PROJECT_PATHS+=("${dir%/}")
done

node -e '
const fs = require("node:fs");
const projects = Object.fromEntries(process.argv.slice(1).map((p) => [p, { hasTrustDialogAccepted: true }]));
fs.writeFileSync(process.env.HOME + "/.claude.json", JSON.stringify({ hasCompletedOnboarding: true, projects }));
fs.writeFileSync(process.env.HOME + "/.claude/settings.json", JSON.stringify({ skipDangerousModePermissionPrompt: true }));
' "${PROJECT_PATHS[@]}"

node -e '
const fs = require("node:fs");
const entries = (process.env.SANDBOX_PI_MODELS || "").split(",").filter((entry) => entry !== "");
const models = entries.map((entry) => {
  const separator = entry.lastIndexOf("=");
  const id = separator < 0 ? entry : entry.slice(0, separator);
  const window = separator < 0 ? "" : entry.slice(separator + 1);
  if (separator < 1 || !/^[1-9][0-9]*$/.test(window)) {
    console.error("SANDBOX_PI_MODELS: model " + (id || entry) + " needs a positive integer context window");
    process.exit(1);
  }
  return { id, contextWindow: Number(window) };
});
const config = { providers: { llm: { baseUrl: `http://localhost:${process.env.LLM_PORT}/v1`, api: "openai-completions", apiKey: "none", models } } };
fs.writeFileSync(process.env.HOME + "/pi-agent/models.json", JSON.stringify(config));
'

socat "TCP-LISTEN:$LLM_PORT,fork,bind=127.0.0.1,reuseaddr" "TCP:sb-proxy:$LLM_PORT" &

hc_prepare "$SESSION" /tmp

node "$MAIN" controller --session "$SESSION" >> /logs/controller.log 2>&1 &
for _ in $(seq 1 30); do
  [ -S "$XDG_RUNTIME_DIR/socket/$SESSION.sock" ] && break
  sleep 1
done

touch "$XDG_RUNTIME_DIR/ready"
wait
