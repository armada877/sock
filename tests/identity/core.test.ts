import assert from "node:assert/strict";
import { test } from "node:test";
import { openHcCore } from "../../src/adapters/hc/core.ts";
import { makeHcLink } from "../../src/adapters/hc/link.ts";
import { makeFakeCore } from "../hc/fake-core.ts";

test("openHcCore returns the link, the core id, and the hello result", async () => {
  const core = makeFakeCore({ id: "core-3" });
  const opened = await openHcCore(() => makeHcLink(core.connect()));
  assert.equal(opened.coreId(), "core-3");
  assert.equal(opened.hello.core.id, "core-3");
  assert.equal((await opened.link.call("server.status", {})).core.id, "core-3");
  opened.link.close();
});

for (const method of ["hello", "server.status"] as const) {
  test(`openHcCore closes the link and says hc is not reachable when ${method} fails`, async () => {
    const core = makeFakeCore();
    core.failNext(method, "rejected");
    let link: ReturnType<typeof makeHcLink> | undefined;
    await assert.rejects(
      openHcCore(() => {
        link = makeHcLink(core.connect());
        return link;
      }),
      /^Error: hc is not reachable: /,
    );
    await assert.rejects(link?.call("server.status", {}) as Promise<unknown>, /closed/);
  });
}
