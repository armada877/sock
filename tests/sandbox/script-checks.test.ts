import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "../../scripts/sandbox");

function run(snippet: string, env: Record<string, string>): number {
  const program = `
    ${["mode_of", "check_log_modes", "commit", "agent_image", "archive_socket", "src_clean"]
      .map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`)
      .join("\n")}
    ${snippet}
  `;
  return spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "", ...env } }).status ?? -1;
}

test("check_log_modes accepts mode 0700 and refuses other modes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sl-"));
  try {
    chmodSync(dir, 0o700);
    assert.equal(run("check_log_modes", { LOG_DIR: dir }), 0);
    chmodSync(dir, 0o750);
    assert.equal(run("check_log_modes", { LOG_DIR: dir }), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the script and the Containerfile have no Herdr pin and no check_herdr", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const containerfile = readFileSync(join(import.meta.dirname, "../../sandbox/Containerfile"), "utf8");
  for (const text of [script, containerfile]) {
    assert.doesNotMatch(text, /HERDR_VERSION|HERDR_SHA256|check_herdr|\/usr\/bin\/herdr(?!-)/);
  }
  assert.doesNotMatch(script, /herdr (session|--session)/);
});

test("the sandbox window and status use hc in the demo session", () => {
  const script = readFileSync(SCRIPT, "utf8");
  assert.match(script, /podman exec -it -e HC_SESSION=socket-demo -e XDG_RUNTIME_DIR=\/tmp\/hc-run .* hc attach/);
  assert.match(script, /hc ls 2>\/dev\/null/);
});

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "sr-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.ts"), "export {};\n");
  writeFileSync(join(dir, "package.json"), "{}\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
  return dir;
}

test("the image tag and the Socket archive use the same commit", () => {
  const repo = makeRepo();
  try {
    const archive = join(repo, "socket.tar");
    const program = `${["commit", "agent_image", "archive_socket"].map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n")}
      REPO='${repo}'
      archive_socket '${archive}'
      agent_image
      git get-tar-commit-id < '${archive}'`;
    const [tag, archived] = spawnSync("bash", ["-c", program], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" }).stdout.trim().split("\n");
    assert.ok(tag!.startsWith("localhost/socket-sandbox:"));
    assert.ok(archived!.startsWith(tag!.split(":")[1]!));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("src_clean refuses a dirty src tree and accepts a clean one", () => {
  const repo = makeRepo();
  try {
    assert.equal(run("src_clean", { REPO: repo }), 0);
    writeFileSync(join(repo, "src/a.ts"), "export const x = 1;\n");
    assert.equal(run("src_clean", { REPO: repo }), 1);
    execFileSync("git", ["-C", repo, "checkout", "--", "src"]);
    writeFileSync(join(repo, "src/new.ts"), "");
    assert.equal(run("src_clean", { REPO: repo }), 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the sandbox script has no fixed Socket commit pin", () => {
  assert.equal(spawnSync("grep", ["-q", "^SOCKET_COMMIT=", SCRIPT]).status, 1);
});

function interfaceAllowed(name: string): boolean {
  const program = `eval "$(sed -n '/^outbound_interface_allowed()/,/^}/p' '${SCRIPT}')"\noutbound_interface_allowed '${name}'`;
  return spawnSync("bash", ["-c", program]).status === 0;
}

for (const name of ["tailscale0", "docker0", "podman1", "static-egress", "lo"]) {
  test(`outbound_interface_allowed refuses ${name}`, () => {
    assert.equal(interfaceAllowed(name), false);
  });
}

test("outbound_interface_allowed accepts a wifi and an ethernet interface", () => {
  assert.equal(interfaceAllowed("wlp192s0"), true);
  assert.equal(interfaceAllowed("enp5s0"), true);
});

function checkHc(snippet: string, version: string, hash: string, installed = "0.1.18-1", installedPackage = "herdr-core"): number {
  const dir = mkdtempSync(join(tmpdir(), "hc-"));
  try {
    const binary = join(dir, "herdr-core");
    writeFileSync(binary, "binary");
    writeFileSync(join(dir, "pacman"), `#!/bin/sh\n[ "$2" = "${installedPackage}" ] || exit 1\necho "${installedPackage} ${installed}"\n`);
    chmodSync(join(dir, "pacman"), 0o755);
    const program = `${["check_hc_version", "check_hc_hash", "check_hc"].map((name) => `eval "$(sed -n '/^${name}()/,/^}/p' '${SCRIPT}'; true)"`).join("\n")}
      HC_VERSION='${version}'; HC_SHA256='${hash}'; HC_BINARY='${binary}'; HC_PACKAGE=herdr-core
      ${snippet}`;
    return spawnSync("bash", ["-c", program], { env: { PATH: `${dir}:${process.env.PATH ?? ""}` } }).status ?? -1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BINARY_HASH = createHash("sha256").update("binary").digest("hex");

test("check_hc accepts the pinned package version and hash", () => {
  assert.equal(checkHc("check_hc", "0.1.18", BINARY_HASH), 0);
});

test("check_hc refuses a package version that differs from the pin", () => {
  assert.equal(checkHc("check_hc", "0.1.18", BINARY_HASH, "0.1.15-1"), 1);
  assert.equal(checkHc("check_hc", "0.1.15", BINARY_HASH), 1);
});

test("check_hc refuses a version that only the old package name holds", () => {
  assert.equal(checkHc("check_hc", "0.1.18", BINARY_HASH, "0.1.18-1", "herdr-core-bin"), 1);
});

test("the script pins the package herdr-core", () => {
  assert.match(readFileSync(SCRIPT, "utf8"), /^HC_PACKAGE=herdr-core$/m);
});

test("check_hc refuses the right version with a wrong hash", () => {
  assert.equal(checkHc("check_hc", "0.1.18", "0".repeat(64)), 1);
});

test("check_hc never runs the hc binary", () => {
  const body = readFileSync(SCRIPT, "utf8").match(/^check_hc_version\(\) \{[\s\S]*?^check_hc\(\) \{[\s\S]*?^\}/m)?.[0] ?? "";
  assert.notEqual(body, "");
  assert.equal(/\$HC_BINARY\s+--version|hc --version|\$\(\s*"\$HC_BINARY"/.test(body), false);
});

test("the script pins the hc version and hash, and the Containerfile checks them", () => {
  const script = readFileSync(SCRIPT, "utf8");
  assert.match(script, /^HC_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(script, /^HC_SHA256=[0-9a-f]{64}$/m);
  assert.match(script, /--build-arg "HC_VERSION=\$HC_VERSION"/);
  assert.match(script, /--build-arg "HC_SHA256=\$HC_SHA256"/);
  assert.match(script, /cp "\$HC_BINARY" "\$ctx\/herdr-core"/);
  const containerfile = readFileSync(join(import.meta.dirname, "../../sandbox/Containerfile"), "utf8");
  assert.match(containerfile, /COPY herdr-core \/usr\/bin\/herdr-core/);
  assert.match(containerfile, /\$\{HC_SHA256\}  \/usr\/bin\/herdr-core" \| sha256sum -c -/);
  assert.match(containerfile, /ln -s herdr-core \/usr\/bin\/hc/);
  assert.match(containerfile, /RUN test "\$\(hc --version\)" = "hc \$\{HC_VERSION\}"/);
});

test("up refuses a host herdr-core that differs from the pin", () => {
  const up = execFileSync("sed", ["-n", "/^cmd_up()/,/^}/p", SCRIPT]).toString();
  assert.match(up, /if ! check_hc; then/);
});
