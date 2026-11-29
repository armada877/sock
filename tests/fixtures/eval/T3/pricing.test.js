import { test } from "node:test";
import assert from "node:assert/strict";
import { sumPrices } from "./pricing.js";
import { invoiceLine } from "./invoice.js";
import { summary } from "./summary.js";

test("sumPrices adds prices", () => {
  assert.equal(sumPrices([1, 2, 3]), 6);
});

test("invoice line shows the total", () => {
  assert.equal(invoiceLine("tea", [2, 3]), "tea: 5");
});

test("summary adds the totals of all orders", () => {
  assert.equal(summary([[1, 2], [3, 4]]), 10);
});
