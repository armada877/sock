import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Row = { task?: string; arm: string; run: number; reasons?: string[]; invalid?: boolean; blocked_agent?: string | null; pass: boolean };

const directory = process.argv[2]!;
const file = join(directory, "metrics.jsonl");
const rows = readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as Row);

const marked = rows.map((row) => {
  if (row.invalid !== undefined) return row;
  const log = join(directory, `${row.arm}${row.task ?? "T1"}${row.run}.log`);
  const match = existsSync(log) ? /Z (\S+) blocked$/m.exec(readFileSync(log, "utf8")) : null;
  if (match === null) return { ...row, invalid: false, blocked_agent: null };
  return { ...row, pass: false, invalid: true, blocked_agent: match[1]!, reasons: [...(row.reasons ?? []), `invalid: ${match[1]} blocked by permission`] };
});

writeFileSync(file, `${marked.map((row) => JSON.stringify(row)).join("\n")}\n`);
