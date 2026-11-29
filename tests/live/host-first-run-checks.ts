import { existsSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";

export class Stop extends Error {
  readonly reason: string;
  readonly severe: boolean;

  constructor(reason: string, severe = false) {
    super(reason);
    this.reason = reason;
    this.severe = severe;
  }
}

export type TerminalRecord = {
  name: string | null;
  address: string;
  state: string;
  status: string | null;
  turn: number | null;
  pid: number | null;
  created_ms: number | null;
};

export const RECORD_FIELDS: ReadonlyArray<keyof TerminalRecord> = ["name", "address", "state", "status", "turn", "pid", "created_ms"];

export const UNREADABLE_HC_OUTPUT = "The hc output is not valid JSON.";

export function parseHcJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Stop(UNREADABLE_HC_OUTPUT);
  }
}

export const describeFailure = (error: unknown): string => (error instanceof Stop ? error.reason : `error of type ${error instanceof Error ? error.name : typeof error}`);

const listedRow = z.object({
  address: z.string(),
  name: z.string().nullable().optional(),
  state: z.string(),
  status: z.string().nullable().optional(),
  turn: z.number().int().optional(),
});

const listing = z.union([z.array(listedRow), z.object({ terminals: z.array(listedRow) })]);

export function reduceListing(raw: string): TerminalRecord[] {
  const parsed = listing.safeParse(parseHcJson(raw));
  if (!parsed.success) throw new Stop("The hc ls output has an unknown shape.");
  const rows = Array.isArray(parsed.data) ? parsed.data : parsed.data.terminals;
  return rows.map((row) => ({
    name: row.name ?? null,
    address: row.address,
    state: row.state,
    status: row.status ?? null,
    turn: row.turn ?? null,
    pid: null,
    created_ms: null,
  }));
}

const gotTerminal = z.object({
  address: z.string().optional(),
  name: z.string().nullable().optional(),
  state: z.string(),
  status: z.object({ state: z.string() }).nullable().optional(),
  turn: z.number().int().optional(),
  created_ms: z.number().int(),
  pid: z.number().int().nullable().optional(),
  foreground: z.object({ pid: z.number().int() }).nullable().optional(),
});

export function reduceTerminal(raw: string): TerminalRecord {
  const parsed = gotTerminal.safeParse(parseHcJson(raw));
  if (!parsed.success) throw new Stop("The hc get output has an unknown shape.");
  const terminal = parsed.data;
  return {
    name: terminal.name ?? null,
    address: terminal.address ?? "",
    state: terminal.state,
    status: terminal.status?.state ?? null,
    turn: terminal.turn ?? null,
    pid: terminal.pid ?? terminal.foreground?.pid ?? null,
    created_ms: terminal.created_ms,
  };
}

export type Named = {
  address: string;
  name: string | null;
  parent: string | null;
  created_ms: number | null;
  state: string | null;
  exit_code: number | null;
};

const namedTerminal = z.object({
  address: z.string(),
  name: z.string().nullable().optional(),
  parent: z.string().nullable().optional(),
  created_ms: z.number().int().nullable().optional(),
  state: z.string().nullable().optional(),
  exit_code: z.number().int().nullable().optional(),
});

