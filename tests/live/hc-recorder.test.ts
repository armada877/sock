import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDirectory } from "../controller-ops/helpers.ts";
import { makeLineTap, recorderLine } from "./hc-recorder.ts";

const RECORDER = fileURLToPath(new URL("./hc-recorder.ts", import.meta.url));
const FAKE_HC_DIRECTORY = fileURLToPath(new URL("../hc/bin", import.meta.url));

function firstOnPath(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    try {
      accessSync(join(directory, name), constants.X_OK);
      return join(directory, name);
    } catch {
      continue;
    }
  }
  return undefined;
}

test("the hc that the tests find is the fake one", () => {
  assert.equal(firstOnPath("hc"), join(FAKE_HC_DIRECTORY, "hc"));
});

type Recorded = { code: number | null; stdout: Buffer; log: string; logPath: string };

function runRecorder(directory: string, command: string[], input: Buffer | string, umask = "077"): Promise<Recorded> {
  const logPath = join(directory, "recorder.log");
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", `umask ${umask}; exec "$@"`, "sh", process.execPath, RECORDER], {
      env: { ...process.env, HFR_RECORDER_LOG: logPath, HFR_RECORDER_COMMAND: JSON.stringify(command) },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("close", (code) => {
      let log = "";
      try {
        log = readFileSync(logPath, "utf8");
      } catch {
        log = "";
      }
      resolve({ code, stdout: Buffer.concat(chunks), log, logPath });
    });
    child.stdin.end(input);
  });
}

const request = (id: number, method: string, params: unknown): string => `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;

test("the recorder passes bytes both ways without change", async (t) => {
  const directory = tempDirectory(t);
  const input = Buffer.concat([
    Buffer.from(request(1, "terminal.list", {})),
    Buffer.from("not json at all\n"),
    Buffer.from([0xff, 0xfe, 0x0a]),
    Buffer.from(request(2, "terminal.get", { terminal: "t1" })),
  ]);
  const result = await runRecorder(directory, ["cat"], input);
  assert.deepEqual(result.stdout, input);
  assert.equal(result.code, 0);
});

test("the log holds the time, the method, and the terminal, and marks other lines as unparsed", async (t) => {
  const directory = tempDirectory(t);
  const input = request(1, "terminal.send", { terminal: "t7", text: "hello" }) + request(2, "terminal.list", {}) + "garbage\n";
  const result = await runRecorder(directory, ["cat"], input);
  const lines = result.log.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0] as string, /^\d{4}-\d\d-\d\dT[\d:.]+Z terminal\.send t7$/);
  assert.match(lines[1] as string, /^\S+ terminal\.list -$/);
  assert.match(lines[2] as string, /^\S+ unparsed$/);
});

test("the log does not hold the secret marker words of text, argv, or other params", async (t) => {
  const directory = tempDirectory(t);
  const input =
    request(1, "terminal.send", { terminal: "t7", text: "SECRETTEXTWORD" }) +
    request(2, "terminal.run", { argv: ["SECRETARGVWORD"], name: "SECRETNAMEWORD", cwd: "/SECRETCWDWORD" }) +
    request(3, "terminal.label", { terminal: "t8", labels: { k: "SECRETLABELWORD" } }) +
    `{"jsonrpc":"2.0","id":4,"method":"SECRETMETHODWORD value","params":{"terminal":"SECRET TERMINAL WORD"}}\n`;
  const result = await runRecorder(directory, ["cat"], input);
  assert.doesNotMatch(result.log, /SECRET/);
  assert.match(result.log, /terminal\.send t7/);
  assert.match(result.log, /terminal\.run -/);
  assert.match(result.log, /terminal\.label t8/);
  assert.match(result.log, /unparsed/);
});

test("the log file has mode 600 although the umask is 022 in the parent", async (t) => {
  const directory = tempDirectory(t);
  const result = await runRecorder(directory, ["cat"], request(1, "hello", {}), "022");
  assert.equal(statSync(result.logPath).mode & 0o777, 0o600);
});

test("the recorder exits when the hc side ends", async (t) => {
  const directory = tempDirectory(t);
  const result = await runRecorder(directory, [process.execPath, "-e", "process.exit(3)"], "");
  assert.equal(result.code, 3);
});

test("the recorder exits when its input ends", async (t) => {
  const directory = tempDirectory(t);
  const result = await runRecorder(directory, ["cat"], "");
  assert.equal(result.code, 0);
});

test("the recorder listens on nothing", () => {
  const source = readFileSync(RECORDER, "utf8");
  assert.doesNotMatch(source, /\blisten\(|createServer|node:net|node:http|node:dgram/);
});

test("a line tap joins lines that arrive in parts and drops a line that is too long", () => {
  const seen: string[] = [];
  const tap = makeLineTap((line) => seen.push(line));
  tap(Buffer.from('{"a":'));
  tap(Buffer.from("1}\n{"));
  tap(Buffer.from('"b":2}\n'));
  assert.deepEqual(seen, ['{"a":1}', '{"b":2}']);
  const overflow: string[] = [];
  const longTap = makeLineTap((line) => overflow.push(line));
  longTap(Buffer.alloc(1_048_577, 97));
  longTap(Buffer.from("rest\n"));
  assert.deepEqual(overflow, [""]);
  assert.equal(recorderLine(new Date(0), "").endsWith(" unparsed\n"), true);
});

test("a failed log write ends the child and exits non-zero, so the link fails", async (t) => {
  const directory = tempDirectory(t);
  const logPath = "/dev/full";
  const started = Date.now();
  const result = await new Promise<{ code: number | null }>((resolve) => {
    const child = spawn(process.execPath, [RECORDER], {
      env: { ...process.env, HFR_RECORDER_LOG: logPath, HFR_RECORDER_COMMAND: JSON.stringify([process.execPath, "-e", "setInterval(() => undefined, 1000)"]) },
      stdio: ["pipe", "pipe", "ignore"],
      cwd: directory,
    });
    child.on("close", (code) => resolve({ code }));
    setTimeout(() => child.kill(), 3000).unref();
    child.stdin.write(request(1, "hello", {}));
  });
  assert.equal(result.code, 1);
  assert.ok(Date.now() - started < 1500);
});
