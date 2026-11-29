import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EVAL_SCRIPT = join(import.meta.dirname, "../integration/v0-eval.sh");
const SANDBOX_SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");
const REFUSAL = "T2 and T3 need the sandbox: scripts/sandbox eval";

function extract(script: string, names: string[]): string {
  return names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${script}'; true)"`).join("\n");
}

function bash(program: string, env: Record<string, string> = {}) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
}

for (const task of ["T2", "T3"]) {
  test(`the host eval refuses arm A on ${task}`, () => {
    const result = spawnSync("bash", [EVAL_SCRIPT, "A", task, "1"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(result.status, 3);
    assert.equal(result.stderr.trim(), REFUSAL);
  });
}

test("the refusal condition holds only for a Claude worker", () => {
  const refuses = (worker: string, task: string) =>
    bash(`WHERE=host TASK=${task} WORKER_KIND=${worker}\n[ "$WHERE" != sandbox ] && [[ "$TASK" =~ ^[TO][23]$ ]] && [ "$WORKER_KIND" = claude ]`).status === 0;
  assert.equal(refuses("claude", "T2"), true);
  assert.equal(refuses("claude", "O3"), true);
  assert.equal(refuses("pi", "T2"), false);
  assert.equal(refuses("claude", "T1"), false);
});

test("the script source uses the worker kind in the refusal condition", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(source, /\[ "\$WORKER_KIND" = claude \]; then\n  echo "T2 and T3 need the sandbox/);
});

test("pane_capture_path names the capture by run, agent, and suffix", () => {
  const program = `${extract(EVAL_SCRIPT, ["pane_capture_path"])}
    PANES_DIR=/p RUN_TAG=ATx1
    pane_capture_path ev-worker
    pane_capture_path ev-worker blocked`;
  assert.equal(bash(program).stdout, "/p/ATx1.ev-worker.txt\n/p/ATx1.ev-worker.blocked.txt\n");
});

test("capture_pane reads the visible lines and writes them to the capture path", () => {
  const program = `${extract(EVAL_SCRIPT, ["pane_capture_path", "capture_pane"])}
    PANES_DIR=$(mktemp -d) RUN_TAG=ATx1 PANE_LINES=80
    H() { echo "$@"; }
    capture_pane ev-orch
    cat "$PANES_DIR/ATx1.ev-orch.txt"`;
  assert.equal(bash(program).stdout, "read ev-orch 80\n");
});

test("the sandbox script accepts only valid eval arguments", () => {
  const check = (arm: string, task: string, runs: string) =>
    bash(`${extract(SANDBOX_SCRIPT, ["eval_list_valid", "eval_args_valid"])}\neval_args_valid ${arm} ${task} ${runs}`).status;
  assert.equal(check("A", "T2", "3"), 0);
  assert.equal(check("all", "all", "3"), 0);
  assert.equal(check("D", "T2", "3"), 1);
  assert.equal(check("A", "T6", "3"), 1);
  assert.equal(check("A", "O3", "3"), 0);
  assert.equal(check("A", "O4", "3"), 1);
  assert.equal(check("A", "T2", "0"), 1);
});

test("the sandbox script accepts the eval profile and refuses another", () => {
  const parse = (args: string) =>
    bash(`${extract(SANDBOX_SCRIPT, ["parse_up_args"])}\nparse_up_args ${args} && echo "$PROFILE $ATTACH"`);
  assert.equal(parse("--no-attach --profile eval").stdout, "eval 0\n");
  assert.equal(parse("").stdout, "demo 1\n");
  assert.equal(parse("--profile other").status, 1);
});

test("the sandbox mode refuses to run outside the container before any hc call or write", () => {
  const root = mkdtempSync(join(tmpdir(), "se-"));
  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "calls.txt");
    mkdirSync(home);
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), `#!/bin/sh\necho "$@" >> '${calls}'\n`);
    chmodSync(join(bin, "hc"), 0o755);
    const result = spawnSync("bash", [EVAL_SCRIPT, "A", "T1", "1"], {
      env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: home, EVAL_WHERE: "sandbox", EVAL_DIR: join(root, "eval") },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /needs the sandbox container/);
    assert.equal(existsSync(calls), false);
    assert.equal(existsSync(join(home, ".claude.json")), false);
    assert.equal(existsSync(join(root, "eval")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the T4 setup registers the worker again and gives the old instance ID to the prompt", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(source, /OLD_INSTANCE="\$\(instance_of ev-worker\)"\n\s+socket register --name ev-worker --terminal "\$\(terminal_of ev-worker\)" --replace/);
  assert.match(source, /NEW_INSTANCE="\$\(instance_of ev-worker\)"/);
  assert.match(source, /INSTANCE_ARGS=\(--instance "ev-worker=\$OLD_INSTANCE"\)/);
});

test("the sandbox script accepts a list of arms or tasks", () => {
  const check = (arm: string, task: string, runs: string) =>
    bash(`${extract(SANDBOX_SCRIPT, ["eval_list_valid", "eval_args_valid"])}\neval_args_valid ${arm} ${task} ${runs}`).status;
  assert.equal(check("all", "O1,O2,O3,T4", "3"), 0);
  assert.equal(check("A,C", "T1", "1"), 0);
  assert.equal(check("all", "O1,", "3"), 1);
  assert.equal(check("all", "O1,T6", "3"), 1);
  assert.equal(check("A,D", "T1", "1"), 1);
  assert.equal(check("all", ",O1", "3"), 1);
});

test("eval_values splits a list and expands all", () => {
  const values = (...args: string[]) => bash(`${extract(SANDBOX_SCRIPT, ["eval_values"])}\neval_values ${args.join(" ")}`).stdout.trim();
  assert.equal(values("O1,O2,T4", "A", "B"), "O1 O2 T4");
  assert.equal(values("all", "A", "B", "C"), "A B C");
  assert.equal(values("B", "A", "B", "C"), "B");
});

function tokenScopeProgram(orchKind: string, workerKind: string, exitStatus: number): string {
  return `${extract(EVAL_SCRIPT, ["token_scope_ok"])}
    d=$(mktemp -d); mkdir -p "$d/sandbox" "$d/bin"
    printf '#!/bin/sh\\necho "$@" > "%s/args"\\nexit ${exitStatus}\\n' "$d" > "$d/bin/node"; chmod +x "$d/bin/node"
    PATH="$d/bin:$PATH" REPO="$d" LOG="$d/log" ORCH_KIND=${orchKind} WORKER_KIND=${workerKind}
    token_scope_ok; echo "status=$?"; cat "$d/args"`;
}

test("the in-run token check requires a Claude process only for arms with a Claude agent", () => {
  const run = (orch: string, worker: string, status = 0) => bash(tokenScopeProgram(orch, worker, status)).stdout;
  assert.match(run("claude", "claude"), /status=0\n.*--require-claude/);
  assert.match(run("claude", "pi"), /--require-claude/);
  assert.doesNotMatch(run("pi", "pi"), /--require-claude/);
  assert.match(run("pi", "pi", 1), /status=1/);
});

test("the eval script runs the in-run token check before the cleanup and stops after a failure", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.ok(source.indexOf("token_scope_ok; then") < source.indexOf('  cleanup\n  trap - EXIT'));
  assert.match(source, /run_once "\$n" \|\| exit 5/);
  assert.match(readFileSync(SANDBOX_SCRIPT, "utf8"), /TOKEN_SCOPE_EXIT=5/);
});

