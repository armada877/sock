import { PassThrough } from "node:stream";
import { readLines } from "../../src/framing/lines.ts";
import { hcMethods, type HcMethodName } from "../../src/adapters/hc/schemas.ts";
import type { HcTransport } from "../../src/adapters/hc/link.ts";
import { loadOpenRpc, methodResultSchema, validateAgainst } from "./openrpc.ts";

type Json = Record<string, unknown>;
type Subscriber = { send(message: Json): void; terminal: string | null; labels: Record<string, string>; subscribed: boolean };

export type FakeStatus = { state: string; kind?: string | null; msg?: string; app?: string };

export type FakeCoreOptions = { id?: string; name?: string; clock?: () => number; methods?: string[]; machines?: Json[] };

const GENERATION = 1;
const VERSION = "0.1.15";

export type FakeCore = ReturnType<typeof makeFakeCore>;

export function makeFakeCore(options: FakeCoreOptions = {}) {
  const coreInfo = { id: options.id ?? "core-1", name: options.name ?? "fake" };
  const clock = options.clock ?? Date.now;
  let statusCalls = 0;
  const terminals = new Map<string, Json>();
  const subscribers = new Set<Subscriber>();
  const failures = new Map<string, string>();
  const startedAnswers = new Map<string, boolean | null>();
  const sends: Json[] = [];
  const incompleteReads = new Set<string>();
  let seq = 0;
  let counter = 0;
  let dropRemaining = 0;

  const snapshot = (): Json[] => [...terminals.values()].map((terminal) => structuredClone(terminal));

  const newTerminal = (overrides: Json = {}): Json => ({
    address: `t${++counter}`,
    labels: {},
    argv: ["bash"],
    cwd: "/work",
    state: "live",
    created_ms: clock(),
    screen: "",
    cols: 80,
    rows: 24,
    turn: 0,
    reported: false,
    ...overrides,
  });

  const matches = (subscriber: Subscriber, terminal: Json): boolean => {
    if (subscriber.terminal !== null && subscriber.terminal !== terminal.address) return false;
    const labels = terminal.labels as Record<string, string>;
    return Object.entries(subscriber.labels).every(([key, value]) => labels[key] === value);
  };

  const deliver = (message: Json, terminal: Json | undefined) => {
    for (const subscriber of subscribers) {
      if (terminal === undefined || matches(subscriber, terminal)) subscriber.send(message);
    }
  };

  const emit = (type: string, address: string, data: Json) => {
    seq += 1;
    if (dropRemaining > 0) {
      dropRemaining -= 1;
      if (dropRemaining === 0) {
        deliver({ jsonrpc: "2.0", method: "missed", params: { seq, terminals: snapshot() } }, undefined);
      }
      return;
    }
    const terminal = terminals.get(address);
    deliver({ jsonrpc: "2.0", method: "event", params: { seq, type, terminal: address, data } }, terminal);
  };

  const requireTerminal = (params: Json): Json => {
    const terminal = terminals.get(String(params.terminal));
    if (terminal === undefined) throw rpcError(-32000, `no terminal ${String(params.terminal)}`, "not_found");
    return terminal;
  };

  const waitFor = (terminal: Json): Json => {
    const status = terminal.status as FakeStatus | undefined;
    const ended = terminal.state === "finished";
    return {
      terminal: terminal.address,
      ended,
      reason: ended ? String(terminal.reason ?? "exited") : "idle",
      turn: terminal.turn,
      status: status?.state ?? null,
      exit_code: terminal.exit_code ?? null,
      children: [],
    };
  };

  const handlers: Record<HcMethodName, (params: Json) => unknown> = {
    hello: () => ({
      generation: GENERATION,
      version: VERSION,
      core: coreInfo,
      framed: false,
      methods: options.methods ?? loadOpenRpc().methods.map((method) => method.name),
      features: [],
    }),
    "rpc.discover": () => loadOpenRpc(),
    "machine.list": () => ({ machines: options.machines ?? [] }),
    "server.stop": () => ({ stopped: true }),
    "server.status": () => {
      const live = [...terminals.values()].filter((terminal) => terminal.state === "live").length;
      return {
        core: coreInfo,
        version: VERSION,
        pid: 1,
        uptime_ms: 1 + (statusCalls += 1) * 6_000,
        holders: [],
        live,
        finished: terminals.size - live,
      };
    },
    "terminal.list": (params) => {
      const wanted = (params.labels ?? {}) as Record<string, string>;
      const all = params.all === true;
      const matching = [...terminals.values()].filter((terminal) =>
        Object.entries(wanted).every(([key, value]) => (terminal.labels as Record<string, string>)[key] === value),
      );
      const shown = matching.filter((terminal) => all || terminal.state === "live");
      return { terminals: shown.map((terminal) => structuredClone(terminal)), hidden_finished: matching.length - shown.length, machines: [] };
    },
    "terminal.get": (params) => structuredClone(requireTerminal(params)),
    "terminal.read": (params) => {
      const terminal = requireTerminal(params);
      return { text: String(terminal.screen), complete: incompleteReads.has(String(terminal.address)) ? false : true, how: "screen" };
    },
    "terminal.send": (params) => {
      const terminal = requireTerminal(params);
      if (terminal.state === "finished") throw rpcError(-32000, "terminal finished", "finished");
      const status = terminal.status as FakeStatus | undefined;
      if (status?.state === "blocked" && params.force !== true) throw rpcError(-32000, "terminal is blocked", "blocked");
      if (params.if !== undefined && params.if !== null && status?.state !== params.if) {
        throw rpcError(-32000, "status_mismatch", "status_mismatch");
      }
      sends.push(structuredClone(params));
      terminal.screen = `${String(terminal.screen)}${String(params.text)}\n`;
      const started = startedAnswers.has(String(terminal.address)) ? startedAnswers.get(String(terminal.address)) : true;
      return { turn: terminal.turn, started, status: status?.state ?? null };
    },
    "terminal.wait": (params) => waitFor(requireTerminal(params)),
    "terminal.interrupt": (params) => {
      const terminal = requireTerminal(params);
      if (terminal.state === "finished") throw rpcError(-32000, "terminal finished", "finished");
      return { outcome: "sent", key: "C-c" };
    },
    "terminal.kill": (params) => {
      const terminal = requireTerminal(params);
      if (terminal.state === "live") finish(String(terminal.address), { reason: "killed", exit_code: null });
      return structuredClone(terminal);
    },
    "terminal.run": (params) => {
      const argv = (params.argv as string[] | undefined) ?? ["bash"];
      const terminal = newTerminal({ argv, labels: params.labels ?? {}, name: params.name ?? null, cwd: params.cwd ?? "/work" });
      terminals.set(String(terminal.address), terminal);
      emit("created", String(terminal.address), structuredClone(terminal));
      return { ...structuredClone(terminal), output: null, wait: null };
    },
    "terminal.rm": (params) => {
      const terminal = requireTerminal(params);
      if (terminal.state === "live") throw rpcError(-32000, "terminal is live", "live");
      emit("removed", String(terminal.address), {});
      terminals.delete(String(terminal.address));
      return { removed: String(terminal.address) };
    },
    "terminal.label": (params) => {
      const terminal = requireTerminal(params);
      const patched = { ...(terminal.labels as Record<string, string>) };
      for (const [key, value] of Object.entries(params.labels as Record<string, string>)) {
        if (value === "") delete patched[key];
        else patched[key] = value;
      }
      terminal.labels = patched;
      emit("labels", String(terminal.address), { labels: terminal.labels });
      return structuredClone(terminal);
    },
    "events.subscribe": () => ({ seq, terminals: snapshot() }),
  };

  const checkedResult = (method: HcMethodName, result: unknown): unknown => {
    const problems = validateAgainst(methodResultSchema(method), result);
    if (problems.length > 0) throw new Error(`The fake core reply for ${method} breaks the pinned schema: ${problems.join("; ")}`);
    return result;
  };

  const finish = (address: string, details: { reason?: string; exit_code?: number | null } = {}) => {
    const terminal = terminals.get(address);
    if (terminal === undefined) throw new Error(`No fake terminal ${address}`);
    if (terminal.status !== undefined) {
      delete terminal.status;
      emit("status", address, { status: null, records: {}, reported: terminal.reported });
    }
    terminal.state = "finished";
    terminal.reason = details.reason ?? "exited";
    terminal.exit_code = details.exit_code === undefined ? 0 : details.exit_code;
    terminal.finished_ms = clock();
    delete terminal.foreground;
    emit("finished", address, { reason: terminal.reason, exit_code: terminal.exit_code, signal: null, finished_ms: terminal.finished_ms });
  };

  function rpcError(code: number, message: string, kind: string) {
    return Object.assign(new Error(message), { rpc: { code, message, data: { kind, hint: `fake hint for ${kind}` } } });
  }

  const respond = (line: string, send: (message: Json) => void, subscriber: Subscriber) => {
    const request = JSON.parse(line) as { id: number; method: string; params?: Json };
    if (subscriber.subscribed) return;
    const reply = (body: Json) => send({ jsonrpc: "2.0", id: request.id, ...body });
    const injected = failures.get(request.method);
    if (injected !== undefined) {
      failures.delete(request.method);
      reply({ error: { code: -32000, message: `injected ${injected}`, data: { kind: injected, hint: "injected" } } });
      return;
    }
    if (!(request.method in handlers)) {
      reply({ error: { code: -32601, message: `Method not found: ${request.method}` } });
      return;
    }
    const method = request.method as HcMethodName;
    try {
      const result = checkedResult(method, handlers[method](request.params ?? {}));
      reply({ result });
      if (method === "events.subscribe") {
        const params = request.params ?? {};
        subscriber.terminal = typeof params.terminal === "string" ? params.terminal : null;
        subscriber.labels = (params.labels ?? {}) as Record<string, string>;
        subscriber.subscribed = true;
        subscribers.add(subscriber);
      }
    } catch (error) {
      const rpc = (error as { rpc?: Json }).rpc;
      if (rpc === undefined) throw error;
      reply({ error: rpc });
    }
  };

  return {
    id: coreInfo.id,
    connect(): HcTransport {
      const toCore = new PassThrough();
      const fromCore = new PassThrough();
      const send = (message: Json) => {
        if (!fromCore.writableEnded) fromCore.write(`${JSON.stringify(message)}\n`);
      };
      const subscriber: Subscriber = { send, terminal: null, labels: {}, subscribed: false };
      readLines(toCore, (line) => respond(line, send, subscriber));
      toCore.on("close", () => subscribers.delete(subscriber));
      toCore.on("end", () => {
        subscribers.delete(subscriber);
        fromCore.end();
      });
      return {
        input: fromCore,
        output: toCore,
        close() {
          subscribers.delete(subscriber);
          toCore.end();
          fromCore.end();
        },
      };
    },
    addTerminal(overrides: Json = {}): Json {
      const terminal = newTerminal(overrides);
      terminals.set(String(terminal.address), terminal);
      emit("created", String(terminal.address), structuredClone(terminal));
      return structuredClone(terminal);
    },
    report(address: string, status: FakeStatus) {
      const terminal = terminals.get(address);
      if (terminal === undefined) throw new Error(`No fake terminal ${address}`);
      const before = (terminal.status as FakeStatus | undefined)?.state;
      terminal.status = status;
      terminal.status_ms = clock();
      terminal.reported = true;
      emit("status", address, { status, records: {}, reported: true });
      if (before === "working" && status.state !== "working") {
        terminal.turn = Number(terminal.turn) + 1;
        emit("turn", address, { turn: terminal.turn, state: status.state });
      }
    },
    finish,
    appendScreen(address: string, text: string) {
      const terminal = terminals.get(address);
      if (terminal === undefined) throw new Error(`No fake terminal ${address}`);
      terminal.screen = `${String(terminal.screen)}${text}`;
    },
    replaceScreen(address: string, text: string) {
      const terminal = terminals.get(address);
      if (terminal === undefined) throw new Error(`No fake terminal ${address}`);
      terminal.screen = text;
    },
    markReadIncomplete(address: string) {
      incompleteReads.add(address);
    },
    startedAnswer(address: string, started: boolean | null) {
      startedAnswers.set(address, started);
    },
    get sends() {
      return sends;
    },
    restart(address: string) {
      const old = terminals.get(address);
      if (old === undefined) throw new Error(`No fake terminal ${address}`);
      const fresh = newTerminal({ address, labels: old.labels, argv: old.argv, cwd: old.cwd, turn: old.turn });
      terminals.set(address, fresh);
      emit("restarted", address, structuredClone(fresh));
    },
    label(address: string, labels: Record<string, string>) {
      const terminal = terminals.get(address);
      if (terminal === undefined) throw new Error(`No fake terminal ${address}`);
      terminal.labels = { ...labels };
      emit("labels", address, { labels: terminal.labels });
    },
    heartbeat() {
      deliver({ jsonrpc: "2.0", method: "heartbeat", params: { seq } }, undefined);
    },
    dropEvents(count: number) {
      dropRemaining = count;
    },
    failNext(method: string, kind: string) {
      failures.set(method, kind);
    },
    get seq() {
      return seq;
    },
  };
}
