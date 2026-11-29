import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SANDBOX_SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");
const EVAL_SCRIPT = join(import.meta.dirname, "../integration/v0-eval.sh");
const TOKEN = "sk-ant-oat01-testtoken-abcdefghijklmnop";

const extract = (script: string, names: string[]) => names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${script}'; true)"`).join("\n");

const bash = (program: string) => spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });

const withDir = (run: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "rd-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const scan = (dir: string, secretFile: string) =>
  bash(`${extract(SANDBOX_SCRIPT, ["token_in_logs_dir", "path_in_logs_dir", "token_found"])}
    log() { :; }
    secret_grep() { local a=(); for x in "$@"; do [ "$x" = /logs ] && x='${dir}'; a+=("$x"); done; grep "\${a[@]}"; }
    SECRET_PATH='${secretFile}'
    token_found token_in_logs_dir >/dev/null; echo "token=$?"
    token_found path_in_logs_dir >/dev/null; echo "path=$?"`).stdout.trim().split("\n");

test("the log scan fails for a db file that holds the token and passes for one that does not", () => {
  withDir((dir) => {
    const secretFile = join(dir, "secret");
    writeFileSync(secretFile, TOKEN);
    const logs = join(dir, "logs");
    mkdirSync(logs);
    const clean = new DatabaseSync(join(logs, "clean.db"));
    clean.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('nothing here')");
    clean.close();
    assert.deepEqual(scan(logs, secretFile), ["token=1", "path=1"]);
    const dirty = new DatabaseSync(join(logs, "dirty.db"));
    dirty.exec(`CREATE TABLE t (v BLOB); INSERT INTO t VALUES (X'FF00FE'), ('${TOKEN}'), ('${secretFile}')`);
    dirty.close();
    assert.deepEqual(scan(logs, secretFile), ["token=0", "path=0"]);
  });
});

test("the log scan reads binary files", () => {
  assert.match(bash(extract(SANDBOX_SCRIPT, ["token_in_logs_dir", "path_in_logs_dir"]) + "\ndeclare -f token_in_logs_dir path_in_logs_dir").stdout, /secret_grep -arlF/);
});

test("save_run_db writes a 0600 single-file copy in the sandbox and nothing on the host", () => {
  withDir((dir) => {
    const state = join(dir, "state");
    mkdirSync(join(state, "socket"), { recursive: true });
    const live = new DatabaseSync(join(state, "socket", "s.db"));
    live.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('row')");
    const run = (where: string, evalDir: string) =>
      bash(`${extract(EVAL_SCRIPT, ["save_run_db"])}
        WHERE=${where} EVAL_DIR='${evalDir}' RUN_TAG=BO21 STATE='${state}' SESSION=s
        mkdir -p "$EVAL_DIR"; save_run_db`);
    const sandboxDir = join(dir, "sandbox-eval");
    const hostDir = join(dir, "host-eval");
    assert.equal(run("sandbox", sandboxDir).status, 0);
    assert.equal(run("host", hostDir).status, 0);
    const copy = join(sandboxDir, "BO21.db");
    assert.equal(statSync(copy).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(sandboxDir), ["BO21.db"]);
    assert.equal(existsSync(join(hostDir, "BO21.db")), false);
    const opened = new DatabaseSync(copy, { readOnly: true });
    assert.deepEqual(opened.prepare("SELECT v FROM t").all().map((row) => ({ ...row })), [{ v: "row" }]);
    opened.close();
    live.close();
  });
});

test("cleanup saves the run db before it deletes the state directory", () => {
  const body = spawnSync("sed", ["-n", "/^cleanup()/,/^}/p", EVAL_SCRIPT], { encoding: "utf8" }).stdout;
  assert.ok(body.indexOf("save_run_db") > 0);
  assert.ok(body.indexOf("save_run_db") < body.indexOf('rm -rf "$SANDBOX"'));
});
