import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnHcConnect, type HcTransport } from "../../src/adapters/hc/link.ts";
import { hcMethods, type HcMethodName } from "../../src/adapters/hc/schemas.ts";
import { loadOpenRpc } from "../hc/openrpc.ts";
import type { RawClient, RawReply } from "./raw-client.ts";

export const SESSION = "socket-live";
export const RUN_DIR = "/tmp/hc-run";
export const STATE_DIR = "/tmp/hc-state";
export const CONFIG_DIR = "/tmp/hc-config";
export const FLAG_DIR = "/tmp/hc-live";
export const WORK_DIR = "/work/hc-live";
export const LABEL = { "socket-live": "1" };
export const HAIKU_MODEL = "claude-haiku-5-5";
export const CLAUDE_COMMAND = "/opt/sandbox-bin/claude";
export const EGRESS_WAIT_MS = 120_000;
export const EVENT_SETTLE_MS = 500;

const FINISH_POLL_MS = 10_000;
const FINISH_STEP_MS = 200;

export type TokenScan = { passed: boolean };

export type Host = {
  openTransport(): HcTransport;
  makePrivateDirectory(path: string): void;
  makeDirectory(path: string): void;
  trustDirectory(path: string): void;
  pathExists(path: string): boolean;
  sshInPath(): boolean;
  coreFoldersOutsideTmp(): string[];
  writeFlag(path: string): void;
  waitForFlag(paths: string[], timeoutMs: number): Promise<string | null>;
  scanToken(): TokenScan;
  readJson(path: string): unknown;
  sleep(ms: number): Promise<void>;
};

export type HelloRecord = {
  version: string;
  generation: number;
  missing_methods: string[];
  methods: string[];
  methods_added: string[];
  methods_removed: string[];
};

export function helloRecord(hello: { version: string; generation: number; methods: string[] }): HelloRecord {
  const pinned = loadOpenRpc().methods.map((method) => method.name);
  return {
    version: hello.version,
    generation: hello.generation,
    missing_methods: Object.keys(hcMethods).filter((name) => !hello.methods.includes(name)),
    methods: hello.methods,
    methods_added: hello.methods.filter((name) => !pinned.includes(name)),
    methods_removed: pinned.filter((name) => !hello.methods.includes(name)),
  };
}

export function methodListLines(hello: HelloRecord): string[] {
  const lines = [`methods: added ${hello.methods_added.length}, removed ${hello.methods_removed.length}`];
  if (hello.methods_added.length > 0) lines.push(`methods added: ${hello.methods_added.join(",")}`);
  if (hello.methods_removed.length > 0) lines.push(`methods removed: ${hello.methods_removed.join(",")}`);
  return lines;
}

export type CallRecord = { calls: number; errors: string[]; schemaFailures: string[] };

export type Security = {
  machines: number | null;
  ssh_directory: boolean;
  ssh_in_path: boolean;
  socket_under_tmp: boolean;
  core_folders_outside_tmp: string[];
  passed: boolean;
};

export type Cleanup = { removed: string[]; leftover: string[]; stopped: boolean };

export const emptyRecord = (): CallRecord => ({ calls: 0, errors: [], schemaFailures: [] });

export const emptySecurity = (): Security => ({
  machines: null,
  ssh_directory: false,
  ssh_in_path: false,
  socket_under_tmp: false,
  core_folders_outside_tmp: [],
  passed: false,
});

export const emptyCleanup = (): Cleanup => ({ removed: [], leftover: [], stopped: false });

export const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export type Typed<Method extends HcMethodName> = {
  reply: RawReply;
  value: ReturnType<(typeof hcMethods)[Method]["result"]["parse"]> | null;
};

export type Call = <Method extends HcMethodName>(
  client: RawClient,
  method: Method,
  params: unknown,
  timeoutMs?: number,
) => Promise<Typed<Method>>;

