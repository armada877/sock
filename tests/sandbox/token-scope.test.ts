import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failures, isClaudeCommand, isHcCommand, underClaude, verdicts, type ProcessEntry } from "../../sandbox/check-token-env.mjs";

const ROOT = join(import.meta.dirname, "../..");
const SCRIPT = join(ROOT, "scripts/sandbox");
const TOKEN = "tok-secret-value";

function extract(names: string[]): string {
  return names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");
}

function bash(program: string) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
}

function entry(pid: number, parent: number, commandLine: string, withToken: boolean): ProcessEntry {
  return { pid, parent, commandLine, environment: `HOME=/home/agent\n${withToken ? `CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}\n` : ""}PATH=/bin` };
}

test("check-token-env accepts the token only under Claude processes", () => {
  const processes = new Map<number, ProcessEntry>([
    [1, entry(1, 0, "herdr --session s server", false)],
    [2, entry(2, 0, "node /opt/socket/src/interfaces/cli/main.ts controller", false)],
    [3, entry(3, 1, "pi --model llm/x", false)],
    [4, entry(4, 1, "/opt/sandbox-bin/claude --model sonnet", true)],
    [5, entry(5, 4, "bash -c ls", true)],
  ]);
  const results = verdicts(processes, TOKEN);
  assert.deepEqual(failures(results), []);
  assert.equal(results.filter((result) => result.holdsToken).length, 2);
});

test("check-token-env fails when the token is in the server, the controller, or pi", () => {
  for (const [command, parent] of [
    ["herdr --session s server", 0],
    ["node /opt/socket/src/interfaces/cli/main.ts controller", 0],
    ["pi --model llm/x", 1],
  ] as const) {
    const processes = new Map<number, ProcessEntry>([
      [1, entry(1, 0, "herdr --session s server", false)],
      [9, entry(9, parent, command, true)],
    ]);
    assert.equal(failures(verdicts(processes, TOKEN)).length, 1, command);
  }
});

test("check-token-env recognises Claude commands and parent chains", () => {
  const real = "/opt/agent-tools/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
  const paths = new Set(["/usr/local/bin/claude-sandbox", "/opt/sandbox-bin/claude", "/opt/agent-tools/node_modules/.bin/claude", real]);
  for (const command of ["/usr/local/bin/claude-sandbox --model opus", "/opt/sandbox-bin/claude -p hi", `${real} --model opus`, `node ${real} -p hi`, "/bin/sh /usr/local/bin/claude-sandbox -p hi"]) {
    assert.equal(isClaudeCommand(command, paths), true, command);
  }
  for (const command of ["claude --model opus", "bash /tmp/claude-helper", "echo claude", "/tmp/claude-helper", "node /tmp/other.js", "node", "pi --model x", "node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js"]) {
    assert.equal(isClaudeCommand(command, paths), false, command);
  }
  const loop = new Map<number, ProcessEntry>([[1, entry(1, 2, "a", false)], [2, entry(2, 1, "b", false)]]);
  assert.equal(underClaude(loop, 1), false);
});

test("the secret spec has mode 0400 and the path is outside every agent directory", () => {
  const program = `${extract(["secret_path_allowed"])}
    SECRET=socket-sandbox-claude
    . <(sed -n '/^SECRET_PATH=/p;/^SECRET_SPEC=/p' '${SCRIPT}')
    echo "$SECRET_SPEC $SECRET_PATH"
    secret_path_allowed && echo allowed
    SECRET_PATH=/work/x; secret_path_allowed || echo refused-work
    SECRET_PATH=/home/agent/x; secret_path_allowed || echo refused-home`;
  const lines = bash(program).stdout.trim().split("\n");
  assert.equal(lines[0], "socket-sandbox-claude,uid=1000,gid=1000,mode=0400 /run/secrets/socket-sandbox-claude");
  assert.deepEqual(lines.slice(1), ["allowed", "refused-work", "refused-home"]);
});

