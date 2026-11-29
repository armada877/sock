const part = (...pieces: string[]): string => pieces.join("");

export const BYPASS_FLAG = part("--danger", "ously-skip-permissions");
export const GUARD_EXIT_CODE = 4;
const CONTAINER_FILE = "/run/.containerenv";
const AGENT_HOME = "/home/agent";
const TOKEN_WORDS = ["CLAUDE_TOKENS", "telemetry_env_args"];

export type GuardReading = { problems: string[]; setupCondition: string | null; evalCondition: string | null };

type Block = { text: string; first: number; last: number };

const isBlank = (line: string): boolean => line.trim() === "";
const isComment = (line: string): boolean => line.trim().startsWith("#");
const hasSubstitution = (line: string): boolean => line.includes("$(") || line.includes("`");
const IF_START = /^\s*if\s/;
const ONE_LINE_IF = /^\s*if\s.*\bfi\s*$/;
const FI_LINE = /^\s*fi\s*$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|[^\s;"'`$()|&<>]*)$/;
const ECHO_ERROR = /^echo\s+"[^"`$]*"\s*>&2$/;
const EXIT_LINE = /^exit\s+[0-9]+$/;

export function splitOutsideQuotes(line: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const character of line) {
    if (character === '"') quoted = !quoted;
    if (character === ";" && !quoted) {
      parts.push(current.trim());
      current = "";
    } else current += character;
  }
  parts.push(current.trim());
  return parts.filter((entry) => entry !== "");
}

export function findIfBlock(lines: string[], from: number, mustHold: string): Block | null {
  for (let index = from; index < lines.length; index += 1) {
    if (!IF_START.test(lines[index] as string)) continue;
    let depth = 0;
    for (let end = index; end < lines.length; end += 1) {
      const line = lines[end] as string;
      if (IF_START.test(line) && !ONE_LINE_IF.test(line)) depth += 1;
      if (FI_LINE.test(line)) depth -= 1;
      if (depth === 0) {
        const text = lines.slice(index, end + 1).join("\n");
        if (text.includes(mustHold)) return { text, first: index, last: end };
        index = end;
        break;
      }
    }
  }
  return null;
}

export function guardShapeProblems(block: Block, label: string): string[] {
  const lines = block.text.split("\n");
  const problems: string[] = [];
  const head = lines[0] as string;
  if (hasSubstitution(block.text)) problems.push(`${label}: the guard holds a command substitution.`);
  if (!/;\s*then\s*$/.test(head)) problems.push(`${label}: the guard line does not end with "; then".`);
  if (!head.includes(CONTAINER_FILE)) problems.push(`${label}: the guard does not name ${CONTAINER_FILE}.`);
  if (!head.includes(AGENT_HOME)) problems.push(`${label}: the guard does not name ${AGENT_HOME}.`);
  const body = lines.slice(1, -1).map((line) => line.trim());
  if (body.length !== 2 || !ECHO_ERROR.test(body[0] ?? "") || body[1] !== `exit ${GUARD_EXIT_CODE}`) {
    problems.push(`${label}: the guard body is not one echo to stderr and exit ${GUARD_EXIT_CODE}.`);
  }
  return problems;
}

export function readSetupGuard(text: string): { problems: string[]; condition: string | null } {
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length && (isBlank(lines[index] as string) || isComment(lines[index] as string))) index += 1;
  if ((lines[index] ?? "").trim() !== "set -eu") return { problems: ["setup: the first command is not set -eu."], condition: null };
  index += 1;
  while (index < lines.length && (isBlank(lines[index] as string) || isComment(lines[index] as string))) index += 1;
  if (!IF_START.test(lines[index] ?? "")) return { problems: ["setup: the first command after set -eu is not the guard if."], condition: null };
  const block = findIfBlock(lines, index, CONTAINER_FILE);
  if (block === null || block.first !== index) return { problems: ["setup: the guard if is not the first command after set -eu."], condition: null };
  const problems = guardShapeProblems(block, "setup");
  return { problems, condition: problems.length === 0 ? block.text : null };
}

function earlyLineProblem(line: string): string | null {
  if (isBlank(line) || isComment(line)) return null;
  const trimmed = line.trim();
  if (hasSubstitution(trimmed)) return "a command substitution";
  if (trimmed === "set -u" || trimmed === "set -eu" || trimmed === "esac") return null;
  if (/^case\s+"[^"`$]*(\$\{[^}`$]*\})?[^"`$]*"\s+in$/.test(trimmed) || /^case\s+"\$[A-Za-z_]+"\s+in$/.test(trimmed)) return null;
  if (ASSIGNMENT.test(trimmed)) return null;
  const branch = /^([^\s)][^)]*)\)\s+(.*?)\s*;;$/.exec(trimmed);
  if (branch === null) return "an unknown line";
  for (const statement of splitOutsideQuotes(branch[2] as string)) {
    if (!ASSIGNMENT.test(statement) && !ECHO_ERROR.test(statement) && !EXIT_LINE.test(statement)) return "an unknown statement in a case branch";
  }
  return null;
}