export function readNamed(raw: string): Named | null {
  let parsed: z.ZodSafeParseResult<z.infer<typeof namedTerminal>>;
  try {
    parsed = namedTerminal.safeParse(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  return { address: parsed.data.address, name: parsed.data.name ?? null, parent: parsed.data.parent ?? null, created_ms: parsed.data.created_ms ?? null,
    state: parsed.data.state ?? null,
    exit_code: parsed.data.exit_code ?? null,
  };
}

export type Identity = { pid: number | null; created_ms: number | null };

export const identityFromGet = (raw: string): Identity => {
  const record = reduceTerminal(raw);
  return { pid: record.pid, created_ms: record.created_ms };
};

export type Started = { id: string; name: string; created_ms: number };

export class StartedList {
  private readonly entries = new Map<string, Started>();

  add(entry: Started): void {
    this.entries.set(entry.id, entry);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  require(id: string): Started {
    const entry = this.entries.get(id);
    if (entry === undefined) throw new Stop(`Terminal ${id} is not in the started-ID list.`, true);
    return entry;
  }

  all(): Started[] {
    return [...this.entries.values()];
  }

  names(): string[] {
    return this.all().map((entry) => entry.name);
  }

  knows(reference: string): boolean {
    return this.entries.has(reference) || this.names().includes(reference);
  }
}

export type ListeningSocket = { path: string; inode: string };

export function parseUnixListeners(output: string): ListeningSocket[] {
  const found: ListeningSocket[] = [];
  for (const line of output.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] !== "u_str" && fields[0] !== "u_seq") continue;
    const listen = fields.indexOf("LISTEN");
    if (listen < 0) continue;
    const path = fields[listen + 3];
    const inode = fields[listen + 4];
    if (path !== undefined && inode !== undefined && path.startsWith("/")) found.push({ path, inode });
  }
  return found;
}

export function findCoreSocket(output: string, corePath: string): ListeningSocket | undefined {
  return parseUnixListeners(output).find((entry) => entry.path === corePath);
}

export type RecorderEntry = { at: string; method: string; terminal: string | null };

export const UNPARSED_METHOD = "unparsed";

export function parseRecorderLog(text: string): RecorderEntry[] {
  const entries: RecorderEntry[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [at, method, terminal] = line.split(" ");
    if (at === undefined || method === undefined) {
      entries.push({ at: "unknown", method: UNPARSED_METHOD, terminal: null });
      continue;
    }
    entries.push({ at, method, terminal: terminal === undefined || terminal === "-" ? null : terminal });
  }
  return entries;
}

export const READ_METHODS: ReadonlySet<string> = new Set(["hello", "server.status", "events.subscribe", "terminal.get"]);

export const STARTED_WRITE_METHODS: ReadonlySet<string> = new Set(["terminal.label", "terminal.send"]);

export function countByMethod(entries: RecorderEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of entries) counts[entry.method] = (counts[entry.method] ?? 0) + 1;
  return counts;
}

export function foreignWrites(entries: RecorderEntry[], started: StartedList): RecorderEntry[] {
  return entries.filter((entry) => {
    if (READ_METHODS.has(entry.method)) return false;
    return !(STARTED_WRITE_METHODS.has(entry.method) && entry.terminal !== null && started.has(entry.terminal));
  });
}

export function allSends(entries: RecorderEntry[]): RecorderEntry[] {
  return entries.filter((entry) => entry.method === "terminal.send");
}

export function sendsTo(entries: RecorderEntry[], terminals: string[]): RecorderEntry[] {
  return entries.filter((entry) => entry.method === "terminal.send" && entry.terminal !== null && terminals.includes(entry.terminal));
}

export type ModeProblem = { path: string; mode: string; wanted: string };

export function modeProblems(checks: Array<{ path: string; wanted: number; required?: boolean }>): ModeProblem[] {
  const problems: ModeProblem[] = [];
  for (const check of checks) {
    if (!existsSync(check.path)) {
      if (check.required === true) problems.push({ path: check.path, mode: "missing", wanted: check.wanted.toString(8) });
      continue;
    }
    const mode = statSync(check.path).mode & 0o777;
    if (mode !== check.wanted) problems.push({ path: check.path, mode: mode.toString(8), wanted: check.wanted.toString(8) });
  }
  return problems;
}

export function linesWith(text: string, word: string): number {
  return text.split("\n").filter((line) => line.includes(word)).length;
}

export function fileLinesWith(path: string, word: string): number {
  return existsSync(path) ? linesWith(readFileSync(path, "latin1"), word) : 0;
}

export const MIN_SEARCHED_NAME_LENGTH = 3;

const insideName = (byte: number | undefined): boolean =>
  byte !== undefined &&
  ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x2d || byte === 0x5f);

export function containsWholeName(content: Buffer, name: string): boolean {
  const needle = Buffer.from(name);
  for (let at = content.indexOf(needle); at >= 0; at = content.indexOf(needle, at + 1)) {
    if (!insideName(content[at - 1]) && !insideName(content[at + needle.length])) return true;
  }
  return false;
}

