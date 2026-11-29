import assert from "node:assert/strict";
import { test } from "node:test";
import { renderClientConfig } from "../../src/interfaces/cli/config.ts";

const paths = { node: "/opt/node 26/bin/node", main: "/home/a b/socket/src/interfaces/cli/main.ts" };

test("claude config: valid JSON with absolute paths and the session", () => {
  const config = JSON.parse(renderClientConfig("claude", "socket-v0", paths));
  assert.deepEqual(config.mcpServers.socket, {
    command: paths.node,
    args: [paths.main, "mcp", "--session", "socket-v0"],
  });
});

test("default paths are absolute and point at main.ts", () => {
  const config = JSON.parse(renderClientConfig("claude", "default"));
  assert.ok(config.mcpServers.socket.command.startsWith("/"));
  assert.ok(config.mcpServers.socket.args[0].startsWith("/"));
  assert.ok(config.mcpServers.socket.args[0].endsWith("src/interfaces/cli/main.ts"));
});

test("pi config: direct exposure and the terminal id and runtime directory forwarded", () => {
  const config = JSON.parse(renderClientConfig("pi", "socket-ev1", paths));
  assert.deepEqual(config.mcpServers.socket, {
    command: paths.node,
    args: [paths.main, "mcp", "--session", "socket-ev1"],
    exposure: "direct",
    env: { HC_TERMINAL_ID: "${HC_TERMINAL_ID}", XDG_RUNTIME_DIR: "${XDG_RUNTIME_DIR}" },
  });
});
