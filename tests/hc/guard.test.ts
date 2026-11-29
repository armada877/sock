import assert from "node:assert/strict";
import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { HcError, makeHcLink, spawnHcConnect } from "../../src/adapters/hc/link.ts";

const shim = realpathSync(resolve(import.meta.dirname, "bin", "hc"));

const firstHcInPath = (): string | undefined => {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const candidate = join(directory, "hc");
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {
      continue;
    }
  }
  return undefined;
};

test("the first hc in PATH is the blocking shim", () => {
  assert.equal(firstHcInPath(), shim, "Run the tests with npm test so the hc shim is first in PATH.");
});

test("the default hc connect command gives hc_unavailable", async () => {
  assert.equal(firstHcInPath(), shim, "Run the tests with npm test so the hc shim is first in PATH.");
  const link = makeHcLink(spawnHcConnect());
  await assert.rejects(
    link.call("server.status", {}),
    (error: unknown) => error instanceof HcError && error.code === "hc_unavailable",
  );
  link.close();
});