export const isShortName = (name: string): boolean => name.length < MIN_SEARCHED_NAME_LENGTH;

export function containsName(content: Buffer, name: string): boolean {
  return isShortName(name) ? content.includes(Buffer.from(JSON.stringify(name))) : containsWholeName(content, name);
}

export function nameHits(paths: string[], names: string[]): Array<{ path: string; name: string }> {
  const hits: Array<{ path: string; name: string }> = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const content = readFileSync(path);
    for (const name of names) if (name !== "" && containsName(content, name)) hits.push({ path, name });
  }
  return hits;
}

const part = (...pieces: string[]): string => pieces.join("");

export const FORBIDDEN_SOURCE_TEXT: readonly string[] = [
  part("danger", "ously"),
  part("server", " stop"),
  part("server", ".stop"),
  part("server", " restart"),
  part("server", ".restart"),
  part("socket", " reconnect"),
  part("hc", " update"),
  part("pk", "ill"),
  part("kill", "all"),
  part("chm", "od"),
  part("--", "label"),
];

export function forbiddenSourceLines(source: string): string[] {
  return source
    .split("\n")
    .filter((line) => FORBIDDEN_SOURCE_TEXT.some((text) => line.includes(text)));
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function controllerShellCommand(input: { env: Record<string, string>; program: string[]; errorLog: string }): string {
  const assignments = Object.entries(input.env).map(([key, value]) => `${key}=${shellQuote(value)}`);
  const program = input.program.map(shellQuote);
  return `umask 077; exec env ${[...assignments, ...program].join(" ")} 2>>${shellQuote(input.errorLog)}`;
}

export type Process = { pid: number; ppid: number };

export function parseProcessTable(output: string): Process[] {
  const table: Process[] = [];
  for (const line of output.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(pid) && Number.isInteger(ppid)) table.push({ pid: pid as number, ppid: ppid as number });
  }
  return table;
}

export function descendants(table: Process[], root: number): Set<number> {
  const tree = new Set<number>([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of table) {
      if (tree.has(entry.ppid) && !tree.has(entry.pid)) {
        tree.add(entry.pid);
        grew = true;
      }
    }
  }
  return tree;
}

const pidsOf = (line: string): number[] => [...line.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));

export function treeInternetListeners(output: string, tree: Set<number>): string[] {
  return output.split("\n").filter((line) => /^(tcp|udp)/.test(line.trim()) && pidsOf(line).some((pid) => tree.has(pid)));
}

export function treeUnixListeners(output: string, tree: Set<number>): ListeningSocket[] {
  return output
    .split("\n")
    .filter((line) => pidsOf(line).some((pid) => tree.has(pid)))
    .flatMap((line) => parseUnixListeners(line));
}

export function holdsProcess(table: Process[], pid: number): boolean {
  return table.some((entry) => entry.pid === pid);
}

export function strangers(present: string[], expected: string[]): string[] {
  return present.filter((entry) => !expected.includes(entry));
}

export type Difference = { name: string; what: string[] };

const IDENTITY_FIELDS: ReadonlyArray<string> = ["pid", "created_ms"];

const differs = (field: string, before: unknown, after: unknown): boolean =>
  IDENTITY_FIELDS.includes(field) && (before === null || after === null || before === undefined || after === undefined) ? true : before !== after;

export function differences(before: TerminalRecord[], after: TerminalRecord[]): Difference[] {
  const found: Difference[] = [];
  const label = (record: TerminalRecord) => record.name ?? record.address;
  const afterByAddress = new Map(after.map((record) => [record.address, record]));
  const beforeAddresses = new Set(before.map((record) => record.address));
  for (const record of before) {
    const now = afterByAddress.get(record.address);
    if (now === undefined) {
      found.push({ name: label(record), what: ["gone"] });
      continue;
    }
    const what = RECORD_FIELDS.filter((field) => field !== "address" && differs(field, record[field], now[field])).map(String);
    if (what.length > 0) found.push({ name: label(record), what });
  }
  for (const record of after) if (!beforeAddresses.has(record.address)) found.push({ name: label(record), what: ["new"] });
  return found;
}

