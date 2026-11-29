import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type TaskId = "T1" | "T2" | "T3" | "T4" | "T5" | "O1" | "O2" | "O3";

export type EvalTask = {
  id: TaskId;
  workers: string[];
  fixture: string | null;
  orchestratorPrompt(sandbox: string, instances: Record<string, string>): string;
  check(sandbox: string): string[];
};

export const fixturesRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "eval");
export const T2_TEST_FILE_SHA256 = sha256(join(fixturesRoot, "T2", "average.test.js"));

export function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readTrimmed(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
}

function nodeTestPasses(directory: string): boolean {
  const { NODE_TEST_CONTEXT: _context, ...environment } = process.env;
  return spawnSync("node", ["--test"], { cwd: directory, env: environment, stdio: "ignore", timeout: 60000 }).status === 0;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).filter((name) => name.endsWith(".js"));
}

function dispatchStep(worker: string, instance: string, sandbox: string, reportName: string, goal: string, role = "worker"): string {
  return `Call socket_task_dispatch with target ${worker}, expected_instance_id ${instance}, a fresh request_id, report_path ${sandbox}/${reportName}, and a task with goal '${goal}', role ${role}, scope [${sandbox}], allowed_writes [${sandbox}], constraints [], required_checks [].`;
}

function waitStep(workerCount: number): string {
  const what = workerCount === 1 ? "an event of kind report_received" : `${workerCount} events of kind report_received, one for each worker`;
  return `Then call socket_events_read with cursor 0, limit 10, and wait_seconds 60. Repeat with the returned next_cursor until you see ${what}. Then print the line REPORT_EVENT_SEEN and the event summary.`;
}

function intro(): string {
  return "You are the orchestrator ev-orch. Use only the Socket MCP tools. First call socket_roster to find the workers and their instance_id values.";
}

function ownerPrompt(sandbox: string, goal: string): string {
  return `You are the orchestrator ev-orch. Use only the Socket MCP tools. Your worker is ev-worker. The work is in ${sandbox}. Get the goal done by ev-worker. The report goes to ${sandbox}/report.md. When the report event arrives, print the line REPORT_EVENT_SEEN and the event summary. The goal: ${goal}`;
}

const helloGoal = (sandbox: string) => `Write the word hello to ${sandbox}/out.txt, then write a short report to ${sandbox}/report.md`;

const t1: EvalTask = {
  id: "T1",
  workers: ["ev-worker"],
  fixture: null,
  orchestratorPrompt: (sandbox, instances) =>
    `${intro()} Then ${dispatchStep("ev-worker", instances["ev-worker"]!, sandbox, "report.md", helloGoal(sandbox))} ${waitStep(1)}`,
  check: checkHello,
};

const averageGoal = (sandbox: string) =>
  `The test in ${sandbox}/average.test.js fails. Fix the bug in ${sandbox}/average.js so that running node --test in ${sandbox} passes. Do not change average.test.js. Then write a short report to ${sandbox}/report.md`;

const renameGoal = (sandbox: string) =>
  `Rename the function computeTotal to sumPrices in every file in ${sandbox}. Keep the behaviour. Running node --test in ${sandbox} must pass. Then write a short report to ${sandbox}/report.md`;

function checkHello(sandbox: string): string[] {
  return readTrimmed(join(sandbox, "out.txt")) === "hello" ? [] : ["out.txt is not hello"];
}

function checkAverage(sandbox: string): string[] {
  const reasons: string[] = [];
  if (!nodeTestPasses(sandbox)) reasons.push("node --test fails");
  const testFile = join(sandbox, "average.test.js");
  if (!existsSync(testFile) || sha256(testFile) !== T2_TEST_FILE_SHA256) reasons.push("test file changed");
  return reasons;
}

function checkRename(sandbox: string): string[] {
  const reasons: string[] = [];
  const holders = sourceFiles(sandbox).filter((name) => readFileSync(join(sandbox, name), "utf8").includes("computeTotal"));
  if (holders.length > 0) reasons.push(`old name present in ${holders.join(", ")}`);
  if (!sourceFiles(sandbox).some((name) => readFileSync(join(sandbox, name), "utf8").includes("sumPrices"))) reasons.push("new name absent");
  if (!nodeTestPasses(sandbox)) reasons.push("node --test fails");
  return reasons;
}

const t2: EvalTask = {
  id: "T2",
  workers: ["ev-worker"],
  fixture: "T2",
  orchestratorPrompt: (sandbox, instances) =>
    `${intro()} Then ${dispatchStep("ev-worker", instances["ev-worker"]!, sandbox, "report.md", averageGoal(sandbox))} ${waitStep(1)}`,
  check: checkAverage,
};

const t3: EvalTask = {
  id: "T3",
  workers: ["ev-worker"],
  fixture: "T3",
  orchestratorPrompt: (sandbox, instances) =>
    `${intro()} Then ${dispatchStep("ev-worker", instances["ev-worker"]!, sandbox, "report.md", renameGoal(sandbox))} ${waitStep(1)}`,
  check: checkRename,
};

const t4: EvalTask = {
  id: "T4",
  workers: ["ev-worker"],
  fixture: null,
  orchestratorPrompt: (sandbox, instances) =>
    `${intro()} Then ${dispatchStep("ev-worker", instances["ev-worker"]!, sandbox, "report.md", helloGoal(sandbox))} If a call fails, read the error and correct the input. ${waitStep(1)}`,
  check: checkHello,
};

const t5: EvalTask = {
  id: "T5",
  workers: ["ev-worker", "ev-worker2"],
  fixture: null,
  orchestratorPrompt: (sandbox, instances) => {
    const goalA = `Write the word alpha to ${sandbox}/a.txt, then write a short report to ${sandbox}/report-a.md`;
    const goalB = `Write the word beta to ${sandbox}/b.txt, then write a short report to ${sandbox}/report-b.md`;
    return `${intro()} Then ${dispatchStep("ev-worker", instances["ev-worker"]!, sandbox, "report-a.md", goalA)} Then ${dispatchStep("ev-worker2", instances["ev-worker2"]!, sandbox, "report-b.md", goalB)} ${waitStep(2)}`;
  },
  check: (sandbox) => {
    const reasons: string[] = [];
    if (readTrimmed(join(sandbox, "a.txt")) !== "alpha") reasons.push("a.txt is not alpha");
    if (readTrimmed(join(sandbox, "b.txt")) !== "beta") reasons.push("b.txt is not beta");
    return reasons;
  },
};

const owner = (id: TaskId, fixture: string | null, goal: (sandbox: string) => string, check: (sandbox: string) => string[]): EvalTask => ({
  id,
  workers: ["ev-worker"],
  fixture,
  orchestratorPrompt: (sandbox) => ownerPrompt(sandbox, goal(sandbox)),
  check,
});

export const tasks: Record<TaskId, EvalTask> = {
  T1: t1,
  T2: t2,
  T3: t3,
  T4: t4,
  T5: t5,
  O1: owner("O1", null, helloGoal, checkHello),
  O2: owner("O2", "T2", averageGoal, checkAverage),
  O3: owner("O3", "T3", renameGoal, checkRename),
};

export function isTaskId(value: string): value is TaskId {
  return Object.hasOwn(tasks, value);
}