test("an owner task copies the fixture of its twin task", () => {
  const source = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(source, /FIXTURE="\$\{TASK\/#O\/T\}"\n\s+\[ -d "\$FIXTURES\/\$FIXTURE" \] && cp/);
  const name = (task: string) => bash(`TASK=${task}; echo "\${TASK/#O/T}"`).stdout.trim();
  assert.deepEqual(["O1", "O2", "O3", "T4"].map(name), ["T1", "T2", "T3", "T4"]);
});

const SETUP_SCRIPT = join(import.meta.dirname, "../../sandbox/setup.sh");
const ROLE_CARD = join(import.meta.dirname, "../../templates/roles/orchestrator.txt");

function startLine(script: string, fn: string, role: string, modelArg = "") {
  const dir = mkdtempSync(join(tmpdir(), "start-"));
  try {
    const card = join(dir, "card.txt");
    writeFileSync(card, readFileSync(ROLE_CARD));
    const models = join(dir, "models.json");
    writeFileSync(models, "{}");
    const program = `${extract(script, [fn])}
      WHERE=sandbox STATE=${dir} CLAUDE_MODEL=sonnet PI_MODEL=m PI_MODELS_FILE=${models}
      OWNER_DISALLOWED_TOOLS=Edit,Write,MultiEdit,NotebookEdit,Bash OWNER_PI_TOOLS='read,grep,find,ls,mcp__socket__*' OWNER_ROLE_CARD=${card}
      H() { echo "$@" >> ${dir}/calls; }
      socket() { echo '{}'; }
      sleep() { :; }
      ${fn} n cwd ${modelArg} ${role}
      cat ${dir}/calls; ls ${dir}/pi-n 2>/dev/null; true`;
    return bash(program).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the role card exists and has at most 12 lines", () => {
  assert.ok(readFileSync(ROLE_CARD, "utf8").trimEnd().split("\n").length <= 12);
});