function sandboxVariable(guardText: string): string | null {
  return /"\$([A-Za-z_]+)"\s*=\s*sandbox/.exec(guardText)?.[1] ?? null;
}

function stackAt(lines: string[], target: number): string[] | null {
  const stack: string[] = [];
  for (let index = 0; index < target; index += 1) {
    const line = lines[index] as string;
    if (ONE_LINE_IF.test(line)) continue;
    if (IF_START.test(line)) stack.push(line);
    else if (FI_LINE.test(line)) stack.pop();
    else if (/^\s*(else|elif)\b/.test(line)) stack.push(`${stack.pop() ?? ""} @ELSE`);
  }
  return stack;
}

export function readEvalGuard(text: string): { problems: string[]; condition: string | null } {
  const lines = text.split("\n");
  const problems: string[] = [];
  const block = findIfBlock(lines, 0, CONTAINER_FILE);
  if (block === null) return { problems: ["eval: no guard if names the container file."], condition: null };
  problems.push(...guardShapeProblems(block, "eval"));
  const variable = sandboxVariable(block.text);
  if (variable === null) problems.push("eval: the guard does not test the sandbox mode.");
  lines.slice(0, block.first).forEach((line, index) => {
    const problem = index === 0 && line.startsWith("#!") ? null : earlyLineProblem(line);
    if (problem !== null) problems.push(`eval: line ${index + 1} before the guard is ${problem}.`);
  });
  lines.forEach((line, index) => {
    const isBypass = line.includes(BYPASS_FLAG);
    const isToken = TOKEN_WORDS.some((word) => line.includes(word));
    if ((isBypass || isToken) && index <= block.last) problems.push(`eval: line ${index + 1} is before the end of the guard.`);
    if (!isBypass) return;
    const stack = stackAt(lines, index) ?? [];
    const inSandbox = variable !== null && stack.some((entry) => entry.includes(`"$${variable}" = sandbox`) && !entry.includes("@ELSE"));
    if (!inSandbox) problems.push(`eval: line ${index + 1} has the bypass outside the sandbox branch.`);
  });
  if ((stackAt(lines, lines.length) ?? []).length !== 0) problems.push("eval: the if and fi lines are not balanced.");
  const tokenGuard = findIfBlock(lines, block.last + 1, "CLAUDE_TOKENS");
  const firstTelemetryFunction = lines.findIndex((line) => /^telemetry_env_args\(\)/.test(line));
  if (tokenGuard === null || !tokenGuard.text.includes(CONTAINER_FILE) || !/\bexit\b/.test(tokenGuard.text) || (firstTelemetryFunction >= 0 && tokenGuard.first > firstTelemetryFunction)) {
    problems.push("eval: the token settings have no guard before their use.");
  }
  return { problems, condition: problems.length === 0 ? block.text : null };
}

export function readGuards(setupText: string, evalText: string): GuardReading {
  const setup = readSetupGuard(setupText);
  const evaluation = readEvalGuard(evalText);
  return { problems: [...setup.problems, ...evaluation.problems], setupCondition: setup.condition, evalCondition: evaluation.condition };
}

export const guardRunArgv = (condition: string): string[] => ["bash", "-c", condition];

export function guardRunEnv(home: string, condition: string): Record<string, string> {
  const variable = sandboxVariable(condition);
  return variable === null ? { HOME: home } : { HOME: home, [variable]: "sandbox" };
}
