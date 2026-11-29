import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { sumTokenUse, type TokenUse } from "./eval-measures.ts";

export const TOKEN_METRIC = /^[A-Za-z_:][A-Za-z0-9_:]*token_usage[A-Za-z0-9_:]*$/;
const SAMPLE = /^([A-Za-z_:][A-Za-z0-9_:]*)\{(.*)\}\s+([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?:\s+[0-9]+)?$/;
const LABEL = /([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
const KNOWN_TYPES = new Set(["input", "output", "cacheRead", "cacheCreation"]);
const MODEL = /^[A-Za-z0-9._:\-]{1,64}$/;

export type TokenLine = { type: string; model: string; value: number };

export function filterTokenMetrics(text: string): TokenLine[] {
  const lines: TokenLine[] = [];
  for (const raw of text.split("\n")) {
    const sample = SAMPLE.exec(raw.trim());
    if (sample === null || !TOKEN_METRIC.test(sample[1]!)) continue;
    const labels = new Map<string, string>();
    for (const match of sample[2]!.matchAll(LABEL)) labels.set(match[1]!, match[2]!);
    const type = labels.get("type") ?? "";
    const model = labels.get("model") ?? "";
    if (!KNOWN_TYPES.has(type) || !MODEL.test(model)) continue;
    lines.push({ type, model, value: Number(sample[3]) });
  }
  return lines;
}

export function formatTokenLines(lines: TokenLine[]): string {
  return lines.map((line) => `type=${line.type} model=${line.model} value=${line.value}`).join("\n") + (lines.length > 0 ? "\n" : "");
}

const FILTERED_LINE = /^type=(input|output|cacheRead|cacheCreation) model=([A-Za-z0-9._:\-]{1,64}) value=([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)$/;

export function parseFilteredLines(text: string): TokenLine[] {
  const lines: TokenLine[] = [];
  for (const raw of text.split("\n")) {
    const match = FILTERED_LINE.exec(raw);
    if (match !== null) lines.push({ type: match[1]!, model: match[2]!, value: Number(match[3]) });
  }
  return lines;
}

export function claudeTokenUse(lines: TokenLine[]): TokenUse {
  const parts: TokenUse[] = lines.map((line) => ({
    input: line.type === "input" ? line.value : 0,
    output: line.type === "output" ? line.value : 0,
    cache_read: line.type === "cacheRead" ? line.value : 0,
    cache_write: line.type === "cacheCreation" ? line.value : 0,
  }));
  return sumTokenUse(parts);
}

export type Listener = { address: string; port: number };

const LOOPBACK_V4 = "0100007F";

export function parseListeners(text: string): Listener[] {
  const listeners: Listener[] = [];
  for (const row of text.split("\n").slice(1)) {
    const fields = row.trim().split(/\s+/);
    const local = fields[1];
    if (local === undefined || fields[3] !== "0A") continue;
    const [address, port] = local.split(":");
    if (address === undefined || port === undefined) continue;
    listeners.push({ address, port: parseInt(port, 16) });
  }
  return listeners;
}

const listenerKey = (listener: Listener): string => `${listener.address}:${listener.port}`;

export type ListenerVerdict = { ok: boolean; problems: string[] };

export function listenerVerdict(before: Listener[], after: Listener[], ports: number[]): ListenerVerdict {
  const problems: string[] = [];
  for (const port of ports) {
    const onPort = after.filter((listener) => listener.port === port);
    const loopback = onPort.filter((listener) => listener.address === LOOPBACK_V4);
    if (onPort.length === 0) problems.push(`port ${port} has no listener`);
    else if (loopback.length !== 1 || onPort.length !== 1) problems.push(`port ${port} listeners: ${onPort.map(listenerKey).join(",")}`);
  }
  const known = new Set(before.map(listenerKey));
  const assigned = new Set(ports);
  for (const listener of after) {
    if (!known.has(listenerKey(listener)) && !assigned.has(listener.port)) problems.push(`unexpected listener ${listenerKey(listener)}`);
  }
  return { ok: problems.length === 0, problems };
}

const REFUSED_MARK = "refused on filtered";
const REFUSED_NAME = /refused on filtered (?:url|domain) "([A-Za-z0-9.\-]{1,253}(?::[0-9]{1,5})?)"\s*$/;
const REFUSED_LINE = /^.{0,120}refused on filtered (?:url|domain) "[A-Za-z0-9.\-]{1,253}(?::[0-9]{1,5})?"\s*$/;
export const UNPARSED_NAME = "unparsed";

export function refusedNames(logText: string): string[] {
  const names: string[] = [];
  for (const line of logText.split("\n")) {
    if (!line.includes(REFUSED_MARK)) continue;
    const match = REFUSED_NAME.exec(line);
    names.push(match === null ? UNPARSED_NAME : match[1]!);
  }
  return names;
}

export function refusedLines(logText: string): string[] {
  return logText.split("\n").filter((line) => REFUSED_LINE.test(line)).map((line) => line.trim());
}

export type RefusedVerdict = { ok: boolean; names: string[]; known: string[]; problems: string[] };

export const KNOWN_START_NAMES = ["downloads.claude.ai:443", "github.com:443"];

const hostOf = (target: string): string => target.split(":")[0]!;

export function refusedVerdict(targets: string[], control: string): RefusedVerdict {
  const problems: string[] = [];
  const distinct = [...new Set(targets)];
  const known = distinct.filter((target) => KNOWN_START_NAMES.includes(target));
  const names = [...new Set(distinct.filter((target) => !KNOWN_START_NAMES.includes(target)).map((target) => (hostOf(target) === control ? control : target)))];
  if (!names.includes(control)) problems.push(`the control ${control} is not in the refused count`);
  for (const name of names) if (name !== control) problems.push(`refused name ${name}`);
  return { ok: problems.length === 0, names, known, problems };
}

export function splitAtMark(logText: string, markLines: number): { before: string; after: string } {
  const lines = logText.split("\n");
  return { before: lines.slice(0, markLines).join("\n"), after: lines.slice(markLines).join("\n") };
}

export type ProxyAnswer = { resolves: boolean; result: string };

export function proxyConnectVerdict(answer: ProxyAnswer): { ok: boolean; problem: string | null } {
  if (!answer.resolves) return { ok: false, problem: "socket-demo does not resolve from sb-proxy" };
  if (answer.result !== "refused" && answer.result !== "timed out") return { ok: false, problem: `connect from sb-proxy: ${answer.result}` };
  return { ok: true, problem: null };
}

export type PortScrape = { port: number; lines: TokenLine[] | null };

export function portSettingVerdict(scrapes: PortScrape[]): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const answered = scrapes.filter((scrape) => scrape.lines !== null && scrape.lines.length > 0);
  for (const scrape of scrapes) if (scrape.lines === null) problems.push(`port ${scrape.port} does not answer`);
  for (let first = 0; first < answered.length; first += 1) {
    for (let second = first + 1; second < answered.length; second += 1) {
      if (formatTokenLines(answered[first]!.lines!) === formatTokenLines(answered[second]!.lines!)) {
        problems.push(`ports ${answered[first]!.port} and ${answered[second]!.port} give the same counts`);
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

export function tokensEnvValid(value: string | undefined): boolean {
  return value === undefined || value === "1";
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const input = (): string => readFileSync(0, "utf8");
  if (command === "filter-metrics") {
    process.stdout.write(formatTokenLines(filterTokenMetrics(input())));
    return 0;
  }
  if (command === "listeners") {
    for (const listener of parseListeners(input())) console.log(listenerKey(listener));
    return 0;
  }
  if (command === "listener-check") {
    const [beforeFile, afterFile, ...ports] = rest;
    const read = (path: string): Listener[] => parseListeners(readFileSync(path, "utf8"));
    const verdict = listenerVerdict(read(beforeFile!), read(afterFile!), ports.map(Number));
    for (const problem of verdict.problems) console.log(problem);
    return verdict.ok ? 0 : 1;
  }
  if (command === "refused-names") {
    for (const name of refusedNames(input())) console.log(name);
    return 0;
  }
  if (command === "refused-lines") {
    for (const line of refusedLines(input())) console.log(line);
    return 0;
  }
  if (command === "split-log") {
    const [part, mark] = rest;
    const split = splitAtMark(input(), Number(mark));
    const text = part === "before" ? split.before : split.after;
    if (text !== "") console.log(text);
    return 0;
  }
  if (command === "refused-check") {
    const control = rest[0]!;
    const verdict = refusedVerdict(input().split("\n").filter((line) => line !== ""), control);
    console.log(`refused names: ${verdict.names.join(",") || "none"}`);
    console.log(`known start names: ${verdict.known.join(",") || "none"}`);
    for (const problem of verdict.problems) console.log(problem);
    return verdict.ok ? 0 : 1;
  }
  if (command === "port-check") {
    const scrapes: PortScrape[] = rest.map((pair) => {
      const [port, path] = pair.split("=") as [string, string];
      let text: string | null = null;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        text = null;
      }
      return { port: Number(port), lines: text === null ? null : parseFilteredLines(text) };
    });
    const verdict = portSettingVerdict(scrapes);
    for (const problem of verdict.problems) console.log(problem);
    return verdict.ok ? 0 : 1;
  }
  console.error("Unknown command.");
  return 2;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
