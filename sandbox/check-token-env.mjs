import fs from "node:fs";

const TOKEN_VARIABLE = "CLAUDE_CODE_OAUTH_TOKEN";
const SECRET_FILE = "/run/secrets/socket-sandbox-claude";

const WRAPPER_PATH = "/usr/local/bin/claude-sandbox";
const WRAPPER_LINK = "/opt/sandbox-bin/claude";
const LOCKED_CLAUDE = "/opt/agent-tools/node_modules/.bin/claude";
const HC_NAMES = new Set(["hc", "herdr-core"]);
const INTERPRETERS = new Set(["node", "sh", "bash"]);

function realPathOrSame(path) {
  try {
    return fs.realpathSync(path);
  } catch {
    return path;
  }
}

function claudePaths() {
  return new Set([WRAPPER_PATH, WRAPPER_LINK, LOCKED_CLAUDE, realPathOrSame(LOCKED_CLAUDE)]);
}

export function isClaudeCommand(commandLine, paths = claudePaths()) {
  const [first, second] = commandLine.split(" ");
  if (paths.has(first)) return true;
  return INTERPRETERS.has(first.split("/").pop()) && paths.has(second);
}

export function isHcCommand(commandLine) {
  return HC_NAMES.has(commandLine.split(" ")[0].split("/").pop());
}

export function underClaude(processes, pid) {
  const seen = new Set();
  for (let current = processes.get(pid); current && !seen.has(current.pid); current = processes.get(current.parent)) {
    seen.add(current.pid);
    if (isHcCommand(current.commandLine)) return false;
    if (isClaudeCommand(current.commandLine)) return true;
  }
  return false;
}

export function verdicts(processes, token) {
  return [...processes.values()].map((entry) => ({
    pid: entry.pid,
    name: entry.commandLine.split(" ")[0].split("/").pop(),
    claude: underClaude(processes, entry.pid),
    holdsToken: entry.environment.includes(`${TOKEN_VARIABLE}=${token}`),
  }));
}

export function failures(results) {
  return results.filter((result) => result.holdsToken && !result.claude);
}

function readProcesses() {
  const processes = new Map();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const pid = Number(name);
      const commandLine = fs.readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0").join(" ").trim();
      const environment = fs.readFileSync(`/proc/${name}/environ`, "utf8").split("\0").join("\n");
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (commandLine !== "") processes.set(pid, { pid, parent, commandLine, environment });
    } catch {
      continue;
    }
  }
  return processes;
}

if (import.meta.main) {
  const token = fs.readFileSync(SECRET_FILE, "utf8").trim();
  const results = verdicts(readProcesses(), token);
  for (const result of results) console.log(`${result.name} ${result.claude ? "claude" : "other"} ${result.holdsToken ? "present" : "absent"}`);
  const bad = failures(results);
  const claudeHolders = results.filter((result) => result.holdsToken && result.claude).length;
  console.log(`token outside Claude: ${bad.length}`);
  console.log(`token under Claude: ${claudeHolders}`);
  const missing = process.argv.includes("--require-claude") && claudeHolders === 0;
  process.exit(bad.length === 0 && !missing ? 0 : 1);
}
