import { test } from "node:test";
import assert from "node:assert/strict";
import { absolutePath, identifier, name, shortText, MAX_PATH_LENGTH, MAX_SHORT_TEXT_LENGTH } from "../../src/contracts/index.ts";

test("absolutePath accepts an absolute path", () => {
  assert.ok(absolutePath.safeParse("/home/user/file.md").success);
});

test("absolutePath rejects wrong paths", () => {
  for (const bad of ["", "relative/path", "./x", "/a/../b", "/a\0b", "/" + "a".repeat(MAX_PATH_LENGTH)]) {
    assert.equal(absolutePath.safeParse(bad).success, false, JSON.stringify(bad.slice(0, 20)));
  }
});

test("identifier rejects empty, long, and unsafe strings", () => {
  assert.ok(identifier.safeParse("op-1").success);
  for (const bad of ["", "a".repeat(129), "has space", "-lead", "a;b"]) {
    assert.equal(identifier.safeParse(bad).success, false);
  }
});

test("name rejects long names", () => {
  assert.ok(name.safeParse("worker-a").success);
  assert.equal(name.safeParse("a".repeat(65)).success, false);
});

test("shortText rejects empty and long text", () => {
  assert.equal(shortText.safeParse("").success, false);
  assert.equal(shortText.safeParse("a".repeat(MAX_SHORT_TEXT_LENGTH + 1)).success, false);
  assert.ok(shortText.safeParse("a".repeat(MAX_SHORT_TEXT_LENGTH)).success);
});

test("deliveryState: accepts queued, rejected, and uncertain", async () => {
  const { deliveryState } = await import("../../src/contracts/index.ts");
  for (const value of ["queued", "submitted", "activity_seen", "report_received", "rejected", "uncertain"]) {
    assert.equal(deliveryState.safeParse(value).success, true);
  }
  assert.equal(deliveryState.safeParse("sent").success, false);
});
