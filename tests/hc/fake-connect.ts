import { appendFileSync, readFileSync } from "node:fs";
import { makeFakeCore } from "./fake-core.ts";

type Scenario = {
  core?: { id?: string; name?: string };
  machines?: Array<Record<string, unknown>>;
  terminals?: Array<Record<string, unknown>>;
  fail?: Record<string, string>;
  log?: string;
  reports?: Array<{ terminal: string; status: { state: string; kind?: string | null }; after_ms: number }>;
};

const scenarioPath = process.argv[2];
if (scenarioPath === undefined) {
  process.stderr.write("usage: fake-connect.ts <scenario.json>\n");
  process.exit(2);
}

const scenario = JSON.parse(readFileSync(scenarioPath, "utf8")) as Scenario;
const core = makeFakeCore({ ...scenario.core, machines: scenario.machines });
for (const terminal of scenario.terminals ?? []) core.addTerminal(terminal);

for (const [method, kind] of Object.entries(scenario.fail ?? {})) core.failNext(method, kind);
for (const report of scenario.reports ?? []) setTimeout(() => core.report(report.terminal, report.status), report.after_ms).unref();
const logPath = scenario.log;
if (logPath !== undefined) process.stdin.on("data", (chunk) => appendFileSync(logPath, chunk));

const transport = core.connect();
process.stdin.pipe(transport.output);
transport.input.pipe(process.stdout);
process.stdin.on("end", () => process.exit(0));
