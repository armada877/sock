import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type ClientKind = "claude" | "pi";

const templateFile: Record<ClientKind, string> = {
  claude: "claude/mcp.json",
  pi: "pi/mcp.json",
};

const MAIN_PATH = fileURLToPath(new URL("./main.ts", import.meta.url));
const TEMPLATE_ROOT = new URL("../../../integrations/", import.meta.url);

const quote = (value: string): string => JSON.stringify(value).slice(1, -1);

export function renderClientConfig(
  kind: ClientKind,
  session: string,
  paths: { node: string; main: string } = { node: process.execPath, main: MAIN_PATH },
): string {
  const raw = readFileSync(new URL(templateFile[kind], TEMPLATE_ROOT), "utf8");
  return raw
    .replaceAll("{{NODE}}", quote(paths.node))
    .replaceAll("{{MAIN}}", quote(paths.main))
    .replaceAll("{{SESSION}}", quote(session));
}