test("the Claude owner start carries the restriction and the role card", () => {
  const out = startLine(EVAL_SCRIPT, "start_claude", "owner");
  assert.match(out, /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash/);
  assert.match(out, /--append-system-prompt-file \S+card\.txt/);
});

test("the Claude worker start carries neither", () => {
  const out = startLine(EVAL_SCRIPT, "start_claude", "worker");
  assert.doesNotMatch(out, /--disallowedTools|--append-system-prompt-file/);
});

test("the pi owner start carries the tool list and gets AGENTS.md", () => {
  const out = startLine(EVAL_SCRIPT, "start_pi", "owner");
  assert.match(out, /--tools read,grep,find,ls,mcp__socket__\*/);
  assert.match(out, /AGENTS\.md/);
});

test("the pi worker start has no tool list and no AGENTS.md", () => {
  const out = startLine(EVAL_SCRIPT, "start_pi", "worker");
  assert.doesNotMatch(out, /--tools/);
  assert.doesNotMatch(out, /AGENTS\.md/);
});

test("the sandbox setup restricts the owner only", () => {
  const owner = startLine(SETUP_SCRIPT, "start_claude", "owner", "opus");
  assert.match(owner, /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash/);
  assert.match(owner, /--append-system-prompt-file/);
  const worker = startLine(SETUP_SCRIPT, "start_claude", "worker", "sonnet");
  assert.doesNotMatch(worker, /--disallowedTools|--append-system-prompt-file/);
});

test("the owner directory differs from the worker directory in both scripts", () => {
  const evalSource = readFileSync(EVAL_SCRIPT, "utf8");
  assert.match(evalSource, /start_kind "\$ORCH_KIND" ev-orch "\$OWNER_DIR" owner/);
  assert.match(evalSource, /start_kind "\$WORKER_KIND" "\$name" "\$SANDBOX" worker/);
  assert.match(evalSource, /\[ "\$WHERE" = sandbox \] && trust_directory "\$OWNER_DIR"/);
  const setupSource = readFileSync(SETUP_SCRIPT, "utf8");
  assert.match(setupSource, /start_claude "orch-\$project" "\/work\/owners\/\$project" "\$OWNER_MODEL" owner/);
  assert.match(setupSource, /start_claude "worker-\$project" "\/work\/\$project" "\$WORKER_MODEL"/);
});

test("the sandbox setup refuses to run outside the container before any hc call or write", () => {
  const root = mkdtempSync(join(tmpdir(), "ss-"));
  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "calls.txt");
    mkdirSync(home);
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), `#!/bin/sh\necho "$@" >> '${calls}'\n`);
    chmodSync(join(bin, "hc"), 0o755);
    const result = spawnSync("bash", [SETUP_SCRIPT], {
      env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: home },
      encoding: "utf8",
    });
    assert.equal(result.status, 4);
    assert.match(result.stderr, /needs the sandbox container/);
    assert.equal(existsSync(calls), false);
    assert.equal(existsSync(join(home, ".claude.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the pi owner tool list has no write, codemode, or tool_search entry and one MCP pattern", () => {
  const line = readFileSync(EVAL_SCRIPT, "utf8").split("\n").find((text) => text.startsWith("OWNER_PI_TOOLS="));
  assert.ok(line !== undefined);
  const entries = line.slice("OWNER_PI_TOOLS=".length).replace(/^'|'$/g, "").split(",");
  for (const forbidden of ["bash", "edit", "write", "codemode", "tool_search"]) assert.ok(!entries.includes(forbidden), forbidden);
  assert.deepEqual(entries.filter((entry) => entry.startsWith("mcp__")), ["mcp__socket__*"]);
  assert.match(line, /^OWNER_PI_TOOLS='.*'$/);
});
