import { hcLinkFactory } from "../src/backend.ts";
import { openHcCore } from "../src/adapters/hc/core.ts";

const usage = "Usage: hc-tool run <name> --cwd <dir> [--env K=V]... [--label k=v]... -- <argv>... | status <name> | read <name> <lines> | send <name> <text> | wait <name> <seconds> | kill <name> | machines | stop";

function pairs(values) {
  return Object.fromEntries(values.map((value) => [value.slice(0, value.indexOf("=")), value.slice(value.indexOf("=") + 1)]));
}

function parseRun(args) {
  const [name, ...rest] = args;
  const options = { cwd: null, env: [], label: [] };
  let index = 0;
  while (index < rest.length && rest[index] !== "--") {
    const flag = rest[index];
    if (flag === "--cwd") options.cwd = rest[index + 1];
    else if (flag === "--env") options.env.push(rest[index + 1]);
    else if (flag === "--label") options.label.push(rest[index + 1]);
    else throw new Error(usage);
    index += 2;
  }
  const argv = rest.slice(index + 1);
  if (!name || argv.length === 0) throw new Error(usage);
  return { name, cwd: options.cwd, env: pairs(options.env), labels: pairs(options.label), argv };
}

const POLL_MS = 1000;
const READY_STATES = new Set(["idle", "done"]);

function requireNamedSession(env) {
  const raw = env.SOCKET_HC_CONNECT;
  if (raw === undefined) throw new Error("SOCKET_HC_CONNECT is not set");
  let argv;
  try {
    argv = JSON.parse(raw);
  } catch {
    throw new Error("SOCKET_HC_CONNECT is not set to a JSON array");
  }
  if (!Array.isArray(argv) || !argv.includes("--session")) throw new Error("SOCKET_HC_CONNECT names no --session");
}

async function waitReady(core, name, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const terminal = await core.link.call("terminal.get", { terminal: name });
    if (terminal.state === "finished") throw new Error(`${name} finished before it was ready`);
    if (READY_STATES.has(terminal.status?.state ?? "")) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`${name} was not ready after ${seconds} s`);
}

async function removeTerminal(core, name) {
  let killError;
  try {
    await core.link.call("terminal.kill", { terminal: name });
  } catch (error) {
    killError = error;
  }
  try {
    await core.link.call("terminal.rm", { terminal: name });
    if (killError !== undefined) console.error(`kill failed: ${killError instanceof Error ? killError.message : killError}`);
  } catch (error) {
    throw killError === undefined ? error : new Error(`${error instanceof Error ? error.message : error}; kill: ${killError instanceof Error ? killError.message : killError}`);
  }
}

async function main(argv) {
  const [command, ...args] = argv;
  requireNamedSession(process.env);
  const core = await openHcCore(hcLinkFactory());
  try {
    if (command === "run") {
      const { name, cwd, env, labels, argv: program } = parseRun(args);
      const inherited = Object.fromEntries(
        ["XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]),
      );
      const terminalEnv = { ...inherited, ...env };
      const terminal = await core.link.call("terminal.run", { argv: program, cwd, env: terminalEnv, labels, name, no_parent: true, no_notify: true });
      console.log(terminal.address);
    } else if (command === "status") {
      const terminal = await core.link.call("terminal.get", { terminal: args[0] });
      console.log(terminal.status?.state ?? "unknown");
    } else if (command === "read") {
      const read = await core.link.call("terminal.read", { terminal: args[0], lines: Number(args[1]) });
      process.stdout.write(read.text);
    } else if (command === "send") {
      const sent = await core.link.call("terminal.send", { terminal: args[0], text: args[1] });
      console.log(sent.turn);
    } else if (command === "wait") {
      const seconds = Number(args[1]);
      if (!(seconds > 0)) throw new Error(usage);
      await waitReady(core, args[0], seconds);
    } else if (command === "kill") {
      await removeTerminal(core, args[0]);
    } else if (command === "machines") {
      const list = await core.link.call("machine.list", {});
      if (list.machines.length > 0) throw new Error(`machine.list shows ${list.machines.length} machine(s)`);
    } else if (command === "stop") {
      await core.link.call("server.stop", {});
    } else {
      throw new Error(usage);
    }
  } finally {
    core.link.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
