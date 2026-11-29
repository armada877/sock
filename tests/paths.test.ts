import assert from "node:assert/strict";
import { test } from "node:test";
import { machineRolesPath } from "../src/paths.ts";

test("machineRolesPath uses XDG_CONFIG_HOME when set", () => {
  assert.equal(machineRolesPath({ XDG_CONFIG_HOME: "/xdg" }), "/xdg/herdr/roles.toml");
});

test("machineRolesPath falls back to ~/.config", () => {
  assert.match(machineRolesPath({}), /\/\.config\/herdr\/roles\.toml$/);
});
