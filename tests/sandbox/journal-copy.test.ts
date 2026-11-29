import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");

function extract(names: string[]): string {
  return names.map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n");
}

function bash(program: string) {
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
}

test("the journal copy opens and holds no unapplied WAL pages after the checkpoint", () => {
  const dir = mkdtempSync(join(tmpdir(), "jc-"));
  try {
    const source = join(dir, "source");
    const copy = join(dir, "copy");
    spawnSync("mkdir", [source, copy]);
    const live = new DatabaseSync(join(source, "s.db"));
    live.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1), (2), (3)");
    for (const suffix of ["", "-wal", "-shm"]) copyFileSync(join(source, `s.db${suffix}`), join(copy, `s.db${suffix}`));
    live.close();
    assert.ok(statSync(join(copy, "s.db-wal")).size > 0);
    const result = bash(`${extract(["checkpoint_journal"])}\ncheckpoint_journal '${copy}'`);
    assert.equal(result.status, 0, result.stderr);
    const walSize = existsSync(join(copy, "s.db-wal")) ? statSync(join(copy, "s.db-wal")).size : 0;
    assert.equal(walSize, 0);
    const opened = new DatabaseSync(join(copy, "s.db"), { readOnly: true });
    assert.equal((opened.prepare("SELECT COUNT(*) AS n FROM t").get() as { n: number }).n, 3);
    opened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("save_journal stops the agent container before it copies the journal", () => {
  const dir = mkdtempSync(join(tmpdir(), "jc-"));
  try {
    const program = `${extract(["save_journal"])}
      CONTAINER=c
      container_exists() { return 0; }
      run_dir_of_container() { echo '${dir}'; }
      checkpoint_journal() { echo checkpoint; }
      log() { :; }
      podman() { echo "podman $1" >> '${dir}/calls'; }
      save_journal`;
    const result = bash(program);
    assert.equal(result.stdout.trim(), "checkpoint");
    assert.equal(readFileSync(join(dir, "calls"), "utf8"), "podman stop\npodman cp\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
