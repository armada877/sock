import { test } from "node:test";
import assert from "node:assert/strict";
import { average } from "./average.js";

test("average of several numbers", () => {
  assert.equal(average([2, 4, 6]), 4);
});

test("average of one number", () => {
  assert.equal(average([5]), 5);
});

test("average of no numbers", () => {
  assert.equal(average([]), 0);
});