export function identityChanges(list: Difference[]): Difference[] {
  return list.filter((entry) => entry.what.some((what) => what === "pid" || what === "created_ms" || what === "gone"));
}

export type HolderFact = { pid: number; instance: string; current: boolean; terminals: number };

export type HolderChanges = { stops: HolderFact[]; drained: HolderFact[] };

export function holderChanges(earlier: HolderFact[], later: HolderFact[]): HolderChanges {
  const changes: HolderChanges = { stops: [], drained: [] };
  for (const entry of earlier) {
    const found = later.find((other) => other.instance === entry.instance);
    if (found !== undefined) {
      if (found.pid !== entry.pid) changes.stops.push(entry);
    } else if (entry.current) changes.stops.push(entry);
    else changes.drained.push(entry);
  }
  return changes;
}

export function newCurrentHolders(before: HolderFact[], after: HolderFact[]): HolderFact[] {
  return after.filter((entry) => entry.current && !before.some((other) => other.instance === entry.instance));
}

export const describeHolder = (entry: HolderFact): string =>
  `instance=${entry.instance} pid=${entry.pid} current=${entry.current} terminals=${entry.terminals}`;

export type KeptLabels = { role: string | null; test: boolean };

const labelsOf = z.object({ labels: z.record(z.string(), z.string()).nullable().optional() });

export function readKeptLabels(raw: string): KeptLabels {
  const parsed = labelsOf.safeParse(parseHcJson(raw));
  const labels = parsed.success ? (parsed.data.labels ?? {}) : {};
  return { role: labels.role ?? null, test: labels.test !== undefined };
}

export type EndFacts = { reason: string | null; exit_code: number | null; signal: number | null };

const endOf = z.object({
  reason: z.string().nullable().optional(),
  exit_code: z.number().int().nullable().optional(),
  signal: z.number().int().nullable().optional(),
});

export function readEndFacts(raw: string): EndFacts | null {
  let parsed: z.ZodSafeParseResult<z.infer<typeof endOf>>;
  try {
    parsed = endOf.safeParse(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  return { reason: parsed.data.reason ?? null, exit_code: parsed.data.exit_code ?? null, signal: parsed.data.signal ?? null };
}

export function describeEnd(facts: EndFacts): string {
  const text = `Reason: ${facts.reason ?? "none"}; exit_code: ${facts.exit_code ?? "none"}; signal: ${facts.signal ?? "none"}.`;
  return facts.signal !== null || facts.reason === "killed" ? `FOR security review: ${text}` : text;
}

const argvOf = z.object({ argv: z.array(z.string()) });

export function readArgvOf(raw: string): string[] | null {
  let parsed: z.ZodSafeParseResult<z.infer<typeof argvOf>>;
  try {
    parsed = argvOf.safeParse(JSON.parse(raw));
  } catch {
    return null;
  }
  return parsed.success ? parsed.data.argv : null;
}

export type ToolLists = { tools: string[]; disallowed: string[] };

export function toolProblems(argv: string[], mcpFile: string): { problems: string[]; lists: ToolLists } {
  const valueOf = (flag: string): string | null => {
    const at = argv.indexOf(flag);
    return at < 0 ? null : (argv[at + 1] ?? null);
  };
  const split = (value: string | null): string[] => (value === null ? [] : value.split(",").filter((entry) => entry !== ""));
  const lists = { tools: split(valueOf("--tools")), disallowed: split(valueOf("--disallowedTools")) };
  const problems: string[] = [];
  if (valueOf("--tools") === null) problems.push("--tools is missing");
  if (lists.tools.includes("Bash")) problems.push("--tools holds Bash");
  if (!lists.disallowed.includes("Bash")) problems.push("--disallowedTools does not hold Bash");
  if (valueOf("--mcp-config") !== mcpFile) problems.push("--mcp-config is not the file of the test");
  if (!argv.includes("--strict-mcp-config")) problems.push("--strict-mcp-config is missing");
  return { problems, lists };
}

export function mcpServerNames(raw: string): string[] | null {
  const parsed = z.object({ mcpServers: z.record(z.string(), z.unknown()) }).safeParse(parseHcJson(raw));
  return parsed.success ? Object.keys(parsed.data.mcpServers) : null;
}
