export type ProcessEntry = { pid: number; parent: number; commandLine: string; environment: string };
export type Verdict = { pid: number; name: string; claude: boolean; holdsToken: boolean };
export function isClaudeCommand(commandLine: string, paths?: Set<string>): boolean;
export function isHcCommand(commandLine: string): boolean;
export function underClaude(processes: Map<number, ProcessEntry>, pid: number): boolean;
export function verdicts(processes: Map<number, ProcessEntry>, token: string): Verdict[];
export function failures(results: Verdict[]): Verdict[];
