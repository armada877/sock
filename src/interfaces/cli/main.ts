#!/usr/bin/env node
import { parseArgs } from "node:util";
import { restrictFileModes } from "../../file-modes.ts";
import { DEFAULT_SESSION, controllerSocketPath, databasePath } from "../../paths.ts";
import { openStore } from "../../store/index.ts";
import { requestReconnect } from "../../controller/client.ts";
import { runMcpStdio } from "../mcp/stdio.ts";
import { startControllerRun } from "./controller-run.ts";
import { renderClientConfig, type ClientKind } from "./config.ts";
import { registerAgent, setTarget } from "./register.ts";
import { refuseBackendOption, hcLinkFactory } from "../../backend.ts";
import { applyDisplayLabels, labelSetterFor, resolveHcTerminal } from "./hc-register.ts";
import type { Role } from "../../contracts/index.ts";

const usage = `Usage: socket <command> [options]

Commands:
  controller   Run the local controller.
  mcp          Run the MCP stdio server for one agent.
  register     Register an agent record (control CLI). hc connect starts a core
               when none runs.
  reconnect    Open the hc links of a running controller again (control CLI).
               hc connect starts a core when none runs.
  target       Add or remove a dedicated target (control CLI).
  config       Print the MCP client config for claude or pi.

Options:
  --session <name>   Socket session name (default: ${DEFAULT_SESSION}).
                     Set SOCKET_HC_CONNECT to a JSON array to change the hc connect command.
  --help             Show this text.

register options:
  --name <name> --role <role> --terminal <address> [--owner <name>]
  [--repo <id>] [--scope <path>]... [--provider <p>] [--model <m>] [--replace] [--repo-root <path>]

config usage:
  socket config claude|pi [--session <name>]

target usage:
  socket target add <name>
  socket target remove <name>
`;

const DRAIN_INTERVAL_MS = 2000;

const sessionOption = {
  session: { type: "string", default: DEFAULT_SESSION },
  backend: { type: "string" },
} as const;

async function runController(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: sessionOption });
  refuseBackendOption(values.backend);
  const run = await startControllerRun({ session: values.session, openLink: hcLinkFactory() });
  const stop = () => {
    run.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

async function runMcp(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: sessionOption });
  refuseBackendOption(values.backend);
  await runMcpStdio(controllerSocketPath(values.session), process.env);
}

async function runRegister(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...sessionOption,
      name: { type: "string" },
      role: { type: "string" },
      terminal: { type: "string" },
      owner: { type: "string" },
      repo: { type: "string" },
      "repo-root": { type: "string" },
      scope: { type: "string", multiple: true },
      provider: { type: "string" },
      model: { type: "string" },
      replace: { type: "boolean", default: false },
    },
  });
  refuseBackendOption(values.backend);
  if (!values.name || values.terminal === undefined) throw new Error("--name and --terminal are required.");
  if (!values.role && !values.replace) throw new Error("--role is required unless --replace is set.");
  const hcLink = hcLinkFactory()();
  try {
    const found = await resolveHcTerminal(hcLink, values.terminal);
    await registerWith(values, found, hcLink);
  } finally {
    hcLink?.close();
  }
}

type RegisterValues = {
  session: string;
  name?: string;
  role?: string;
  terminal?: string;
  owner?: string;
  repo?: string;
  "repo-root"?: string;
  scope?: string[];
  provider?: string;
  model?: string;
  replace: boolean;
};

async function registerWith(
  values: RegisterValues,
  found: { coreId: string },
  hcLink: ReturnType<ReturnType<typeof hcLinkFactory>>,
): Promise<void> {
  const store = openStore(databasePath(values.session));
  try {
    const record = registerAgent(store, {
      name: values.name as string,
      role: values.role,
      terminal: values.terminal as string,
      coreId: found.coreId,
      owner: values.owner,
      repo: values.repo,
      repoRoot: values["repo-root"],
      scope: values.scope,
      provider: values.provider,
      model: values.model,
      replace: values.replace,
    });
    const setLabels = labelSetterFor(hcLink, values.terminal as string);
    await applyDisplayLabels(setLabels, record.role as Role, (line) => process.stderr.write(`${line}\n`));
    console.log(JSON.stringify(record, null, 2));
  } finally {
    store.close();
  }
}

async function runReconnect(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: sessionOption });
  refuseBackendOption(values.backend);
  await requestReconnect(controllerSocketPath(values.session));
  console.log("connected. hc connect starts a core when none runs.");
}

function runTarget(argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, options: sessionOption, allowPositionals: true });
  refuseBackendOption(values.backend);
  const [action, name] = positionals;
  if ((action !== "add" && action !== "remove") || !name) throw new Error("Use: socket target add|remove <name>.");
  const store = openStore(databasePath(values.session));
  try {
    setTarget(store, name, action === "add");
  } finally {
    store.close();
  }
}

function runConfig(argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, options: sessionOption, allowPositionals: true });
  const [kind] = positionals;
  if (kind !== "claude" && kind !== "pi") throw new Error("Use: socket config claude|pi [--session <name>].");
  refuseBackendOption(values.backend);
  process.stdout.write(renderClientConfig(kind as ClientKind, values.session));
}

async function main(argv: string[]): Promise<void> {
  restrictFileModes();
  const [command, ...rest] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(usage);
    return;
  }
  if (command === "controller") return runController(rest);
  if (command === "mcp") return runMcp(rest);
  if (command === "register") return runRegister(rest);
  if (command === "config") return runConfig(rest);
  if (command === "reconnect") return runReconnect(rest);
  if (command === "target") return runTarget(rest);
  throw new Error(`Unknown command ${command}.\n${usage}`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