test("the container secret mounts use the 0400 spec", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.equal(source.match(/--secret "\$SECRET_SPEC"/g)?.length, 2);
  assert.equal(source.match(/--secret "\$SECRET"/g), null);
});

test("the log scan finds the token value and the secret file path", () => {
  const dir = mkdtempSync(join(tmpdir(), "ts-"));
  try {
    const secretFile = join(dir, "secret");
    writeFileSync(secretFile, TOKEN);
    chmodSync(secretFile, 0o400);
    const program = `${extract(["token_in_stream", "path_in_stream"])}
      secret_grep() { grep "$@"; }
      SECRET_PATH='${secretFile}'
      probe() { printf '%s\\n' "$1" | "$2" && echo "$2 found" || echo "$2 clean"; }
      probe 'a line with ${TOKEN} inside' token_in_stream
      probe 'cat ${secretFile} failed' path_in_stream
      probe 'nothing here' token_in_stream
      probe 'nothing here' path_in_stream`;
    assert.deepEqual(bash(program).stdout.trim().split("\n"), ["token_in_stream found", "path_in_stream found", "token_in_stream clean", "path_in_stream clean"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("neither the entrypoint nor the eval runner exports the token", () => {
  assert.equal(readFileSync(join(ROOT, "sandbox/entrypoint.sh"), "utf8").includes("CLAUDE_CODE_OAUTH_TOKEN"), false);
  const eval_in_container = spawnSync("sed", ["-n", "/^eval_in_container/,/^}/p", SCRIPT], { encoding: "utf8" }).stdout;
  assert.equal(eval_in_container.includes("OAUTH"), false);
  assert.equal(eval_in_container.includes("/run/secrets"), false);
});

test("claude-sandbox exports the token for its own process and execs claude", () => {
  const wrapper = readFileSync(join(ROOT, "sandbox/claude-sandbox"), "utf8");
  assert.match(wrapper, /^CLAUDE_CODE_OAUTH_TOKEN="\$\(cat \/run\/secrets\/socket-sandbox-claude\)"$/m);
  assert.match(wrapper, /^exec \/opt\/agent-tools\/node_modules\/.bin\/claude "\$@"$/m);
  const containerfile = readFileSync(join(ROOT, "sandbox/Containerfile"), "utf8");
  assert.match(containerfile, /ln -s \/usr\/local\/bin\/claude-sandbox \/opt\/sandbox-bin\/claude/);
  assert.match(containerfile, /ENV PATH=\/opt\/sandbox-bin:/);
});

test("check-token-env treats hc and herdr-core processes as not Claude", () => {
  for (const command of ["hc connect --session socket-live", "/usr/bin/herdr-core serve", "/usr/bin/hc serve"]) {
    assert.equal(isHcCommand(command), true, command);
  }
  for (const command of ["herdr --session s server", "node /opt/socket/tests/live/hc-live.ts", "/opt/sandbox-bin/claude -p hi"]) {
    assert.equal(isHcCommand(command), false, command);
  }
});

test("check-token-env fails when the token is in an hc process, also under Claude", () => {
  const processes = new Map<number, ProcessEntry>([
    [1, entry(1, 0, "/opt/sandbox-bin/claude --model sonnet", true)],
    [2, entry(2, 1, "/usr/bin/herdr-core serve", true)],
    [3, entry(3, 0, "hc connect --session socket-live", true)],
    [4, entry(4, 2, "bash -c ls", true)],
  ]);
  assert.deepEqual(failures(verdicts(processes, TOKEN)).map((result) => result.pid), [2, 3, 4]);
});

test("check-token-env accepts a Claude terminal that an hc core started without the token", () => {
  const processes = new Map<number, ProcessEntry>([
    [1, entry(1, 0, "/usr/bin/herdr-core serve", false)],
    [2, entry(2, 1, "/opt/sandbox-bin/claude --model claude-haiku-5-5", true)],
    [3, entry(3, 2, "bash -c ls", true)],
  ]);
  assert.deepEqual(failures(verdicts(processes, TOKEN)), []);
});