export function makeCaller(): { call: Call; records: Map<string, CallRecord> } {
  const records = new Map<string, CallRecord>();
  const record = (method: string): CallRecord => {
    let entry = records.get(method);
    if (entry === undefined) {
      entry = emptyRecord();
      records.set(method, entry);
    }
    return entry;
  };
  const call: Call = async (client, method, params, timeoutMs) => {
    const entry = record(method);
    entry.calls += 1;
    const sent = hcMethods[method].params.safeParse(params);
    if (!sent.success) {
      entry.schemaFailures.push(`params: ${sent.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
      return { reply: { ok: false, kind: "params_invalid", message: "" }, value: null };
    }
    const reply = await client.call(method, sent.data, timeoutMs);
    if (!reply.ok) {
      entry.errors.push(reply.kind);
      return { reply, value: null };
    }
    const checked = hcMethods[method].result.safeParse(reply.result);
    if (!checked.success) {
      entry.schemaFailures.push(`result: ${checked.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
      return { reply, value: null };
    }
    return { reply, value: checked.data as Typed<typeof method>["value"] };
  };
  return { call, records };
}

export type CoreTools = {
  awaitFinished(address: string): Promise<boolean>;
  removeTerminal(address: string, cleanup: Cleanup): Promise<void>;
  checkSecurity(session: string): Promise<Security>;
  coreUptime(): Promise<number | null>;
  finishRun(started: Set<string>, cleanup: Cleanup): Promise<void>;
};

export function makeCoreTools(host: Host, call: Call, control: RawClient): CoreTools {
  const tools: CoreTools = {
    async awaitFinished(address) {
      const deadline = Date.now() + FINISH_POLL_MS;
      while (Date.now() < deadline) {
        const got = await call(control, "terminal.get", { terminal: address });
        if (got.value?.state === "finished") return true;
        await host.sleep(FINISH_STEP_MS);
      }
      return false;
    },

    async removeTerminal(address, cleanup) {
      const got = await call(control, "terminal.get", { terminal: address });
      if (got.value?.state === "live") {
        await call(control, "terminal.kill", { terminal: address });
        await tools.awaitFinished(address);
      }
      const removed = await call(control, "terminal.rm", { terminal: address });
      if (removed.value !== null) cleanup.removed.push(address);
      else if (got.reply.ok || got.reply.kind !== "not_found") cleanup.leftover.push(address);
    },

    async checkSecurity(session) {
      const machines = await call(control, "machine.list", {});
      const security = emptySecurity();
      security.machines = machines.value === null ? null : machines.value.machines.length;
      security.ssh_directory = host.pathExists("/home/agent/.ssh");
      security.ssh_in_path = host.sshInPath();
      security.socket_under_tmp = host.pathExists(`${RUN_DIR}/herdr-core/${session}.sock`);
      security.core_folders_outside_tmp = host.coreFoldersOutsideTmp();
      security.passed =
        security.machines === 0 &&
        !security.ssh_directory &&
        !security.ssh_in_path &&
        security.socket_under_tmp &&
        security.core_folders_outside_tmp.length === 0;
      return security;
    },

    async coreUptime() {
      const status = await call(control, "server.status", {});
      return status.value?.uptime_ms ?? null;
    },

    async finishRun(started, cleanup) {
      for (const address of started) {
        if (!cleanup.removed.includes(address)) await tools.removeTerminal(address, cleanup).catch(() => undefined);
      }
      await host.sleep(EVENT_SETTLE_MS);
      const stop = await call(control, "server.stop", {}).catch(() => null);
      cleanup.stopped = stop?.value?.stopped === true;
    },
  };
  return tools;
}

export function realHost(session: string, connectArgv: (session: string) => string[]): Host {
  return {
    openTransport: () => spawnHcConnect(connectArgv(session)),
    makePrivateDirectory: (path) => mkdirSync(path, { recursive: true, mode: 0o700 }),
    makeDirectory: (path) => mkdirSync(path, { recursive: true }),
    trustDirectory(path) {
      const file = join(process.env.HOME ?? "", ".claude.json");
      const config = JSON.parse(readFileSync(file, "utf8"));
      config.projects = { ...config.projects, [path]: { hasTrustDialogAccepted: true } };
      writeFileSync(file, JSON.stringify(config));
    },
    pathExists: (path) => existsSync(path),
    sshInPath: () => (process.env.PATH ?? "").split(delimiter).some((directory) => existsSync(join(directory, "ssh"))),
    coreFoldersOutsideTmp() {
      const found = execFileSync("find", ["/home/agent", "/work", "-maxdepth", "5", "-name", "herdr-core", "-print"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return found.split("\n").filter((line) => line !== "");
    },
    writeFlag: (path) => writeFileSync(path, ""),
    async waitForFlag(paths, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      do {
        const found = paths.find((path) => existsSync(path));
        if (found !== undefined) return found;
        await new Promise((resolve) => setTimeout(resolve, 500));
      } while (Date.now() < deadline);
      return null;
    },
    scanToken() {
      const result = spawnSync("node", ["/opt/socket/sandbox/check-token-env.mjs", "--require-claude"], { stdio: "ignore" });
      return { passed: result.status === 0 };
    },
    readJson: (path) => JSON.parse(readFileSync(path, "utf8")),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
